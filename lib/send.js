/*!
 * express
 * MIT Licensed
 */

import { setContentLength } from '#lib/utils/http-framing';
import createDebug from '#lib/utils/debug';
import encodeUrl from '#lib/utils/encode-url';
import escapeHtml from '#lib/utils/escape-html';
import { createStatEntityTag } from '#lib/utils/etag';
import { hasMatchingEtag, isAnyEtagValue, isFresh } from '#lib/utils/fresh';
import createHtmlDocument from '#lib/utils/html-document';
import createError from '#lib/utils/http-errors';
import { getOwnOption, hasOwnOption } from '#lib/utils/options';
import { parseHttpDate, singleHeaderValue } from '#lib/utils/http-parsing';
import onFinished from '#lib/utils/on-finished';
import parseRange from '#lib/utils/range-parser';
import { isError } from '#lib/utils/types';
import { collapseLeadingSlashes } from '#lib/utils/url-path';
import mime from '#lib/utils/mime';
import { AsyncResource } from 'node:async_hooks';
import { Buffer } from 'node:buffer';
import { EventEmitter } from 'node:events';
import {
  close as fsClose,
  createReadStream,
  fstat as fsFstat,
  open as fsOpen,
  realpath,
  stat as fsStat,
} from 'node:fs';
import { STATUS_CODES } from 'node:http';
import path from 'node:path';

const debug = createDebug('send');
const { extname, join, normalize, resolve, sep } = path;

const BYTES_RANGE_REGEXP = /^ *bytes=/i;
const MAX_MAXAGE = 60 * 60 * 24 * 365 * 1000;
const DEFAULT_INDEX = Object.freeze(['index.html']);
const EMPTY_LIST = Object.freeze([]);
const EMPTY_OBJECT = Object.freeze({});
const NORMALIZED_OPTIONS = Symbol('normalized send options');
const UP_PATH_REGEXP = /(?:^|[\\/])\.\.(?:[\\/]|$)/;
const fsRealpath = realpath.native;
const pendingRealRoots = new Map();

/**
 * Create a file transfer stream for a request path.
 *
 * @param {object} req
 * @param {string} filePath
 * @param {object} [options]
 * @returns {SendStream}
 */
export default function send(req, filePath, options) {
  return new SendStream(req, filePath, options);
}

export function normalizeSendOptions(options) {
  if (hasOwnOption(options, NORMALIZED_OPTIONS)) {
    return options;
  }

  const opts = options || Object.create(null);
  const dotfilesOption = getOwnOption(opts, 'dotfiles');
  const dotfiles = dotfilesOption !== undefined
    ? dotfilesOption
    : 'ignore';

  if (dotfiles !== 'ignore' && dotfiles !== 'allow' && dotfiles !== 'deny') {
    throw new TypeError('dotfiles option must be "allow", "deny", or "ignore"');
  }

  const maxage = parseMaxAge(getOwnOption(opts, 'maxAge') ?? getOwnOption(opts, 'maxage'));
  const immutableOption = getOwnOption(opts, 'immutable');
  const immutable = immutableOption !== undefined
    ? Boolean(immutableOption)
    : false;

  Object.defineProperty(opts, NORMALIZED_OPTIONS, {
    configurable: true,
    value: {
      acceptRanges: getOwnOption(opts, 'acceptRanges') !== undefined
        ? Boolean(getOwnOption(opts, 'acceptRanges'))
        : true,
      cacheControl: getOwnOption(opts, 'cacheControl') !== undefined
        ? Boolean(getOwnOption(opts, 'cacheControl'))
        : true,
      cacheControlHeader: createCacheControlHeader(maxage, immutable),
      dotfiles,
      etag: getOwnOption(opts, 'etag') !== undefined
        ? Boolean(getOwnOption(opts, 'etag'))
        : true,
      extensions: getOwnOption(opts, 'extensions') !== undefined
        ? normalizeList(getOwnOption(opts, 'extensions'), 'extensions option')
        : EMPTY_LIST,
      immutable,
      index: getOwnOption(opts, 'index') !== undefined
        ? normalizeList(getOwnOption(opts, 'index'), 'index option')
        : DEFAULT_INDEX,
      lastModified: getOwnOption(opts, 'lastModified') !== undefined
        ? Boolean(getOwnOption(opts, 'lastModified'))
        : true,
      maxage,
      root: getOwnOption(opts, 'root')
        ? resolve(getOwnOption(opts, 'root'))
        : null,
    },
  });

  return opts;
}

