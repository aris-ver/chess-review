// The desktop's opening data: bundled folder first, then the kept copy, then the site (js/desktop/trees.js).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';

import { OpeningTrees, TreeMissing } from '../server/opening-trees.js';
import { desktopTrees } from './trees.js';

const dirs = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'blundr-trees-'));
  dirs.push(d);
  return d;
};
afterEach(() => { while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true }); });

const TAG = 'opening-trees-2026-11';
const BASE = 'https://site.test/trees';
const sha = b => createHash('sha256').update(b).digest('hex');
const A = Buffer.from('file a'), B = Buffer.from('file b');
const INDEX = { format: 1, tag: TAG, openings: [{ side: 'white', uci: ['e2e4'], files: {
  0: { file: 'a.0.bin', sha256: sha(A) }, strong: { file: 'a.strong.bin', sha256: sha(B) } } }] };
const SITE = { 'index.json': Buffer.from(JSON.stringify(INDEX)), 'a.0.bin': A, 'a.strong.bin': B };

/** A fake fetch serving SITE under BASE/TAG/; `calls` lists the files asked for. */
function fakeFetch(site = SITE) {
  const calls = [];
  const f = async url => {
    const rel = String(url).slice(`${BASE}/${TAG}/`.length);
    calls.push(rel);
    if (f.offline) throw new TypeError('fetch failed');
    const b = site[rel];
    return b ? new Response(b) : new Response('nope', { status: 404 });
  };
  f.calls = calls;
  return f;
}

const quiet = { warn() {}, info() {} };
function setup(over = {}) {
  const root = tmp(), bundled = join(tmp(), 'opening-trees');
  const fetch = over.fetch ?? fakeFetch();
  const t = desktopTrees({ bundled, root, tag: TAG, base: BASE, fetch, log: quiet, ...over });
  return { t, root, bundled, fetch, kept: join(root, TAG) };
}

test('a bundled folder with an index.json wins: nothing is fetched or kept', async () => {
  const { t, bundled, fetch, root } = setup();
  mkdirSync(bundled, { recursive: true });
  writeFileSync(join(bundled, 'index.json'), JSON.stringify(INDEX));
  writeFileSync(join(bundled, 'a.0.bin'), 'bundled a');
  assert.deepEqual(await t.index(), INDEX);
  assert.equal((await t.read('a.0.bin')).toString(), 'bundled a');
  assert.equal(await t.read('a.strong.bin'), null);           // listed but not in the folder: the plain null
  assert.deepEqual(fetch.calls, []);
  assert.equal(existsSync(join(root, TAG)), false);
});

test('first use fetches index.json and the one file, keeps both, and the next read touches no network', async () => {
  const { t, kept, fetch } = setup();
  assert.deepEqual(await t.index(), INDEX);
  assert.equal((await t.read('a.0.bin')).toString(), 'file a');
  assert.deepEqual(readdirSync(kept).sort(), ['a.0.bin', 'index.json']);
  fetch.calls.length = 0;
  fetch.offline = true;
  const again = desktopTrees({ bundled: join(kept, 'none'), root: join(kept, '..'), tag: TAG, base: BASE, fetch, log: quiet });
  assert.deepEqual(await again.index(), INDEX);
  assert.equal((await again.read('a.0.bin')).toString(), 'file a');
  assert.deepEqual(fetch.calls, []);
});

test('a read before the index has been asked for fetches the index first', async () => {
  const { t, fetch } = setup();
  assert.equal((await t.read('a.strong.bin')).toString(), 'file b');
  assert.deepEqual(fetch.calls, ['index.json', 'a.strong.bin']);
});

test('a wrong sha256 is refused and not kept', async () => {
  const { t, kept } = setup({ fetch: fakeFetch({ ...SITE, 'a.0.bin': Buffer.from('tampered') }) });
  await t.index();
  await assert.rejects(t.read('a.0.bin'), /doesn't match/);
  assert.deepEqual(readdirSync(kept), ['index.json']);
});

test('a kept file that no longer matches is fetched again', async () => {
  const { t, kept } = setup();
  await t.read('a.0.bin');
  writeFileSync(join(kept, 'a.0.bin'), 'half a fil');
  assert.equal((await t.read('a.0.bin')).toString(), 'file a');
});

test('offline with nothing kept: no index, a file read throws, and a later try works once online', async () => {
  const fetch = fakeFetch();
  fetch.offline = true;
  const { t, kept } = setup({ fetch });
  assert.equal(await t.index(), null);
  await assert.rejects(t.read('a.0.bin'));
  assert.equal(existsSync(kept), false);
  fetch.offline = false;
  assert.deepEqual(await t.index(), INDEX);
});

test('404s: no index; a file the site lacks is null', async () => {
  const none = setup({ fetch: fakeFetch({}) });
  assert.equal(await none.t.index(), null);
  const { t } = setup({ fetch: fakeFetch({ 'index.json': SITE['index.json'] }) });
  await t.index();
  assert.equal(await t.read('a.0.bin'), null);
});

test('a page that is not an index is not kept', async () => {
  const { t, kept } = setup({ fetch: fakeFetch({ 'index.json': Buffer.from('<html>') }) });
  assert.equal(await t.index(), null);
  assert.equal(existsSync(join(kept, 'index.json')), false);
});

test('only files the index lists are read: no path out of the folder', async () => {
  const { t, fetch } = setup();
  await t.index();
  fetch.calls.length = 0;
  assert.equal(await t.read('../x.bin'), null);
  assert.equal(await t.read('other.bin'), null);
  assert.deepEqual(fetch.calls, []);
});

test('clean removes the other tags folders and keeps this one', async () => {
  const { t, root, kept } = setup();
  await t.read('a.0.bin');
  mkdirSync(join(root, 'opening-trees-2026-10'));
  writeFileSync(join(root, 'opening-trees-2026-10', 'x.bin'), 'old');
  assert.deepEqual(await t.clean(), ['opening-trees-2026-10']);
  assert.deepEqual(readdirSync(root), [TAG]);
  assert.ok(existsSync(join(kept, 'a.0.bin')));
  rmSync(root, { recursive: true });
  assert.deepEqual(await t.clean(), []);                      // no folder at all is fine
});

test('under OpeningTrees: offline with nothing kept the trainer sees no tree, and TreeMissing for a file', async () => {
  const fetch = fakeFetch();
  fetch.offline = true;
  const { t } = setup({ fetch });
  const trees = new OpeningTrees(t);
  assert.equal(await trees.has(['e2e4'], 'white'), false);
  await assert.rejects(trees.load('a.0.bin'), TreeMissing);
});
