/*!
 * express
 * Copyright(c) 2009-2013 TJ Holowaychuk
 * Copyright(c) 2013 Roman Shtylman
 * Copyright(c) 2014-2015 Douglas Christopher Wilson
 * MIT Licensed
 */

/**
 * Module dependencies.
 * @private
 */

import createDebug from "#lib/utils/debug";
import { getOwnOption } from "#lib/utils/options";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url)
const debug = createDebug("express:view")

/**
 * Module variables.
 * @private
 */

const dirname = path.dirname;
const basename = path.basename;
const extname = path.extname;
const isAbsolute = path.isAbsolute;
const join = path.join;
const relative = path.relative;
const resolve = path.resolve;

/**
 * Initialize a new `View` with the given `name`.
 *
 * Options:
 *
 *   - `defaultEngine` the default template engine name
 *   - `engines` template engine require() cache
 *   - `root` root path for view lookup
 *
 * @param {string} name
 * @param {object} options
 * @public
 */

class View {
  constructor(name, options) {
    const opts = options || {};

    const engines = getOwnOption(opts, "engines");

    this.defaultEngine = getOwnOption(opts, "defaultEngine");
    this.ext = extname(name);
    this.name = name;
    this.root = getOwnOption(opts, "root");

    if (!this.ext && !this.defaultEngine) {
      throw new Error('No default engine was specified and no extension was provided.');
    }

    let fileName = name;

    if (!this.ext) {
      // get extension from default engine name
      this.ext = this.defaultEngine[0] !== '.'
        ? '.' + this.defaultEngine
        : this.defaultEngine;

      fileName += this.ext;
    }

    if (!engines[this.ext]) {
      // load engine
      const mod = this.ext.slice(1);
      debug('require "%s"', mod)

      // default engine export
      const engine = loadEngine(mod);
      const defaultExport = getOwnOption(engine, "default");
      const fn = getOwnOption(engine, "__express")
        || getOwnOption(defaultExport, "__express");

      if (typeof fn !== 'function') {
        throw new Error('Module "' + mod + '" does not provide a view engine.')
      }

      engines[this.ext] = fn
    }

    // store loaded engine
    this.engine = engines[this.ext];

    // lookup path
    this.path = this.lookup(fileName);
  }

  /**
   * Lookup view by the given `name`
   *
   * @param {string} name
   * @private
   */

  lookup(name) {
    let path;
    const roots = [].concat(this.root);

    debug('lookup "%s"', name);

    for (let i = 0; i < roots.length && !path; i++) {
      const root = resolve(roots[i]);
      const realRoot = tryRealpath(root);
      if (!realRoot) {
        continue;
      }

      // resolve the path
      const loc = isAbsolute(name)
        ? name
        : resolve(root, name);
      if (!isSubpath(root, loc)) {
        continue;
      }

      const dir = dirname(loc);
      const file = basename(loc);

      // resolve the file
      path = this.resolve(dir, file);
      if (path) {
        const realPath = tryRealpath(path);

        if (!realPath || !isSubpath(realRoot, realPath)) {
          path = undefined;
          continue;
        }

        path = realPath;
      }
    }

    return path;
  }

  /**
   * Render with the given options.
   *
   * @param {object} options
   * @param {function} callback
   * @private
   */

  render(options, callback) {
    let sync = true;
    debug('render "%s"', this.path);

    // render, normalizing sync callbacks
    this.engine(this.path, options, function onRender(...args) {
      if (!sync) {
        return callback.call(this, ...args);
      }

      queueMicrotask(() => callback.call(this, ...args));
    });

    sync = false;
  }

  /**
   * Resolve the file within the given directory.
   *
   * @param {string} dir
   * @param {string} file
   * @private
   */

  resolve(dir, file) {
    const ext = this.ext;

    // <path>.<ext>
    let path = join(dir, file);
    let stat = tryStat(path);

    if (stat && stat.isFile()) {
      return path;
    }

    // <path>/index.<ext>
    path = join(dir, basename(file, ext), 'index' + ext);
    stat = tryStat(path);

    if (stat && stat.isFile()) {
      return path;
    }
  }
}

export default View;

function loadEngine(mod) {
  try {
    return require(mod);
  } catch (err) {
    const internalModulePath = new URL(`./${mod}.js`, import.meta.url);

    if (!isModuleNotFoundError(err, mod) || !fs.existsSync(internalModulePath)) {
      throw err;
    }

    return require(`./${mod}.js`);
  }
}

function isModuleNotFoundError(err, mod) {
  return err && err.code === 'MODULE_NOT_FOUND' && err.message.includes(`'${mod}'`);
}

/**
 * Return a stat, maybe.
 *
 * @param {string} path
 * @return {fs.Stats}
 * @private
 */

function tryStat(path) {
  debug('stat "%s"', path);

  try {
    return fs.statSync(path, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

function isSubpath(root, loc) {
  const rel = relative(root, loc);
  return rel === ''
    || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !isAbsolute(rel));
}

function tryRealpath(path) {
  try {
    return fs.realpathSync.native(path);
  } catch {
    // Native realpath can be unavailable on musl systems without procfs.
  }
  try {
    return fs.realpathSync(path);
  } catch {
    return undefined;
  }
}