/**
 * File transfer helper used by `res.sendFile()` and `express.static()`.
 */
class SendStream extends EventEmitter {
  /**
   * @param {object} req
   * @param {string} filePath
   * @param {object} [options]
   */
  constructor(req, filePath, options) {
    super();
    const opts = options || EMPTY_OBJECT;
    const normalized = hasOwnOption(opts, NORMALIZED_OPTIONS)
      ? getOwnOption(opts, NORMALIZED_OPTIONS)
      : null;
    const dotfilesOption = getOwnOption(opts, 'dotfiles');
    const dotfiles = normalized
      ? normalized.dotfiles
      : (dotfilesOption !== undefined ? dotfilesOption : 'ignore');

    if (dotfiles !== 'ignore' && dotfiles !== 'allow' && dotfiles !== 'deny') {
      throw new TypeError('dotfiles option must be "allow", "deny", or "ignore"');
    }

    const immutableOption = getOwnOption(opts, 'immutable');
    const immutable = normalized
      ? normalized.immutable
      : (immutableOption !== undefined ? Boolean(immutableOption) : false);
    const maxage = normalized
      ? normalized.maxage
      : parseMaxAge(getOwnOption(opts, 'maxAge') ?? getOwnOption(opts, 'maxage'));

    this.options = opts;
    this.path = filePath;
    this.req = req;
    this._headers = req.headers;
    this._acceptRanges = normalized
      ? normalized.acceptRanges
      : (getOwnOption(opts, 'acceptRanges') !== undefined ? Boolean(getOwnOption(opts, 'acceptRanges')) : true);
    this._cacheControl = normalized
      ? normalized.cacheControl
      : (getOwnOption(opts, 'cacheControl') !== undefined ? Boolean(getOwnOption(opts, 'cacheControl')) : true);
    this._cacheControlHeader = normalized
      ? normalized.cacheControlHeader
      : createCacheControlHeader(maxage, immutable);
    this._conditionalGET = hasConditionalHeaders(this._headers);
    this._dotfiles = dotfiles;
    this._etag = normalized
      ? normalized.etag
      : (getOwnOption(opts, 'etag') !== undefined ? Boolean(getOwnOption(opts, 'etag')) : true);
    this._extensions = normalized
      ? normalized.extensions
      : (getOwnOption(opts, 'extensions') !== undefined ? normalizeList(getOwnOption(opts, 'extensions'), 'extensions option') : EMPTY_LIST);
    this._hasTrailingSlash = filePath[filePath.length - 1] === '/';
    this._index = normalized
      ? normalized.index
      : (getOwnOption(opts, 'index') !== undefined ? normalizeList(getOwnOption(opts, 'index'), 'index option') : DEFAULT_INDEX);
    this._lastModified = normalized
      ? normalized.lastModified
      : (getOwnOption(opts, 'lastModified') !== undefined ? Boolean(getOwnOption(opts, 'lastModified')) : true);
    this._lastModifiedValue = undefined;
    this._etagValue = undefined;
    this._realRoot = undefined;
    this._realRootCallbacks = undefined;
    this._root = normalized
      ? normalized.root
      : (getOwnOption(opts, 'root') ? resolve(getOwnOption(opts, 'root')) : null);
    this._start = getOwnOption(this.options, 'start') ?? 0;
    this._end = getOwnOption(this.options, 'end');
    if (!Number.isSafeInteger(this._start) || this._start < 0) {
      throw new RangeError('start must be a non-negative safe integer');
    }
    if (this._end !== undefined && this._end !== Infinity
      && (!Number.isSafeInteger(this._end) || this._end < this._start)) {
      throw new RangeError('end must be a safe integer at least as large as start, or Infinity');
    }
  }

