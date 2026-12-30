// The line finder's positions: each one once (by fenKey, so transpositions share everything known about it), with the
// replies players make there, the strong players' moves, the engine's opinion, and the move Practice would teach.
//
// What is known of a position is filled in when it is asked for. The coverage maths (coverage.js) reads what is there
// without waiting and notes what is missing in `wanted`; settle() then gets all of it at once, so the engines work
// side by side.

import { boardFromFen, copy, fen, givesCheck, isCapture, isCheck, isCheckmate, isGameOver, parseUci, pieceTypeAt, push, san, uci as uciOf } from '../../core/chess.js';
import { fenKey } from '../../core/fen.js';
import { START_KEY } from '../../core/opening-tree.js';
import { povWinPct } from '../../core/pov.js';
import { DEEP_MISTAKES } from '../../server/opening-mistakes.js';
import { ALSO_OK, BOOK_MAX, MIN_GAMES, POPULAR_OK, PUNISH, STRONG, THEORY_SHARE } from '../../server/opening-trainer.js';

export const LEVELS = [1000, 1200, 1400];  // the opponents' bands, their games added up
export const MULTIPV = 3;                  // as Practice searches (config.js MULTIPV_N): `also` comes from these lines
export const NODES = 500_000;
export const HABIT_NODES = 150_000;        // for the question coverage asks most, whether a move from habit is still good
                                           // (good()): nothing taught or written comes from these searches

/** The opening's built files as the finder reads them. src: OpeningTrees.for(line, side).
 *   theirs(fen)  the replies of the LEVELS' players, their games added up
 *   strong(fen)  the 2000+ players' moves for the trained side */
export function treeData(src, levels = LEVELS) {
  const add = async (f, asks) => {
    const games = new Map();
    let total = 0;
    for (const a of asks) {
      const s = await src.moves(f, a);
      if (!s?.moves.length) continue;    // a stub: reached, too few games to list
      total += s.total;
      for (const m of s.moves) games.set(m.uci, (games.get(m.uci) ?? 0) + m.games);
    }
    return { total, moves: [...games].map(([uci, n]) => ({ uci, games: n })) };
  };
  return { theirs: f => add(f, levels.map(l => [l])), strong: f => add(f, [STRONG]) };
}

const NONE = { total: 0, moves: [] };

/** Whether the move of the position `ys` means the same in `y`: legal there, as a capture of the same piece or none,
 * giving check or not, answering one or not. A move learned to block a check isn't what a player
 * thinks of when there is none. */
export function fits(ys, y, u) {
  try {
    const what = b => { const m = parseUci(b, u); return [isCheck(b), isCapture(b, m) && pieceTypeAt(b, m.to), givesCheck(b, m)].join(); };
    return what(ys.board) === what(y.board);
  } catch {
    return false;                      // not legal here
  }
}

const winOf = r => povWinPct(r.eval_cp, r.mate_in, 'white', 'white');

export class Positions {
  /** data: treeData()'s shape; engine: search(fen, nodes, multipv) as engine.js's; side: the side trained;
   * mistakes: the moves only a deeper search sees through (opening-mistakes.js's shape), as Practice has them. */
  constructor({ data, engine, side, nodes = NODES, habitNodes = Math.min(nodes, HABIT_NODES), mistakes = DEEP_MISTAKES }) {
    Object.assign(this, { data, engine, side, nodes, habitNodes, mistakes });
    this.byKey = new Map();
    this.wanted = new Map();             // what a reader missed → the function that gets it
    this.start = this.at(boardFromFen(START_KEY + ' 0 1'));
  }

  at(board) {
    const f = fen(board), key = fenKey(f);
    let n = this.byKey.get(key);
    if (!n) {
      // the halfmove clock is dropped: it depends on the move order, and which order comes first on the engines' timing
      const own = copy(board);
      own.halfmoves = 0;
      n = { key, fen: fen(own), board: own, ours: board.turn === this.side, over: isGameOver(board), children: new Map(),
            within: new Map(), losses: new Map() };
      this.byKey.set(key, n);
    }
    return n;
  }

