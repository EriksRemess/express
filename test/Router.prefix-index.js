import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import Router from '#lib/router/index';

function pad(router, middleware = false) {
  for (let i = 0; i < 16; i++) {
    router[middleware ? 'use' : 'get'](`/unrelated/${i}/:id`, (req, res) => {
      res.end('wrong prefix');
    });
  }
}

function dispatch(router, url, method = 'GET') {
  return new Promise((resolve, reject) => {
    router.handle({ url, method }, { end: resolve }, err => err ? reject(err) : resolve('missing'));
  });
}

describe('literal prefixes in dynamic route indexes', () => {
  it('matches the first, middle and last registered prefixes', async () => {
    const router = Router();
    for (let i = 0; i < 16; i++) {
      router.get(`/items/${i}/:id`, (req, res) => res.end([i, req.params.id]));
    }
    for (const i of [0, 7, 15]) {
      assert.deepEqual(await dispatch(router, `/items/${i}/hello%20world`), [i, 'hello world']);
    }
  });

  it('preserves duplicate prefixes, parameter callbacks and next(route) order', async () => {
    const router = Router();
    const hits = [];
    pad(router);
    router.param('id', (req, res, next, id) => { hits.push(id); next(); });
    router.get('/items/:id/first', (req, res) => res.end('wrong suffix'));
    router.get('/items/:id/last', (req, res, next) => { hits.push('first'); next('route'); });
    router.get('/items/:id/last', (req, res) => res.end({ hits, params: { ...req.params } }));
    assert.deepEqual(await dispatch(router, '/items/hello%20world/last'), {
      hits: ['hello world', 'first'], params: { id: 'hello world' },
    });
  });

  it('reselects prefixes after URL and method rewrites', async () => {
    const router = Router();
    pad(router);
    router.post('/new/:id', (req, res) => res.end('earlier route'));
    router.get('/old/:id', (req, res, next) => { req.url = '/new/42'; req.method = 'POST'; next(); });
    router.get('/new/:id', (req, res) => res.end('wrong method'));
    router.post('/new/:id', (req, res) => res.end(req.params.id));
    assert.equal(await dispatch(router, '/old/7'), '42');
  });

  it('matches required literal endings in order across prefixes and URL rewrites', async () => {
    const router = Router();
    for (let i = 0; i < 16; i++) {
      router.get(`/items/:id/action-${i}`, (req, res) => res.end([i, req.params.id]));
    }
    router.get('/items/:id/go', (req, res, next) => next('route'));
    router.get('/items/:id/go', (req, res, next) => { req.url = '/items/nested/a%2Fb/Go'; next(); });
    router.get('/items/nested/:id/go', (req, res) => res.end(req.params.id));
    assert.deepEqual(await dispatch(router, '/items/hello%20world/AcTion-15/'), [15, 'hello world']);
    assert.equal(await dispatch(router, '/items/42/go'), 'a/b');
    assert.equal(await dispatch(router, '/items/%FF/no-such-action'), 'missing');
    await assert.rejects(dispatch(router, '/items/%FF/action-0'), { status: 400 });
  });

  it('skips unrelated literal endings when the first segment is a parameter', async t => {
    const router = Router();
    for (let i = 0; i < 32; i++) {
      router.get(`/:tenant/action-${i}`, (req, res) => res.end([i, req.params.tenant]));
    }
    const matches = router.stack.map(layer => t.mock.method(layer, 'match'));
    assert.deepEqual(await dispatch(router, '/a%2Fb/AcTion-31/'), [31, 'a/b']);
    assert.equal(matches.reduce((sum, match) => sum + match.mock.callCount(), 0), 1);
    assert.equal(await dispatch(router, '/%FF/action-310'), 'missing');
    await assert.rejects(dispatch(router, '/%FF/action-0'), { status: 400 });
  });

  it('keeps parameter-first endings in order with prefixed routes and wildcards', async () => {
    const router = Router({ strict: true, caseSensitive: true });
    const hits = [];
    pad(router);
    router.get('/:tenant/:id/View', (req, res, next) => { hits.push(req.params.tenant); next('route'); });
    router.get('/docs/:id/View', (req, res, next) => { hits.push(req.params.id); next(); });
    router.get('/*parts/View', (req, res) => res.end([...hits, req.params.parts]));
    assert.deepEqual(await dispatch(router, '/docs/42/View'), ['docs', '42', ['docs', '42']]);
    assert.equal(await dispatch(router, '/docs/42/view'), 'missing');
    assert.equal(await dispatch(router, '/docs/42/View/'), 'missing');
  });

  for (const prefix of ['/items/:id', '/:id', '/items/:id/:section']) {
    it(`skips unrelated middle segments after ${prefix}`, async () => {
      const router = Router();
      let attempts = 0;
      for (let i = 0; i < 32; i++) {
        router.get(`${prefix}/action-${i}/:detail`, (req, res) => {
          res.end([i, req.params.id, req.params.detail]);
        });
        const layer = router.stack.at(-1);
        const match = layer.match;
        layer.match = function (...args) {
          attempts++;
          return match.apply(this, args);
        };
      }
      const base = prefix.replace(':id', 'a%2Fb').replace(':section', 'books');
      assert.deepEqual(await dispatch(router, `${base}/AcTion-31/hello%20world/`), [31, 'a/b', 'hello world']);
      assert.equal(attempts, 1);
      assert.equal(await dispatch(router, `${base}/action-310/%FF`), 'missing');
      await assert.rejects(dispatch(router, `${base}/action-0/%FF`), { status: 400 });
    });
  }

  it('merges middle, prefix and tail matches in order across URL rewrites', async () => {
    const router = Router();
    const hits = [];
    pad(router);
    router.get('/:tenant/:id/view/:page', (req, res, next) => { hits.push('view'); next('route'); });
    router.use('/docs/:id', (req, res, next) => { hits.push(req.url); next(); });
    router.get('/docs/:id/:action/one', (req, res, next) => { hits.push('one'); next(); });
    router.get('/docs/:id/edit/:page', (req, res) => res.end('earlier'));
    router.get('/docs/:id/view/:page', (req, res, next) => { req.url = '/docs/42/edit/two'; next(); });
    router.get('/docs/:id/view/:page', (req, res) => res.end('stale'));
    router.get('/docs/:id/edit/:page', (req, res) => res.end([...hits, req.params.page]));
    assert.deepEqual(await dispatch(router, '/docs/42/view/one'), ['view', '/view/one', 'one', 'two']);
  });

  it('checks different depths under one prefix and preserves loose trailing slashes', async () => {
    const router = Router();
    const hits = [];
    pad(router);
    router.get('/p/:a/:b/view/:id', (req, res, next) => { hits.push('deep'); next(); });
    router.get('/p/:a/list/:b/:id', (req, res) => res.end([...hits, req.params.id]));
    router.get('/p/:a/list/', (req, res) => res.end('list'));
    assert.deepEqual(await dispatch(router, '/p/x/list/view/42'), ['deep', '42']);
    assert.equal(await dispatch(router, '/p/x/list'), 'list');
    assert.equal(await dispatch(router, '/p/x/list/'), 'list');
  });

  it('keeps variable-width and escaped patterns alongside strict middle segments', async () => {
    const router = Router({ strict: true, caseSensitive: true });
    pad(router);
    for (const [pattern, url] of [
      ['/p/*parts/view/:id', '/p/a/b/view/1'],
      ['/p/:name{/:extra}/edit/:id', '/p/a/b/edit/2'],
      ['/p/:"name/with/slashes"/read/:id', '/p/a/read/3'],
      ['/p/:name/escaped\\+/:id', '/p/a/escaped+/4'],
      ['/p//:name/save/:id', '/p//a/save/5'],
      ['/p/:name/Save/:id', '/p/a/Save/6'],
    ]) {
      router.get(pattern, (req, res) => res.end(req.params.id));
      assert.equal(await dispatch(router, url), url.at(-1));
    }
    assert.equal(await dispatch(router, '/p/a/save/6'), 'missing');
    assert.equal(await dispatch(router, '/p/a/Save/6/'), 'missing');
  });

  it('keeps optional endings and middleware between groups of required endings', async () => {
    const router = Router({ strict: true, caseSensitive: true });
    for (let i = 0; i < 16; i++) {
      router.get(`/p/:id/A${i}`, (req, res) => res.end(req.params.id));
    }
    router.get('/p/:id{/tail}', (req, res) => res.end('optional'));
    router.use('/p/:id/mount', (req, res) => res.end(req.url));
    for (let i = 0; i < 16; i++) {
      router.get(`/p/*parts/B${i}`, (req, res) => res.end(req.params.parts));
    }
    assert.equal(await dispatch(router, '/p/x/A15'), 'x');
    assert.equal(await dispatch(router, '/p/x/a15'), 'missing');
    assert.equal(await dispatch(router, '/p/x/A15/'), 'missing');
    assert.equal(await dispatch(router, '/p/x'), 'optional');
    assert.equal(await dispatch(router, '/p/x/mount/child'), '/child');
    assert.deepEqual(await dispatch(router, '/p/x/y/B15'), ['x', 'y']);
  });

  it('merges candidates with and without a literal ending in registration order', async () => {
    const router = Router();
    const hits = [];
    for (let i = 0; i < 16; i++) {
      router.get(`/items/:id/action-${i}`, (req, res, next) => { hits.push(i); next('route'); });
      if (i === 3 || i === 12) {
        router.use('/items/:id', (req, res, next) => { hits.push('mount-' + i); next(); });
      }
    }
    router.get('/items/*rest', (req, res) => res.end(hits));
    assert.deepEqual(await dispatch(router, '/items/x/action-9'), ['mount-3', 9, 'mount-12']);
  });

  for (const prefix of ['/items', '']) {
    it(`skips unrelated ${prefix}/:id/action-N mounts for exact and child requests`, async t => {
      const router = Router();
      for (let i = 0; i < 32; i++) {
        router.use(`${prefix}/:id/action-${i}`, (req, res) => {
          res.end([i, req.params.id, req.baseUrl, req.url]);
        });
      }
      const matches = router.stack.map(layer => t.mock.method(layer, 'match'));
      const base = `${prefix}/a%2Fb/Action-31`;
      for (const suffix of ['', '/', '/child?q=1']) {
        assert.deepEqual(await dispatch(router, base + suffix), [31, 'a/b', base, suffix || '/']);
      }
      assert.equal(matches.reduce((sum, match) => sum + match.mock.callCount(), 0), 3);
      assert.equal(await dispatch(router, `${prefix}/%FF/action-310/child`), 'missing');
      await assert.rejects(dispatch(router, `${prefix}/%FF/action-0/child`), { status: 400 });
    });
  }

  it('skips routes requiring a child segment even when middleware ends at the same literal', async t => {
    const router = Router();
    pad(router);
    for (let i = 0; i < 8; i++) {
      router.get(`/items/:id/view/:page-${i}`, (req, res) => res.end(i));
    }
    const matches = router.stack.slice(-8).map(layer => t.mock.method(layer, 'match'));
    router.use('/items/:id/view/', (req, res, next) => { req.mounted = req.baseUrl; next(); });
    router.use('/items/:id/view', (req, res) => res.end([req.mounted, req.url]));
    assert.deepEqual(await dispatch(router, '/items/42/view'), ['/items/42/view', '/']);
    assert.deepEqual(await dispatch(router, '/items/42/view/'), ['/items/42/view', '/']);
    assert.equal(matches.reduce((sum, match) => sum + match.mock.callCount(), 0), 0);
    assert.equal(await dispatch(router, '/items/42/view/page-7'), 7);
  });

  it('restores mount state and reselects indexed middleware after a child URL rewrite', async () => {
    const router = Router({ caseSensitive: true });
    const hits = [];
    pad(router, true);
    router.use('/:tenant/:id/View', (req, res, next) => {
      hits.push([req.baseUrl, req.url]);
      req.url = '/new?x=1';
      next();
    });
    router.use('/docs/:id/View/old', (req, res) => res.end('stale'));
    router.use('/docs/:id/View/:page', (req, res, next) => {
      hits.push([req.baseUrl, req.url, req.params.page]);
      next();
    });
    router.get('/docs/:id/View/new', (req, res) => res.end([...hits, [req.baseUrl, req.url, req.originalUrl]]));
    assert.deepEqual(await dispatch(router, '/docs/42/View/old'), [
      ['/docs/42/View', '/old'],
      ['/docs/42/View/new', '/?x=1', 'new'],
      ['', '/docs/42/View/new?x=1', '/docs/42/View/old'],
    ]);
    assert.equal(await dispatch(router, '/docs/42/view/old'), 'missing');
  });

  it('keeps overlapping dynamic and static mounts in registration order', async () => {
    const router = Router();
    const hits = [];
    pad(router, true);
    for (const path of ['/items/:id', '/items', '/items/*parts']) {
      router.use(path, (req, res, next) => {
        hits.push([path, req.baseUrl, req.url, { ...req.params }]);
        next();
      });
    }
    router.get('/items/:id/child', (req, res) => res.end(hits));
    assert.deepEqual(await dispatch(router, '/items/42/child?q=1'), [
      ['/items/:id', '/items/42', '/child?q=1', { id: '42' }],
      ['/items', '/items', '/42/child?q=1', {}],
      ['/items/*parts', '/items/42/child', '/?q=1', { parts: ['42', 'child'] }],
    ]);
  });

  it('does not skip decoding failures on a matching prefix', async () => {
    const router = Router();
    pad(router);
    router.get('/items/:id', (req, res) => res.end('unexpected'));
    await assert.rejects(dispatch(router, '/items/%FF'), { status: 400, message: "Failed to decode param '%FF'" });
    assert.equal(await dispatch(router, '/other/%FF'), 'missing');
  });

  it('keeps patterns without a required prefix as scan barriers', async () => {
    for (const path of ['/:id', '{/items}/:id', ['/items/:id', '/:id'], /^\/([^/]+)$/]) {
      const router = Router();
      pad(router);
      router.get(path, (req, res) => res.end('matched'));
      pad(router);
      assert.equal(await dispatch(router, '/value'), 'matched');
    }
  });

  it('sees dynamic routes registered after dispatch', async () => {
    const router = Router();
    pad(router);
    assert.equal(await dispatch(router, '/new/42'), 'missing');
    router.get('/new/:id', (req, res) => res.end(req.params.id));
    assert.equal(await dispatch(router, '/new/42'), '42');
  });

  it('preserves matches as groups grow and their prefix distribution changes', async () => {
    const router = Router();
    for (let i = 0; i < 16; i++) {
      router.get(`/items/:id/action-${i}`, (req, res) => res.end(i));
      assert.equal(await dispatch(router, `/items/42/action-${i}`), i);
    }
    for (let i = 0; i < 16; i++) {
      router.get(`/other/${i}/:id`, (req, res) => res.end(req.params.id));
      assert.equal(await dispatch(router, `/other/${i}/42`), '42');
    }
    assert.equal(await dispatch(router, '/items/42/action-0'), 0);
    assert.equal(await dispatch(router, '/items/42/action-15'), 15);
    router.get('/items/:id/last', (req, res) => res.end('last'));
    assert.equal(await dispatch(router, '/items/42/last'), 'last');
    router.get('/new/:id', (req, res) => res.end(req.params.id));
    assert.equal(await dispatch(router, '/new/42'), '42');
    assert.equal(await dispatch(router, '/items/42/action-0'), 0);
  });

  it('sees routes appended while an asynchronous handler is running', async () => {
    const router = Router();
    pad(router);
    router.get('/old/:id', async (req, res, next) => {
      await Promise.resolve();
      router.get('/new/:id', (req, res) => res.end(req.params.id));
      req.url = '/new/42';
      next();
    });
    assert.equal(await dispatch(router, '/old/7'), '42');
  });

  it('preserves implicit HEAD and collects OPTIONS across dynamic matches', async () => {
    const router = Router();
    pad(router);
    router.get('/items/:id', (req, res) => res.end('get'));
    router.post('/items/:id', (req, res) => res.end('post'));
    assert.equal(await dispatch(router, '/items/42', 'HEAD'), 'get');

    const headers = {};
    const body = await new Promise((resolve, reject) => {
      router.handle({ url: '/items/42', method: 'OPTIONS' }, {
        setHeader(name, value) { headers[name] = value; },
        getHeader(name) { return headers[name]; },
        end: resolve,
      }, err => reject(err || new Error('missing OPTIONS response')));
    });
    assert.equal(body, 'GET, HEAD, POST');
    assert.equal(headers.Allow, body);
  });

  for (const strict of [false, true]) {
    for (const caseSensitive of [false, true]) {
      it(`retains dynamic path semantics with strict=${strict}, caseSensitive=${caseSensitive}`, async () => {
        const cases = [
          ['/Items/:id', '/Items/42', { id: '42' }],
          ['/Items/:id', '/ItemsX/42', 'missing'],
          ['/Items/:id', '/items/42', caseSensitive ? 'missing' : { id: '42' }],
          ['/Items/:id', '/Items/42/', strict ? 'missing' : { id: '42' }],
          ['/Items/:id', '/Items/42//', 'missing'],
          ['/Items/ab:id', '/Items/abc', { id: 'c' }],
          ['/Items/{foo}/:id', '/Items//42', { id: '42' }],
          ['/Items/name{.:ext}', '/Items/name', {}],
          ['/Items/name{.:ext}', '/Items/name.txt', { ext: 'txt' }],
          ['/Items\\+/:id', '/Items+/42', { id: '42' }],
          ['/Items/\\:literal/:id', '/Items/:literal/42', { id: '42' }],
          ['/Items/:"quoted name"', '/Items/42', { 'quoted name': '42' }],
          ['/Items/*parts', '/Items/a%2Fb/c', { parts: ['a/b', 'c'] }],
          ['//:id', '//42', { id: '42' }],
          ['/σ/:id', '/ς/42', caseSensitive ? 'missing' : { id: '42' }],
          ['/k/:id', '/K/42', 'missing'],
        ];
        for (const [path, url, expected] of cases) {
          const router = Router({ strict, caseSensitive });
          pad(router);
          router.get(path, (req, res) => res.end({ ...req.params }));
          assert.deepEqual(await dispatch(router, url), expected, `${path}: ${url}`);
        }
      });
    }
  }
});
