// The database half of chess_review/classify.py: join the evals onto a profile's positions, classify every game
// (js/core/classify.js) and write the moves table, keeping the moves of games whose inputs haven't changed.
//
// `db` is a profile's db.js connection (Store.profile(p)).

import { classifyGame } from '../core/classify.js';
import { fenKey } from '../core/fen.js';
import { MOVES_SCHEMA } from './db.js';

export const POSITIONS_SQL = `
  SELECT p.game_id, p.ply, p.fen, p.fen_key, p.side_to_move, p.move_played, p.clock_remaining,
         e.eval_cp, e.mate_in, e.best_move, e.pv
  FROM positions p LEFT JOIN evals e USING (fen_key)`;

/** fen_key → its MultiPV rows (rank 1 first), for one game's positions or all of them. The rank-0 sentinel of a
 * terminal position is left out. */
export function loadMultipv(db, gameId = null) {
  const where = gameId ? 'WHERE fen_key IN (SELECT fen_key FROM positions WHERE game_id = ?) AND rank > 0' : 'WHERE rank > 0';
  const out = {};
  for (const r of db.all(`SELECT * FROM evals_multipv ${where} ORDER BY fen_key, rank`, gameId ? [gameId] : [])) {
    (out[r.fen_key] ??= []).push(r);
  }
  return out;
}

// --- fingerprints ---------------------------------------------------------------------------------------------

let code = '';

/** Bumped whenever the labelling rules change (js/core/classify.js, its thresholds in config.js): it is part of every
 * game's fingerprint, so the games already classified are classified once more and their reviews rebuilt.
 * 2: the losing side's material rule needs the loss at every cut of the lines and an eval drop (2026-11-12).
 * 3: a miss that ends a mistake's or blunder's worth below the position before the opponent's slip keeps that label;
 *    a rook or more lost through any piece is a blunder; the getting-mated rules skip the engine's choice; a
 *    sacrifice counts what the move captured (2026-11-13).
 * 4: accuracy: lila's +1 per move and a harmonic floor of 1 (2026-11-14).
 * 5: best is the engine's move or a checkmate; still >= 90% is no inaccuracy/mistake; a piece given away needs an
 *    eval drop; brilliant is the engine's move; out of book stays out; key moments are mistakes, misses, blunders
 *    (2026-11-14). */
export const RULES_VERSION = 5;

/** What stands in for classify.code_fingerprint: the build's version stamp and the opening book's, set once at
 * startup by whoever knows them (the desktop app, js/desktop/main.js: its version; the web worker, js/web/app.js:
 * its build hash). book: the book's text as loaded (its SHA-1 goes in). Changing either makes every game's
 * fingerprint change, so the next full build of a profile classifies its games again and rewrites their reviews from
 * the evals it keeps: no engine time. A refresh leaves the games it didn't change as they were (last-build.js). */
export function setCodeFingerprint(build, book = '') {
  code = book ? `${build} book ${sha1(book)}` : String(build);
}

/** JSON with every object's keys sorted, so equal values give equal text. */
function canonical(v) {
  if (v === undefined) return 'null';
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
}

/** SHA-1 of a string's UTF-8, as hex. Synchronous (crypto.subtle isn't), and fast enough for a profile's games. */
export function sha1(text) {
  const bytes = new TextEncoder().encode(text);
  const n = ((bytes.length + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(n);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(n - 8, Math.floor(bytes.length / 0x20000000));
  view.setUint32(n - 4, (bytes.length * 8) >>> 0);
  let [a0, b0, c0, d0, e0] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  const w = new Uint32Array(80);
  for (let off = 0; off < n; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + 4 * i);
    for (let i = 16; i < 80; i++) {
      const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
      w[i] = (x << 1) | (x >>> 31);
    }
    let [a, b, c, d, e] = [a0, b0, c0, d0, e0];
    for (let i = 0; i < 80; i++) {
      const [f, k] = i < 20 ? [(b & c) | (~b & d), 0x5a827999] : i < 40 ? [b ^ c ^ d, 0x6ed9eba1]
        : i < 60 ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc] : [b ^ c ^ d, 0xca62c1d6];
      const t = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) >>> 0;
      [e, d, c, b, a] = [d, c, (b << 30) | (b >>> 2), a, t];
    }
    a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0; e0 = (e0 + e) >>> 0;
  }
  return [a0, b0, c0, d0, e0].map(x => (x >>> 0).toString(16).padStart(8, '0')).join('');
}

