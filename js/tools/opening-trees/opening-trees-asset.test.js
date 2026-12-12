import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { TREES_TAG } from '../../desktop/paths.js';
import { ASSET, DOWNLOAD_URL, SHA256, STAMP, TAG, ensureTrees, isPlaceholder, packTar, packTrees, readTar }
  from '../../../scripts/opening_trees_asset.js';

const sha = b => createHash('sha256').update(b).digest('hex');
const tmp = () => mkdtempSync(join(tmpdir(), 'trees-asset-'));
const ENTRIES = [
  { name: 'opening-trees/index.json', data: Buffer.from('{"format":1,"tag":"x"}\n') },
  { name: 'opening-trees/w-danish.1200.bin', data: Buffer.alloc(1000, 7) },
  { name: 'opening-trees/b-caro-kann-defense.strong.bin', data: Buffer.alloc(512, 9) },    // an exact block
  { name: 'opening-trees/w-empty.0.bin', data: Buffer.alloc(0) },
];

/** A fake fetch serving `body` at the asset's URL: returns {fetch, calls}. */
function serving(body, status = 200) {
  const calls = [];
  const fetch = async (url, opts) => {
    calls.push({ url, opts });
    return { ok: status === 200, status, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length) };
  };
  return { fetch, calls };
}
const quiet = () => {};

test('names agree: the asset module, paths.js and the placeholder', () => {
  assert.equal(TAG, TREES_TAG);
  assert.equal(ASSET, `${TAG}.tar`);
  assert.equal(DOWNLOAD_URL, `https://github.com/aris-ver/chess-review/releases/download/${TAG}/${ASSET}`);
  assert.equal(isPlaceholder('0'.repeat(64)), false);
  if (!isPlaceholder()) assert.match(SHA256, /^[0-9a-f]{64}$/);
});

test('ustar round trip, and the header is a real one', () => {
  const tar = packTar(ENTRIES);
  assert.equal(tar.length % 512, 0);
  assert.equal(tar.toString('latin1', 257, 262), 'ustar');
  const back = readTar(tar);
  assert.deepEqual(back.map(f => f.name), ENTRIES.map(f => f.name));
  for (let i = 0; i < back.length; i++) assert.ok(back[i].data.equals(ENTRIES[i].data), ENTRIES[i].name);
  assert.ok(packTar(ENTRIES).equals(tar), 'deterministic');
  assert.throws(() => readTar(Buffer.concat([tar.subarray(0, 100), Buffer.from('x'), tar.subarray(101)])), /checksum/);
  assert.throws(() => readTar(tar.subarray(0, 700)), /cut-off/);
  assert.throws(() => readTar(tar.subarray(0, 2000)), /cut off/);
  assert.throws(() => packTar([{ name: 'a'.repeat(101), data: Buffer.alloc(1) }]), /100 bytes/);
});

