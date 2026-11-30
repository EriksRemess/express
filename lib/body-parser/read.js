/*!
 * express
 * MIT Licensed
 */

import { getCharset, isSupportedCharset } from "#lib/body-parser/utils";
import createError from "#lib/utils/http-errors";
import onFinished, { isFinished } from "#lib/utils/on-finished";
import { getOwnOption } from "#lib/utils/options";
import { hasBody } from "#lib/utils/type-is";
import { Buffer } from "node:buffer";
import { IncomingMessage } from "node:http";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

const utf8Decoder = new TextDecoder("utf-8");
const LATIN1_CHARSETS = new Set([
  "iso-8859-1", "iso8859-1", "iso88591", "iso_8859-1", "iso_8859-1:1987",
  "iso-ir-100", "latin1", "l1", "csisolatin1", "cp819", "ibm819",
]);

/**
 * Read, verify, decode, and parse a request body.
 *
 * @param {object} req
 * @param {object} res
 * @param {Function} next
 * @param {Function} parse
 * @param {Function} debug
 * @param {object} options
 * @returns {void}
 */
export default function readBody(req, res, next, parse, debug, options) {
  if (isFinished(req)) {
    debug("body already parsed");
    next();
    return;
  }

  if (!Object.hasOwn(req, "body")) {
    req.body = undefined;
  }

  if (!hasBody(req)) {
    debug("skip empty body");
    next();
    return;
  }

  debug("content-type %j", getOwnOption(req.headers, "content-type"));

  if (!options.shouldParse(req)) {
    debug("skip parsing");
    next();
    return;
  }

  if (req.readableEncoding) {
    next(createError(500, "stream encoding should not be set", {
      type: "stream.encoding.set",
    }));
    return;
  }

  const charset = options.skipCharset === true
    ? null
    : getCharset(req) ?? options.defaultCharset;

  if (charset !== null) {
    if (options.isValidCharset && !options.isValidCharset(charset)) {
      next(createError(415, `unsupported charset "${charset.toUpperCase()}"`, {
        charset,
        type: "charset.unsupported",
      }));
      return;
    }

    if (!isSupportedCharset(charset)) {
      next(createError(415, `unsupported charset "${charset.toUpperCase()}"`, {
        charset,
        type: "charset.unsupported",
      }));
      return;
    }
  }

  let stream;
  let length;

  try {
    ({ stream, length } = getContentStream(req, debug, options.inflate));
  } catch (error) {
    next(error);
    return;
  }

  readEntity(stream, req, length, options.limit, debug, options.verify ? null : charset)
    .then(entity => {
      let body = entity;
      if (options.verify) {
        try {
          debug("verify body");
          options.verify(req, res, entity, charset);
        } catch (error) {
          throw createError(getOwnOption(error, "status") ?? 403, error, {
            body: charset === null ? entity : decodeBuffer(entity, charset),
            type: getOwnOption(error, "type") || "entity.verify.failed",
          });
        }
        if (charset !== null) {
          body = decodeBuffer(entity, charset);
        }
      }

      try {
        debug("parse body");
        req.body = parse(body, charset);
      } catch (error) {
        throw createError(400, error, {
          body,
          type: getOwnOption(error, "type") || "entity.parse.failed",
        });
      }
    })
    .then(() => {
      next();
    })
    .catch(error => {
      drainRequest(req);
      next(getOwnOption(error, "status") ? error : createError(400, error));
    });
}

function decodeBuffer(buffer, charset) {
  charset = charset.trim().toLowerCase();
  if (charset === "utf-8") {
    return utf8Decoder.decode(buffer);
  }
  // TextDecoder maps Latin-1 labels to Windows-1252, changing bytes 0x80-0x9f.
  if (LATIN1_CHARSETS.has(charset)) {
    return buffer.toString("latin1");
  }

  // The generic UTF-16 label allows either byte order, identified by its BOM.
  if (charset === "utf-16" && buffer[0] === 0xfe && buffer[1] === 0xff) {
    charset = "utf-16be";
  }
  return new TextDecoder(charset).decode(buffer);
}