  /**
   * Emit an HTTP error or send a bare error response.
   *
   * @param {number} status
   * @param {Error|object} [err]
   * @returns {void}
   */
  error(status, err) {
    if (this.listenerCount('error') > 0) {
      this.emit('error', createHttpError(status, err));
      return;
    }

    const res = this.res;
    const message = STATUS_CODES[status] || String(status);
    const document = createHtmlDocument('Error', escapeHtml(message));

    clearHeaders(res);

    const headers = getOwnOption(err, 'headers');
    if (headers && typeof headers === 'object') {
      setHeaders(res, headers);
    }

    res.statusCode = status;
    res.setHeader('Content-Type', 'text/html; charset=UTF-8');
    setContentLength(res, Buffer.byteLength(document));
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(document);
  }

  /**
   * @returns {boolean}
   */
  hasTrailingSlash() {
    return this._hasTrailingSlash;
  }

  /**
   * @returns {boolean}
   */
  isConditionalGET() {
    return this._conditionalGET;
  }

  /**
   * @returns {boolean}
   */
  isPreconditionFailure(etag, lastModified) {
    const status = this.res?.statusCode ?? 200;
    if ((status < 200 || status >= 300) && status !== 412) return false;

    const match = getOwnOption(this._headers, 'if-match');

    if (match) {
      if (!isAnyEtagValue(match) && !hasMatchingEtag(match, etag, false)) {
        return true;
      }
    } else {
      const unmodifiedSince = parseHttpDate(getOwnOption(this._headers, 'if-unmodified-since'));
      if (!Number.isNaN(unmodifiedSince)) {
        const timestamp = parseHttpDate(lastModified);
        if (timestamp > unmodifiedSince) {
          return true;
        }
      }
    }

    if (!isRevalidationMethod(this.req.method)) {
      const noneMatch = getOwnOption(this._headers, 'if-none-match');
      return Boolean(noneMatch && (isAnyEtagValue(noneMatch) || hasMatchingEtag(noneMatch, etag)));
    }

    return false;
  }

  /**
   * Remove entity headers for a 304 response.
   */
  removeContentHeaderFields() {
    const res = this.res;

    res.removeHeader('Content-Encoding');
    res.removeHeader('Content-Language');
    res.removeHeader('Content-Length');
    res.removeHeader('Content-Range');
    res.removeHeader('Content-Type');
  }

  /**
   * Respond with 304.
   */
  notModified() {
    debug('not modified');
    this.removeContentHeaderFields();
    this.res.statusCode = 304;
    this.res.end();
  }

  /**
   * Fail when headers were already sent before file handling.
   */
  headersAlreadySent() {
    debug('headers already sent');
    this.error(500, new Error('Can\'t set headers after they are sent.'));
  }

  /**
   * @returns {boolean}
   */
  isCachable() {
    const { statusCode } = this.res;
    return (statusCode >= 200 && statusCode < 300) || statusCode === 304;
  }

  /**
   * @param {NodeJS.ErrnoException} error
   */
  onStatError(error) {
    switch (error.code) {
      case 'ENAMETOOLONG':
      case 'ENOENT':
      case 'ENOTDIR':
        this.error(404, error);
        break;
      default:
        this.error(500, error);
        break;
    }
  }

  /**
   * @returns {boolean}
   */
  isFresh(etag, lastModified) {
    return isRevalidationMethod(this.req.method) && isFresh(this._headers, etag, lastModified);
  }

