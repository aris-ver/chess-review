// Reduce: the ranges' spilled counts summed by partition into reduced/; build: the tree files and index.json.
//
// build keeps only what a drill can reach (the drill-reach walk, drillReach below): from the start position, per
// opening and band, while the ply is under the opening's reach, following at the opponent's turns exactly the
// replies the trainer offers (opening-trainer.js replies(): REPLY_SHARE, REPLY_MAX, REPLY_COVER, the line's move)
// and at the trained side's turns the line's move on the line, off it the strong players' moves with OWN_SHARE of
// their games, at most OWN_MAX. A position the walk reaches with fewer than MIN_GAMES games is kept as a stub (its
// totals, no moves), so "players rarely reach this" stays true; a position not in a file is one no drill there
// reaches through those moves (the reader answers null: not covered). The strong file is the union of the trained
// side's positions over every band's walk, so it serves every band.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { boardFromFen, fen, parseUci, push } from '../../core/chess.js';
import { fenKey } from '../../core/fen.js';
import { START_KEY } from '../../core/opening-tree.js';
import { TreeWriter, decodeMove, hash64 } from '../../core/tree-file.js';
import { BANDS } from '../../server/lichess-explorer.js';
import { REPLY_COVER, REPLY_MAX, REPLY_SHARE, STRONG } from '../../server/opening-trainer.js';
import { GROUPS, SPEEDS } from './pgn.js';
import { PARTITIONS, RECORD, growingTable, partitionName } from './table.js';

export const MIN_GAMES = 20;
// Off the line, the trained side's moves the walk follows: the strong players' moves with this share of their games,
// at most this many. They cover the trainer's 'popular' pick and most engine picks; a drill going elsewhere falls
// back to the live explorer (with a token) or ends as beyond the built-in data.
export const OWN_SHARE = 0.10;
export const OWN_MAX = 3;
export const MAX_MOVES = 8;
export const MIN_SHARE = 0.01;
export const WARN_BYTES = 8 * 1024 * 1024;
// A gambit ships when, at Lichess bands 1000 + 1200 at the position after its line, it has this many games and its
// side scores this much (W + D/2); these ship regardless (trees-spec section 15).
export const GAMBIT_GAMES = 2000;
export const GAMBIT_SCORE = 0.5;
export const GAMBIT_ALWAYS = ['Danish Gambit'];
export const GAMBIT_BANDS = ['1000', '1200'];
export const MAX_BYTES = 24 * 1024 * 1024;
// scripts/build_web.js's BLOCKED_NAME (that script builds on import, so it can't be imported): ad blockers block
// files of these names
export const BLOCKED_NAME = new RegExp('analy[sz]|track|stats?\\b|statistic|metric|telemetr|beacon|pixel|advert|(^|[-_.])ads?([-_.]|$)'
  + '|counter|collect|insight|fingerprint', 'i');

/** Group indices of each band (the last band takes every group above it: the explorer's 2500 is 2500+) and of the
 * strong file. */
export const BAND_GROUPS = Object.fromEntries(BANDS.map((b, i) => [String(b),
  GROUPS.map((g, k) => [g, k]).filter(([g]) => g >= b && (i === BANDS.length - 1 || g < BANDS[i + 1])).map(([, k]) => k)]));
export const STRONG_GROUPS = GROUPS.map((g, k) => [g, k]).filter(([g]) => g >= Math.min(...STRONG)).map(([, k]) => k);
export const FILES = [...BANDS.map(String), 'strong'];

const groupsOf = file => file === 'strong' ? STRONG_GROUPS : BAND_GROUPS[file];

/** Position runs of sorted records: calls fn(records [{...}], from, to) for each run of equal (hi, lo). */
function positions(buf, fn) {
  const n = buf.length / RECORD;
  let a = 0;
  while (a < n) {
    const hi = buf.readUInt32LE(a * RECORD), lo = buf.readUInt32LE(a * RECORD + 4);
    let b = a + 1;
    while (b < n && buf.readUInt32LE(b * RECORD) === hi && buf.readUInt32LE(b * RECORD + 4) === lo) b++;
    fn(hi, lo, a, b);
    a = b;
  }
}