test('ensureTrees: downloads, checks, extracts flat, stamps; the second call fetches nothing', async () => {
  const dir = tmp();
  try {
    const tar = packTar(ENTRIES), { fetch, calls } = serving(tar);
    const out = await ensureTrees({ dir, fetch, sha: sha(tar), log: quiet });
    assert.equal(out, join(dir, TAG));
    assert.deepEqual(readdirSync(out).sort(), ['.sha256', 'b-caro-kann-defense.strong.bin', 'index.json', 'w-danish.1200.bin', 'w-empty.0.bin']);
    assert.ok(readFileSync(join(out, 'w-danish.1200.bin')).equals(ENTRIES[1].data));
    assert.equal(readFileSync(join(out, STAMP), 'utf8').trim(), sha(tar));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, DOWNLOAD_URL);
    assert.equal(await ensureTrees({ dir, fetch, sha: sha(tar), log: quiet }), out);
    assert.equal(calls.length, 1, 'a stamped folder is not fetched again');
    assert.ok(!existsSync(`${out}.tmp`));
    // a new asset (another SHA) replaces the folder, files of the old one included
    const tar2 = packTar(ENTRIES.slice(0, 2)), two = serving(tar2);
    await ensureTrees({ dir, fetch: two.fetch, sha: sha(tar2), log: quiet });
    assert.equal(two.calls.length, 1);
    assert.deepEqual(readdirSync(out).sort(), ['.sha256', 'index.json', 'w-danish.1200.bin']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('ensureTrees: a token is sent when GH_TOKEN is set', async () => {
  const dir = tmp();
  try {
    const tar = packTar(ENTRIES), { fetch, calls } = serving(tar);
    await ensureTrees({ dir, fetch, sha: sha(tar), log: quiet, token: 'tok' });
    assert.equal(calls[0].opts.headers.Authorization, 'Bearer tok');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('ensureTrees: a refused token is dropped (the asset is public)', async () => {
  const dir = tmp();
  try {
    const tar = packTar(ENTRIES), seen = [];
    const fetch = async (url, opts) => {
      seen.push(opts.headers.Authorization);
      return opts.headers.Authorization ? { ok: false, status: 403 } : { ok: true, status: 200, arrayBuffer: async () => tar.buffer.slice(tar.byteOffset, tar.byteOffset + tar.length) };
    };
    assert.ok(await ensureTrees({ dir, fetch, sha: sha(tar), log: quiet, token: 'bad' }));
    assert.deepEqual(seen, ['Bearer bad', undefined]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('ensureTrees: a wrong SHA fails and leaves nothing behind', async () => {
  const dir = tmp();
  try {
    const tar = packTar(ENTRIES), { fetch } = serving(tar);
    await assert.rejects(ensureTrees({ dir, fetch, sha: 'a'.repeat(64), log: quiet }), /SHA-256/);
    assert.ok(!existsSync(join(dir, TAG)) && !existsSync(join(dir, `${TAG}.tmp`)));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('ensureTrees: a tar with a path outside opening-trees/ or a stray file is refused', async () => {
  const dir = tmp();
  try {
    for (const name of ['opening-trees/../evil.bin', 'evil.bin', 'opening-trees/readme.txt']) {
      const tar = packTar([ENTRIES[0], { name, data: Buffer.alloc(3) }]);
      await assert.rejects(ensureTrees({ dir, fetch: serving(tar).fetch, sha: sha(tar), log: quiet }), /unexpected file/, name);
    }
    const noIndex = packTar([ENTRIES[1]]);
    await assert.rejects(ensureTrees({ dir, fetch: serving(noIndex).fetch, sha: sha(noIndex), log: quiet }), /no index\.json/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('ensureTrees: a 404 or no network warns and returns null, and throws with require', async () => {
  const dir = tmp();
  try {
    const logs = [];
    const gone = serving(Buffer.alloc(0), 404);
    assert.equal(await ensureTrees({ dir, fetch: gone.fetch, sha: 'a'.repeat(64), log: s => logs.push(s) }), null);
    assert.match(logs.join('\n'), /warning: opening trees: .*doesn't exist/);
    assert.equal(gone.calls.length, 1, 'a 404 is not retried');
    await assert.rejects(ensureTrees({ dir, fetch: gone.fetch, sha: 'a'.repeat(64), require: true, log: quiet }), /REQUIRE_TREES=1/);

    let tries = 0;
    const offline = async () => { tries++; throw new TypeError('fetch failed'); };
    assert.equal(await ensureTrees({ dir, fetch: offline, sha: 'a'.repeat(64), log: quiet, retryMs: 1 }), null);
    assert.equal(tries, 3);
    await assert.rejects(ensureTrees({ dir, fetch: offline, sha: 'a'.repeat(64), require: true, log: quiet, retryMs: 1 }), /couldn't download/);
    assert.ok(!existsSync(join(dir, TAG)));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('ensureTrees: a placeholder SHA256 downloads nothing; with require it is a clear error', async () => {
  const dir = tmp();
  try {
    const { fetch, calls } = serving(Buffer.alloc(0));
    assert.equal(await ensureTrees({ dir, fetch, sha: 'PLACEHOLDER', log: quiet }), null);
    await assert.rejects(ensureTrees({ dir, fetch, sha: 'PLACEHOLDER', require: true, log: quiet }), /no SHA256 yet.*REQUIRE_TREES=1/);
    assert.equal(calls.length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('ensureTrees: a local build output (index.json, no stamp) is used as it is', async () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, TAG));
    writeFileSync(join(dir, TAG, 'index.json'), '{}');
    const logs = [], { fetch, calls } = serving(Buffer.alloc(0));
    for (const require of [false, true]) {
      assert.equal(await ensureTrees({ dir, fetch, sha: 'PLACEHOLDER', require, log: s => logs.push(s) }), join(dir, TAG));
    }
    assert.equal(calls.length, 0);
    assert.match(logs[0], /using the local build/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('packTrees: a build output folder becomes the tar the download path reads', async () => {
  const dir = tmp();
  try {
    const src = join(dir, 'build');
    mkdirSync(src);
    writeFileSync(join(src, 'index.json'), '{"format":1}\n');
    writeFileSync(join(src, 'w-danish.0.bin'), Buffer.alloc(700, 3));
    writeFileSync(join(src, 'notes.txt'), 'not packed');
    const r = packTrees(src, join(dir, 'x.tar'));
    assert.equal(r.files, 2);
    const tar = readFileSync(r.file);
    assert.equal(r.sha256, sha(tar));
    assert.deepEqual(readTar(tar).map(f => f.name), ['opening-trees/index.json', 'opening-trees/w-danish.0.bin']);
    const out = await ensureTrees({ dir: join(dir, 'cache'), fetch: serving(tar).fetch, sha: r.sha256, log: quiet });
    assert.deepEqual(readdirSync(out).sort(), ['.sha256', 'index.json', 'w-danish.0.bin']);
    assert.throws(() => packTrees(join(dir, 'cache'), join(dir, 'y.tar')), /no index\.json/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
