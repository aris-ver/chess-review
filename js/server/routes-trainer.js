// The opening trainer's routes (opening-trainer.js):
//
//   GET  /api/trainer/openings[?q=]   {openings: [{name, eco?, uci, san, side, tree}], gambits: [...]}: the popular
//                                     list (gambits: the gambits the built-in data has, a group of their own), or
//                                     the named openings matching q (no gambits group; 503 {reason: 'no_tree'} when
//                                     a search has no tree). tree: the opening has built-in data (opening-trees.js),
//                                     so it runs without a Lichess token
//                                     info: what the page says about an offered opening (opening-info.js; not on a
//                                     search's results)
//   GET  /api/trainer/guided          {guided: [{id, uci, side, own, lines}]}: the openings with lessons, and each line's
//                                     id, name, gain, branch and group (guided-lines.js, summary)
//   GET  /api/trainer/guided?id=      {id, lines}: that opening's lines in full, for Learn (lessonsOf); 404 without any
//   GET  /api/trainer/progress        {progress: {id: value}}: the lines learned, the positions missed, the last opening
//   POST /api/trainer/progress        {set: {id: value | null}}: some of them set (lesson-progress.js)
//   GET  /api/trainer/token           {set: bool}: whether a Lichess API token is saved (the explorer needs one)
//   POST /api/trainer/token           {token}: checked with Lichess, then saved (TOKEN_FILE); {token: ''} forgets it
//   POST /api/trainer/position        {line, side, band, history, stay_in_book?, extra?}: the trainer's view of the
//                                     position after `history` (Trainer.position); extra up to MAX_PLIES (Keep playing)
//   POST /api/trainer/judge           {line, side, history, move, opening?}: a wrong move tried on your turn, judged
//                                     (Trainer.judge); opening: whose data serves, when line is one of its lessons
//   POST /api/trainer/declines        {line, side, band}: {declines: [{ply, uci, san, share, games}]}, the replies off the
//                                     line Learn's "Declines it" teaches (Trainer.declines)
//   POST /api/trainer/prefetch        position's body at your turn: works out what likely comes next while you think
//                                     (trainer-ahead.js); answers at once {ok: true}, the work goes on behind
//
// 400 for bad input ({error}); 401 {error, need_token: true} without a token Lichess takes (an opening with no
// built-in data); 502 when Lichess can't answer, or an opening's data files can't be read and there is no token.

import { fen } from '../core/chess.js';
import { fenKey } from '../core/fen.js';
import { NoEvalError, robustMultipv } from './explore.js';
import { lessonsOf, summary } from './guided-lines.js';
import { BadRequest, badInput, json, jsonBody } from './http.js';
import * as progress from './lesson-progress.js';
import { ExplorerError, LichessExplorer, NoToken } from './lichess-explorer.js';
import { LESSONS, allLessons, loadLessons } from './lessons/index.js';
import { MAX_PLIES, OFFERED_GAMBITS, Trainer, openings, replay } from './opening-trainer.js';
import { openingInfo } from './opening-info.js';
import { OpeningTrees } from './opening-trees.js';
import { TreeMissing, ensureTree } from './openings.js';
import { Ahead, noLichess } from './trainer-ahead.js';

/** The Lichess token's own file in the data folder. Not settings.json: the page mirrors every setting into the
 * browser's localStorage (and sends back keys only localStorage has), so a token there would sit in the page and a
 * forgotten one would come back. */
export const TOKEN_FILE = 'lichess_token.txt';

export async function readToken(files) {
  try {
    return ((await files.readText(TOKEN_FILE)) ?? '').trim() || null;
  } catch {
    return null;
  }
}

const PREFIX = '/api/trainer/';

/** The job kinds this module adds to the Runner: none. */
export const work = {};

/** The trainer's node budget: telling a mistake from a fine move in the opening needs far less than a review, and on
 * the web Stockfish is single-threaded WASM, where an opponent's turn can take six searches. */
export const TRAINER_NODES = 200_000;

/** The engine as the trainer asks it: the explorer's cached evals first (a review's, deeper), else a search of its own
 * at TRAINER_NODES, kept for the session. A position already being searched (the work ahead's, or a reply's twice)
 * waits for that search instead of starting another. */
export function trainerEngine(explorer, nodes = TRAINER_NODES) {
  const cache = new Map(), pending = new Map();
  return {
    async evaluate(board) {
      const key = fenKey(fen(board));
      const hit = explorer.lookup(key) ?? cache.get(key);
      if (hit) return hit;
      if (pending.has(key)) return pending.get(key);
      const p = (async () => {
        const res = await robustMultipv(board, explorer.pool, nodes);
        if (res[0].eval_cp == null && res[0].mate_in == null) throw new NoEvalError('the engine crashes on this position, no evaluation');
        cache.set(key, res);
        return res;
      })();
      pending.set(key, p);
      try {
        return await p;
      } finally {
        pending.delete(key);
      }
    },
  };
}

const trainers = new WeakMap();      // router → its Trainer (the explorer's answers are cached in it for the session)

