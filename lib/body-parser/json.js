/*!
 * express
 * MIT Licensed
 */

import readBody from "#lib/body-parser/read";
import { normalizeBodyParserOptions } from "#lib/body-parser/utils";
import createDebug from "#lib/utils/debug";
import { getOwnOption } from "#lib/utils/options";

const debug = createDebug("express:body-parser:json");
const FIRST_JSON_CHARACTER_REGEXP = /^[\x20\x09\x0a\x0d]*([^\x20\x09\x0a\x0d])/;
const JSON_SYNTAX_PLACEHOLDER = "#";
const JSON_SYNTAX_PLACEHOLDER_REGEXP = /#+/g;

/**
 * Create a middleware to parse JSON request bodies.
 *
 * @param {object} [options]
 * @returns {Function}
 */
export default function json(options) {
  const normalizedOptions = normalizeBodyParserOptions(options, "application/json");
  const reviver = getOwnOption(options, "reviver");
  const strict = getOwnOption(options, "strict") !== false;

  function parse(body) {
    if (body.length === 0) {
      return {};
    }

    if (strict) {
      const first = getFirstJsonCharacter(body);

      if (first !== "{" && first !== "[") {
        debug("strict violation");
        throw createStrictSyntaxError(body, first);
      }
    }

    debug("parse json");
    return JSON.parse(body, reviver);
  }

  const readOptions = {
    ...normalizedOptions,
    isValidCharset: charset => charset.toLowerCase().startsWith("utf-"),
  };

  return function jsonParser(req, res, next) {
    readBody(req, res, next, parse, debug, readOptions);
  };
}

function createStrictSyntaxError(body, first) {
  const index = body.indexOf(first);
  let partial = "";

  if (index !== -1) {
    partial = body.slice(0, index) + JSON_SYNTAX_PLACEHOLDER.repeat(body.length - index);
  }

  try {
    JSON.parse(partial);
    throw new SyntaxError("strict violation");
  } catch (error) {
    const message = error.message.replace(JSON_SYNTAX_PLACEHOLDER_REGEXP, placeholder => {
      return body.slice(index, index + placeholder.length);
    });
    if (typeof error.stack === "string") {
      error.stack = error.stack.replace(error.message, () => message);
    }
    error.message = message;
    return error;
  }
}

function getFirstJsonCharacter(body) {
  const match = FIRST_JSON_CHARACTER_REGEXP.exec(body);
  return match?.[1];
}