  /**
   * @returns {boolean}
   */
  isRangeFresh(etag, lastModified) {
    const ifRange = getOwnOption(this._headers, 'if-range');

    if (!ifRange) {
      return true;
    }

    const validator = singleHeaderValue(ifRange);
    if (typeof validator !== 'string') return false;
    if (validator.includes('"')) {
      etag = singleHeaderValue(etag);
      return typeof etag === 'string' && !etag.startsWith('W/') && validator.trim() === etag;
    }

    return parseHttpDate(lastModified) === parseHttpDate(validator);
  }

  /**
   * @param {string} targetPath
   */
  redirect(targetPath) {
    const res = this.res;

    if (this.listenerCount('directory') > 0) {
      this.emit('directory', res, targetPath);
      return;
    }

    if (this.hasTrailingSlash()) {
      this.error(403);
      return;
    }

    const location = encodeUrl(collapseLeadingSlashes(`${this.path}/`));
    const document = createHtmlDocument(
      'Redirecting',
      `Redirecting to ${escapeHtml(location)}`,
    );

    res.statusCode = 301;
    res.setHeader('Content-Type', 'text/html; charset=UTF-8');
    setContentLength(res, Buffer.byteLength(document));
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Location', location);
    res.end(document);
  }

  /**
   * Pipe the resolved file into the response.
   *
   * @param {NodeJS.WritableStream & import('node:http').ServerResponse} res
   * @returns {typeof res}
   */
  pipe(res) {
    const root = this._root;

    this.res = res;

    let filePath = decode(this.path);
    let relativePath = filePath;
    if (filePath === -1) {
      this.error(400);
      return res;
    }

    if (filePath.includes('\0')) {
      this.error(400);
      return res;
    }

    if (root !== null) {
      if (filePath) {
        filePath = normalize(`.${sep}${filePath}`);
      }

      relativePath = filePath;

      if (UP_PATH_REGEXP.test(filePath)) {
        debug('malicious path "%s"', filePath);
        this.error(403);
        return res;
      }

      filePath = normalize(join(root, filePath));
    } else {
      if (UP_PATH_REGEXP.test(filePath)) {
        debug('malicious path "%s"', filePath);
        this.error(403);
        return res;
      }

      relativePath = normalize(filePath);
      filePath = resolve(filePath);
    }

    if (containsDotFilePath(relativePath)) {
      debug('%s dotfile "%s"', this._dotfiles, filePath);
      switch (this._dotfiles) {
        case 'allow':
          break;
        case 'deny':
          this.error(403);
          return res;
        case 'ignore':
        default:
          this.error(404);
          return res;
      }
    }

    if (this._index.length > 0 && this.hasTrailingSlash()) {
      this.sendIndex(filePath);
      return res;
    }

    this.sendFile(filePath);
    return res;
  }

  /**
   * @param {string} filePath
   * @param {import('node:fs').Stats} stat
   */
  send(filePath, stat, streamPath = filePath) {
    const res = this.res;

    if (res.headersSent) {
      this.headersAlreadySent();
      return;
    }

    debug('pipe "%s"', filePath);

    if (this.trySendConditionalResponse(filePath, stat)) {
      return;
    }

    openFile(streamPath, stat, (openError, fd, openedStat) => {
      if (openError) {
        this.onStatError(openError);
        return;
      }

      this.sendOpenedFile(filePath, openedStat, fd);
    });
  }