/** Everything a game's labels and review are made from: the game, its positions with their evals, their MultiPV
 * lines and the code. Equal fingerprints mean a rebuild would produce the same output, so it can be skipped. (Not
 * Python's digest: the first JS build classifies every game once more.) */
export function gameFingerprint(game, rows, multipv, ...extra) {
  const lines = rows.map(r => [...(multipv[r.fen_key ?? fenKey(r.fen)] ?? [])].sort((a, b) => a.rank - b.rank));
  return sha1(canonical([code, RULES_VERSION, game, rows, lines, extra]));
}

// --- the build ------------------------------------------------------------------------------------------------

/** [every game's moves, game_id → fingerprint]. previous: game_id → [fingerprint, moves] from the last build; a game
 * whose fingerprint hasn't changed keeps those moves instead of being classified again. */
export function classifyAll(db, previous = {}) {
  const games = Object.fromEntries(db.all('SELECT * FROM games').map(g => [g.game_id, g]));
  const rows = db.all(`${POSITIONS_SQL} ORDER BY p.game_id, p.ply`);
  const multipv = loadMultipv(db);
  const byGame = new Map();
  for (const r of rows) {
    if (!byGame.has(r.game_id)) byGame.set(r.game_id, []);
    byGame.get(r.game_id).push(r);
  }
  const out = [];
  const fps = {};
  for (const [gid, grows] of byGame) {
    const fp = fps[gid] = gameFingerprint(games[gid], grows, multipv);
    const old = previous[gid];
    out.push(...(old && old[0] === fp ? old[1] : classifyGame(games[gid], grows, multipv)));
  }
  return [out, fps];
}

/** game_id → [fingerprint, moves] as the last build left them. */
export function previousMoves(db) {
  const fps = Object.fromEntries(db.all('SELECT game_id, fp FROM move_fingerprints').map(r => [r.game_id, r.fp]));
  const out = {};
  for (const m of db.all('SELECT * FROM moves ORDER BY game_id, ply')) {
    if (m.game_id in fps) (out[m.game_id] ??= [fps[m.game_id], []])[1].push(m);
  }
  return out;
}

/** Classify the profile into its moves table (as classify.build writes moves.parquet and moves.fp.json):
 * {moves, games, distribution: [[label, n, pct], ...] most common first}. */
export function build(db) {
  const [out, fps] = classifyAll(db, previousMoves(db));
  db.tx(() => {
    db.exec('DELETE FROM moves; DELETE FROM move_fingerprints;');
    db.insert('moves', MOVES_SCHEMA, out);
    db.insert('move_fingerprints', ['game_id', 'fp'], Object.entries(fps).map(([game_id, fp]) => ({ game_id, fp })));
  });
  const distribution = db.all(`
    SELECT label, count(*) n, round(100.0 * count(*) / sum(count(*)) OVER (), 1) pct
    FROM moves GROUP BY label ORDER BY n DESC, label`).map(r => [r.label, r.n, r.pct]);
  return { moves: out.length, games: new Set(out.map(m => m.game_id)).size, distribution };
}

/** build for some of the games (ids) only, those in `removed` taken out: the other games' moves stay as they are. */
export function buildGames(db, ids, removed = []) {
  let classified = 0;
  db.tx(() => {
    for (const id of removed) for (const t of ['moves', 'move_fingerprints']) db.run(`DELETE FROM ${t} WHERE game_id = ?`, [id]);
    for (const id of ids) {
      const game = db.get('SELECT * FROM games WHERE game_id = ?', [id]);
      const rows = db.all(`${POSITIONS_SQL} WHERE p.game_id = ? ORDER BY p.game_id, p.ply`, [id]);
      const multipv = loadMultipv(db, id);
      const fp = gameFingerprint(game, rows, multipv);
      if (db.value('SELECT fp FROM move_fingerprints WHERE game_id = ?', [id]) === fp) continue;
      for (const t of ['moves', 'move_fingerprints']) db.run(`DELETE FROM ${t} WHERE game_id = ?`, [id]);
      db.insert('moves', MOVES_SCHEMA, classifyGame(game, rows, multipv));
      db.insert('move_fingerprints', ['game_id', 'fp'], [{ game_id: id, fp }]);
      classified += 1;
    }
  });
  return { classified };
}
