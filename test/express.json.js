"use strict";

import {describe, it, before} from "node:test";
let __testApp;
import assert from "node:assert";
import {AsyncLocalStorage} from "node:async_hooks";
import {Buffer} from "node:buffer";
import express from "#express";
import request from "supertest";
import {createListeningServer} from "#test/support/utils";
import { withObjectPrototypeProperties } from "#test/support/object-prototype";
describe("express.json()", () => {
  it("should parse JSON", async () => {
    await request(createApp())
      .post("/")
      .set("Content-Type", "application/json")
      .send('{"user":"tobi"}')
      .expect(200, '{"user":"tobi"}');
  });
  it("should handle Content-Length: 0", async () => {
    await request(createApp())
      .post("/")
      .set("Content-Type", "application/json")
      .set("Content-Length", "0")
      .expect(200, "{}");
  });
  it("should handle empty message-body", async () => {
    await request(createApp())
      .post("/")
      .set("Content-Type", "application/json")
      .set("Transfer-Encoding", "chunked")
      .expect(200, "{}");
  });
  it("should handle no message-body", async () => {
    await request(createApp())
      .post("/")
      .set("Content-Type", "application/json")
      .unset("Transfer-Encoding")
      .expect(200, "{}");
  });

  // The old node error message modification in body parser is catching this
  it("should 400 when only whitespace", async () => {
    await request(createApp())
      .post("/")
      .set("Content-Type", "application/json")
      .send("  \n")
      .expect(400, "[entity.parse.failed] " + parseError(" \n"));
  });
  it("should 400 when invalid content-length", async () => {
    const app = express();
    app.use((req, res, next) => {
      req.headers["content-length"] = "20"; // bad length
      next();
    });
    app.use(express.json());
    app.post("/", (req, res) => {
      res.json(req.body);
    });
    await request(app)
      .post("/")
      .set("Content-Type", "application/json")
      .send('{"str":')
      .expect(400, /content length/);
  });
  it("should handle duplicated middleware", async () => {
    const app = express();
    app.use(express.json());
    app.use(express.json());
    app.post("/", (req, res) => {
      res.json(req.body);
    });
    await request(app)
      .post("/")
      .set("Content-Type", "application/json")
      .send('{"user":"tobi"}')
      .expect(200, '{"user":"tobi"}');
  });
  it("should ignore inherited parser options", async () => {
    await withObjectPrototypeProperties({
      limit: "1b",
      strict: false,
      verify: () => {
        throw new Error("polluted verify");
      },
    }, async () => {
      await request(createApp({}))
        .post("/")
        .set("Content-Type", "application/json")
        .send('{"user":"tobi"}')
        .expect(200, '{"user":"tobi"}');
    });
  });
  it("should ignore inherited verifier error metadata", async () => {
    await withObjectPrototypeProperties({
      status: 418,
      type: "polluted",
    }, async () => {
      await request(createApp({
        verify: () => {
          throw new Error("blocked");
        },
      }))
        .post("/")
        .set("Content-Type", "application/json")
        .send('{"user":"tobi"}')
        .expect(403, "[entity.verify.failed] blocked");
    });
  });
  it("should ignore inherited content-encoding header values", async () => {
    const app = express();

    app.use((req, res, next) => {
      const descriptor = Object.getOwnPropertyDescriptor(Object.prototype, "content-encoding");
      let restored = false;

      function restore() {
        if (restored) {
          return;
        }

        restored = true;
        if (descriptor) {
          Object.defineProperty(Object.prototype, "content-encoding", descriptor);
        } else {
          delete Object.prototype["content-encoding"];
        }
      }

      Object.defineProperty(Object.prototype, "content-encoding", {
        configurable: true,
        value: "gzip",
        writable: true,
      });
      Object.setPrototypeOf(req.headers, Object.prototype);
      res.once("close", restore);
      res.once("finish", restore);
      next();
    });
    app.use(express.json());
    app.post("/", (req, res) => {
      res.json(req.body);
    });

    await request(app)
      .post("/")
      .set("Content-Type", "application/json")
      .send('{"user":"tobi"}')
      .expect(200, '{"user":"tobi"}');
  });
  it("should ignore inherited request body values when parsing is skipped", async () => {
    await withObjectPrototypeProperties({
      body: {
        polluted: true,
      },
    }, async () => {
      await request(createApp())
        .post("/")
        .set("Content-Type", "application/fizzbuzz")
        .send("buzz")
        .expect(200, "");
    });
  });
  describe("when JSON is invalid", () => {
    before(() => {
      __testApp = createApp();
    });
    it("should 400 for bad token", async () => {
      await request(__testApp)
        .post("/")
        .set("Content-Type", "application/json")
        .send("{:")
        .expect(400, "[entity.parse.failed] " + parseError("{:"));
    });
    it("should 400 for incomplete", async () => {
      await request(__testApp)
        .post("/")
        .set("Content-Type", "application/json")
        .send('{"user"')
        .expect(400, "[entity.parse.failed] " + parseError('{"user"'));
    });
    it("should include original body on error object", async () => {
      await request(__testApp)
        .post("/")
        .set("Content-Type", "application/json")
        .set("X-Error-Property", "body")
        .send(' {"user"')
        .expect(400, ' {"user"');
    });
  });
  describe("with limit option", () => {
    it("should reject invalid numeric limits", () => {
      for (const limit of [Number.NaN, Infinity, -1]) {
        assert.throws(
          createApp.bind(null, {
            limit,
          }),
          /TypeError: invalid limit value/,
        );
      }
    });

    it("should 413 when over limit with Content-Length", async () => {
      const buf = Buffer.alloc(1024, ".");
      await request(
        createApp({
          limit: "1kb",
        }),
      )
        .post("/")
        .set("Content-Type", "application/json")
        .set("Content-Length", "1034")
        .send(
          JSON.stringify({
            str: buf.toString(),
          }),
        )
        .expect(413, "[entity.too.large] request entity too large");
    });
    it("should 413 when over limit with chunked encoding", async (t) => {
      const app = createApp({
        limit: "1kb",
      });
      const buf = Buffer.alloc(1024, ".");
      const test = request(await createListeningServer(t, app)).post("/");
      test.set("Content-Type", "application/json");
      test.set("Transfer-Encoding", "chunked");
      test.write('{"str":');
      test.write('"' + buf.toString() + '"}');
      await test.expect(413);
    });
    it("should 413 when inflated body over limit", async (t) => {
      const app = createApp({
        limit: "1kb",
      });
      const test = request(await createListeningServer(t, app)).post("/");
      test.set("Content-Encoding", "gzip");
      test.set("Content-Type", "application/json");
      test.write(
        Buffer.from(
          "1f8b080000000000000aab562a2e2952b252d21b05a360148c58a0540b0066f7ce1e0a040000",
          "hex",
        ),
      );
      await test.expect(413);
    });
    it("should accept number of bytes", async () => {
      const buf = Buffer.alloc(1024, ".");
      await request(
        createApp({
          limit: 1024,
        }),
      )
        .post("/")
        .set("Content-Type", "application/json")
        .send(
          JSON.stringify({
            str: buf.toString(),
          }),
        )
        .expect(413);
    });
    it("should not change when options altered", async () => {
      const buf = Buffer.alloc(1024, ".");
      const options = {
        limit: "1kb",
      };
      const app = createApp(options);
      options.limit = "100kb";
      await request(app)
        .post("/")
        .set("Content-Type", "application/json")
        .send(
          JSON.stringify({
            str: buf.toString(),
          }),
        )
        .expect(413);
    });
    it("should not hang response", async (t) => {
      const buf = Buffer.alloc(10240, ".");
      const app = createApp({
        limit: "8kb",
      });
      const test = request(await createListeningServer(t, app)).post("/");
      test.set("Content-Type", "application/json");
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
      test.set("Content-Type", "application/json");
      test.write(
        Buffer.from(
          "1f8b080000000000000aab562a2e2952b252d21b05a360148c58a0540b0066f7ce1e0a0400",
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
        test.set("Content-Type", "application/json");
        test.write(
          Buffer.from(
            "1f8b080000000000000bab56ca4bcc4d55b2527ab16e97522d00515be1cc0e000000",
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
        test.set("Content-Type", "application/json");
        test.write(
          Buffer.from(
            "1f8b080000000000000bab56ca4bcc4d55b2527ab16e97522d00515be1cc0e000000",
            "hex",
          ),
        );
        await test.expect(200, '{"name":"论"}');
      });
    });
  });
  describe("with strict option", () => {
    describe("when undefined", () => {
      before(() => {
        __testApp = createApp();
      });
      it("should 400 on primitives", async () => {
        await request(__testApp)
          .post("/")
          .set("Content-Type", "application/json")
          .send("true")
          .expect(
            400,
            "[entity.parse.failed] " + parseError("#rue").replace(/#/g, "t"),
          );
      });
    });
    describe("when false", () => {
      before(() => {
        __testApp = createApp({
          strict: false,
        });
      });
      it("should parse primitives", async () => {
        await request(__testApp)
          .post("/")
          .set("Content-Type", "application/json")
          .send("true")
          .expect(200, "true");
      });
    });
    describe("when true", () => {
      before(() => {
        __testApp = createApp({
          strict: true,
        });
      });
      it("should not parse primitives", async () => {
        await request(__testApp)
          .post("/")
          .set("Content-Type", "application/json")
          .send("true")
          .expect(
            400,
            "[entity.parse.failed] " + parseError("#rue").replace(/#/g, "t"),
          );
      });
      it("should not parse primitives with leading whitespaces", async () => {
        await request(__testApp)
          .post("/")
          .set("Content-Type", "application/json")
          .send("    true")
          .expect(
            400,
            "[entity.parse.failed] " +
              parseError("    #rue").replace(/#/g, "t"),
          );
      });
      it("should allow leading whitespaces in JSON", async () => {
        await request(__testApp)
          .post("/")
          .set("Content-Type", "application/json")
          .send('   { "user": "tobi" }')
          .expect(200, '{"user":"tobi"}');
      });
      it("should include correct message in stack trace", async () => {
        await request(__testApp)
          .post("/")
          .set("Content-Type", "application/json")
          .set("X-Error-Property", "stack")
          .send("true")
          .expect(400)
          .expect(shouldContainInBody(parseError("#rue").replace(/#/g, "t")));
      });
    });
  });
  describe("with type option", () => {
    describe('when "application/vnd.api+json"', () => {
      before(() => {
        __testApp = createApp({
          type: "application/vnd.api+json",
        });
      });
      it("should parse JSON for custom type", async () => {
        await request(__testApp)
          .post("/")
          .set("Content-Type", "application/vnd.api+json")
          .send('{"user":"tobi"}')
          .expect(200, '{"user":"tobi"}');
      });
      it("should ignore standard type", async () => {
        await request(__testApp)
          .post("/")
          .set("Content-Type", "application/json")
          .send('{"user":"tobi"}')
          .expect(200, "");
      });
    });
    describe('when ["application/json", "application/vnd.api+json"]', () => {
      before(() => {
        __testApp = createApp({
          type: ["application/json", "application/vnd.api+json"],
        });
      });
      it('should parse JSON for "application/json"', async () => {
        await request(__testApp)
          .post("/")
          .set("Content-Type", "application/json")
          .send('{"user":"tobi"}')
          .expect(200, '{"user":"tobi"}');
      });
      it('should parse JSON for "application/vnd.api+json"', async () => {
        await request(__testApp)
          .post("/")
          .set("Content-Type", "application/vnd.api+json")
          .send('{"user":"tobi"}')
          .expect(200, '{"user":"tobi"}');
      });
      it('should ignore "application/x-json"', async () => {
        await request(__testApp)
          .post("/")
          .set("Content-Type", "application/x-json")
          .send('{"user":"tobi"}')
          .expect(200, "");
      });
    });
    describe("when a function", () => {
      it("should parse when truthy value returned", async () => {
        const app = createApp({
          type: accept,
        });
        function accept(req) {
          return req.headers["content-type"] === "application/vnd.api+json";
        }
        await request(app)
          .post("/")
          .set("Content-Type", "application/vnd.api+json")
          .send('{"user":"tobi"}')
          .expect(200, '{"user":"tobi"}');
      });
      it("should work without content-type", async (t) => {
        const app = createApp({
          type: accept,
        });
        function accept(req) {
          return true;
        }
        const test = request(await createListeningServer(t, app)).post("/");
        test.write('{"user":"tobi"}');
        await test.expect(200, '{"user":"tobi"}');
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
    it("should assert value if function", () => {
      assert.throws(
        createApp.bind(null, {
          verify: "lol",
        }),
        /TypeError: option verify must be function/,
      );
    });
    it("should error from verify", async () => {
      const app = createApp({
        verify: (req, res, buf) => {
          if (buf[0] === 0x5b) throw new Error("no arrays");
        },
      });
      await request(app)
        .post("/")
        .set("Content-Type", "application/json")
        .send('["tobi"]')
        .expect(403, "[entity.verify.failed] no arrays");
    });
    it("should allow custom codes", async () => {
      const app = createApp({
        verify: (req, res, buf) => {
          if (buf[0] !== 0x5b) return;
          const err = new Error("no arrays");
          err.status = 400;
          throw err;
        },
      });
      await request(app)
        .post("/")
        .set("Content-Type", "application/json")
        .send('["tobi"]')
        .expect(400, "[entity.verify.failed] no arrays");
    });
    it("should allow custom type", async () => {
      const app = createApp({
        verify: (req, res, buf) => {
          if (buf[0] !== 0x5b) return;
          const err = new Error("no arrays");
          err.type = "foo.bar";
          throw err;
        },
      });
      await request(app)
        .post("/")
        .set("Content-Type", "application/json")
        .send('["tobi"]')
        .expect(403, "[foo.bar] no arrays");
    });
    it("should include original body on error object", async () => {
      const app = createApp({
        verify: (req, res, buf) => {
          if (buf[0] === 0x5b) throw new Error("no arrays");
        },
      });
      await request(app)
        .post("/")
        .set("Content-Type", "application/json")
        .set("X-Error-Property", "body")
        .send('["tobi"]')
        .expect(403, '["tobi"]');
    });
    it("should allow pass-through", async () => {
      const app = createApp({
        verify: (req, res, buf) => {
          if (buf[0] === 0x5b) throw new Error("no arrays");
        },
      });
      await request(app)
        .post("/")
        .set("Content-Type", "application/json")
        .send('{"user":"tobi"}')
        .expect(200, '{"user":"tobi"}');
    });
    it("should work with different charsets", async (t) => {
      const app = createApp({
        verify: (req, res, buf) => {
          if (buf[0] === 0x5b) throw new Error("no arrays");
        },
      });
      const test = request(await createListeningServer(t, app)).post("/");
      test.set("Content-Type", "application/json; charset=utf-16");
      test.write(
        Buffer.from(
          "feff007b0022006e0061006d00650022003a00228bba0022007d",
          "hex",
        ),
      );
      await test.expect(200, '{"name":"论"}');
    });
    it("should 415 on unknown charset prior to verify", async (t) => {
      const app = createApp({
        verify: (req, res, buf) => {
          throw new Error("unexpected verify call");
        },
      });
      const test = request(await createListeningServer(t, app)).post("/");
      test.set("Content-Type", "application/json; charset=x-bogus");
      test.write(Buffer.from("00000000", "hex"));
      await test.expect(
        415,
        '[charset.unsupported] unsupported charset "X-BOGUS"',
      );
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
      app.use(express.json());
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
        res.json(req.body);
      });
      __testApp = app;
    });
    it("should persist store", async () => {
      await request(__testApp)
        .post("/")
        .set("Content-Type", "application/json")
        .send('{"user":"tobi"}')
        .expect(200)
        .expect("x-store-foo", "bar")
        .expect('{"user":"tobi"}');
    });
    it("should persist store when unmatched content-type", async () => {
      await request(__testApp)
        .post("/")
        .set("Content-Type", "application/fizzbuzz")
        .send("buzz")
        .expect(200)
        .expect("x-store-foo", "bar")
        .expect("");
    });
    it("should persist store when inflated", async (t) => {
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Encoding", "gzip");
      test.set("Content-Type", "application/json");
      test.write(
        Buffer.from(
          "1f8b080000000000000bab56ca4bcc4d55b2527ab16e97522d00515be1cc0e000000",
          "hex",
        ),
      );
      test.expect(200);
      test.expect("x-store-foo", "bar");
      await test.expect('{"name":"论"}');
      await test;
    });
    it("should persist store when inflate error", async (t) => {
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Encoding", "gzip");
      test.set("Content-Type", "application/json");
      test.write(
        Buffer.from(
          "1f8b080000000000000bab56cc4d55b2527ab16e97522d00515be1cc0e000000",
          "hex",
        ),
      );
      test.expect(400);
      await test.expect("x-store-foo", "bar");
      await test;
    });
    it("should persist store when parse error", async () => {
      await request(__testApp)
        .post("/")
        .set("Content-Type", "application/json")
        .send('{"user":')
        .expect(400)
        .expect("x-store-foo", "bar");
    });
    it("should persist store when limit exceeded", async () => {
      await request(__testApp)
        .post("/")
        .set("Content-Type", "application/json")
        .send('{"user":"' + Buffer.alloc(1024 * 100, ".").toString() + '"}')
        .expect(413)
        .expect("x-store-foo", "bar");
    });
  });
  describe("charset", () => {
    before(() => {
      __testApp = createApp();
    });
    it("should parse utf-8", async (t) => {
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Type", "application/json; charset=utf-8");
      test.write(Buffer.from("7b226e616d65223a22e8aeba227d", "hex"));
      await test.expect(200, '{"name":"论"}');
    });
    it("should parse utf-16", async (t) => {
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Type", "application/json; charset=utf-16");
      test.write(
        Buffer.from(
          "feff007b0022006e0061006d00650022003a00228bba0022007d",
          "hex",
        ),
      );
      await test.expect(200, '{"name":"论"}');
    });
    it("should parse when content-length != char length", async (t) => {
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Type", "application/json; charset=utf-8");
      test.set("Content-Length", "13");
      test.write(Buffer.from("7b2274657374223a22c3a5227d", "hex"));
      await test.expect(200, '{"test":"å"}');
    });
    it("should default to utf-8", async (t) => {
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Type", "application/json");
      test.write(Buffer.from("7b226e616d65223a22e8aeba227d", "hex"));
      await test.expect(200, '{"name":"论"}');
    });
    it("should fail on unknown charset", async (t) => {
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Type", "application/json; charset=koi8-r");
      test.write(Buffer.from("7b226e616d65223a22cec5d4227d", "hex"));
      await test.expect(
        415,
        '[charset.unsupported] unsupported charset "KOI8-R"',
      );
    });
  });
  describe("encoding", () => {
    before(() => {
      __testApp = createApp({
        limit: "1kb",
      });
    });
    it("should parse without encoding", async (t) => {
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Type", "application/json");
      test.write(Buffer.from("7b226e616d65223a22e8aeba227d", "hex"));
      await test.expect(200, '{"name":"论"}');
    });
    it("should support identity encoding", async (t) => {
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Encoding", "identity");
      test.set("Content-Type", "application/json");
      test.write(Buffer.from("7b226e616d65223a22e8aeba227d", "hex"));
      await test.expect(200, '{"name":"论"}');
    });
    it("should support gzip encoding", async (t) => {
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Encoding", "gzip");
      test.set("Content-Type", "application/json");
      test.write(
        Buffer.from(
          "1f8b080000000000000bab56ca4bcc4d55b2527ab16e97522d00515be1cc0e000000",
          "hex",
        ),
      );
      await test.expect(200, '{"name":"论"}');
    });
    it("should support deflate encoding", async (t) => {
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Encoding", "deflate");
      test.set("Content-Type", "application/json");
      test.write(
        Buffer.from("789cab56ca4bcc4d55b2527ab16e97522d00274505ac", "hex"),
      );
      await test.expect(200, '{"name":"论"}');
    });
    it("should be case-insensitive", async (t) => {
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Encoding", "GZIP");
      test.set("Content-Type", "application/json");
      test.write(
        Buffer.from(
          "1f8b080000000000000bab56ca4bcc4d55b2527ab16e97522d00515be1cc0e000000",
          "hex",
        ),
      );
      await test.expect(200, '{"name":"论"}');
    });
    it("should 415 on unknown encoding", async (t) => {
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Encoding", "nulls");
      test.set("Content-Type", "application/json");
      test.write(Buffer.from("000000000000", "hex"));
      await test.expect(
        415,
        '[encoding.unsupported] unsupported content encoding "nulls"',
      );
    });
    it("should 400 on malformed encoding", async (t) => {
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Encoding", "gzip");
      test.set("Content-Type", "application/json");
      test.write(
        Buffer.from(
          "1f8b080000000000000bab56cc4d55b2527ab16e97522d00515be1cc0e000000",
          "hex",
        ),
      );
      await test.expect(400);
    });
    it("should 413 when inflated value exceeds limit", async (t) => {
      // gzip'd data exceeds 1kb, but deflated below 1kb
      const test = request(await createListeningServer(t, __testApp)).post("/");
      test.set("Content-Encoding", "gzip");
      test.set("Content-Type", "application/json");
      test.write(
        Buffer.from(
          "1f8b080000000000000bedc1010d000000c2a0f74f6d0f071400000000000000",
          "hex",
        ),
      );
      test.write(
        Buffer.from(
          "0000000000000000000000000000000000000000000000000000000000000000",
          "hex",
        ),
      );
      test.write(
        Buffer.from("0000000000000000004f0625b3b71650c30000", "hex"),
      );
      await test.expect(413);
    });
  });
});
function createApp(options) {
  const app = express();
  app.use(express.json(options));
  app.use((err, req, res, next) => {
    // console.log(err)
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
    res.json(req.body);
  });
  return app;
}
function parseError(str) {
  try {
    JSON.parse(str);
    throw new SyntaxError("strict violation");
  } catch (e) {
    return e.message;
  }
}
function shouldContainInBody(str) {
  return res => {
    assert.ok(
      res.text.indexOf(str) !== -1,
      "expected '" + res.text + "' to contain '" + str + "'",
    );
  };
}

describe("JSON parsing error identity", () => {
  it("should preserve literal dollar signs in strict JSON error stacks", async () => {
    const app = express();
    app.use(express.json());
    app.use((err, req, res, next) => res.status(err.status).json({ message: err.message, stack: err.stack }));
    const { body } = await request(app).post("/").type("json").send('"$&"').expect(400);
    assert.ok(body.stack.startsWith(`SyntaxError: ${body.message}\n`));
  });

  it("should preserve validation metadata from a custom reviver", async () => {
    const app = createApp({
      reviver(key, value) {
        if (key === "quantity") {
          throw Object.assign(new Error("invalid quantity"), { status: 422, type: "quantity.invalid" });
        }
        return value;
      },
    });
    await request(app).post("/").send({ quantity: -1 })
      .expect(422, "[quantity.invalid] invalid quantity");
  });

  it("should report a frozen reviver error without replacing its message", async () => {
    const app = createApp({
      reviver() { throw Object.freeze(new Error("invalid value")); },
    });
    await request(app).post("/").send({ quantity: -1 })
      .expect(400, "[entity.parse.failed] invalid value");
  });

  for (const body of ["{", "true"]) {
    it(`should preserve SyntaxError for ${body}`, async () => {
      const app = express();
      app.use(express.json());
      app.use((err, req, res, next) => {
        assert.ok(err instanceof SyntaxError);
        res.status(err.status).json({ name: err.name, type: err.type });
      });
      await request(app).post("/").type("json").send(body)
        .expect(400, { name: "SyntaxError", type: "entity.parse.failed" });
    });
  }
});


describe("UTF-16 byte order", () => {
  it("accepts an uppercase JSON default charset", async (t) => {
    const test = request(await createListeningServer(t, createApp({ defaultCharset: "UTF-16" }))).post("/");
    test.set("Content-Type", "application/json");
    test.write(Buffer.from("feff007b002200610022003a0031007d", "hex"));
    await test.expect(200, '{"a":1}');
  });

  for (const [charset, hex] of [
    ["utf-16", "feff007b002200610022003a0031007d"],
    ["utf-16", "fffe7b002200610022003a0031007d00"],
    ["utf-16", "7b002200610022003a0031007d00"],
    ["utf-16be", "007b002200610022003a0031007d"],
    ["utf-16le", "7b002200610022003a0031007d00"],
  ]) {
    it(`should decode ${charset} bytes ${hex}`, async () => {
      const app = express();
      const bytes = Buffer.from(hex, "hex");
      let verified = false;
      app.use(express.json({ verify(req, res, body, encoding) {
        assert.deepStrictEqual(body, bytes);
        assert.strictEqual(encoding, charset);
        verified = true;
      } }));
      app.use((req, res) => res.json(req.body));
      await request(app).post("/")
        .set("Content-Type", `application/json; charset=${charset}`)
        .serialize(body => body).send(bytes)
        .expect(200, { a: 1 });
      assert.strictEqual(verified, true);
    });
  }

  it("should decode verification error bodies using the BOM", async () => {
    const app = express();
    app.use(express.json({ verify() { throw new Error("invalid signature"); } }));
    app.use((err, req, res, next) => res.status(err.status).json({ body: err.body, type: err.type }));
    await request(app).post("/")
      .set("Content-Type", "application/json; charset=utf-16")
      .serialize(body => body).send(Buffer.from("feff007b007d", "hex"))
      .expect(403, { body: "{}", type: "entity.verify.failed" });
  });
});