  /**
   * @param {string} filePath
   * @param {import('node:fs').Stats} stat
   * @param {number} fd
   */
  sendOpenedFile(filePath, stat, fd) {
    const res = this.res;
    const req = this.req;

    if (!this.prepareFileHeaders(filePath, stat, fd)) {
      return;
    }

    const etag = this._etagValue;
    const lastModified = this._lastModifiedValue;

    if (this.isConditionalGET()) {
      if (this.isPreconditionFailure(etag, lastModified ?? stat.mtime.toUTCString())) {
        closeFile(fd);
        this.error(412);
        return;
      }

      if (this.isCachable() && this.isFresh(etag, lastModified)) {
        closeFile(fd);
        this.notModified();
        return;
      }
    }

    this.type(filePath);

    const rangeHeader = getOwnOption(this._headers, 'range');
    let offset = this._start;
    let len = stat.size;

    len = Math.max(0, len - offset);
    if (this._end !== undefined) {
      const bytes = this._end - offset + 1;
      if (len > bytes) {
        len = bytes;
      }
    }

    if (res.statusCode === 200 && req.method === 'GET' && this._acceptRanges && BYTES_RANGE_REGEXP.test(rangeHeader)) {
      let ranges = parseRange(len, rangeHeader, { combine: true });

      if (!this.isRangeFresh(etag, lastModified)) {
        debug('range stale');
        ranges = -2;
      }

      if (ranges === -1) {
        debug('range unsatisfiable');
        res.setHeader('Content-Range', contentRange('bytes', len));
        closeFile(fd);
        this.error(416, {
          headers: { 'Content-Range': res.getHeader('Content-Range') },
        });
        return;
      }

      if (ranges !== -2 && ranges.length === 1) {
        debug('range %o', ranges);
        res.statusCode = 206;
        res.setHeader('Content-Range', contentRange('bytes', len, ranges[0]));

        offset += ranges[0].start;
        len = ranges[0].end - ranges[0].start + 1;
      }
    }

    if (res.statusCode === 204 || res.statusCode === 205) {
      len = 0;
      res.removeHeader('Transfer-Encoding');
    }
    if (res.statusCode === 204) {
      res.removeHeader('Content-Length');
    } else {
      setContentLength(res, len);
    }

    if (req.method === 'HEAD' || res.statusCode === 304 || len === 0) {
      closeFile(fd);
      res.end();
      if (req.method !== 'HEAD') this.emit('end');
      return;
    }

    this.stream(filePath, offset, len, fd);
  }

  /**
   * @param {string} filePath
   * @param {import('node:fs').Stats} stat
   * @returns {boolean}
   */
  trySendConditionalResponse(filePath, stat) {
    if (!this.isConditionalGET() || this.listenerCount('headers') !== 0) {
      return false;
    }

    const res = this.res;
    const lastModified = this._lastModified
      ? res.getHeader('Last-Modified') || stat.mtime.toUTCString()
      : res.getHeader('Last-Modified');
    const etag = this._etag
      ? res.getHeader('ETag') || createStatEntityTag(stat)
      : res.getHeader('ETag');
    const preconditionFailure = this.isPreconditionFailure(etag, lastModified ?? stat.mtime.toUTCString());
    const fresh = !preconditionFailure && this.isCachable() && this.isFresh(etag, lastModified);

    if (!preconditionFailure && !fresh) {
      return false;
    }

    if (!this.prepareFileHeaders(filePath, stat)) {
      return true;
    }

    if (preconditionFailure) {
      this.error(412);
      return true;
    }

    this.notModified();
    return true;
  }

  /**
   * @param {string} filePath
   */
  sendFile(filePath) {
    let index = 0;
    const pathEndsWithSep = filePath[filePath.length - 1] === sep;

    debug('stat "%s"', filePath);
    fsStat(filePath, (error, stat) => {
      if (error && error.code === 'ENOENT' && !extname(filePath) && !pathEndsWithSep) {
        next(error);
        return;
      }

      if (error) {
        this.onStatError(error);
        return;
      }

      this.withinRoot(filePath, (rootError, contained, realPath) => {
        if (rootError) {
          this.onStatError(rootError);
          return;
        }

        if (!contained) {
          this.error(403);
          return;
        }

        if (stat.isDirectory()) {
          this.redirect(filePath);
          return;
        }

        if (pathEndsWithSep) {
          this.error(404);
          return;
        }

        this.send(filePath, stat, realPath);
      });
    });

    const next = (error) => {
      if (this._extensions.length <= index) {
        if (error) {
          this.onStatError(error);
        } else {
          this.error(404);
        }
        return;
      }

      const target = `${filePath}.${this._extensions[index++]}`;

      debug('stat "%s"', target);
      fsStat(target, (statError, stat) => {
        if (statError) {
          next(statError);
          return;
        }

        this.withinRoot(target, (rootError, contained, realPath) => {
          if (rootError) {
            this.onStatError(rootError);
            return;
          }

          if (!contained) {
            this.error(403);
            return;
          }

          if (stat.isDirectory()) {
            next();
            return;
          }

          this.send(target, stat, realPath);
        });
      });
    };
  }

