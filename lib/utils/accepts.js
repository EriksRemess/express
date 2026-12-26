/*!
 * express
 * MIT Licensed
 */

import { splitQuotedString } from '#lib/utils/http-parsing';
import mime from '#lib/utils/mime';
import { getOwnOption } from '#lib/utils/options';

const SIMPLE_MEDIA_TYPE_REGEXP = /^\s*([^\s\/;]+)\/([^;\s]+)\s*(?:;(.*))?$/;
const SIMPLE_CHARSET_REGEXP = /^\s*([^\s;]+)\s*(?:;(.*))?$/;
const SIMPLE_ENCODING_REGEXP = /^\s*([^\s;]+)\s*(?:;(.*))?$/;
const SIMPLE_LANGUAGE_REGEXP = /^\s*([^\s\-;]+)(?:-([^\s;]+))?\s*(?:;(.*))?$/;
const QUALITY_REGEXP = /^(?:0(?:\.\d*)?|1(?:\.0*)?|\.\d+)$/;

/**
 * Create an Accepts helper for the given request.
 *
 * @param {object} req
 * @returns {Accepts}
 */
export default function accepts(req) {
  return new Accepts(req);
}

/**
 * Minimal Accept header negotiation helper used by request methods.
 */
class Accepts {
  constructor(req) {
    this.headers = req.headers;
  }

  getHeader(name) {
    return getOwnOption(this.headers, name);
  }

  type(...types) {
    return this.types(...types);
  }

  types(...types) {
    if (types.length === 1 && Array.isArray(types[0])) {
      types = types[0];
    }

    const accept = this.getHeader('accept');
    if (types.length === 0) {
      return parseAccept(accept === undefined ? '*/*' : accept || '')
        .filter(isQuality)
        .sort(compareSpecs)
        .map((spec) => `${spec.type}/${spec.subtype}`);
    }

    if (!accept) {
      for (let i = 0; i < types.length; i++) {
        if (i in types) return types[i];
      }
      return false;
    }

    const accepted = parseAccept(accept);
    let best;
    for (let i = 0, length = types.length; i < length; i++) {
      if (!(i in types)) continue;
      const type = extToMime(normalizeCandidate(types[i]));
      if (typeof type !== 'string') continue;

      const priority = getMediaTypePriority(type, accepted, i);
      if (priority && priority.q > 0 && (!best || compareSpecs(priority, best) < 0)) {
        best = priority;
      }
    }
    return best ? types[best.i] : false;
  }

  encoding(...encodings) {
    return this.encodings(...encodings);
  }

  encodings(...encodings) {
    if (encodings.length === 1 && Array.isArray(encodings[0])) {
      encodings = encodings[0];
    }

    if (!encodings || encodings.length === 0) {
      return preferredEncodings(this.getHeader('accept-encoding'));
    }

    const normalized = encodings.map(normalizeCandidate);
    const accepted = preferredEncodings(this.getHeader('accept-encoding'), normalized);
    const first = accepted[0];

    return first
      ? encodings[normalized.indexOf(first)]
      : false;
  }

  charset(...charsets) {
    return this.charsets(...charsets);
  }

  charsets(...charsets) {
    if (charsets.length === 1 && Array.isArray(charsets[0])) {
      charsets = charsets[0];
    }

    if (!charsets || charsets.length === 0) {
      return preferredCharsets(this.getHeader('accept-charset'));
    }

    const normalized = charsets.map(normalizeCandidate);
    const accepted = preferredCharsets(this.getHeader('accept-charset'), normalized);
    const first = accepted[0];

    return first
      ? charsets[normalized.indexOf(first)]
      : false;
  }

  lang(...languages) {
    return this.languages(...languages);
  }

  langs(...languages) {
    return this.languages(...languages);
  }

  language(...languages) {
    return this.languages(...languages);
  }

