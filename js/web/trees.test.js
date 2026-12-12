// The web build's reader of the opening trainer's built-in data: Cache Storage first, a fetch checked against
// index.json otherwise, another tag's entries deleted.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import { webTrees } from './trees.js';

const BASE = 'https://blundr.test/trees/opening-trees-2026-11/';
const bytes = s => new TextEncoder().encode(s);
const sha = u8 => createHash('sha256').update(u8).digest('hex');

/** A Cache Storage that is just a map. */
function fakeCaches() {
  const store = new Map();
  const cache = {
    async match(u) { const b = store.get(u); return b && new Response(b); },
    async put(u, r) { store.set(u, new Uint8Array(await r.arrayBuffer())); },
    async keys() { return [...store.keys()].map(url => ({ url })); },
    async delete(r) { return store.delete(r.url); },
  };
  return { store, open: async () => cache, delete: async () => true };
}

function site(files) {
  const log = [];
  const fetch = async url => {
    log.push(url);
    const rel = url.slice(BASE.length);
    if (rel === 'index.json') {
      return new Response(JSON.stringify({ openings: [{ files: Object.fromEntries(Object.entries(files).map(([f, b]) => [f, { file: f, sha256: sha(b) }])) }] }));
    }
    return files[rel] ? new Response(files[rel]) : new Response('', { status: 404 });
  };
  return { fetch, log };
}

test('a file is fetched once, checked and cached; the second read is from the cache', async () => {
  const files = { 'a.bin': bytes('one') }, s = site(files), caches = fakeCaches();
  const t = webTrees({ base: BASE, fetch: s.fetch, caches });
  assert.deepEqual(Object.keys((await t.index()).openings[0].files), ['a.bin']);
  assert.deepEqual([...await t.read('a.bin')], [...files['a.bin']]);
  assert.deepEqual([...await t.read('a.bin')], [...files['a.bin']]);
  assert.deepEqual(s.log, [BASE + 'index.json', BASE + 'a.bin']);
  assert.deepEqual([...caches.store.keys()], [BASE + 'a.bin']);
});

test('a file that does not match index.json is refused and not kept; a 404 is null', async () => {
  const s = site({ 'a.bin': bytes('one') }), caches = fakeCaches();
  const bad = async url => (url.endsWith('a.bin') ? new Response(bytes('two')) : s.fetch(url));
  const t = webTrees({ base: BASE, fetch: bad, caches });
  await t.index();
  await assert.rejects(t.read('a.bin'), /doesn't match/);
  assert.equal(caches.store.size, 0);
  assert.equal(await webTrees({ base: BASE, fetch: s.fetch, caches }).read('missing.bin'), null);
});

test('no index (offline, 404) is null; entries under another tag are deleted', async () => {
  const caches = fakeCaches();
  caches.store.set('https://blundr.test/trees/opening-trees-2026-10/a.bin', bytes('old'));
  caches.store.set(BASE + 'a.bin', bytes('new'));
  const t = webTrees({ base: BASE, fetch: async () => { throw new TypeError('offline'); }, caches });
  assert.equal(await t.index(), null);
  assert.deepEqual(await t.clean(), ['https://blundr.test/trees/opening-trees-2026-10/a.bin']);
  assert.deepEqual([...caches.store.keys()], [BASE + 'a.bin']);
});
