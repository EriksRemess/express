import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import db from 'mime-db';
import reference from 'mime-types';
import mime from '#lib/utils/mime';
import data from '../lib/utils/mime-data.json' with { type: 'json' };

describe('MIME lookup', () => {
  it('resolves extensions, dotfiles and filenames case-insensitively', () => {
    assert.equal(mime.lookup('js'), 'text/javascript');
    assert.equal(mime.lookup('.MP4'), 'video/mp4');
    assert.equal(mime.lookup('assets/archive.tar.GZ'), 'application/gzip');
    assert.equal(mime.lookup('assets/json'), false);
  });

  it('rejects unknown extensions and inherited keys', () => {
    for (const value of [null, 42, '', 'file.', 'unknown-ext', '__proto__', 'constructor']) {
      assert.equal(mime.lookup(value), false);
      assert.equal(mime.contentType(value), false);
    }
  });

  it('adds defaults without rewriting supplied types or parameters', () => {
    assert.equal(mime.contentType('.JSON'), 'application/json; charset=utf-8');
    assert.equal(mime.contentType('application/news-groupinfo'), 'application/news-groupinfo; charset=us-ascii');
    assert.equal(mime.contentType('Text/Custom; foo="a;b"'), 'Text/Custom; foo="a;b"; charset=utf-8');
    assert.equal(mime.contentType('text/plain; charset=latin1'), 'text/plain; charset=latin1');
    assert.equal(mime.contentType('image/png'), 'image/png');
  });

  it('respects existing charset parameters regardless of case or spacing', () => {
    for (const value of [
      'text/plain; CHARSET=iso-8859-1',
      'application/json; profile="a;b"; Charset = "utf-16"',
    ]) {
      assert.equal(mime.contentType(value), value);
    }
  });

  it('ignores charset text in subtypes, unrelated parameters and quoted strings', () => {
    for (const value of [
      'text/charset-example',
      'application/json; x-charset=utf-16',
      'text/plain; note="a\\";charset=latin1"',
    ]) {
      assert.equal(mime.contentType(value), value + '; charset=utf-8');
    }
  });

  it('matches the preferred extensions and charset defaults of the build dependencies', () => {
    const extensions = new Set([...Object.keys(reference.types), ...Object.keys(data.types)]);
    const types = new Set([...Object.keys(db), ...Object.keys(data.charsets)]);
    for (const extension of extensions) {
      assert.equal(mime.lookup(extension), reference.lookup(extension), extension);
    }
    for (const type of types) {
      assert.equal(mime.contentType(type), reference.contentType(type), type);
    }
  });
});
