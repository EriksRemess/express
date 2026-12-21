/*!
 * Derived from mime-types
 * Copyright(c) 2014 Jonathan Ong
 * Copyright(c) 2015 Douglas Christopher Wilson
 * MIT Licensed
 */

import { extname } from 'node:path';
import { splitQuotedString } from '#lib/utils/http-parsing';
import { getOwnOption } from '#lib/utils/options';
import data from './mime-data.json' with { type: 'json' };

export default { lookup, contentType };

function lookup(path) {
  if (!path || typeof path !== 'string') return false;

  // Give bare extensions and dotfiles a basename for extname().
  const extension = extname('x.' + path).slice(1).toLowerCase();
  return getOwnOption(data.types, extension) || false;
}

function contentType(value) {
  if (!value || typeof value !== 'string') return false;

  const type = value.includes('/') ? value : lookup(value);
  if (!type || hasCharset(type)) return type;

  const essence = /^\s*([^;\s]*)/.exec(type)[1].toLowerCase();
  const charset = getOwnOption(data.charsets, essence)
    || (essence.startsWith('text/') && 'utf-8');
  return charset ? `${type}; charset=${charset}` : type;
}

function hasCharset(type) {
  if (!type.includes('"')) return /;\s*charset\s*=/i.test(type);
  return splitQuotedString(type, ';').some((part, i) => i > 0 && /^\s*charset\s*=/i.test(part));
}