  /**
   * @param {string} directoryPath
   */
  sendIndex(directoryPath) {
    let index = -1;

    const next = (error) => {
      index += 1;

      if (index >= this._index.length) {
        if (error) {
          this.onStatError(error);
        } else {
          this.error(404);
        }
        return;
      }

      const target = join(directoryPath, this._index[index]);

      debug('stat "%s"', target);
      fsStat(target, (statError, stat) => {
        if (statError) {
          next(statError);
          return;
        }

        this.withinRoot(target, (rootError, contained, realPath) => {
          if (rootError) {
            this.onStatError(rootError);
            return;
          }

          if (!contained) {
            this.error(403);
            return;
          }

          if (stat.isDirectory()) {
            next();
            return;
          }

          this.send(target, stat, realPath);
        });
      });
    };

    next();
  }

  /**
   * @param {string} filePath
   * @param {(error: NodeJS.ErrnoException | null, contained: boolean, realPath?: string) => void} callback
   */
  withinRoot(filePath, callback) {
    if (this._root === null) {
      callback(null, true, filePath);
      return;
    }

    this.getRealRoot((rootError, realRoot) => {
      if (rootError) {
        callback(rootError, false);
        return;
      }

      fsRealpath(filePath, (pathError, realPath) => {
        if (pathError) {
          callback(pathError, false);
          return;
        }

        callback(null, isSubpath(realRoot, realPath), realPath);
      });
    });
  }

  /**
   * @param {(error: NodeJS.ErrnoException | null, realRoot?: string) => void} callback
   */
  getRealRoot(callback) {
    if (this._root === null) {
      callback(null, undefined);
      return;
    }

    if (typeof this._realRoot === 'string') {
      callback(null, this._realRoot);
      return;
    }

    if (this._realRootCallbacks) {
      this._realRootCallbacks.push(callback);
      return;
    }

    this._realRootCallbacks = [callback];

    resolveRealRoot(this._root, (error, realRoot) => {
      const callbacks = this._realRootCallbacks;
      this._realRootCallbacks = undefined;

      if (!error) {
        this._realRoot = realRoot;
      }

      for (let i = 0; i < callbacks.length; i += 1) {
        callbacks[i](error, realRoot);
      }
    });
  }

  /**
   * @param {string} filePath
   * @param {number} offset
   * @param {number} len
   * @param {number} fd
   */
  stream(filePath, offset, len, fd) {
    const res = this.res;
    let stream;
    try {
      stream = createReadStream(filePath, this.createStreamOptions(offset, len, fd));
    } catch (error) {
      this.onFileSetupError(error, fd);
      return;
    }

    this.emit('stream', stream);
    stream.pipe(res, { end: false });

    const cleanup = () => {
      stream.destroy();
    };

    onFinished(res, cleanup);

    stream.on('error', error => {
      cleanup();
      this.onStatError(error);
    });

    stream.on('end', () => {
      if (stream.bytesRead !== len) {
        if (res.headersSent && this.listenerCount('error') === 0) {
          res.destroy();
        } else {
          this.onStatError(createChangedFileError());
        }
        return;
      }
      res.end();
      this.emit('end');
    });
  }

