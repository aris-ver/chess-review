// Blundr's server in the browser: js/server over the browser's adapters, as js/desktop/main.js builds it over the
// data folder. The leading worker (js/web/tabs.js) runs it; answer() turns the router's answers into the messages
// the page's shim (web/shim.js) reads.

import { loadBook } from '../core/book.js';
import { DEFAULT_NODES, FAST_NODES } from '../core/config.js';
import { build as buildAggregates } from '../server/aggregates.js';
import { build as classify, setCodeFingerprint } from '../server/classify.js';
import { Store } from '../server/db.js';
import { Packs } from '../server/packs.js';
import { Profiles } from '../server/profiles.js';
import { Pack } from '../server/puzzles.js';
import { serve } from '../server/router.js';
import { build as buildSite } from '../server/site.js';

const enc = new TextEncoder();

/** A logger onto the console, both ways js/server calls one: log.info/warn/error(...) (the router, the jobs) and
 * log(level, message) (ingest.js's ctx.log, which games.js hands env.log). */
export const consoleLog = Object.assign(
  (level, message) => (console[level] ?? console.log)(message),
  {
    debug: () => {},
    info: (...a) => console.info(...a),
    warn: (...a) => console.warn(...a),
    error: (...a) => console.error(...a),
  },
);

export class NotLoaded extends Error {}

/** Every game of every profile classified again from the cached evals, and its review files written again: what the
 * first start after the move from Python does once (the JS fingerprints games its own way, docs/js-port.md).
 * games.js's rebuild minus normalise: the positions came over as they were. */
export async function reclassifyAll(env, log = consoleLog) {
  const done = [];
  for (const p of await env.profiles.list()) {
    try {
      const db = await env.store.profile(p);
      await buildSite(db, env.files, p);
      classify(db);
      await buildAggregates(db, env.files, p);
      done.push(p.id);
    } catch (e) {
      log.error(`reclassifying ${p.id} failed`, e);
    }
  }
  return done;
}

/** The router over driver (js/web/db.js's webSqlite) and files (an opfsFiles adapter), with the engine pool.
 * site: the static files the server reads, as fetch-able texts: { book, puzzles, packs, tree } → Promise<string>
 * (puzzles may come late: puzzle requests wait for `packReady`; tree, the opening tree, is fetched only when the
 * Openings tab first asks, and may be missing: the tab then says so). before(env): runs once the env is built and before
 * serve() starts anything (the migration's reclassification). build: the code's version (the worker's v/<version>/),
 * which with the book is part of every game's fingerprint. fastNodes: per position of a fast analysis, null for none
 * (the phones' lite engine). drillTables: the endgame drills' tables (a server/drills.js DrillTables), none: the drill
 * routes say they aren't installed. openingTrees: the opening trainer's built-in data (a server/opening-trees.js OpeningTrees), none:
 * its drills need a Lichess token. drillEngine: the rook drills' engine pool (one full-net engine), none: they are
 * unavailable; drillEngineUnavailable: why they are even so ('needs_computer' on phones). Returns { router, env, packReady }. */
export async function startApp({ driver, files, pool, fetch = globalThis.fetch?.bind(globalThis), site, log = consoleLog,
                                 nodes = DEFAULT_NODES, fastNodes = FAST_NODES, scan = true, before = null, build = '',
                                 drillTables = null, drillEngine = null, drillEngineUnavailable = null, openingTrees = null }) {
  let packRows = null;
  const packReady = site.puzzles().then(text => { packRows = JSON.parse(text); });
  packReady.catch(e => log.error('the puzzle pack failed to load', e));
  const pack = new Pack(() => {
    if (packRows === null) throw new NotLoaded('the puzzle pack is still loading');
    return packRows;
  });
  const [book, packsText] = await Promise.all([site.book().catch(e => (log.warn('no opening book', e), '')),
                                               site.packs().catch(e => (log.warn('no packs.json', e), null))]);
  if (book) loadBook(book);
  // a deploy (or a new book) changes every game's fingerprint: each profile's next build redoes its reviews
  setCodeFingerprint(build, book);
  const packs = new Packs(() => {
    if (packsText === null) throw new Error('no packs.json');
    return JSON.parse(packsText);
  });
  const store = new Store(driver);
  const env = { store, files, profiles: new Profiles(files, store), fetch, log, pack, packs,
    ...(site.tree ? { openingTree: () => site.tree() } : {}), ...(drillTables ? { drillTables } : {}), ...(openingTrees ? { openingTrees } : {}),
    ...(drillEngine ? { drillEngine } : {}), ...(drillEngineUnavailable ? { drillEngineUnavailable } : {}) };
  if (before) await before(env);
  const router = await serve({ env, pool, nodes, fastNodes, log, scan });
  return { router, env, packReady };
}

const isStream = b => b != null && typeof b !== 'string' && !(b instanceof Uint8Array) && typeof b[Symbol.asyncIterator] === 'function';
const bytes = b => (b == null ? new Uint8Array(0) : typeof b === 'string' ? enc.encode(b) : b);

/** The answer to one request, as messages to emit(): {type:'response', status, headers: [[k, v]], body} or, for a
 * stream, a 'response' with stream: true, its {type:'chunk', body} and {type:'end'}. Waits for `ready`
 * (startApp's result); puzzle requests and POSTs also for the pack. signal: the page gave up (a stream stops its
 * engine). */
export async function answer(ready, { method, path, body = null, contentType = null }, emit, signal) {
  let out;
  try {
    const { router, packReady } = await ready;
    if (path.startsWith('/api/puzzles') || method !== 'GET') await packReady.catch(() => {});
    out = await router.handle(method, path, body, contentType);
  } catch (e) {
    out = { status: 500, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ error: String(e?.message ?? e) }) };
  }
  const headers = Object.entries(out.headers ?? {});
  if (!isStream(out.body)) {
    emit({ type: 'response', status: out.status, headers, body: bytes(out.body) });
    return;
  }
  emit({ type: 'response', status: out.status, headers, stream: true });
  const it = out.body[Symbol.asyncIterator]();
  const stop = () => { it.return?.()?.catch?.(() => {}); };
  signal?.addEventListener('abort', stop, { once: true });
  try {
    while (!signal?.aborted) {
      const { value, done } = await it.next();
      if (done || signal?.aborted) break;
      emit({ type: 'chunk', body: bytes(value) });
    }
  } catch (e) {
    consoleLog.error('stream failed', e);
  } finally {
    stop();
    emit({ type: 'end' });
  }
}
