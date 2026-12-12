// The `run` and `reduce` commands: ranges counted by worker threads (one stream each), partitions reduced by jobs.
//
// Work dir: meta.json (the dump's URL, length, ETag, range size), ranges/rNNNN/ (done) or rNNNN.tmp/ (in flight,
// deleted at the next start), reduced/ (reduce's output and its meta.json).

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { openingList } from './count.js';
import { rangeName, runRange } from './range.js';
import { MIN_GAMES, reducePartition } from './reduce.js';
import { headOf, httpSource } from './source.js';
import { PARTITIONS } from './table.js';

export const DUMP_URL = 'https://database.lichess.org/standard/lichess_db_standard_rated_2026-11.pgn.zst';
const WORKER = new URL('./worker.js', import.meta.url);

/** "a-b,c" as a set of numbers. */
export function parseRanges(s) {
  if (!s) return null;
  const out = new Set();
  for (const part of String(s).split(',')) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!m) throw new Error(`--ranges: bad part ${part}`);
    for (let i = Number(m[1]); i <= Number(m[2] ?? m[1]); i++) out.add(i);
  }
  return out;
}

export const doneRanges = work => existsSync(join(work, 'ranges'))
  ? readdirSync(join(work, 'ranges')).filter(n => /^r\d{4}$/.test(n)).sort() : [];

/** meta.json: written at the first start, checked at every later one. */
async function checkMeta(work, { url, rangeBytes, head }) {
  const file = join(work, 'meta.json');
  const h = head ?? await headOf(url);
  if (existsSync(file)) {
    const m = JSON.parse(readFileSync(file, 'utf8'));
    if (m.url !== url) throw new Error(`${work} counts ${m.url}, not ${url}`);
    if (m.length !== h.length || m.etag !== h.etag) {
      throw new Error(`the dump changed since this run started (length ${m.length} -> ${h.length}, ETag ${m.etag} -> ${h.etag}): Lichess re-published it. Start over in a new work dir.`);
    }
    if (m.range_bytes !== rangeBytes) throw new Error(`${work} uses ranges of ${m.range_bytes} bytes, not ${rangeBytes}`);
    return m;
  }
  const m = { url, length: h.length, etag: h.etag, range_bytes: rangeBytes, started: new Date().toISOString() };
  writeFileSync(file, JSON.stringify(m, null, 1) + '\n');
  return m;
}