const sideOfPly = ply => ply % 2 === 0 ? 'white' : 'black';

/** Reduce one partition over the range dirs: sum, keep the positions some file could keep, write reduced/p-xx.bin
 * (records sorted by hi, lo, move, group; each with its position's mask OR and lowest ply). */
export function reducePartition({ work, p, ranges, openings, minGames = MIN_GAMES }) {
  const t = growingTable(16);
  let read = 0;
  for (const r of ranges) {
    const f = join(work, 'ranges', r, partitionName(p));
    if (!existsSync(f)) continue;
    const buf = readFileSync(f);
    read += buf.length / RECORD;
    t.addRecords(buf);
  }
  const slots = t.sorted();
  const keep = [];
  let a = 0, kept = 0;
  const groupTotal = new Float64Array(GROUPS.length);
  while (a < slots.length) {
    const s0 = slots[a];
    let b = a, mask = 0, ply = 255;
    groupTotal.fill(0);
    while (b < slots.length && t.hi[slots[b]] === t.hi[s0] && t.lo[slots[b]] === t.lo[s0]) {
      const s = slots[b];
      mask = (mask | t.m[s]) >>> 0;
      if (t.p[s] < ply) ply = t.p[s];
      groupTotal[t.mg[s] >>> 16] += t.w[s] + t.d[s] + t.b[s];
      b++;
    }
    if (mask) {
      const stm = sideOfPly(ply);
      let ok = false;
      for (const o of openings) {
        if (!(mask & 1 << o.bit)) continue;
        const files = o.side === stm ? ['strong'] : BANDS.map(String);
        for (const f of files) {
          let tot = 0;
          for (const g of groupsOf(f)) tot += groupTotal[g];
          if (tot >= minGames) { ok = true; break; }
        }
        if (ok) break;
      }
      if (ok) {
        kept++;
        for (let k = a; k < b; k++) keep.push(slots[k]);
        for (let k = a; k < b; k++) { t.m[slots[k]] = mask; t.p[slots[k]] = ply; }
      }
    }
    a = b;
  }
  mkdirSync(join(work, 'reduced'), { recursive: true });
  writeFileSync(join(work, 'reduced', partitionName(p)), t.records(keep));
  return { partition: p, read, keys: slots.length, positions: kept, records: keep.length };
}

/** reduced/ in memory, looked up by position: recs(hi, lo) gives its records ([{move, group, white, draws, black,
 * rsum}]) or null. Per partition a sorted index of position starts, binary searched. */
export class ReducedIndex {
  constructor(work) {
    this.parts = [];
    for (let p = 0; p < PARTITIONS; p++) {
      const f = join(work, 'reduced', partitionName(p));
      if (!existsSync(f)) { this.parts.push(null); continue; }
      const buf = readFileSync(f), hi = [], lo = [], at = [];
      positions(buf, (h, l, a) => { hi.push(h); lo.push(l); at.push(a); });
      at.push(buf.length / RECORD);
      this.parts.push({ buf, hi: Uint32Array.from(hi), lo: Uint32Array.from(lo), at: Uint32Array.from(at) });
    }
  }

  recs(h, l) {
    const part = this.parts[h >>> 24];
    if (!part) return null;
    const { buf, hi, lo, at } = part;
    let a = 0, b = hi.length - 1;
    while (a <= b) {
      const m = (a + b) >>> 1;
      if (hi[m] < h || (hi[m] === h && lo[m] < l)) a = m + 1;
      else if (hi[m] === h && lo[m] === l) {
        const out = [];
        for (let k = at[m]; k < at[m + 1]; k++) {
          const o = k * RECORD;
          out.push({ move: buf.readUInt16LE(o + 8), group: buf.readUInt8(o + 10), white: buf.readUInt32LE(o + 12),
            draws: buf.readUInt32LE(o + 16), black: buf.readUInt32LE(o + 20), rsum: buf.readDoubleLE(o + 24) });
        }
        return out;
      } else b = m - 1;
    }
    return null;
  }
}