  /** The position after a move, or null when it isn't legal here. */
  child(n, u) {
    let c = n.children.get(u);
    if (c === undefined) {
      try {
        const b = copy(n.board);
        push(b, parseUci(b, u));
        c = this.at(b);
      } catch {
        c = null;
      }
      n.children.set(u, c);
    }
    return c;
  }

  walk(ucis, n = this.start) {
    for (const u of ucis) {
      n = this.child(n, u);
      if (!n) throw new Error(`illegal move ${u}`);
    }
    return n;
  }

  san(n, u) {
    return san(n.board, parseUci(n.board, u));
  }

  async load(n, what, fn) {
    if (n[what] === undefined) n[what] = fn();
    return n[what] = await n[what];
  }

  /** The replies players make (their turn) or the strong players' moves (ours), most played first, with shares.
   * `share` is of all the games, so what the files left out (moves under 1%) is what the shares miss. */
  stats(n) {
    return this.load(n, 'played', async () => {
      const s = (await (n.ours ? this.data.strong(n.fen) : this.data.theirs(n.fen))) ?? NONE;
      const moves = s.moves.map(m => ({ uci: uciOf(parseUci(n.board, m.uci)), games: m.games, share: m.games / s.total }));
      return { total: s.total, moves: moves.sort((a, b) => b.games - a.games || (a.uci < b.uci ? -1 : 1)) };
    });
  }

  /** The engine's best moves: [{uci, win, eval_cp, mate_in, pv}], `win` the mover's win %. Where a move is a listed
   * deep mistake, it is left out and the list's best move comes first, searched by itself when the lines miss it. */
  ranks(n) {
    return this.load(n, 'lines', async () => {
      if (n.over) return [];
      const got = (await this.engine.search(n.fen, this.nodes, MULTIPV))
        .map(r => ({ uci: uciOf(parseUci(n.board, r.move)), win: winOf(r), eval_cp: r.eval_cp, mate_in: r.mate_in, pv: r.pv }));
      const deep = this.mistakes[n.key];
      if (!deep) return got;
      let best = got.find(r => r.uci === deep.best);
      if (!best) {
        const [r] = await this.ranks(this.child(n, deep.best));
        if (r) best = { uci: deep.best, win: 100 - r.win, eval_cp: r.eval_cp == null ? null : -r.eval_cp, mate_in: r.mate_in == null ? null : -r.mate_in, pv: [deep.best, ...r.pv] };
      }
      return [...(best ? [best] : []), ...got.filter(r => r !== best && !deep.loses[r.uci])];
    });
  }

  /** The position from the trained side's view: {win, pawns, mate}; `mate` signed, 0 when mated now. */
  async value(n) {
    const sign = n.ours ? 1 : -1;
    if (n.over) return isCheckmate(n.board) ? { win: n.ours ? 0 : 100, pawns: null, mate: 0 } : { win: 50, pawns: 0, mate: null };
    const [r] = await this.ranks(n);
    if (!r) return { win: 50, pawns: null, mate: null };
    return { win: n.ours ? r.win : 100 - r.win, pawns: r.eval_cp == null ? null : sign * r.eval_cp / 100 || 0,
             mate: r.mate_in == null ? null : sign * r.mate_in };
  }

  /** Win % the mover gives away playing `u` instead of the engine's best, as Trainer.loss() counts it. */
  loss(n, u) {
    const deep = this.mistakes[n.key]?.loses[u];
    if (deep) return deep;
    if (!n.losses.has(u)) {
      n.losses.set(u, (async () => {
        const ranks = await this.ranks(n);
        if (!ranks.length) return 0;
        const own = ranks.find(r => r.uci === u);
        const { win } = own ?? await this.value(this.child(n, u));
        // value() is the trained side's; the mover may be the other
        return Math.max(0, ranks[0].win - (own || n.ours ? win : 100 - win));
      })());
    }
    return n.losses.get(u);
  }

