"use strict";

import {describe, it, before} from "node:test";
let __testApp;
import assert from "node:assert";
import {AsyncLocalStorage} from "node:async_hooks";
import express from "#express";
import { IncomingMessage } from "node:http";
import net from "node:net";
import { gzipSync } from "node:zlib";
import request from "supertest";
import {createListeningServer} from "#test/support/utils";
import {Buffer} from "node:buffer";
describe("express.raw()", () => {
  before(() => {
    __testApp = createApp();
  });
  it("should parse application/octet-stream", async () => {
    await request(__testApp)
      .post("/")
      .set("Content-Type", "application/octet-stream")
      .send("the user is tobi")
      .expect(200, {
        buf: "746865207573657220697320746f6269",
      });
  });
  it("should 400 when invalid content-length", async () => {
    const app = express();
    app.use((req, res, next) => {
      req.headers["content-length"] = "20"; // bad length
      next();
    });
    app.use(express.raw());
    app.post("/", (req, res) => {
      if (Buffer.isBuffer(req.body)) {
        res.json({
          buf: req.body.toString("hex"),
        });
      } else {
        res.json(req.body);
      }
    });
    await request(app)
      .post("/")
      .set("Content-Type", "application/octet-stream")
      .send("stuff")
      .expect(400, /content length/);
  });
  it("should ignore non-numeric content-length when body is chunked", async (t) => {
    const app = express();
    app.use((req, res, next) => {
      req.headers["content-length"] = "nope";
      next();
    });
    app.use(express.raw());
    app.post("/", (req, res) => {
      if (Buffer.isBuffer(req.body)) {
        res.json({
          buf: req.body.toString("hex"),
        });
      } else {
        res.json(req.body);
      }
    });
    const test = request(await createListeningServer(t, app)).post("/");
    test.set("Content-Type", "application/octet-stream");
    test.set("Transfer-Encoding", "chunked");
    test.write("stuff");
    await test.expect(200, {
      buf: "7374756666",
    });
  });
  it("should handle Content-Length: 0", async () => {
    await request(__testApp)
      .post("/")
      .set("Content-Type", "application/octet-stream")
      .set("Content-Length", "0")
      .expect(200, {
        buf: "",
      });
  });
  it("should handle empty message-body", async () => {
    await request(__testApp)
      .post("/")
      .set("Content-Type", "application/octet-stream")
      .set("Transfer-Encoding", "chunked")
      .send("")
      .expect(200, {
        buf: "",
      });
  });
  it("should handle duplicated middleware", async () => {
    const app = express();
    app.use(express.raw());
    app.use(express.raw());
    app.post("/", (req, res) => {
      if (Buffer.isBuffer(req.body)) {
        res.json({
          buf: req.body.toString("hex"),
        });
      } else {
        res.json(req.body);
      }
    });
    await request(app)
      .post("/")
      .set("Content-Type", "application/octet-stream")
      .send("the user is tobi")
      .expect(200, {
        buf: "746865207573657220697320746f6269",
      });
  });
  it("should 400 when request aborts before identity body is complete", { timeout: 5000 }, async () => {
    await assertAbortedRequest({
      "Content-Type": "application/octet-stream",
    }, "partial body");
  });

  it("should 400 when request aborts before compressed body is complete", { timeout: 5000 }, async () => {
    await assertAbortedRequest({
      "Content-Encoding": "gzip",
      "Content-Type": "application/octet-stream",
    }, Buffer.from("1f8b080000000000000bcb4bcc4d", "hex"));
  });

  it("should finish inflating a complete upload after the socket closes", async () => {
    const socket = new net.Socket();
    const req = new IncomingMessage(socket);
    const body = Buffer.from("complete upload");
    const compressed = gzipSync(body);
    req.headers = {
      "content-type": "application/octet-stream",
      "content-encoding": "gzip",
      "content-length": String(compressed.length),
    };
    req.once("end", () => socket.destroy());
    const parsed = new Promise((resolve, reject) => {
      express.raw()(req, {}, error => error ? reject(error) : resolve());
    });
    req.push(compressed);
    req.complete = true;
    req.push(null);
    await parsed;
    assert.deepStrictEqual(req.body, body);
  });

  it("should release socket listeners after reading a body on a keep-alive connection", async t => {
    const socket = new net.Socket();
    t.after(() => socket.destroy());
    const listeners = socket.listenerCount("close");
    for (let i = 0; i < 3; i++) {
      const req = new IncomingMessage(socket);
      req.headers = { "content-type": "application/octet-stream", "content-length": "1" };
      const parsed = new Promise((resolve, reject) => {
        express.raw()(req, {}, error => error ? reject(error) : resolve());
      });
      req.push(Buffer.from("x"));
      req.complete = true;
      req.push(null);
      await parsed;
    }
    assert.strictEqual(socket.listenerCount("close"), listeners);
  });

  describe("with limit option", () => {
    it("should 413 when over limit with Content-Length", async (t) => {
      const buf = Buffer.alloc(1028, ".");
      const app = createApp({
        limit: "1kb",
      });
      const test = request(await createListeningServer(t, app)).post("/");
      test.set("Content-Type", "application/octet-stream");
      test.set("Content-Length", "1028");
      test.write(buf);
      await test.expect(413);
    });
    it("should 413 when over limit with chunked encoding", async (t) => {
      const buf = Buffer.alloc(1028, ".");
      const app = createApp({
        limit: "1kb",
      });
      const test = request(await createListeningServer(t, app)).post("/");
      test.set("Content-Type", "application/octet-stream");
      test.set("Transfer-Encoding", "chunked");
      test.write(buf);
      await test.expect(413);
    });
    it("should 413 when inflated body over limit", async (t) => {
      const app = createApp({
        limit: "1kb",
      });
      const test = request(await createListeningServer(t, app)).post("/");
      test.set("Content-Encoding", "gzip");
      test.set("Content-Type", "application/octet-stream");
      test.write(
        Buffer.from(
          "1f8b080000000000000ad3d31b05a360148c64000087e5a14704040000",
          "hex",
        ),
      );
      await test.expect(413);
    });
    it("should accept number of bytes", async (t) => {
      const buf = Buffer.alloc(1028, ".");
      const app = createApp({
        limit: 1024,
      });
      const test = request(await createListeningServer(t, app)).post("/");
      test.set("Content-Type", "application/octet-stream");
      test.write(buf);
      await test.expect(413);
    });
    it("should not change when options altered", async (t) => {
      const buf = Buffer.alloc(1028, ".");
      const options = {
        limit: "1kb",
      };
      const app = createApp(options);
      options.limit = "100kb";
      const test = request(await createListeningServer(t, app)).post("/");
      test.set("Content-Type", "application/octet-stream");
      test.write(buf);
      await test.expect(413);
    });
    it("should not hang response", async (t) => {
      const buf = Buffer.alloc(10240, ".");
      const app = createApp({
        limit: "8kb",
      });
      const test = request(await createListeningServer(t, app)).post("/");
      test.set("Content-Type", "application/octet-stream");
      test.write(buf);
      test.write(buf);
      test.write(buf);
      await test.expect(413);
    });
    it("should not error when inflating", async (t) => {
      const app = createApp({
        limit: "1kb",
      });
      const test = request(await createListeningServer(t, app)).post("/");
      test.set("Content-Encoding", "gzip");
      test.set("Content-Type", "application/octet-stream");
      test.write(
        Buffer.from(
          "1f8b080000000000000ad3d31b05a360148c64000087e5a147040400",
          "hex",
        ),
      );
      await test.expect(413);
    });
  });
  describe("with inflate option", () => {
    describe("when false", () => {
      before(() => {
        __testApp = createApp({
          inflate: false,
        });
      });
      it("should not accept content-encoding", async (t) => {
        const test = request(await createListeningServer(t, __testApp)).post("/");
        test.set("Content-Encoding", "gzip");
        test.set("Content-Type", "application/octet-stream");
        test.write(
          Buffer.from(
            "1f8b080000000000000bcb4bcc4db57db16e170099a4bad608000000",
            "hex",
          ),
        );
        await test.expect(
          415,
          "[encoding.unsupported] content encoding unsupported",
        );
      });
    });
    describe("when true", () => {
      before(() => {
        __testApp = createApp({
          inflate: true,
        });
      });
      it("should accept content-encoding", async (t) => {
        const test = request(await createListeningServer(t, __testApp)).post("/");
        test.set("Content-Encoding", "gzip");
        test.set("Content-Type", "application/octet-stream");
        test.write(
          Buffer.from(
            "1f8b080000000000000bcb4bcc4db57db16e170099a4bad608000000",
            "hex",
          ),
        );
        await test.expect(200, {
          buf: "6e616d653de8aeba",
        });
      });
    });
  });
  describe("with type option", () => {
    describe('when "application/vnd+octets"', () => {
      before(() => {
        __testApp = createApp({
          type: "application/vnd+octets",
        });
      });
      it("should parse for custom type", async (t) => {
        const test = request(await createListeningServer(t, __testApp)).post("/");
        test.set("Content-Type", "application/vnd+octets");
        test.write(Buffer.from("000102", "hex"));
        await test.expect(200, {
          buf: "000102",
        });
      });
      it("should ignore standard type", async (t) => {
        const test = request(await createListeningServer(t, __testApp)).post("/");
        test.set("Content-Type", "application/octet-stream");
        test.write(Buffer.from("000102", "hex"));
        await test.expect(200, "");
      });
    });
    describe('when ["application/octet-stream", "application/vnd+octets"]', () => {
      before(() => {
        __testApp = createApp({
          type: ["application/octet-stream", "application/vnd+octets"],
        });
      });
      it('should parse "application/octet-stream"', async (t) => {
        const test = request(await createListeningServer(t, __testApp)).post("/");
        test.set("Content-Type", "application/octet-stream");
        test.write(Buffer.from("000102", "hex"));
        await test.expect(200, {
          buf: "000102",
        });
      });
      it('should parse "application/vnd+octets"', async (t) => {
        const test = request(await createListeningServer(t, __testApp)).post("/");
        test.set("Content-Type", "application/vnd+octets");
        test.write(Buffer.from("000102", "hex"));
        await test.expect(200, {
          buf: "000102",
        });
      });
      it('should ignore "application/x-foo"', async (t) => {
        const test = request(await createListeningServer(t, __testApp)).post("/");
        test.set("Content-Type", "application/x-foo");
        test.write(Buffer.from("000102", "hex"));
        await test.expect(200, "");
      });
    });
    describe("when a function", () => {
      it("should parse when truthy value returned", async (t) => {
        const app = createApp({
          type: accept,
        });
        function accept(req) {
          return req.headers["content-type"] === "application/vnd.octet";
        }
        const test = request(await createListeningServer(t, app)).post("/");
        test.set("Content-Type", "application/vnd.octet");
        test.write(Buffer.from("000102", "hex"));
        await test.expect(200, {
          buf: "000102",
        });
      });
      it("should work without content-type", async (t) => {
        const app = createApp({
          type: accept,
        });
        function accept(req) {
          return true;
        }
        const test = request(await createListeningServer(t, app)).post("/");
        test.write(Buffer.from("000102", "hex"));
        await test.expect(200, {
          buf: "000102",
        });
      });
      it("should not invoke without a body", async () => {
        const app = createApp({
          type: accept,
        });
        function accept(req) {
          throw new Error("oops!");
        }
        await request(app).get("/").expect(404);
      });
    });
  });
  describe("with verify option", () => {
    it("should assert value is function", () => {
      assert.throws(
        createApp.bind(null, {
          verify: "lol",
        }),
        /TypeError: option verify must be function/,
      );
    });
    it("should error from verify", async (t) => {
      const app = createApp({
        verify: (req, res, buf) => {
          if (buf[0] === 0x00) throw new Error("no leading null");
        },
      });
      const test = request(await createListeningServer(t, app)).post("/");
      test.set("Content-Type", "application/octet-stream");
      test.write(Buffer.from("000102", "hex"));
      await test.expect(403, "[entity.verify.failed] no leading null");
    });
    it("should allow custom codes", async (t) => {
      const app = createApp({
        verify: (req, res, buf) => {
          if (buf[0] !== 0x00) return;
          const err = new Error("no leading null");
          err.status = 400;
          throw err;
        },
      });
      const test = request(await createListeningServer(t, app)).post("/");
      test.set("Content-Type", "application/octet-stream");
      test.write(Buffer.from("000102", "hex"));
      await test.expect(400, "[entity.verify.failed] no leading null");
    });
    it("should allow pass-through", async (t) => {
      const app = createApp({
        verify: (req, res, buf) => {
          if (buf[0] === 0x00) throw new Error("no leading null");
        },
      });
      const test = request(await createListeningServer(t, app)).post("/");
      test.set("Content-Type", "application/octet-stream");
      test.write(Buffer.from("0102", "hex"));
      await test.expect(200, {
        buf: "0102",
      });
    });
  });
  describe("async local storage", () => {
    before(() => {
      const app = express();
      const store = {
        foo: "bar",
      };
      app.use((req, res, next) => {
        req.asyncLocalStorage = new AsyncLocalStorage();
        req.asyncLocalStorage.run(store, next);
      });
      app.use(express.raw());
      app.use((req, res, next) => {
        const local = req.asyncLocalStorage.getStore();
        if (local) {
          res.setHeader("x-store-foo", String(local.foo));
        }
        next();
      });
      app.use((err, req, res, next) => {
        const local = req.asyncLocalStorage.getStore();
        if (local) {
          res.setHeader("x-store-foo", String(local.foo));
        }
        res.status(err.status || 500);
        res.send("[" + err.type + "] " + err.message);
      });
      app.post("/", (req, res) => {
        if (Buffer.isBuffer(req.body)) {
          res.json({
            buf: req.body.toString("hex"),
          });
        } else {
          res.json(req.body);
        }
      });
      __testApp = app;
    });
    it("should persist store", async () => {
      await request(__testApp)
        .post("/")
        .set("Content-Type", "application/octet-stream")
        .send("the user is tobi")
        .expect(200)
        .expect("x-store-foo", "bar")
        .expect({
          buf: "746865207573657220697320746f6269",
        });
    });
    it("should persist store when unmatched content-type", async () => {
      await request(__testApp)
        .post("/")
        .set("Content-Type", "application/fizzbuzz")
        .send("buzz")
        .expect(200)
        .expect("x-store-foo", "bar");
    });
    it("should persist store when inflated", async (t) => {
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Encoding", "gzip");
      test.set("Content-Type", "application/octet-stream");
      test.write(
        Buffer.from(
          "1f8b080000000000000bcb4bcc4db57db16e170099a4bad608000000",
          "hex",
        ),
      );
      test.expect(200);
      test.expect("x-store-foo", "bar");
      await test.expect({
        buf: "6e616d653de8aeba",
      });
      await test;
    });
    it("should persist store when inflate error", async (t) => {
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Encoding", "gzip");
      test.set("Content-Type", "application/octet-stream");
      test.write(
        Buffer.from(
          "1f8b080000000000000bcb4bcc4db57db16e170099a4bad6080000",
          "hex",
        ),
      );
      test.expect(400);
      await test.expect("x-store-foo", "bar");
      await test;
    });
    it("should persist store when limit exceeded", async () => {
      await request(__testApp)
        .post("/")
        .set("Content-Type", "application/octet-stream")
        .send("the user is " + Buffer.alloc(1024 * 100, ".").toString())
        .expect(413)
        .expect("x-store-foo", "bar");
    });
  });
  describe("charset", () => {
    before(() => {
      __testApp = createApp();
    });
    it("should ignore charset", async (t) => {
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Type", "application/octet-stream; charset=utf-8");
      test.write(Buffer.from("6e616d6520697320e8aeba", "hex"));
      await test.expect(200, {
        buf: "6e616d6520697320e8aeba",
      });
    });
  });
  describe("encoding", () => {
    before(() => {
      __testApp = createApp({
        limit: "10kb",
      });
    });
    it("should parse without encoding", async (t) => {
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Type", "application/octet-stream");
      test.write(Buffer.from("6e616d653de8aeba", "hex"));
      await test.expect(200, {
        buf: "6e616d653de8aeba",
      });
    });
    it("should support identity encoding", async (t) => {
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Encoding", "identity");
      test.set("Content-Type", "application/octet-stream");
      test.write(Buffer.from("6e616d653de8aeba", "hex"));
      await test.expect(200, {
        buf: "6e616d653de8aeba",
      });
    });
    it("should support gzip encoding", async (t) => {
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Encoding", "gzip");
      test.set("Content-Type", "application/octet-stream");
      test.write(
        Buffer.from(
          "1f8b080000000000000bcb4bcc4db57db16e170099a4bad608000000",
          "hex",
        ),
      );
      await test.expect(200, {
        buf: "6e616d653de8aeba",
      });
    });
    it("should support deflate encoding", async (t) => {
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Encoding", "deflate");
      test.set("Content-Type", "application/octet-stream");
      test.write(Buffer.from("789ccb4bcc4db57db16e17001068042f", "hex"));
      await test.expect(200, {
        buf: "6e616d653de8aeba",
      });
    });
    it("should support brotli encoding", async (t) => {
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Encoding", "br");
      test.set("Content-Type", "application/octet-stream");
      test.write(Buffer.from("8b06806e616d653d25453825414525424103", "hex"));
      await test.expect(200, {
        buf: "6e616d653d254538254145254241",
      });
    });
    it("should be case-insensitive", async (t) => {
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Encoding", "GZIP");
      test.set("Content-Type", "application/octet-stream");
      test.write(
        Buffer.from(
          "1f8b080000000000000bcb4bcc4db57db16e170099a4bad608000000",
          "hex",
        ),
      );
      await test.expect(200, {
        buf: "6e616d653de8aeba",
      });
    });
    it("should 415 on unknown encoding", async (t) => {
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Encoding", "nulls");
      test.set("Content-Type", "application/octet-stream");
      test.write(Buffer.from("000000000000", "hex"));
      await test.expect(
        415,
        '[encoding.unsupported] unsupported content encoding "nulls"',
      );
    });
  });
});
function createApp(options) {
  const app = express();
  app.use(express.raw(options));
  app.use((err, req, res, next) => {
    res.status(err.status || 500);
    res.send(
      String(
        req.headers["x-error-property"]
          ? err[req.headers["x-error-property"]]
          : "[" + err.type + "] " + err.message,
      ),
    );
  });
  app.post("/", (req, res) => {
    if (Buffer.isBuffer(req.body)) {
      res.json({
        buf: req.body.toString("hex"),
      });
    } else {
      res.json(req.body);
    }
  });
  return app;
}