/** The replies the trainer offers at an opponent's turn (opening-trainer.js replies(), over a file's moves in their
 * order): share >= REPLY_SHARE, at most REPLY_MAX, until REPLY_COVER is covered, and the line's move. u16s. */
export function trainerReplies(moves, total, lineMove = null) {
  const picked = [];
  let cover = 0;
  for (const m of moves) {
    const games = m.white + m.draws + m.black, share = total ? games / total : 0;
    const keep = m.move === lineMove || (share >= REPLY_SHARE && picked.length < REPLY_MAX && cover < REPLY_COVER);
    if (!keep) continue;
    cover += share;
    picked.push(m.move);
  }
  if (lineMove !== null && !picked.includes(lineMove)) picked.push(lineMove);
  return picked;
}

/** The trained side's moves the walk follows: the line's move on the line, else the strong moves with OWN_SHARE of
 * the games, at most OWN_MAX (none when the position has under `minGames`: the trainer asks the engine there). */
export function ownMoves(moves, total, lineMove = null, minGames = MIN_GAMES) {
  if (lineMove !== null) return [lineMove];
  if (total < minGames) return [];
  return moves.filter(m => (m.white + m.draws + m.black) >= OWN_SHARE * total).slice(0, OWN_MAX).map(m => m.move);
}

/** The drill-reach walk of one opening: Map file -> Map "hi,lo" -> {hi, lo, ply, white, draws, black, moves}.
 * `recs(hi, lo)` looks a position up in reduced/. */
export function drillReach(o, recs, { minGames = MIN_GAMES } = {}) {
  const files = new Map(FILES.map(f => [f, new Map()]));
  const store = (file, hi, lo, ply, m, onLineHere, stub) => {
    const k = `${hi},${lo}`, map = files.get(file), had = map.get(k);
    const entry = { hi, lo, ply, white: m.white, draws: m.draws, black: m.black, moves: stub ? [] : m.moves };
    // reached on the line and off it: keep the one with the line's move (a superset); else the first (lowest ply)
    if (!had || (onLineHere && !had.onLine)) map.set(k, { ...entry, onLine: onLineHere, ply: had ? Math.min(had.ply, ply) : ply });
  };
  for (const band of BANDS.map(String)) {
    const seen = new Set();
    let level = [{ board: boardFromFen(START_KEY + ' 0 1'), ply: 0, onLine: true, edge: null }];
    while (level.length) {
      const next = [];
      for (const { board, ply, onLine, edge } of level) {
        if (ply >= o.reach) continue;
        const [hi, lo] = hash64(fenKey(fen(board)));
        const lineMove = onLine && ply < o.uci.length ? o.moves[ply] : null;
        const sk = `${hi},${lo},${lineMove !== null}`;
        if (seen.has(sk)) continue;
        seen.add(sk);
        const own = board.turn === o.side, file = own ? 'strong' : band;
        const r = recs(hi, lo);
        let m = r ? fileMoves(r, groupsOf(file), lineMove) : null;
        // not in reduced/: under MIN_GAMES everywhere; the games of the move that led here are a lower bound
        if (!m) m = edge && !own ? { total: edge.white + edge.draws + edge.black, ...edge, moves: [] } : { total: 0, white: 0, draws: 0, black: 0, moves: [] };
        const stub = m.total < minGames;
        store(file, hi, lo, ply, m, lineMove !== null, stub);
        const follow = own ? ownMoves(m.moves, m.total, lineMove, minGames)
          : stub ? (lineMove !== null ? [lineMove] : []) : trainerReplies(m.moves, m.total, lineMove);
        for (const mv of follow) {
          const b = boardFromFen(fen(board)), u = decodeMove(mv);
          push(b, parseUci(b, u));
          const e = m.moves.find(x => x.move === mv);
          next.push({ board: b, ply: ply + 1, onLine: lineMove !== null && mv === lineMove,
            edge: e && !own ? { white: e.white, draws: e.draws, black: e.black } : null });
        }
      }
      level = next;
    }
  }
  return files;
}

