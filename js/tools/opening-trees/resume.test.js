import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { openingList } from './count.js';
import { dump, games, movetextCuts } from './fixture.js';
import { findHeader } from './frames.js';
import { build } from './reduce.js';
import { reduce, run } from './run.js';
import { bufferSource } from './source.js';

const OPENINGS = openingList();
const text = games(60).join(''), buf = dump(text, movetextCuts(text, [0.35, 0.7]));
const h2 = findHeader(buf, 1), h3 = findHeader(buf, h2 + 1);
const rangeBytes = Math.floor(h2 * 0.97);
const root = mkdtempSync(join(tmpdir(), 'opening-trees-resume-'));
after(() => rmSync(root, { recursive: true, force: true }));
const quiet = () => {};
const opts = { rangeBytes, log: quiet, rangeOptions: { tableBits: 8, flushAt: 40, retries: 0, backoffMs: 0 } };

async function finish(work, out) {
  await reduce({ work, inProcess: true, minGames: 1, log: quiet });
  build({ work, out, openings: OPENINGS, minGames: 1, built: '2026-12-12T00:00:00.000Z' });
}

const files = dir => readdirSync(dir).sort();

test('fixture: ranges 0-2 own a frame each, range 3 none', () => {
  assert.ok(h2 >= rangeBytes && h2 < 2 * rangeBytes, 'range 1 owns frame 2');
  assert.ok(h3 >= 2 * rangeBytes && h3 < 3 * rangeBytes, 'range 2 owns frame 3');
  assert.equal(Math.ceil(buf.length / rangeBytes), 4);
  assert.ok(findHeader(buf, h3 + 1) < 0);
});

test('resume: ranges one at a time, one killed mid-range and rerun, equals a run in one go byte for byte', async () => {
  const a = join(root, 'a'), b = join(root, 'b');
  const ra = await run({ work: a, source: bufferSource(buf), ...opts });
  assert.deepEqual(ra.done.sort(), [0, 1, 2, 3]);
  await finish(a, join(a, 'out'));

  assert.deepEqual((await run({ work: b, source: bufferSource(buf), ranges: new Set([0]), ...opts })).done, [0]);
  // range 1 dies once it has read into frame 3: frame 2's counts are already spilled into r0001.tmp
  const dying = bufferSource(buf, { chunk: 64, failAt: o => { if (o > h3 + 100) throw new Error('killed'); } });
  const rb = await run({ work: b, source: dying, ranges: new Set([1]), ...opts });
  assert.deepEqual(rb.done, []);
  assert.equal(rb.failed[0].index, 1);
  const tmp = join(b, 'ranges', 'r0001.tmp');
  assert.ok(existsSync(tmp));
  assert.ok(readdirSync(tmp).some(n => /^p-..\.bin$/.test(n)), 'spilled before it died');
  assert.ok(!existsSync(join(b, 'ranges', 'r0001')));
  const rest = await run({ work: b, source: bufferSource(buf), ...opts });
  assert.deepEqual(rest.done.sort(), [1, 2, 3]);
  assert.ok(!existsSync(tmp));
  assert.deepEqual((await run({ work: b, source: bufferSource(buf), ...opts })).done, []);   // nothing left
  await finish(b, join(b, 'out'));

  assert.deepEqual(files(join(b, 'out')), files(join(a, 'out')));
  const kept = JSON.parse(readFileSync(join(a, 'out', 'index.json'), 'utf8')).openings.length;
  assert.equal(kept, 16);                                          // POPULAR and the Danish (always kept)
  assert.equal(files(join(a, 'out')).length, kept * 10 + 1);
  for (const f of files(join(a, 'out'))) assert.ok(readFileSync(join(a, 'out', f)).equals(readFileSync(join(b, 'out', f))), f);
  const stats = r => JSON.parse(readFileSync(join(a, 'ranges', r, 'stats.json'), 'utf8'));
  assert.equal(['r0000', 'r0001', 'r0002', 'r0003'].reduce((s, r) => s + stats(r).games, 0), 60);
});

test('a dropped connection: asked again from the next frame, the counts so far kept', async () => {
  const a = join(root, 'd1'), b = join(root, 'd2');
  await run({ work: a, source: bufferSource(buf), ...opts });
  await finish(a, join(a, 'out'));
  const failed = new Set();
  const flaky = bufferSource(buf, { chunk: 64, failAt: o => {
    for (const at of [h2 + 200, h3 + 300]) if (o > at && o < at + 200 && !failed.has(at)) { failed.add(at); throw new Error('reset'); }
  } });
  const r = await run({ work: b, source: flaky, ...opts, rangeOptions: { ...opts.rangeOptions, retries: 2 } });
  assert.equal(failed.size, 2);
  assert.deepEqual(r.failed, []);
  const retries = ['r0000', 'r0001', 'r0002', 'r0003'].map(n => JSON.parse(readFileSync(join(b, 'ranges', n, 'stats.json'), 'utf8')).retries);
  assert.equal(retries.reduce((x, y) => x + y), 2);
  await finish(b, join(b, 'out'));
  for (const f of files(join(a, 'out'))) assert.ok(readFileSync(join(a, 'out', f)).equals(readFileSync(join(b, 'out', f))), f);
});

test('run: a re-published dump (another ETag or length) stops the run', async () => {
  const w = join(root, 'c');
  await run({ work: w, source: bufferSource(buf), ranges: new Set([0]), ...opts });
  await assert.rejects(run({ work: w, source: bufferSource(buf), head: { length: buf.length, etag: '"other"' }, ...opts }), /re-published/);
  await assert.rejects(run({ work: w, source: bufferSource(buf), ...opts, rangeBytes: rangeBytes + 1 }), /ranges of/);
});