function trainerOf(router) {
  if (!trainers.has(router)) {
    const { env } = router;
    const lichess = env.lichessExplorer ?? new LichessExplorer({
      fetch: (...a) => env.fetch(...a), userAgent: env.userAgent ?? null,
      token: () => readToken(env.files),
    });
    const engine = env.trainerEngine ?? trainerEngine(router.explorer), trees = env.openingTrees ?? null;
    const trainer = new Trainer(lichess, engine, trees);
    // the work ahead: a Trainer of its own per run over the same engine (so the same cache), one search at a time,
    // never asking Lichess (only the built-in data)
    trainer.ahead = new Ahead({ concurrent: (router.explorer?.pool?.size ?? 1) > 1 });
    trainer.engine0 = engine;
    trainer.behind = gated => new Trainer(noLichess(lichess), gated, trees, { parallel: false });
    trainers.set(router, trainer);
  }
  return trainers.get(router);
}

const list = v => (Array.isArray(v) && v.every(x => typeof x === 'string') ? v : null);

export async function handle(router, method, url, body) {
  if (!url.pathname.startsWith(PREFIX)) return null;
  const what = url.pathname.slice(PREFIX.length), { env } = router;
  if (method === 'GET' && what === 'openings') {
    const q = (url.searchParams.get('q') ?? '').trim();
    if (q) {
      try {
        await ensureTree(env);
      } catch (e) {
        if (!(e instanceof TreeMissing)) router.log?.error?.(`opening tree: ${e?.stack ?? e}`);
        return json({ error: `the opening list isn't available: ${e?.message ?? e}`, reason: 'no_tree' }, 503);
      }
    }
    const trees = env.openingTrees ?? null, tagged = async list => {
      const out = [];
      for (const o of list) out.push({ ...o, tree: trees ? await trees.has(o.uci, o.side) : false });
      return out;
    };
    // the gambits the built-in data has (the build drops some): their own group under the popular list
    const gambits = [];
    if (!q && trees) {
      for (const { name, uci, side } of OFFERED_GAMBITS) if (await trees.has(uci, side)) gambits.push({ name, uci, side, san: replay(uci).sans, info: openingInfo(name) });
    }
    const list = openings(q).map(o => (q ? o : { ...o, info: openingInfo(o.name) }));
    return json({ openings: await tagged(list), gambits: await tagged(gambits) });
  }
  if (method === 'GET' && what === 'guided') {
    const id = url.searchParams.get('id');
    if (id === null) {
      const all = await allLessons(LESSONS, (x, e) => router.log?.error?.(`lessons ${x}: ${e?.stack ?? e}`));
      return json({ guided: all.map(summary) });
    }
    return LESSONS.includes(id) ? json(lessonsOf(await loadLessons(id))) : json({ error: 'no lessons for that opening' }, 404);
  }
  if (what === 'progress' && (method === 'GET' || method === 'POST')) {
    const db = await env.store.progress();
    try {
      if (method === 'POST') progress.set(db, jsonBody(body).set);
    } catch (e) {
      if (badInput(e)) return json({ error: e.message }, 400);
      throw e;
    }
    return json({ progress: progress.all(db) });
  }
  if (method === 'GET' && what === 'token') return json({ set: !!(await readToken(env.files)) });
  if (method === 'POST' && what === 'token') {
    const token = String(jsonBody(body).token ?? '').trim();
    if (!token) {
      await env.files.remove(TOKEN_FILE);
      return json({ ok: true });
    }
    if (!/^[A-Za-z0-9_]{8,100}$/.test(token)) return json({ error: "that doesn't look like a Lichess token" }, 400);
    try {
      await trainerOf(router).lichess.check(token);
    } catch (e) {
      if (e instanceof NoToken) return json({ error: e.message }, 400);
      if (e instanceof ExplorerError) return json({ error: e.message }, 502);    // Lichess down, not a bad token
      throw e;
    }
    await env.files.writeText(TOKEN_FILE, token);
    return json({ ok: true });
  }
  if (method === 'POST' && what === 'declines') {
    const b = jsonBody(body), line = list(b.line ?? []);
    try {
      if (!line) throw new BadRequest('line: a list of UCI moves');
      return json({ declines: await trainerOf(router).declines({ line, side: b.side ?? 'white', band: Number(b.band ?? 1000) }) });
    } catch (e) {
      if (e instanceof ExplorerError) return json({ error: e.message }, 502);
      if (badInput(e)) return json({ error: e.message }, 400);
      throw e;
    }
  }
  if (method === 'POST' && (what === 'position' || what === 'judge' || what === 'prefetch')) {
    const b = jsonBody(body);
    const line = list(b.line ?? []), history = list(b.history ?? []);
    const band = Number(b.band ?? 1000), extra = Math.max(2, Math.min(MAX_PLIES, Number(b.extra ?? 10) || 10));
    try {
      if (!line || !history) throw new BadRequest('line, history: lists of UCI moves');
      const t = trainerOf(router), req = { line, side: b.side ?? 'white', band, history, stayInBook: b.stay_in_book !== false, extra };
      if (what === 'prefetch') {
        replay(line);
        replay(history);
        t.ahead.run(t.engine0, t.behind, req).catch(e => router.log?.error?.(`trainer prefetch: ${e?.stack ?? e}`));
        return json({ ok: true });
      }
      if (what === 'judge') return json(await t.ahead.fore(history, () => t.judge({ ...req, move: b.move, opening: list(b.opening) ?? line })));
      return json(await t.ahead.fore(history, () => t.position(req)));
    } catch (e) {
      if (e instanceof NoToken) return json({ error: e.message, need_token: true }, 401);
      if (e instanceof ExplorerError) return json({ error: e.message }, 502);
      if (badInput(e)) return json({ error: e.message }, 400);
      throw e;
    }
  }
  return json({ error: 'not found' }, 404);
}