/** hash "hi,lo" of the position after the whole line. */
export function lineEnd(o) {
  const board = boardFromFen(START_KEY + ' 0 1');
  for (const u of o.uci) push(board, parseUci(board, u));
  return hash64(fenKey(fen(board))).join(',');
}

/** The moves of one position for a file's groups: [{move, white, draws, black, avg}] most played first, at most
 * MAX_MOVES with at least MIN_SHARE of the games, plus the line's move; and the position's totals. */
export function fileMoves(recs, groups, lineMove = null) {
  const by = new Map();
  let white = 0, draws = 0, black = 0;
  for (const r of recs) {
    if (!groups.includes(r.group)) continue;
    let m = by.get(r.move);
    if (!m) by.set(r.move, m = { move: r.move, white: 0, draws: 0, black: 0, rsum: 0 });
    m.white += r.white; m.draws += r.draws; m.black += r.black; m.rsum += r.rsum;
    white += r.white; draws += r.draws; black += r.black;
  }
  const total = white + draws + black;
  const all = [...by.values()].map(m => ({ ...m, games: m.white + m.draws + m.black })).filter(m => m.games > 0);
  all.sort((x, y) => y.games - x.games || x.move - y.move);
  const kept = all.filter((m, i) => i < MAX_MOVES && m.games >= MIN_SHARE * total);
  if (lineMove !== null && !kept.some(m => m.move === lineMove)) {
    const lm = all.find(m => m.move === lineMove);
    if (lm) { kept.push(lm); kept.sort((x, y) => y.games - x.games || x.move - y.move); }
  }
  return {
    total, white, draws, black,
    moves: kept.map(m => ({ move: m.move, white: m.white, draws: m.draws, black: m.black, avg: Math.round(m.rsum / m.games) })),
  };
}

const sha256 = b => createHash('sha256').update(b).digest('hex');

/** The tree files of every opening (gambits only when they pass the ship rule) and index.json into `out`. Returns
 * {index, warnings, files, gambits}; throws when a file is over MAX_BYTES (after writing the others, so they can be
 * looked at). `gambitGames` scales the ship rule's game count (a pilot over part of the month). */