  /**
   * @param {string} filePath
   */
  type(filePath) {
    const res = this.res;

    if (res.getHeader('Content-Type')) {
      return;
    }

    const type = mime.contentType(extname(filePath)) || 'application/octet-stream';

    debug('content-type %s', type);
    res.setHeader('Content-Type', type);
  }

  prepareFileHeaders(filePath, stat, fd) {
    try {
      this.emit('file', filePath, stat);
      this.setHeader(filePath, stat);
      return true;
    } catch (error) {
      this.onFileSetupError(error, fd);
      return false;
    }
  }

  onFileSetupError(error, fd) {
    const reportError = () => {
      if (isError(error) && this.listenerCount('error') > 0) {
        this.emit('error', error);
      } else {
        this.error(500, { cause: error });
      }
    };
    if (fd === undefined) reportError();
    else fsClose(fd, reportError);
  }

  /**
   * @param {string} filePath
   * @param {import('node:fs').Stats} stat
   */
  setHeader(filePath, stat) {
    const res = this.res;

    this.emit('headers', res, filePath, stat);

    if (this._acceptRanges && !res.getHeader('Accept-Ranges')) {
      debug('accept ranges');
      res.setHeader('Accept-Ranges', 'bytes');
    }

    if (this._cacheControl && !res.getHeader('Cache-Control')) {
      debug('cache-control %s', this._cacheControlHeader);
      res.setHeader('Cache-Control', this._cacheControlHeader);
    }

    let lastModified = res.getHeader('Last-Modified');
    if (this._lastModified && !lastModified) {
      lastModified = stat.mtime.toUTCString();
      const modified = lastModified;
      debug('modified %s', modified);
      res.setHeader('Last-Modified', modified);
    }

    let etag = res.getHeader('ETag');
    if (this._etag && !etag) {
      etag = createStatEntityTag(stat);
      const value = etag;
      debug('etag %s', value);
      res.setHeader('ETag', value);
    }

    this._etagValue = etag;
    this._lastModifiedValue = lastModified;
  }

  createStreamOptions(start, len, fd) {
    const end = start + len - 1;

    if (this.options === EMPTY_OBJECT) {
      return {
        autoClose: true,
        end,
        fd,
        start,
      };
    }

    const options = {};

    for (const prop of Object.keys(this.options)) {
      options[prop] = this.options[prop];
    }

    options.autoClose = true;
    options.end = end;
    options.fd = fd;
    options.start = start;
    return options;
  }
}

function closeFile(fd) {
  fsClose(fd, () => {});
}

function isRevalidationMethod(method) {
  return method === 'GET' || method === 'HEAD' || method === 'QUERY';
}

function createCacheControlHeader(maxage, immutable) {
  const seconds = Math.floor(maxage / 1000);
  return immutable
    ? `public, max-age=${seconds}, immutable`
    : `public, max-age=${seconds}`;
}

function clearHeaders(res) {
  for (const header of res.getHeaderNames()) {
    res.removeHeader(header);
  }
}

function containsDotFilePath(value) {
  let start = 0;

  for (let i = 0; i <= value.length; i += 1) {
    if (i !== value.length && value[i] !== sep) {
      continue;
    }

    if (i - start > 1 && value[start] === '.') {
      return true;
    }

    start = i + 1;
  }

  return false;
}

function contentRange(type, size, range) {
  return `${type} ${range ? `${range.start}-${range.end}` : '*'}/${size}`;
}

function createChangedFileError() {
  const error = new Error('file changed after stat');
  error.code = 'ESTALE';
  return error;
}

function hasConditionalHeaders(headers) {
  return Boolean(
    getOwnOption(headers, 'if-match')
    || getOwnOption(headers, 'if-unmodified-since')
    || getOwnOption(headers, 'if-none-match')
    || getOwnOption(headers, 'if-modified-since'),
  );
}