const fmtTime = s => !Number.isFinite(s) ? '?' : s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round(s % 3600 / 60)} min` : `${Math.round(s / 60)} min`;

/** Count the ranges not done yet. `source` (a source object) runs the ranges in this thread (tests); without it
 * they run in worker threads over HTTP. Returns {done: [index], failed: [{index, error}]}. */
export async function run({ work, url = DUMP_URL, streams = 4, rangeMiB = 256, rangeBytes = rangeMiB * 1024 * 1024,
  ranges = null, source = null, head = null, openings = openingList(), log = console.log, rangeOptions = {},
  progressMs = 30_000 }) {
  mkdirSync(join(work, 'ranges'), { recursive: true });
  const meta = await checkMeta(work, { url, rangeBytes, head: head ?? (source ? { length: source.size, etag: '' } : null) });
  for (const n of readdirSync(join(work, 'ranges'))) if (n.endsWith('.tmp')) rmSync(join(work, 'ranges', n), { recursive: true, force: true });
  const count = Math.ceil(meta.length / rangeBytes), done = new Set(doneRanges(work));
  const want = [...Array(count).keys()].filter(i => !ranges || ranges.has(i));
  const todo = want.filter(i => !done.has(rangeName(i)));
  log(`${meta.url}: ${count} ranges of ${rangeBytes / 1048576} MiB; ${want.length - todo.length} of ${want.length} asked for already done, ${todo.length} to do, ${streams} at once`);
  const t0 = Date.now(), finished = [], failed = [];
  let bytes = 0, inFlight = 0;
  const todoBytes = todo.reduce((s, i) => s + Math.min(rangeBytes, meta.length - i * rangeBytes), 0);
  const timer = setInterval(() => {
    const secs = (Date.now() - t0) / 1000, rate = bytes / secs;
    log(`${finished.length}/${todo.length} ranges done, ${inFlight} in flight, ${(bytes / 1e6).toFixed(0)} MB, ` +
      `${(rate / 1e6).toFixed(2)} MB/s, ETA ${fmtTime((todoBytes - bytes) / rate)}, rss ${(process.memoryUsage().rss / 1e6).toFixed(0)} MB`);
  }, progressMs);
  timer.unref?.();

  const one = i => {
    const start = i * rangeBytes, end = Math.min(meta.length, start + rangeBytes), dir = join(work, 'ranges');
    if (source) {
      return runRange({ source, index: i, start, end, dir, openings, onProgress: b => { bytes += b; }, log, ...rangeOptions });
    }
    return new Promise((resolve, reject) => {
      const w = new Worker(WORKER, { workerData: { kind: 'range', url: meta.url, length: meta.length, etag: meta.etag,
        index: i, start, end, dir, options: rangeOptions } });
      let result = null;
      w.on('message', m => {
        if (m.progress) bytes += m.progress;
        else if (m.log) log(m.log);
        else if (m.done) result = m.done;
        else if (m.error) result = { error: m.error, fatal: m.fatal };
      });
      w.on('error', reject);
      w.on('exit', code => {
        if (result && !result.error) resolve(result);
        else { const e = new Error(result?.error ?? `worker exited with ${code}`); e.fatal = result?.fatal; reject(e); }
      });
    });
  };

  const queue = [...todo];
  let fatal = null;
  const lane = async () => {
    while (queue.length && !fatal) {
      const i = queue.shift();
      inFlight++;
      try {
        const s = await one(i);
        finished.push(i);
        log(`${rangeName(i)} done: ${s.games} games, ${s.kept} kept, ${(s.bytes / 1e6).toFixed(0)} MB in ${s.seconds} s ` +
          `(${(s.bytes / 1e6 / s.seconds).toFixed(2)} MB/s), ${s.records} records, ${s.retries} retries`);
      } catch (e) {
        failed.push({ index: i, error: e.message });
        log(`${rangeName(i)} FAILED: ${e.message}`);
        if (e.fatal || e.name === 'SourceChanged') fatal = e;
      } finally {
        inFlight--;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, streams) }, lane));
  clearInterval(timer);
  const secs = (Date.now() - t0) / 1000;
  log(`run: ${finished.length} ranges done, ${failed.length} failed, ${(bytes / 1e6).toFixed(0)} MB in ${fmtTime(secs)} ` +
    `(${(bytes / 1e6 / secs).toFixed(2)} MB/s)`);
  appendFileSync(join(work, 'runs.jsonl'), JSON.stringify({ started: new Date(t0).toISOString(), seconds: Math.round(secs),
    bytes, done: finished.length, failed: failed.length }) + '\n');
  if (fatal) throw fatal;
  return { done: finished, failed };
}

/** Sum the done ranges (or those of `ranges`) by partition into reduced/. */
export async function reduce({ work, jobs = 6, minGames = MIN_GAMES, ranges = null, openings = openingList(),
  inProcess = false, log = console.log }) {
  const meta = JSON.parse(readFileSync(join(work, 'meta.json'), 'utf8'));
  const names = doneRanges(work).filter(n => !ranges || ranges.has(Number(n.slice(1))));
  if (!names.length) throw new Error('no ranges done');
  const all = Math.ceil(meta.length / meta.range_bytes);
  if (!ranges && names.length < all) log(`reduce: only ${names.length} of ${all} ranges are done`);
  rmSync(join(work, 'reduced'), { recursive: true, force: true });
  mkdirSync(join(work, 'reduced'), { recursive: true });
  const t0 = Date.now(), results = [], queue = [...Array(PARTITIONS).keys()];
  const one = p => inProcess ? reducePartition({ work, p, ranges: names, openings, minGames })
    : new Promise((resolve, reject) => {
      const w = new Worker(WORKER, { workerData: { kind: 'reduce', work, p, ranges: names, minGames } });
      let result = null;
      w.on('message', m => { result = m; });
      w.on('error', reject);
      w.on('exit', code => result && !result.error ? resolve(result.done) : reject(new Error(result?.error ?? `worker exited with ${code}`)));
    });
  const lane = async () => {
    while (queue.length) {
      const p = queue.shift();
      results.push(await one(p));
      if (results.length % 32 === 0) log(`reduce: ${results.length}/${PARTITIONS} partitions, rss ${(process.memoryUsage().rss / 1e6).toFixed(0)} MB`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, jobs) }, lane));
  const sum = k => results.reduce((s, r) => s + r[k], 0);
  const out = { min_games: minGames, ranges: names, records_in: sum('read'), keys: sum('keys'), positions: sum('positions'),
    records: sum('records'), seconds: Math.round((Date.now() - t0) / 1000) };
  writeFileSync(join(work, 'reduced', 'meta.json'), JSON.stringify(out, null, 1) + '\n');
  log(`reduce: ${names.length} ranges, ${out.records_in} records in, ${out.keys} keys, ${out.positions} positions kept, ${out.seconds} s`);
  return out;
}