  languages(...languages) {
    if (languages.length === 1 && Array.isArray(languages[0])) {
      languages = languages[0];
    }

    if (!languages || languages.length === 0) {
      return preferredLanguages(this.getHeader('accept-language'));
    }

    const normalized = languages.map(normalizeCandidate);
    const accepted = preferredLanguages(this.getHeader('accept-language'), normalized);
    const first = accepted[0];

    return first
      ? languages[normalized.indexOf(first)]
      : false;
  }
}

function extToMime(type) {
  return type.indexOf('/') === -1
    ? mime.lookup(type)
    : type;
}

function normalizeCandidate(value) {
  return String(value).trim();
}

function compareSpecs(a, b) {
  return (b.q - a.q) || compareSpecificity(a, b) || (a.o - b.o)
    || ((b.prefixLength ?? 0) - (a.prefixLength ?? 0)) || (a.i - b.i) || 0;
}

function compareSpecificity(a, b) {
  return (b.s - a.s) || ((b.paramCount ?? 0) - (a.paramCount ?? 0))
    || ((b.exactParams ?? 0) - (a.exactParams ?? 0));
}

// For one offer, use its most specific range and keep the first equal match.
function isBetterMatch(spec, priority) {
  if (!spec || !priority) return Boolean(spec);
  return (compareSpecificity(priority, spec)
    || (spec.prefixLength ?? 0) - (priority.prefixLength ?? 0)
    || spec.q - priority.q) > 0;
}

function isQuality(spec) {
  return spec.q > 0;
}

function splitMediaTypes(accept) {
  return splitQuotedString(accept, ',');
}

function splitParameters(value) {
  return splitQuotedString(value, ';').map(parameter => parameter.trim());
}

function splitKeyValuePair(value) {
  const index = value.indexOf('=');
  if (index === -1) {
    return [value];
  }

  return [value.slice(0, index).trimEnd(), value.slice(index + 1).trimStart()];
}

function parseQuality(value) {
  if (typeof value !== 'string') {
    return null;
  }

  const quality = value.trim();
  if (!QUALITY_REGEXP.test(quality)) {
    return null;
  }

  return Number.parseFloat(quality);
}

function parseMediaType(value, index) {
  const match = SIMPLE_MEDIA_TYPE_REGEXP.exec(value);
  if (!match) {
    return null;
  }

  const params = Object.create(null);
  let q = 1;
  const subtype = match[2];
  const type = match[1];

  if (match[3]) {
    const kvps = splitParameters(match[3]).map(splitKeyValuePair);

    for (let i = 0; i < kvps.length; i++) {
      const pair = kvps[i];
      const key = pair[0].toLowerCase();
      if (!key) continue;
      const val = pair[1];
      const parsedValue = val && val[0] === '"' && val[val.length - 1] === '"'
        ? val.slice(1, -1).replace(/\\([\s\S])/g, '$1')
        : val;

      if (key === 'q') {
        q = parseQuality(parsedValue);
        if (q === null) {
          return null;
        }
        break;
      }

      params[key] = parsedValue;
    }
  }

  return {
    type,
    subtype,
    params,
    q,
    i: index
  };
}

function parseAccept(value) {
  const accepts = splitMediaTypes(value);
  let count = 0;

  for (let i = 0; i < accepts.length; i++) {
    const mediaType = parseMediaType(accepts[i].trim(), i);
    if (mediaType) {
      accepts[count++] = mediaType;
    }
  }

  accepts.length = count;
  return accepts;
}

function specifyMediaType(parsed, spec, index) {
  let s = 0;

  if (spec.type.toLowerCase() === parsed.type.toLowerCase()) {
    s |= 4;
  } else if (spec.type !== '*') {
    return null;
  }

  if (spec.subtype.toLowerCase() === parsed.subtype.toLowerCase()) {
    s |= 2;
  } else if (spec.subtype !== '*') {
    return null;
  }

  const keys = Object.keys(spec.params);
  let exactParams = 0;
  for (const key of keys) {
    if (spec.params[key] === '*') continue;
    const value = parsed.params[key];
    if ((spec.params[key] ?? '').toLowerCase() !== (value ?? '').toLowerCase()) return null;
    if (value !== undefined) exactParams++;
  }

  return {
    i: index,
    o: spec.i,
    q: spec.q,
    paramCount: keys.length,
    exactParams,
    s
  };
}

