/*!
 * express
 * MIT Licensed
 */

const ABSOLUTE_URL_PREFIX_REGEXP = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#]*/;

/** Return the raw scheme and authority prefix of an absolute request target. */
export function getProtohost(url) {
  return typeof url === 'string'
    ? ABSOLUTE_URL_PREFIX_REGEXP.exec(url)?.[0]
    : undefined;
}

/**
 * Parse `req.url` with memoization.
 *
 * @param {import('node:http').IncomingMessage & { _parsedUrl?: object }} req
 * @returns {object|undefined}
 */
export default function parseurl(req) {
  const url = req.url;
  if (url === undefined) {
    return undefined;
  }

  let parsed = Object.hasOwn(req, '_parsedUrl')
    ? req._parsedUrl
    : undefined;
  if (fresh(url, parsed)) {
    return parsed;
  }

  parsed = fastparse(url);
  parsed._raw = url;
  req._parsedUrl = parsed;
  return parsed;
}

/**
 * Parse `req.originalUrl` with fallback and memoization.
 *
 * @param {import('node:http').IncomingMessage & { originalUrl?: string, _parsedOriginalUrl?: object }} req
 * @returns {object|undefined}
 */
export function originalurl(req) {
  const url = Object.hasOwn(req, 'originalUrl')
    ? req.originalUrl
    : undefined;

  if (typeof url !== 'string') {
    return parseurl(req);
  }

  let parsed = Object.hasOwn(req, '_parsedOriginalUrl')
    ? req._parsedOriginalUrl
    : undefined;
  if (fresh(url, parsed)) {
    return parsed;
  }

  parsed = fastparse(url);
  parsed._raw = url;
  req._parsedOriginalUrl = parsed;
  return parsed;
}

function fastparse(str) {
  if (typeof str !== 'string' || !str.startsWith('/') || str.includes('#')) {
    return looseParse(str);
  }

  const queryIndex = str.indexOf('?');
  return {
    path: str,
    href: str,
    pathname: queryIndex === -1 ? str : str.slice(0, queryIndex),
    query: queryIndex === -1 ? null : str.slice(queryIndex + 1),
    search: queryIndex === -1 ? null : str.slice(queryIndex),
  };
}

function fresh(url, parsedUrl) {
  return typeof parsedUrl === 'object'
    && parsedUrl !== null
    && parsedUrl._raw === url;
}

function looseParse(str) {
  if (str === '') {
    return {
      href: '',
      path: null,
      pathname: null,
      query: null,
      search: null
    };
  }

  if (typeof str !== 'string') {
    return {
      href: str,
      path: str,
      pathname: str
    };
  }

  // Mount trimming slices req.url by pathname offsets. Preserve the raw path:
  // WHATWG URL normalization removes dot segments and changes those offsets.
  const protohost = getProtohost(str);
  const start = protohost?.length ?? 0;
  const hashIndex = str.indexOf('#', start);
  const end = hashIndex === -1 ? str.length : hashIndex;
  const queryIndex = str.indexOf('?', start);
  const hasQuery = queryIndex !== -1 && queryIndex < end;
  const pathname = str.slice(start, hasQuery ? queryIndex : end) || (protohost ? '/' : '');
  const search = hasQuery ? str.slice(queryIndex, end) : null;

  return {
    href: str,
    pathname,
    path: pathname + (search || ''),
    search,
    query: hasQuery ? str.slice(queryIndex + 1, end) : null,
  };
}
