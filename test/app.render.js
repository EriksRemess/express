"use strict";
import {describe, it} from "node:test";
import assert from "node:assert";
import express from "#express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import tmpl from "#test/support/tmpl";
import { withObjectPrototypeProperties } from "#test/support/object-prototype";


describe("app", () => {
  describe(".render(name, fn)", () => {
    it("should resolve cached views again after changing the views directory", async () => {
      const app = express();
      const render = promisify(app.render.bind(app));
      app.enable("view cache");
      app.engine("tmpl", (file, options, callback) => callback(null, path.basename(path.dirname(file))));
      app.set("views", path.join(import.meta.dirname, "fixtures", "default_layout"));
      assert.strictEqual(await render("user.tmpl"), "default_layout");

      app.set("views", path.join(import.meta.dirname, "fixtures", "local_layout"));
      assert.strictEqual(await render("user.tmpl"), "local_layout");
    });

    it("should respect changes in the search order of cached view directories", async () => {
      const app = express();
      const render = promisify(app.render.bind(app));
      const roots = ["default_layout", "local_layout"].map(dir => path.join(import.meta.dirname, "fixtures", dir));
      app.enable("view cache");
      app.engine("tmpl", (file, options, callback) => callback(null, path.dirname(file)));
      app.set("views", roots);
      assert.strictEqual(await render("user.tmpl"), roots[0]);

      app.get("views").reverse();
      assert.strictEqual(await render("user.tmpl"), roots[0]);
    });

    it("should use a replacement engine for cached views in a mounted app", async () => {
      const parent = express();
      const app = express();
      parent.use(app);
      const render = promisify(app.render.bind(app));
      app.enable("view cache");
      app.set("views", path.join(import.meta.dirname, "fixtures"));
      parent.engine("tmpl", (file, options, callback) => callback(null, "first"));
      assert.strictEqual(await render("name.tmpl"), "first");

      parent.engine(".tmpl", (file, options, callback) => callback(null, "second"));
      assert.strictEqual(await render("name.tmpl"), "second");
    });

    it("should use a new default engine for a cached extensionless view", async () => {
      const app = express();
      const render = promisify(app.render.bind(app));
      app.enable("view cache");
      app.set("views", path.join(import.meta.dirname, "fixtures"));
      app.engine("tmpl", (file, options, callback) => callback(null, "tmpl"));
      app.engine("html", (file, options, callback) => callback(null, "html"));
      app.set("view engine", "tmpl");
      assert.strictEqual(await render("user"), "tmpl");

      app.set("view engine", "html");
      assert.strictEqual(await render("user"), "html");
    });

    it("should defer synchronous engines on the microtask queue and preserve the callback receiver", async () => {
      const app = createApp();
      const receiver = {};
      const calls = [];
      app.set("views", path.join(import.meta.dirname, "fixtures"));
      app.engine(".tmpl", (file, options, callback) => callback.call(receiver, null, "rendered"));

      app.render("name.tmpl", function (err, value) {
        assert.ifError(err);
        assert.strictEqual(this, receiver);
        calls.push(value);
      });
      calls.push("returned");
      await Promise.resolve();
      assert.deepStrictEqual(calls, ["returned", "rendered"]);
    });

    it("should support absolute paths within the configured views root", async () => {
      await new Promise((resolve, reject) => {
        const app = createApp();
        const views = path.join(import.meta.dirname, "fixtures");

        app.set("views", views);
        app.locals.user = { name: "tobi" };

        app.render(
          path.join(views, "user.tmpl"),
          (err, str) => {
            if (err) return reject(err);
            assert.strictEqual(str, "<p>tobi</p>");
            resolve();
          },
        );
      });
    });

    it('should support absolute paths within the configured views root with "view engine"', async () => {
      await new Promise((resolve, reject) => {
        const app = createApp();
        const views = path.join(import.meta.dirname, "fixtures");

        app.set("view engine", "tmpl");
        app.set("views", views);
        app.locals.user = { name: "tobi" };

        app.render(
          path.join(views, "user"),
          (err, str) => {
            if (err) return reject(err);
            assert.strictEqual(str, "<p>tobi</p>");
            resolve();
          },
        );
      });
    });

    it("should reject absolute paths outside the configured views root", async () => {
      await new Promise((resolve) => {
        const app = createApp();

        app.set("views", path.join(import.meta.dirname, "fixtures", "default_layout"));

        app.render(
          path.join(import.meta.dirname, "fixtures", "user.tmpl"),
          (err) => {
            assert.ok(err);
            assert.equal(err.view.path, undefined);
            resolve();
          },
        );
      });
    });

    it("should expose app.locals", async () => {
      await new Promise((resolve, reject) => {
        const app = createApp();

        app.set("views", path.join(import.meta.dirname, "fixtures"));
        app.locals.user = { name: "tobi" };

        app.render("user.tmpl", (err, str) => {
          if (err) return reject(err);
          assert.strictEqual(str, "<p>tobi</p>");
          resolve();
        });
      });
    });

    it("should support index.<engine>", async () => {
      await new Promise((resolve, reject) => {
        const app = createApp();

        app.set("views", path.join(import.meta.dirname, "fixtures"));
        app.set("view engine", "tmpl");

        app.render("blog/post", (err, str) => {
          if (err) return reject(err);
          assert.strictEqual(str, "<h1>blog post</h1>");
          resolve();
        });
      });
    });

    it("should handle render error throws", async () => {
      await new Promise((resolve, reject) => {
        const app = express();

        function View(name, options) {
          this.name = name;
          this.path = "fale";
        }

        View.prototype.render = (options, fn) => {
          throw new Error("err!");
        };

        app.set("view", View);

        app.render("something", (err, str) => {
          assert.ok(err);
          assert.strictEqual(err.message, "err!");
          resolve();
        });
      });
    });

    describe("when the file does not exist", () => {
      it("should provide a helpful error", async () => {
        await new Promise((resolve, reject) => {
          const app = createApp();

          app.set("views", path.join(import.meta.dirname, "fixtures"));
          app.render("rawr.tmpl", err => {
            assert.ok(err);
            assert.equal(
              err.message,
              'Failed to lookup view "rawr.tmpl" in views directory "' +
                path.join(import.meta.dirname, "fixtures") +
                '"',
            );
            resolve();
          });
        });
      });
    });

    describe("when an error occurs", () => {
      it("should invoke the callback", async () => {
        await new Promise((resolve, reject) => {
          const app = createApp();

          app.set("views", path.join(import.meta.dirname, "fixtures"));

          app.render("user.tmpl", err => {
            assert.ok(err);
            assert.equal(err.name, "RenderError");
            resolve();
          });
        });
      });
    });

    describe("when an extension is given", () => {
      it("should render the template", async () => {
        await new Promise((resolve, reject) => {
          const app = createApp();

          app.set("views", path.join(import.meta.dirname, "fixtures"));

          app.render("email.tmpl", (err, str) => {
            if (err) return reject(err);
            assert.strictEqual(str, "<p>This is an email</p>");
            resolve();
          });
        });
      });
    });

    describe('when "view engine" is given', () => {
      it("should render the template", async () => {
        await new Promise((resolve, reject) => {
          const app = createApp();

          app.set("view engine", "tmpl");
          app.set("views", path.join(import.meta.dirname, "fixtures"));

          app.render("email", (err, str) => {
            if (err) return reject(err);
            assert.strictEqual(str, "<p>This is an email</p>");
            resolve();
          });
        });
      });
    });

    describe('when "views" is given', () => {
      it("should lookup the file in the path", async () => {
        await new Promise((resolve, reject) => {
          const app = createApp();

          app.set("views", path.join(import.meta.dirname, "fixtures", "default_layout"));
          app.locals.user = { name: "tobi" };

          app.render("user.tmpl", (err, str) => {
            if (err) return reject(err);
            assert.strictEqual(str, "<p>tobi</p>");
            resolve();
          });
        });
      });

      describe("when array of paths", () => {
        it("should lookup the file in the path", async () => {
          await new Promise((resolve, reject) => {
            const app = createApp();
            const views = [
              path.join(import.meta.dirname, "fixtures", "local_layout"),
              path.join(import.meta.dirname, "fixtures", "default_layout"),
            ];

            app.set("views", views);
            app.locals.user = { name: "tobi" };

            app.render("user.tmpl", (err, str) => {
              if (err) return reject(err);
              assert.strictEqual(str, "<span>tobi</span>");
              resolve();
            });
          });
        });

        it("should lookup in later paths until found", async () => {
          await new Promise((resolve, reject) => {
            const app = createApp();
            const views = [
              path.join(import.meta.dirname, "fixtures", "local_layout"),
              path.join(import.meta.dirname, "fixtures", "default_layout"),
            ];

            app.set("views", views);
            app.locals.name = "tobi";

            app.render("name.tmpl", (err, str) => {
              if (err) return reject(err);
              assert.strictEqual(str, "<p>tobi</p>");
              resolve();
            });
          });
        });

        it("should error if file does not exist", async () => {
          await new Promise((resolve, reject) => {
            const app = createApp();
            const views = [
              path.join(import.meta.dirname, "fixtures", "local_layout"),
              path.join(import.meta.dirname, "fixtures", "default_layout"),
            ];

            app.set("views", views);
            app.locals.name = "tobi";

            app.render("pet.tmpl", (err, str) => {
              assert.ok(err);
              assert.equal(
                err.message,
                'Failed to lookup view "pet.tmpl" in views directories "' +
                  views[0] +
                  '" or "' +
                  views[1] +
                  '"',
              );
              resolve();
            });
          });
        });
      });
    });

    describe('when a "view" constructor is given', () => {
      it("should create an instance of it", async () => {
        await new Promise((resolve, reject) => {
          const app = express();

          function View(name, options) {
            this.name = name;
            this.path =
              "path is required by application.js as a signal of success even though it is not used there.";
          }

          View.prototype.render = (options, fn) => {
            fn(null, "abstract engine");
          };

          app.set("view", View);

          app.render("something", (err, str) => {
            if (err) return reject(err);
            assert.strictEqual(str, "abstract engine");
            resolve();
          });
        });
      });
    });

    describe("caching", () => {
      it("should reuse a view subclass that wraps its engine", async () => {
        const app = createApp();
        const render = promisify(app.render.bind(app));
        let lookups = 0;
        class WrappedView extends app.get("view") {
          constructor(name, options) {
            super(name, options);
            this.engine = this.engine.bind(this);
            lookups++;
          }
        }
        app.set("views", path.join(import.meta.dirname, "fixtures"));
        app.set("view", WrappedView);
        app.enable("view cache");

        await render("name.tmpl");
        await render("name.tmpl");
        assert.strictEqual(lookups, 1);
      });

      it("should refresh custom views when their inherited engine changes", async () => {
        const parent = express();
        const app = express();
        const render = promisify(app.render.bind(app));
        parent.use(app);
        app.enable("view cache");
        app.set("view", class {
          constructor(name, options) {
            this.path = name;
            this.render = options.engines[path.extname(name)].bind(null, name);
          }
        });

        parent.engine("custom", (file, options, callback) => callback(null, "first"));
        assert.strictEqual(await render("name.custom"), "first");
        parent.engine("custom", (file, options, callback) => callback(null, "second"));
        assert.strictEqual(await render("name.custom"), "second");
      });

      it("should always lookup view without cache", async () => {
        await new Promise((resolve, reject) => {
          const app = express();
          let count = 0;

          function View(name, options) {
            this.name = name;
            this.path = "fake";
            count++;
          }

          View.prototype.render = (options, fn) => {
            fn(null, "abstract engine");
          };

          app.set("view cache", false);
          app.set("view", View);

          app.render("something", (err, str) => {
            if (err) return reject(err);
            assert.strictEqual(count, 1);
            assert.strictEqual(str, "abstract engine");
            app.render("something", (err, str) => {
              if (err) return reject(err);
              assert.strictEqual(count, 2);
              assert.strictEqual(str, "abstract engine");
              resolve();
            });
          });
        });
      });

      it('should cache with "view cache" setting', async () => {
        await new Promise((resolve, reject) => {
          const app = express();
          let count = 0;

          class View {
            constructor(name, options) {
              this.name = name;
              this.path = "fake";
              count++;
            }

            render(options, fn) {
              fn(null, "abstract engine");
            }
          }

          app.set("view cache", true);
          app.set("view", View);

          app.render("something", (err, str) => {
            if (err) return reject(err);
            assert.strictEqual(count, 1);
            assert.strictEqual(str, "abstract engine");
            app.render("something", (err, str) => {
              if (err) return reject(err);
              assert.strictEqual(count, 1);
              assert.strictEqual(str, "abstract engine");
              resolve();
            });
          });
        });
      });
    });
  });

  describe(".render(name, options, fn)", () => {
    it("should render the template", async () => {
      await new Promise((resolve, reject) => {
        const app = createApp();

        app.set("views", path.join(import.meta.dirname, "fixtures"));

        const user = { name: "tobi" };

        app.render("user.tmpl", { user: user }, (err, str) => {
          if (err) return reject(err);
          assert.strictEqual(str, "<p>tobi</p>");
          resolve();
        });
      });
    });

    it("should expose app.locals", async () => {
      await new Promise((resolve, reject) => {
        const app = createApp();

        app.set("views", path.join(import.meta.dirname, "fixtures"));
        app.locals.user = { name: "tobi" };

        app.render("user.tmpl", {}, (err, str) => {
          if (err) return reject(err);
          assert.strictEqual(str, "<p>tobi</p>");
          resolve();
        });
      });
    });

    it("should give precedence to app.render() locals", async () => {
      await new Promise((resolve, reject) => {
        const app = createApp();

        app.set("views", path.join(import.meta.dirname, "fixtures"));
        app.locals.user = { name: "tobi" };
        const jane = { name: "jane" };

        app.render("user.tmpl", { user: jane }, (err, str) => {
          if (err) return reject(err);
          assert.strictEqual(str, "<p>jane</p>");
          resolve();
        });
      });
    });

    it("should accept null or undefined options", async () => {
      await new Promise((resolve, reject) => {
        const app = createApp();

        app.set("views", path.join(import.meta.dirname, "fixtures"));
        app.locals.user = { name: "tobi" };

        app.render("user.tmpl", null, (err, str) => {
          if (err) return reject(err);
          assert.strictEqual(str, "<p>tobi</p>");

          app.render("user.tmpl", undefined, (err2, str2) => {
            if (err2) return reject(err2);
            assert.strictEqual(str2, "<p>tobi</p>");
            resolve();
          });
        });
      });
    });

    it("should not resolve views outside the configured root with relative paths", async () => {
      await new Promise((resolve) => {
        const app = createApp();

        app.set("views", path.join(import.meta.dirname, "fixtures", "default_layout"));

        app.render("../name.tmpl", (err) => {
          assert.ok(err);
          assert.equal(err.view.path, undefined);
          assert.match(err.message, /Failed to lookup view "\.\.\/name\.tmpl"/);
          resolve();
        });
      });
    });

    it("should not follow symlinks outside the configured views root", async () => {
      const app = createApp();
      using temp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "express-view-"));
      const views = path.join(temp.path, "views");
      fs.mkdirSync(views);
      fs.symlinkSync(path.join(import.meta.dirname, "fixtures"), path.join(views, "escape"));
      app.set("views", views);

      const error = await new Promise(resolve => app.render("escape/name.tmpl", resolve));
      assert.ok(error);
      assert.equal(error.view.path, undefined);
    });

    it("should render the validated target when a view symlink changes before the engine reads it", async () => {
      const app = createApp();
      using temp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "express-view-"));
      const views = path.join(temp.path, "views");
      const outside = path.join(temp.path, "outside");
      let swapped = false;

      fs.mkdirSync(views);
      fs.mkdirSync(outside);
      fs.writeFileSync(path.join(views, "safe.tmpl"), "<p>SAFE</p>");
      fs.writeFileSync(path.join(outside, "evil.tmpl"), "<p>PWN!</p>");
      fs.symlinkSync(path.join(views, "safe.tmpl"), path.join(views, "swap.tmpl"));

      app.set("views", views);
      app.engine("tmpl", (fileName, options, callback) => {
        if (!swapped) {
          swapped = true;
          fs.rmSync(path.join(views, "swap.tmpl"));
          fs.symlinkSync(path.join(outside, "evil.tmpl"), path.join(views, "swap.tmpl"));
        }

        fs.readFile(fileName, "utf8", callback);
      });
      app.set("view engine", "tmpl");

      const result = await new Promise((resolve, reject) => {
        app.render("swap", (err, str) => err ? reject(err) : resolve(str));
      });
      assert.strictEqual(result, "<p>SAFE</p>");
    });

    describe("caching", () => {
      it("should cache with cache option", async () => {
        await new Promise((resolve, reject) => {
          const app = express();
          let count = 0;

          class View {
            constructor(name, options) {
              this.name = name;
              this.path = "fake";
              count++;
            }

            render(options, fn) {
              fn(null, "abstract engine");
            }
          }

          app.set("view cache", false);
          app.set("view", View);

          app.render("something", { cache: true }, (err, str) => {
            if (err) return reject(err);
            assert.strictEqual(count, 1);
            assert.strictEqual(str, "abstract engine");
            app.render("something", { cache: true }, (err, str) => {
              if (err) return reject(err);
              assert.strictEqual(count, 1);
              assert.strictEqual(str, "abstract engine");
              resolve();
            });
          });
        });
      });

      it("should ignore inherited cache option", async () => {
        await withObjectPrototypeProperties({ cache: true }, async () => {
          await new Promise((resolve, reject) => {
            const app = express();
            let count = 0;

            class View {
              constructor(name, options) {
                this.name = name;
                this.path = "fake";
                count++;
              }

              render(options, fn) {
                fn(null, String(options.cache));
              }
            }

            app.set("view cache", false);
            app.set("view", View);

            app.render("something", {}, (err, str) => {
              if (err) return reject(err);
              assert.strictEqual(count, 1);
              assert.strictEqual(str, "false");
              app.render("something", {}, (err, str) => {
                if (err) return reject(err);
                assert.strictEqual(count, 2);
                assert.strictEqual(str, "false");
                resolve();
              });
            });
          });
        });
      });
    });
  });
});

function createApp() {
  const app = express();

  app.engine(".tmpl", tmpl);

  return app;
}