  /** Whether `u` is as good as the best (within `tol` win %). A move the engine's lines leave out is worse than the
   * last of them: when that one is already too far behind, nothing is searched. */
  async good(n, u, tol = ALSO_OK) {
    const c = this.child(n, u);
    if (!c || this.mistakes[n.key]?.loses[u] > tol) return false;
    const ranks = await this.ranks(n), last = ranks.at(-1);
    if (!ranks.length || c.over || ranks.some(r => r.uci === u)) return await this.loss(n, u) <= tol;
    if (ranks.length === MULTIPV && ranks[0].win - last.win > tol) return false;
    const [r] = await this.engine.search(c.fen, this.habitNodes, 1);
    return !!r && ranks[0].win - (100 - winOf(r)) <= tol;
  }

  /** Whether players' games go on after `u` (Trainer.covered). */
  async covered(n, u) {
    return (await this.stats(this.child(n, u))).total >= MIN_GAMES;
  }

  /** The move taught in a position of ours, by Practice's rule (Trainer.myMove, no Lichess token):
   *   {uci, source, also, strong, theory?, covered?}
   *     source   punish | popular | engine
   *     also     the moves within ALSO_OK of the best, which Practice counts as right too
   *     strong   how many strong players' games the position has
   *     theory   strong players' choice though the engine prefers another by more than POPULAR_OK
   * One move per position: the first ask decides, from the reply it was reached by (`from`, `reply`). */
  choose(n, from = null, reply = null) {
    return this.load(n, 'choice', async () => {
      const ranks = await this.ranks(n);
      if (!ranks.length) return null;
      const s = await this.stats(n), out = { uci: ranks[0].uci, source: 'engine', strong: s.total };
      if (from && await this.loss(from, reply) >= PUNISH) out.source = 'punish';
      else if (s.total >= MIN_GAMES) {
        const top = s.moves[0], l = await this.loss(n, top.uci);
        if (!this.mistakes[n.key]?.loses[top.uci] && (l <= POPULAR_OK || (top.share >= THEORY_SHARE && l < BOOK_MAX))) {
          [out.uci, out.source] = [top.uci, 'popular'];
          if (l > POPULAR_OK) out.theory = true;
        }
      }
      const good = ranks.filter(r => ranks[0].win - r.win <= ALSO_OK).map(r => r.uci);
      out.also = good.filter(u => u !== out.uci);
      if (!await this.covered(n, out.uci)) {
        for (const u of out.also) {
          if (!await this.covered(n, u)) continue;
          Object.assign(out, { uci: u, covered: true, also: [out.uci, ...out.also.filter(x => x !== u)] });
          if (out.source === 'popular') out.source = 'engine';
          break;
        }
      }
      return out;
    });
  }

  // --- for readers that don't wait ---------------------------------------------------------------------------------

  want(id, fn) {
    if (!this.wanted.has(id)) this.wanted.set(id, fn);
    return null;
  }
  /** stats() when it is there, else null (and asked for). */
  statsNow(n) {
    return n.played && !n.played.then ? n.played : this.want(`s ${n.key}`, () => this.stats(n));
  }
  /** good() when it is known, else null (and asked for). */
  goodNow(n, u) {
    const g = n.within.get(u);
    if (g !== undefined) return g;
    if (!this.child(n, u)) return false;
    return this.want(`g ${n.key} ${u}`, async () => { n.within.set(u, await this.good(n, u)); });
  }
  /** Gets everything asked for; false when there was nothing. */
  async settle() {
    const all = [...this.wanted.values()];
    this.wanted.clear();
    await Promise.all(all.map(f => f()));
    return all.length > 0;
  }
}