function getMediaTypePriority(type, accepted, index) {
  const parsed = parseMediaType(type);
  if (!parsed) {
    return null;
  }

  let priority;

  for (let i = 0; i < accepted.length; i++) {
    const spec = specifyMediaType(parsed, accepted[i], index);
    if (isBetterMatch(spec, priority)) {
      priority = spec;
    }
  }

  return priority;
}

function parseCharset(value, index) {
  const match = SIMPLE_CHARSET_REGEXP.exec(value);
  if (!match) {
    return null;
  }

  const charset = match[1];
  let q = 1;

  if (match[2]) {
    const params = match[2].split(';');
    for (let i = 0; i < params.length; i++) {
      const p = splitKeyValuePair(params[i].trim());
      if (p[0].toLowerCase() === 'q') {
        q = parseQuality(p[1]);
        if (q === null) {
          return null;
        }
        break;
      }
    }
  }

  return {
    charset,
    q,
    i: index
  };
}

function parseAcceptCharset(accept) {
  const accepts = accept.split(',');

  for (let i = 0, j = 0; i < accepts.length; i++) {
    const charset = parseCharset(accepts[i].trim(), i);
    if (charset) {
      accepts[j++] = charset;
    }
  }

  accepts.length = accepts.length === 0 ? 0 : accepts.findLastIndex((item) => item && typeof item === 'object') + 1;
  return accepts;
}

function specifyCharset(charset, spec, index) {
  let s = 0;

  if (spec.charset.toLowerCase() === charset.toLowerCase()) {
    s |= 1;
  } else if (spec.charset !== '*') {
    return null;
  }

  return {
    i: index,
    o: spec.i,
    q: spec.q,
    s
  };
}

function getCharsetPriority(charset, accepted, index) {
  let priority = { o: -1, q: 0, s: 0 };

  for (let i = 0; i < accepted.length; i++) {
    const spec = specifyCharset(charset, accepted[i], index);
    if (isBetterMatch(spec, priority)) {
      priority = spec;
    }
  }

  return priority;
}

function preferredCharsets(accept, provided) {
  const accepts = parseAcceptCharset(accept === undefined ? '*' : accept || '');

  if (!provided) {
    return accepts
      .filter(isQuality)
      .sort(compareSpecs)
      .map((spec) => spec.charset);
  }

  const priorities = provided.map((type, index) => getCharsetPriority(type, accepts, index));

  return priorities
    .filter(isQuality)
    .sort(compareSpecs)
    .map((priority) => provided[priorities.indexOf(priority)]);
}

function parseEncoding(value, index) {
  const match = SIMPLE_ENCODING_REGEXP.exec(value);
  if (!match) {
    return null;
  }

  const encoding = match[1];
  let q = 1;

  if (match[2]) {
    const params = match[2].split(';');
    for (let i = 0; i < params.length; i++) {
      const p = splitKeyValuePair(params[i].trim());
      if (p[0].toLowerCase() === 'q') {
        q = parseQuality(p[1]);
        if (q === null) {
          return null;
        }
        break;
      }
    }
  }

  return {
    encoding,
    q,
    i: index
  };
}

function specifyEncoding(encoding, spec, index) {
  let s = 0;

  if (spec.encoding.toLowerCase() === encoding.toLowerCase()) {
    s |= 1;
  } else if (spec.encoding !== '*') {
    return null;
  }

  return {
    encoding,
    i: index,
    o: spec.i,
    q: spec.q,
    s
  };
}

