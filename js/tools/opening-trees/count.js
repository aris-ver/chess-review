// One game's positions into the aggregation table, with the openings whose sets it is in (decision D2).
//
// A game feeds opening O when every move of O's side made while the game was still on O's line equals the line's
// move: only the opponent may leave it. Its positions count for O while their ply is under O's reach
// (min(MAX_PLY, len + REACH_EXTRA)). Every position counts for its band whatever the mask (mask 0 too): the counts
// at a position are all the games reaching it, as the explorer has them.

import { Chess, san as sanIO } from '../../vendor/chessops.js';
import { fen } from '../../core/chess.js';
import { fenKey } from '../../core/fen.js';
import { encodeMove, hash64 } from '../../core/tree-file.js';
import { DROPPED_GAMBITS, GAMBITS, TREE_OPENINGS } from '../../server/opening-trainer.js';

export const MAX_PLY = 20;
export const REACH_EXTRA = 10;

export const slug = s => s.toLowerCase().replace(/'/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** The gambits' file ids (trees-spec section 15): short, and clear of the ad blockers' names ("counter"). */
export const GAMBIT_IDS = {
  'Danish Gambit': 'w-danish', 'Evans Gambit': 'w-evans', 'Scotch Gambit': 'w-scotch-gambit',
  'Two Knights: Knight Attack (Fried Liver)': 'w-fried-liver', 'Smith-Morra Gambit': 'w-smith-morra',
  "King's Gambit": 'w-kings-gambit', 'Blackmar-Diemer Gambit': 'w-bdg', 'Stafford Gambit': 'b-stafford',
  'Englund Gambit': 'b-englund', 'Albin Countergambit': 'b-albin', 'Budapest Gambit': 'b-budapest',
  'Traxler Counterattack': 'b-traxler',
};

/** The openings with their mask bits, ids, line moves (u16) and reach; `gambit` for those of GAMBITS. */
export function openingList(list = TREE_OPENINGS) {
  if (list.length > 32) throw new Error('at most 32 openings fit the mask');
  return list.map((o, bit) => ({
    bit, name: o.name, side: o.side, uci: [...o.uci], id: GAMBIT_IDS[o.name] ?? `${o.side[0]}-${slug(o.name)}`, gambit: GAMBITS.includes(o) || DROPPED_GAMBITS.includes(o),
    moves: o.uci.map(encodeMove), reach: Math.min(MAX_PLY, o.uci.length + REACH_EXTRA),
  }));
}

/** Plies to walk: positions 0 .. walkLimit - 1 are the ones any opening's reach can hold. */
export const walkLimit = openings => Math.max(...openings.map(o => o.reach));

const PROMO = { knight: 1, bishop: 2, rook: 3, queen: 4 };

/** The u16 of a chessops move in `pos` (castling as the king's two-square step). */
function moveCode(pos, m) {
  let to = m.to;
  if (pos.board.king.has(m.from) && pos.board.rook.has(to) && pos.board.getColor(to) === pos.turn) {
    to = (m.from & 56) + (to > m.from ? 6 : 2);
  }
  return m.from | to << 6 | (m.promotion ? PROMO[m.promotion] : 0) << 12;
}

/** The positions before each of the SAN moves: {hi, lo, moves (u16), error (the SAN that didn't parse)}. */
export function walk(sans) {
  const pos = Chess.default(), n = sans.length;
  const hi = [], lo = [], moves = [];
  for (let p = 0; p < n; p++) {
    const m = sanIO.parseSan(pos, sans[p]);
    if (!m) return { hi, lo, moves, error: sans[p] };
    const [h, l] = hash64(fenKey(fen(pos)));
    hi.push(h); lo.push(l); moves.push(moveCode(pos, m));
    pos.play(m);
  }
  return { hi, lo, moves, error: null };
}

/** The mask of the openings whose sets the game (its moves, u16) is in. */
export function gameMask(openings, moves) {
  let mask = 0;
  for (const o of openings) {
    let inSet = true;
    for (let p = 0; p < o.moves.length && p < moves.length; p++) {
      if (moves[p] === o.moves[p]) continue;
      if ((p % 2 === 0 ? 'white' : 'black') === o.side) inSet = false;
      break;                                   // off the line: the bit stays as it is
    }
    if (inSet) mask |= 1 << o.bit;
  }
  return mask >>> 0;
}

export class Counter {
  constructor({ openings, table }) {
    this.openings = openings;
    this.table = table;
    this.limit = walkLimit(openings);
    this.reachMask = [];
    for (let p = 0; p < this.limit; p++) {
      this.reachMask.push(openings.reduce((m, o) => p < o.reach ? (m | 1 << o.bit) >>> 0 : m, 0));
    }
  }

  /** Count a parsed game (pgn.js parseGame, not skipped). Returns walk()'s result. */
  add(g) {
    const wk = walk(g.sans.length > this.limit ? g.sans.slice(0, this.limit) : g.sans);
    const { hi, lo, moves } = wk, n = moves.length;
    if (!n) return wk;
    const mask = gameMask(this.openings, moves);
    const w = g.result === 0 ? 1 : 0, d = g.result === 1 ? 1 : 0, b = g.result === 2 ? 1 : 0;
    // a repeated position: its first ply, the move played from it last
    for (let p = 0; p < n; p++) {
      let last = p;
      for (let q = p + 1; q < n; q++) if (hi[q] === hi[p] && lo[q] === lo[p]) last = q;
      let first = true;
      for (let q = 0; q < p; q++) if (hi[q] === hi[p] && lo[q] === lo[p]) { first = false; break; }
      if (!first) continue;
      const rating = p % 2 === 0 ? g.white : g.black;
      this.table.add(hi[p], lo[p], moves[last], g.group, w, d, b, rating, (mask & this.reachMask[p]) >>> 0, p);
    }
    return wk;
  }
}
