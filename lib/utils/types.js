/*!
 * express
 * MIT Licensed
 */

import { types } from 'node:util';

// Brand checks work across realms. Prototype checks also recognize wrappers.
export function isDate(value) {
  return types.isDate(value) || value instanceof Date;
}

export function isError(value) {
  return Error.isError(value) || value instanceof Error;
}

export function isRegExp(value) {
  return types.isRegExp(value) || value instanceof RegExp;
}
