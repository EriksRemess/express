/*!
 * express
 * MIT Licensed
 */

import { STATUS_CODES } from 'node:http';
import { getOwnOption, hasOwnOption } from '#lib/utils/options';
import { isError } from '#lib/utils/types';

/**
 * Base class used to tag errors created through createError().
 */
export class HttpError extends Error {}

/**
 * Determine whether a value looks like an HTTP error instance.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isHttpError(value) {
  if (!value || typeof value !== 'object') {
    return false;
  }

  if (value instanceof HttpError) {
    return true;
  }

  return isError(value)
    && hasOwnOption(value, 'status')
    && hasOwnOption(value, 'statusCode')
    && hasOwnOption(value, 'expose')
    && typeof getOwnOption(value, 'status') === 'number'
    && typeof getOwnOption(value, 'statusCode') === 'number'
    && getOwnOption(value, 'status') === getOwnOption(value, 'statusCode')
    && typeof getOwnOption(value, 'expose') === 'boolean';
}

function normalizeStatus(status) {
  if (Number.isInteger(status) && (Object.hasOwn(STATUS_CODES, status) || (status >= 400 && status < 600))) {
    return status;
  }
  return 500;
}

/**
 * Create or decorate an Error with HTTP status metadata.
 *
 * @param {...(number|string|Error|object)} args
 * @returns {Error}
 */
export default function createError(...args) {
  let err;
  let msg;
  let status = 500;
  let props = {};

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const type = typeof arg;

    if (isError(arg)) {
      err = arg;
      status = getOwnOption(err, 'status') ?? getOwnOption(err, 'statusCode') ?? status;
      continue;
    }

    if (type === 'number' && i === 0) {
      status = arg;
      continue;
    }

    if (type === 'string') {
      msg = arg;
      continue;
    }

    if (type === 'object' && arg !== null) {
      props = arg;
      continue;
    }

    throw new TypeError(`argument #${i + 1} unsupported type ${type}`);
  }

  status = normalizeStatus(status);

  if (!err) {
    err = new HttpError(msg ?? STATUS_CODES[status] ?? 'Error');
    Error.captureStackTrace(err, createError);
  }

  const metadata = { __proto__: null, status, statusCode: status, expose: status < 500 };
  for (const key of Object.keys(props)) {
    if (key !== 'status' && key !== 'statusCode') {
      metadata[key] = props[key];
    }
  }

  for (const key of Object.keys(metadata)) {
    if (!Reflect.set(err, key, metadata[key])) {
      const wrapped = new HttpError(err.message, { cause: err });
      const descriptors = Object.getOwnPropertyDescriptors({ ...err, ...metadata });
      delete descriptors.cause;
      return Object.defineProperties(wrapped, descriptors);
    }
  }

  return err;
}
