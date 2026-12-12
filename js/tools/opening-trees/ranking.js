// What players around chess.com 900 reach: kept games with both ratings in 1150-1350 (the filter commit 9556142
// names), counted by their first 1 to 6 plies (UCI, space-joined). Per range in ranking.json; the report sums them.

import { decodeMove } from '../../core/tree-file.js';

export const RANK_LO = 1150;
export const RANK_HI = 1350;
export const RANK_PLIES = 6;

export class Ranking {
  constructor() { this.games = 0; this.prefixes = new Map(); }

  /** A kept game (pgn.js parseGame) and its walked moves (u16). */
  add(g, moves) {
    if (g.white < RANK_LO || g.white > RANK_HI || g.black < RANK_LO || g.black > RANK_HI) return;
    this.games++;
    let s = '';
    for (let k = 0; k < RANK_PLIES && k < moves.length; k++) {
      s += (k ? ' ' : '') + decodeMove(moves[k]);
      this.prefixes.set(s, (this.prefixes.get(s) ?? 0) + 1);
    }
  }

  toJSON() {
    const keys = [...this.prefixes.keys()].sort();
    return { games: this.games, prefixes: Object.fromEntries(keys.map(k => [k, this.prefixes.get(k)])) };
  }

  /** The sum of ranking.json objects. */
  static merge(list) {
    const r = new Ranking();
    for (const j of list) {
      r.games += j.games;
      for (const [k, v] of Object.entries(j.prefixes)) r.prefixes.set(k, (r.prefixes.get(k) ?? 0) + v);
    }
    return r;
  }

  get(prefix) { return this.prefixes.get(prefix) ?? 0; }
}