export function build({ work, out, openings, minGames = MIN_GAMES, built = new Date().toISOString(), log = () => {},
  maxBytes = MAX_BYTES, warnBytes = WARN_BYTES, gambitGames = GAMBIT_GAMES }) {
  const meta = JSON.parse(readFileSync(join(work, 'meta.json'), 'utf8'));
  const red = JSON.parse(readFileSync(join(work, 'reduced', 'meta.json'), 'utf8'));
  if (minGames < red.min_games) throw new Error(`reduced/ was made with --min-games ${red.min_games}: reduce again for ${minGames}`);
  const month = /(\d{4}-\d{2})\.pgn\.zst$/.exec(meta.url)?.[1] ?? 'unknown';
  const tag = `opening-trees-${month}`;
  const writers = new Map(), stats = new Map(), ends = new Map();
  const shipGroups = GAMBIT_BANDS.flatMap(b => BAND_GROUPS[b]);
  for (const o of openings) if (o.gambit) ends.set(lineEnd(o), { o, games: 0, white: 0, draws: 0, black: 0 });
  for (const o of openings) {
    for (const f of FILES) {
      const file = `${o.id}.${f}.bin`;
      if (BLOCKED_NAME.test(file)) throw new Error(`${file}: ad blockers block a file of that name. Rename it.`);
      writers.set(`${o.bit}:${f}`, new TreeWriter());
      stats.set(`${o.bit}:${f}`, { plies: [], root: 0, deepest: 0, stubs: 0 });
    }
  }
  const red2 = new ReducedIndex(work), recs = (h, l) => red2.recs(h, l);
  for (const [key, end] of ends) {
    const [h, l] = key.split(',').map(Number), r = recs(h, l);
    if (r) Object.assign(end, (({ total, white, draws, black }) => ({ games: total, white, draws, black }))(fileMoves(r, shipGroups)));
  }
  const gambits = [...ends.values()].map(({ o, games, white, draws, black }) => {
    const score = games ? ((o.side === 'white' ? white : black) + draws / 2) / games : 0;
    const always = GAMBIT_ALWAYS.includes(o.name), kept = always || (games >= gambitGames && score >= GAMBIT_SCORE);
    const why = always ? 'always kept' : kept ? 'passes' : games < gambitGames ? `under ${gambitGames} games` : 'gambit side under 50%';
    return { id: o.id, name: o.name, side: o.side, uci: o.uci, games, white, draws, black, score: Math.round(score * 1000) / 1000, kept, why };
  });
  const dropped = new Set(gambits.filter(g => !g.kept).map(g => g.id));
  for (const o of openings) {
    if (dropped.has(o.id)) continue;
    for (const [f, map] of drillReach(o, recs, { minGames })) {
      const w = writers.get(`${o.bit}:${f}`), st = stats.get(`${o.bit}:${f}`);
      const list = [...map.values()].sort((x, y) => x.hi - y.hi || x.lo - y.lo);
      for (const e of list) {
        w.add(e.hi, e.lo, e.white, e.draws, e.black, e.moves);
        st.plies[e.ply] = (st.plies[e.ply] ?? 0) + 1;
        if (e.ply > st.deepest) st.deepest = e.ply;
        if (e.onLine && e.ply <= 1) st.root = e.white + e.draws + e.black;
        if (!e.moves.length) st.stubs++;
      }
    }
  }
  mkdirSync(out, { recursive: true });
  for (const name of readdirSync(out)) if (name.endsWith('.bin') || name === 'index.json') rmSync(join(out, name));
  const warnings = [], over = [], report = [];
  const index = {
    format: 1, tag, month, source: { url: meta.url, etag: meta.etag }, built, min_games: minGames, max_moves: MAX_MOVES,
    speeds: SPEEDS, groups: Object.fromEntries(BANDS.map(b => [String(b), BAND_GROUPS[String(b)].map(g => GROUPS[g])])),
    strong: STRONG_GROUPS.map(g => GROUPS[g]), openings: [],
  };
  for (const o of openings) {
    if (dropped.has(o.id)) continue;
    const files = {};
    for (const f of FILES) {
      const w = writers.get(`${o.bit}:${f}`), file = `${o.id}.${f}.bin`;
      const side = f === 'strong' ? o.side : o.side === 'white' ? 'black' : 'white';
      const raw = w.finish({ id: o.id, file: f, side_to_move: side, max_ply: o.reach, month, min_games: minGames,
        groups: groupsOf(f).map(g => GROUPS[g]) });
      const gz = gzipSync(raw, { level: 9 });
      writeFileSync(join(out, file), gz);
      files[f] = { file, positions: w.size, bytes: gz.length, sha256: sha256(gz) };
      const st = stats.get(`${o.bit}:${f}`);
      report.push({ id: o.id, name: o.name, file: f, positions: w.size, stubs: st.stubs, raw: raw.length, bytes: gz.length, deepest: st.deepest,
        root_games: st.root, plies: Array.from(st.plies, v => v ?? 0) });
      if (gz.length > maxBytes) over.push(`${file}: ${gz.length} bytes`);
      else if (gz.length > warnBytes) warnings.push(`${file}: ${gz.length} bytes, over 8 MiB (phone memory)`);
      log(`${file}: ${w.size} positions, ${gz.length} bytes`);
    }
    index.openings.push({ id: o.id, name: o.name, side: o.side, uci: o.uci, max_ply: o.reach, files });
  }
  writeFileSync(join(work, 'build.json'), JSON.stringify({ out, built, min_games: minGames, own_share: OWN_SHARE, own_max: OWN_MAX, gambit_games: gambitGames, gambits, warnings, over, files: report }, null, 1) + '\n');
  if (over.length) throw new Error(`files over 24 MiB: ${over.join('; ')}`);
  writeFileSync(join(out, 'index.json'), JSON.stringify(index, null, 1) + '\n');
  return { index, warnings, files: report, gambits };
}
