"use strict";

import { describe, it } from "node:test";
import assert from "node:assert";
import mime from "#lib/utils/mime";
import accepts from "#lib/utils/accepts";

function makeReq(headers) {
  return { headers: headers || {} };
}

describe("accepts", () => {
  it("should support alias methods", () => {
    const accept = accepts(makeReq({
      accept: "application/json",
      "accept-charset": "utf-8",
      "accept-encoding": "gzip",
      "accept-language": "en-us",
    }));

    assert.strictEqual(accept.type("json", "html"), "json");
    assert.strictEqual(accept.charset("utf-8"), "utf-8");
    assert.strictEqual(accept.encoding("gzip"), "gzip");
    assert.strictEqual(accept.lang("en-us"), "en-us");
    assert.strictEqual(accept.langs("en-us"), "en-us");
    assert.strictEqual(accept.language("en-us"), "en-us");
  });

  it("should return first type when Accept is missing", () => {
    const accept = accepts(makeReq());
    assert.strictEqual(accept.types("json", "html"), "json");
  });

  it("should respect media type quality", () => {
    const accept = accepts(makeReq({ accept: "*/html; q=.5, application/json" }));
    assert.strictEqual(
      accept.types(["text/html", "application/json"]),
      "application/json",
    );
  });

  it("should honor specific exclusions before comparing the offered types", () => {
    const accept = accepts(makeReq({ accept: "*/*;q=1, text/*;q=.5, text/html;q=0" }));
    assert.strictEqual(accept.types("html", "text", "json"), "json");
    assert.strictEqual(accept.types("html", "text"), "text");
    assert.strictEqual(accept.types("html"), false);
  });

  it("should break quality ties by specificity, header order and then offer order", () => {
    const accept = accepts(makeReq({ accept: "image/*, text/plain, application/json" }));
    assert.strictEqual(accept.types("png", "json", "text"), "text");
    assert.strictEqual(accept.types("bogus", " json ", "application/json"), " json ");
    assert.strictEqual(accept.types("png", "gif"), "png");
    assert.deepStrictEqual(accept.types(), ["image/*", "text/plain", "application/json"]);
  });

  it("should accept boundary quality values with trailing dots", () => {
    const accept = accepts(makeReq({
      accept: "text/html;q=1., application/json;q=.5",
    }));

    assert.strictEqual(
      accept.types(["text/html", "application/json"]),
      "text/html",
    );
  });

  for (const [method, header, first, second] of [
    ["types", "accept", "text/plain", "text/html"],
    ["encodings", "accept-encoding", "br", "gzip"],
    ["charsets", "accept-charset", "utf-8", "iso-8859-1"],
    ["languages", "accept-language", "lv", "en"],
  ]) {
    it(`should keep the first equally preferred occurrence in ${header}`, () => {
      const accept = accepts(makeReq({ [header]: `${first}, ${second}, ${first}` }));
      assert.strictEqual(accept[method](second, first), first);
    });

    it(`should respect quality values with surrounding whitespace in ${header}`, () => {
      const accept = accepts(makeReq({ [header]: `${first}; Q = 0, ${second}; q=0.5` }));
      assert.strictEqual(accept[method](first, second), second);
      const preferred = accepts(makeReq({ [header]: `${first}; q = 0.8, ${second}; q=0.5` }));
      assert.strictEqual(preferred[method](first, second), first);
    });
  }

  it("should ignore media ranges with malformed quality values", () => {
    const accept = accepts(makeReq({
      accept: "text/html;q=.5x, application/json;q=.4",
    }));

    assert.deepStrictEqual(accept.types(), ["application/json"]);
    assert.strictEqual(
      accept.types(["text/html", "application/json"]),
      "application/json",
    );
  });

  it("should ignore out-of-range quality values", () => {
    const accept = accepts(makeReq({
      accept: "text/html;q=2, application/json;q=.4",
      "accept-charset": "utf-8;q=2, iso-8859-1;q=.4",
      "accept-encoding": "gzip;q=.5x, br;q=.4",
      "accept-language": "en;q=1.1, es;q=.4",
    }));

    assert.strictEqual(
      accept.types(["text/html", "application/json"]),
      "application/json",
    );
    assert.strictEqual(
      accept.charsets(["utf-8", "iso-8859-1"]),
      "iso-8859-1",
    );
    assert.strictEqual(accept.encodings(["gzip", "br"]), "br");
    assert.strictEqual(accept.languages(["en", "es"]), "es");
  });

  it("should map extension names and return original input", () => {
    const accept = accepts(makeReq({ accept: "application/json" }));
    assert.strictEqual(accept.types("json", "html"), "json");
  });

  it("should return canonical mime candidate when provided", () => {
    const accept = accepts(makeReq({ accept: "*/html" }));
    assert.strictEqual(
      accept.types(["application/json", "text/html"]),
      "text/html",
    );
  });

  it("should return false for non-matching types", () => {
    const accept = accepts(makeReq({ accept: "foo/bar, bar/baz" }));
    assert.strictEqual(accept.types(["text/html", "application/json"]), false);
  });

  it("should not duplicate media types when quoted parameters contain commas", () => {
    const accept = accepts(
      makeReq({ accept: 'application/json; foo="a,b"; q=.7, text/html; q=.6' }),
    );

    assert.deepStrictEqual(accept.types(), ["application/json", "text/html"]);
  });

  it("should match media type parameters case-insensitively", () => {
    const accept = accepts(
      makeReq({ accept: "text/html; level=ONE, text/html; q=.5" }),
    );

    assert.strictEqual(
      accept.types(["text/html;level=two", "text/html;level=one"]),
      "text/html;level=one",
    );
  });

  it("should honor a more specific exclusion with additional media parameters", () => {
    const accept = accepts(makeReq({ accept: "text/html;level=1, text/html;level=1;version=2;q=0" }));
    assert.strictEqual(accept.types("text/html;level=1;version=2"), false);
    assert.strictEqual(accept.types("text/html;level=1;version=3"), "text/html;level=1;version=3");
  });

  it("should prefer the more specific media match before header order at equal quality", () => {
    const accept = accepts(makeReq({ accept: "text/html;level=1, text/html;level=1;version=2" }));
    assert.strictEqual(accept.types("text/html;level=1", "text/html;level=1;version=2"), "text/html;level=1;version=2");
  });

  it("should allow wildcard media type parameters", () => {
    const accept = accepts(
      makeReq({ accept: "text/html; level=*; q=.7, text/html; q=.5" }),
    );

    assert.strictEqual(
      accept.types(["text/html;level=two", "text/html"]),
      "text/html;level=two",
    );
  });

  it("should give an explicit media parameter precedence over a wildcard value", () => {
    const accept = accepts(makeReq({ accept: "text/html;level=*, text/html;level=2;q=0" }));
    assert.strictEqual(accept.types("text/html;level=2"), false);
    assert.strictEqual(accept.types("text/html;level=1"), "text/html;level=1");
  });

  it("should ignore empty parameter separators when matching a parameterized offer", () => {
    const accept = accepts(makeReq({ accept: 'text/html; ; level = "one"; ;q=0, text/html' }));
    assert.strictEqual(accept.types("text/html;level=one"), false);
    assert.strictEqual(accept.types("text/html;level=two"), "text/html;level=two");
  });

  it("should ignore invalid provided media type candidates", () => {
    const accept = accepts(makeReq({ accept: "application/json" }));
    assert.strictEqual(accept.types("bogus", "json"), "json");
  });

  it("should skip missing entries in sparse media type offers", t => {
    const lookup = t.mock.method(mime, "lookup");
    const types = new Array(32);
    types[31] = "json";
    assert.strictEqual(accepts(makeReq({ accept: "*/*" })).types(types), "json");
    assert.strictEqual(lookup.mock.callCount(), 1);
  });

  it("should select the first present offer when Accept is missing", () => {
    const types = new Array(3);
    const accept = accepts(makeReq());
    assert.strictEqual(accept.types(types), false);
    types[1] = "json";
    types[2] = "html";
    assert.strictEqual(accept.types(types), "json");
  });

  it("should ignore non-string MIME mappings instead of coercing them", t => {
    t.mock.method(mime, "lookup", () => ["application/json"]);
    const accept = accepts(makeReq({ accept: "application/json" }));
    assert.strictEqual(accept.types("custom", "application/json"), "application/json");
  });

  it("should negotiate charsets", () => {
    const missing = accepts(makeReq());
    assert.strictEqual(missing.charsets("utf-8"), "utf-8");

    const present = accepts(makeReq({ "accept-charset": "iso-8859-1, utf-8" }));
    assert.strictEqual(
      present.charsets("utf-8", "iso-8859-1"),
      "iso-8859-1",
    );
  });

  it("should list preferred charsets when no candidates are provided", () => {
    const accept = accepts(
      makeReq({ "accept-charset": "utf-8;q=.5, iso-8859-1" }),
    );

    assert.deepStrictEqual(accept.charsets(), ["iso-8859-1", "utf-8"]);
  });

  it("should negotiate encodings", () => {
    const accept = accepts(makeReq({ "accept-encoding": "gzip, deflate" }));
    assert.strictEqual(accept.encodings("gzip"), "gzip");
    assert.strictEqual(accept.encodings("bogus"), false);
  });

  it("should list preferred encodings when no candidates are provided", () => {
    const accept = accepts(
      makeReq({ "accept-encoding": "gzip;q=.5, deflate" }),
    );

    assert.deepStrictEqual(accept.encodings(), ["deflate", "gzip", "identity"]);
  });

  it("should ignore empty accept-encoding entries", () => {
    const accept = accepts(makeReq({ "accept-encoding": "" }));

    assert.deepStrictEqual(accept.encodings(), ["identity"]);
    assert.strictEqual(accept.encodings("gzip"), false);
    assert.strictEqual(accept.encodings("identity"), "identity");
  });

  it("should rank implicit identity after explicit encodings even with empty entries", () => {
    const accept = accepts(makeReq({ "accept-encoding": ", , br" }));
    assert.deepStrictEqual(accept.encodings(), ["br", "identity"]);
    assert.strictEqual(accept.encodings("identity", "br"), "br");
  });

  it("should match language tags at complete subtag boundaries", () => {
    const accept = accepts(makeReq({ "accept-language": "zh-Hant, en;q=.5" }));
    assert.strictEqual(accept.languages("en", "zh-hant-TW"), "zh-hant-TW");
    assert.strictEqual(accept.languages("zh-Hans-TW", "zh-Hantx"), false);
    const regional = accepts(makeReq({ "accept-language": "zh-Hant-TW" }));
    assert.strictEqual(regional.languages("zh", "zh-Hant"), "zh-Hant");
  });

  it("should apply the most specific language range to a regional tag", () => {
    const accept = accepts(makeReq({ "accept-language": "zh, zh-Hant;q=0, zh-Hant-HK;q=.5" }));
    assert.strictEqual(accept.languages("zh-Hant-TW"), false);
    assert.strictEqual(accept.languages("zh-Hant-HK"), "zh-Hant-HK");
    assert.strictEqual(accept.languages("zh-Hans-TW"), "zh-Hans-TW");
  });

  it("should negotiate languages", () => {
    const accept = accepts(makeReq({ "accept-language": "en;q=.5, en-us" }));
    assert.strictEqual(accept.languages("en-us"), "en-us");
    assert.strictEqual(accept.languages("en"), "en");
    assert.strictEqual(accept.languages("es"), false);

    const missing = accepts(makeReq());
    assert.strictEqual(missing.languages("en"), "en");
  });

  it("should list preferred languages when no candidates are provided", () => {
    const accept = accepts(
      makeReq({ "accept-language": "en;q=.5, en-us" }),
    );

    assert.deepStrictEqual(accept.languages(), ["en-us", "en"]);
  });

  it("should trim provided candidates before matching", () => {
    const accept = accepts(makeReq({
      accept: "application/json",
      "accept-charset": "utf-8",
      "accept-encoding": "gzip",
      "accept-language": "en-us",
    }));

    assert.strictEqual(accept.types([" json ", " html "]), " json ");
    assert.strictEqual(accept.charsets([" utf-8 "]), " utf-8 ");
    assert.strictEqual(accept.encodings([" gzip "]), " gzip ");
    assert.strictEqual(accept.languages([" en-us "]), " en-us ");
  });
});


describe("escaped quoted Accept parameters", () => {
  for (const note of [String.raw`a\"b`, String.raw`a\\`, String.raw`a\";b,c`]) {
    it(`should retain the media type following ${note}`, () => {
      assert.strictEqual(accepts(makeReq({ accept: `text/plain; note="${note}", application/json` })).types("json"), "json");
    });
  }

  it("should interpret quoted pairs when comparing parameters", () => {
    assert.strictEqual(accepts(makeReq({ accept: String.raw`text/plain; note="a\b"` }))
      .types("text/plain; note=ab"), "text/plain; note=ab");
  });
});