function isSubpath(root, loc) {
  const rel = path.relative(root, loc);
  return rel === ''
    || (rel !== '..' && !rel.startsWith(`..${sep}`) && !path.isAbsolute(rel));
}

function isSameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino;
}

function openFile(filePath, expectedStat, callback) {
  fsOpen(filePath, 'r', (openError, fd) => {
    if (openError) {
      callback(openError);
      return;
    }

    fsFstat(fd, (statError, stat) => {
      if (statError) {
        closeFile(fd);
        callback(statError);
        return;
      }

      if (!isSameFile(expectedStat, stat)) {
        closeFile(fd);
        callback(createChangedFileError());
        return;
      }

      callback(null, fd, stat);
    });
  });
}

function createHttpError(status, err) {
  const error = isError(err)
    ? createError(status, err, { expose: false })
    : err
      ? createError(status, err)
      : createError(status);

  error.name = createStatusErrorName(status);
  return error;
}

function createStatusErrorName(status) {
  const message = STATUS_CODES[status] || 'Error';
  const name = message
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map(part => part[0].toUpperCase() + part.slice(1))
    .join('');

  return `${name || 'Http'}Error`;
}

function decode(filePath) {
  try {
    return decodeURIComponent(filePath);
  } catch {
    return -1;
  }
}

function normalizeList(value, name) {
  const list = Array.isArray(value)
    ? [...value]
    : value
      ? [value]
      : EMPTY_LIST;

  for (const item of list) {
    if (typeof item !== 'string') {
      throw new TypeError(`${name} must be array of strings or false`);
    }
  }

  return list;
}

function parseMaxAge(value) {
  if (typeof value === 'string') {
    value = parseDuration(value);
  } else {
    value = Number(value);
  }

  return Number.isNaN(value)
    ? 0
    : Math.min(Math.max(0, value), MAX_MAXAGE);
}

function parseDuration(value) {
  if (value.length > 100) {
    return Number.NaN;
  }

  const match = /^(-?(?:\d+(?:\.\d+)?|\.\d+))\s*(milliseconds?|msecs?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w|years?|yrs?|y)?$/i.exec(value);
  if (!match) {
    return Number.NaN;
  }

  const amount = Number(match[1]);
  const unit = (match[2] || 'ms').toLowerCase();

  switch (unit) {
    case 'years':
    case 'year':
    case 'yrs':
    case 'yr':
    case 'y':
      return amount * (365.25 * 24 * 60 * 60 * 1000);
    case 'weeks':
    case 'week':
    case 'w':
      return amount * (7 * 24 * 60 * 60 * 1000);
    case 'days':
    case 'day':
    case 'd':
      return amount * (24 * 60 * 60 * 1000);
    case 'hours':
    case 'hour':
    case 'hrs':
    case 'hr':
    case 'h':
      return amount * (60 * 60 * 1000);
    case 'minutes':
    case 'minute':
    case 'mins':
    case 'min':
    case 'm':
      return amount * (60 * 1000);
    case 'seconds':
    case 'second':
    case 'secs':
    case 'sec':
    case 's':
      return amount * 1000;
    default:
      return amount;
  }
}

function resolveRealRoot(root, callback) {
  const pending = pendingRealRoots.get(root);

  if (pending) {
    // The shared lookup completes in the first request's async context.
    pending.push(AsyncResource.bind(callback));
    return;
  }

  const callbacks = [callback];
  pendingRealRoots.set(root, callbacks);

  fsRealpath(root, (error, realRoot) => {
    // Share concurrent lookups, but resolve the current root for later requests.
    pendingRealRoots.delete(root);

    for (let i = 0; i < callbacks.length; i += 1) {
      callbacks[i](error, realRoot);
    }
  });
}

function setHeaders(res, headers) {
  for (const name of Object.keys(headers)) {
    res.setHeader(name, headers[name]);
  }
}