function getContentStream(req, debug, inflate) {
  const encoding = (getOwnOption(req.headers, "content-encoding") || "identity").toLowerCase();
  const length = getOwnOption(req.headers, "content-length");

  debug('content-encoding "%s"', encoding);

  if (inflate === false && encoding !== "identity") {
    throw createError(415, "content encoding unsupported", {
      encoding,
      type: "encoding.unsupported",
    });
  }

  if (encoding === "identity") {
    return {
      length: parseExpectedLength(length),
      stream: req,
    };
  }

  let stream;
  switch (encoding) {
    case "br":
      debug("brotli decompress body");
      stream = createBrotliDecompress();
      break;
    case "deflate":
      debug("inflate body");
      stream = createInflate();
      break;
    case "gzip":
      debug("gunzip body");
      stream = createGunzip();
      break;
    default:
      throw createError(415, `unsupported content encoding "${encoding}"`, {
        encoding,
        type: "encoding.unsupported",
      });
  }

  req.pipe(stream);

  return {
    length: undefined,
    stream,
  };
}

function parseExpectedLength(length) {
  if (length === undefined) {
    return undefined;
  }

  const expected = Number(length);
  return Number.isNaN(expected) ? undefined : expected;
}

function readEntity(stream, req, expectedLength, limit, debug, charset) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const httpRequest = req instanceof IncomingMessage && typeof req.complete === "boolean";
    let length = 0;
    let settled = false;

    function cleanup() {
      stream.off("data", onData);
      stream.off("end", onEnd);
      stream.off("error", onError);
      req.off("aborted", onAborted);
      req.off("close", onClose);
      req.off("error", onRequestError);
    }

    function finish(error, buffer) {
      if (settled) {
        return;
      }

      settled = true;
      cleanup();

      if (error) {
        reject(error);
        return;
      }

      resolve(buffer);
    }

    function fail(error) {
      if (stream !== req) {
        req.unpipe(stream);
        stream.destroy();
      }

      debug("read body error");
      finish(error);
    }

    function onAborted() {
      fail(createError(400, "request aborted", {
        code: "ECONNABORTED",
        type: "request.aborted",
      }));
    }

    function requestEnded() {
      return httpRequest
        ? req.complete && req.readableEnded
        : req.complete ?? req.readableEnded;
    }

    function onClose() {
      if (!requestEnded()) onAborted();
    }

    function onRequestError(error) {
      if (httpRequest && req.destroyed && !requestEnded()) {
        onAborted();
      } else {
        onError(error);
      }
    }

    function onData(chunk) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      length += buffer.length;

      if (limit !== undefined && length > limit) {
        fail(createError(413, "request entity too large", {
          limit,
          length,
          type: "entity.too.large",
        }));
        return;
      }

      chunks.push(buffer);
    }

    function onEnd() {
      if (expectedLength !== undefined && length !== expectedLength) {
        finish(createError(400, "request size did not match content length", {
          expected: expectedLength,
          length,
          type: "request.size.invalid",
        }));
        return;
      }

      try {
        const buffer = charset !== null && chunks.length === 1
          ? chunks[0]
          : Buffer.concat(chunks, length);
        finish(null, charset === null ? buffer : decodeBuffer(buffer, charset));
      } catch (error) {
        finish(error);
      }
    }

    function onError(error) {
      fail(createError(400, error));
    }

    // Request-like streams may still report interruption with only "aborted".
    if (!httpRequest) req.once("aborted", onAborted);
    req.once("close", onClose);
    req.once("error", onRequestError);
    if (stream !== req) stream.once("error", onError);
    stream.once("end", onEnd);
    stream.on("data", onData);
  });
}

function drainRequest(req) {
  if (isFinished(req)) {
    return;
  }

  onFinished(req, () => {});
  req.resume();
}