function parseAcceptEncoding(accept) {
  const accepts = accept.split(',');
  const identityIndex = accepts.length;
  let hasIdentity = false;
  let minQuality = 1;

  for (let i = 0, j = 0; i < accepts.length; i++) {
    const encoding = parseEncoding(accepts[i].trim(), i);
    if (encoding) {
      accepts[j++] = encoding;
      hasIdentity = hasIdentity || Boolean(specifyEncoding('identity', encoding));
      minQuality = Math.min(minQuality, encoding.q || 1);
    }
  }

  accepts.length = accepts.length === 0
    ? 0
    : accepts.findLastIndex((item) => item && typeof item === 'object') + 1;

  if (!hasIdentity) {
    accepts.push({
      encoding: 'identity',
      q: minQuality,
      i: identityIndex
    });
  }

  return accepts;
}

function preferredEncodings(accept, provided) {
  const accepts = parseAcceptEncoding(accept || '');

  if (!provided) {
    return accepts
      .filter(isQuality)
      .sort(compareSpecs)
      .map((spec) => spec.encoding);
  }

  const priorities = provided.map((type, index) => {
    let priority = { encoding: type, o: -1, q: 0, s: 0 };

    for (let i = 0; i < accepts.length; i++) {
      const spec = specifyEncoding(type, accepts[i], index);
      if (isBetterMatch(spec, priority)) {
        priority = spec;
      }
    }

    return priority;
  });

  return priorities
    .filter(isQuality)
    .sort(compareSpecs)
    .map((priority) => provided[priorities.indexOf(priority)]);
}

function parseLanguage(value, index) {
  const match = SIMPLE_LANGUAGE_REGEXP.exec(value);
  if (!match) {
    return null;
  }

  let q = 1;
  if (match[3]) {
    const params = match[3].split(';');
    for (let i = 0; i < params.length; i++) {
      const p = splitKeyValuePair(params[i].trim());
      if (p[0].toLowerCase() === 'q') {
        q = parseQuality(p[1]);
        if (q === null) {
          return null;
        }
        break;
      }
    }
  }

  return {
    q,
    i: index,
    full: match[2] ? `${match[1]}-${match[2]}` : match[1]
  };
}

function parseAcceptLanguage(accept) {
  const accepts = accept.split(',');

  for (let i = 0, j = 0; i < accepts.length; i++) {
    const language = parseLanguage(accepts[i].trim(), i);
    if (language) {
      accepts[j++] = language;
    }
  }

  accepts.length = accepts.length === 0 ? 0 : accepts.findLastIndex((item) => item && typeof item === 'object') + 1;
  return accepts;
}

function specifyLanguage(language, spec, index) {
  const range = spec.full.toLowerCase();
  let s = 0;
  let prefixLength = 0;
  if (range === language) {
    s = 4;
  } else if (range.startsWith(language + '-')) {
    s = 2;
    prefixLength = language.length;
  } else if (language.startsWith(range + '-')) {
    s = 1;
    prefixLength = range.length;
  } else if (range !== '*') {
    return null;
  }

  return {
    i: index,
    o: spec.i,
    q: spec.q,
    prefixLength,
    s
  };
}

function preferredLanguages(accept, provided) {
  const accepts = parseAcceptLanguage(accept === undefined ? '*' : accept || '');

  if (!provided) {
    return accepts
      .filter(isQuality)
      .sort(compareSpecs)
      .map((spec) => spec.full);
  }

  const priorities = provided.map((type, index) => {
    let priority = { o: -1, q: 0, s: 0 };
    const language = parseLanguage(type)?.full.toLowerCase();
    if (!language) return priority;

    for (let i = 0; i < accepts.length; i++) {
      const spec = specifyLanguage(language, accepts[i], index);
      if (isBetterMatch(spec, priority)) {
        priority = spec;
      }
    }

    return priority;
  });

  return priorities
    .filter(isQuality)
    .sort(compareSpecs)
    .map((priority) => provided[priorities.indexOf(priority)]);
}