async function assertAbortedRequest(headers, body) {
  let routed = false;
  const app = express();

  const abort = new Promise((resolve, reject) => {
    app.use(express.raw());
    app.use((err, req, res, next) => {
      try {
        assert.strictEqual(err.status, 400);
        assert.strictEqual(err.type, "request.aborted");
        assert.strictEqual(err.code, "ECONNABORTED");
        assert.strictEqual(routed, false);
        resolve();
      } catch (error) {
        reject(error);
      } finally {
        res.destroy();
      }
    });
    app.post("/", (req, res) => {
      routed = true;
      res.end("ok");
    });
  });

  const server = await listen(app);

  try {
    await sendPartialRequest(server, headers, body);
    await abort;
  } finally {
    await close(server);
  }
}

function listen(app) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", () => {
      resolve(server);
    });

    server.once("error", reject);
  });
}

function sendPartialRequest(server, headers, body) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(server.address().port, "127.0.0.1", () => {
      const payload = Buffer.isBuffer(body) ? body : Buffer.from(body);
      let header = [
        "POST / HTTP/1.1",
        "Host: 127.0.0.1",
        "Connection: close",
        `Content-Length: ${payload.length + 100}`,
      ];

      for (const [name, value] of Object.entries(headers)) {
        header.push(`${name}: ${value}`);
      }

      header = header.join("\r\n") + "\r\n\r\n";
      socket.end(Buffer.concat([Buffer.from(header), payload]));
      resolve();
    });

    socket.once("error", reject);
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close(error => {
      if (error) {
        reject(error);
        return;
      }

      resolve();
    });
  });
}

describe("body stream encoding validation", () => {
  for (const [parser, type, body] of [
    [express.raw, "application/octet-stream", Buffer.from([255, 0])],
    [express.json, "application/json", Buffer.from('{"name":"test"}')],
    [express.text, "text/plain", Buffer.from("hello")],
    [express.urlencoded, "application/x-www-form-urlencoded", Buffer.from("name=test")],
  ]) {
    it(`should reject pre-decoded ${type} streams before verification`, async (t) => {
      const app = express();
      let verified = false;
      app.use((req, res, next) => { req.setEncoding("utf8"); next(); });
      app.use(parser({ verify() { verified = true; } }));
      app.post("/", (req, res) => res.sendStatus(200));
      app.use((err, req, res, next) => res.status(err.status).send(err.type));
      const test = request(await createListeningServer(t, app)).post("/").set("Content-Type", type).set("Transfer-Encoding", "chunked");
      test.write(body);
      await test.expect(500, "stream.encoding.set");
      assert.strictEqual(verified, false);
    });
  }
});
