// The opening trainer: learn an opening's line, then drill it against the replies players at your level make, and
// learn to punish the ones that are mistakes.
//
// Stateless: the page sends the opening's line, the side trained, the opponents' rating band and the moves so far, and
// gets back what happens in the position they reach:
//
//   your turn: the move to play (`expected`) and where it comes from (`source`):
//     book     still on the opening's line
//     punish   the opponent's last move was a mistake: the engine's refutation
//     popular  what 2000+ players play most here, the engine not calling it a mistake
//     engine   the strong players' favourite is a mistake here, or they have too few games: the engine's move
//   off the line, `also` lists the other moves as good as it (within ALSO_OK win %, from the search's MultiPV lines):
//   they count as right too, so an equally good move isn't a miss and a move the engine prefers today but not
//   tomorrow (a deeper cached search, another thread count) doesn't turn yesterday's answer into a miss
//   their turn: the replies players in the band make here (`replies`), each with its share of the games, the win %
//     it gives away (`loss`) and a label; the page picks one, weighted by share. On the line, the line's move is
//     always among them (`line: true`); `forced` names it when the opponent is kept on the line (the page's Learn
//     mode), and in Test mode the opponent may leave it, as players at that level do.
//
// A drill ends `extra` plies after the opening's line (the page's Keep playing asks again with a bigger one, up to
// MAX_PLIES), or where the band has too few games (but see below).
//
// judge(): a wrong move tried on your turn (Test mode): what it gives away, and how the engine punishes it.
//
// An opening with built-in data, drilled without a Lichess token, always plays on to that point (or the game's end):
//   your turn: when the move chosen leads to a position the band's file doesn't have (with enough games), the first
//     move of `also` that leads into the file is played instead (`covered: true`), the first one staying right too
//   their turn: where the file has no games, or too few, the engine plays for them: one reply, `source: 'engine'`,
//     and a `note` saying so
//
// The opening list: a short list of common first openings, or the opening tree's named positions (core/opening-tree.js)
// matching a search, each with the shortest line reaching it.

import { boardFromFen, copy, fen, isCapture, isGameOver, parseUci, push, san, uci as uciOf } from '../core/chess.js';
import { BLUNDER, INACCURACY, MISTAKE } from '../core/config.js';
import { material } from '../core/facts.js';
import { fenKey } from '../core/fen.js';
import { START_KEY, bookMoves, nameOf } from '../core/opening-tree.js';
import { povWinPct } from '../core/pov.js';
import { pyRound } from '../core/py.js';
import { NoEvalError, afterFromLine } from './explore.js';
import { BadRequest } from './http.js';
import { BANDS, ExplorerError, NoToken, bandLabel } from './lichess-explorer.js';
import { DEEP_MISTAKES } from './opening-mistakes.js';
import { TreeMissing } from './opening-trees.js';

export const STRONG = [2000, 2200, 2500];  // whose moves your side copies once the line has run out
export const MIN_GAMES = 20;               // fewer games than this in a position: its counts are noise, the drill ends
export const REPLY_SHARE = 0.03;           // replies rarer than this aren't drilled...
export const REPLY_COVER = 0.92;           // ...nor the tail once the ones kept cover this much of the games
export const REPLY_MAX = 5;
export const POPULAR_OK = 5;               // the strong players' move is used unless it gives away more win % than this
export const ALSO_OK = 2;                  // a move within this much win % of the one to play counts as right too
export const BOOK_SHARE = 0.15;            // a move strong players choose this often is book: never judged a mistake
                                           // (a gambit's sacrifice is theory however the engine rates it), unless...
export const BOOK_MAX = BLUNDER;           // ...it gives away this much win % or more
export const THEORY_SHARE = 0.5;           // to be the move taught, though it gives away more than POPULAR_OK, it takes this
                                           // much of their games: past the first moves 15% lets losing ones in
export const PUNISH = MISTAKE;             // an opponent's move giving away this much is one to punish
export const MAX_PLIES = 60;                // a drill (and Keep playing) stops here
export const PUNISH_PLIES = 3;             // how much of the engine's line a wrong move's punishment plays
export const DECLINE_SHARE = 0.05;         // a reply off the line this common is a decline Learn teaches...
export const DECLINE_MAX = 3;              // ...the most common few at each of the opponent's moves on the line
const ENGINE_NOTE = 'No games at this level from here: the engine replies.';

/** Openings to start with: [name, UCI line, the side learning it]. Chosen from what players around chess.com 900
 *  (Lichess 1150-1350, both players) reach most often in blitz, rapid and classical games (Lichess, November 2025):
 *  White's main 1.e4 e5 systems plus an answer to each common reply other than 1...e5, and for Black short lines,
 *  so the band's own replies (2.Nf3 against the French and Caro-Kann, the London against 1...d5) stay on the line. */
export const POPULAR = [
  ['Italian Game', 'e2e4 e7e5 g1f3 b8c6 f1c4', 'white'],
  ['Scotch Game', 'e2e4 e7e5 g1f3 b8c6 d2d4', 'white'],
  ['Ruy Lopez', 'e2e4 e7e5 g1f3 b8c6 f1b5', 'white'],
  ['Scandinavian Defense: 3.Nc3', 'e2e4 d7d5 e4d5 d8d5 b1c3', 'white'],
  ['Sicilian Defense: 2.Nf3', 'e2e4 c7c5 g1f3', 'white'],
  ['French Defense: Advance Variation', 'e2e4 e7e6 d2d4 d7d5 e4e5', 'white'],
  ['Caro-Kann Defense: Advance Variation', 'e2e4 c7c6 d2d4 d7d5 e4e5', 'white'],
  ['London System', 'd2d4 d7d5 c1f4', 'white'],
  ["Queen's Gambit", 'd2d4 d7d5 c2c4', 'white'],
  ['Italian Game: Two Knights Defense', 'e2e4 e7e5 g1f3 b8c6 f1c4 g8f6', 'black'],
  ['Scandinavian Defense', 'e2e4 d7d5', 'black'],
  ['Sicilian Defense', 'e2e4 c7c5', 'black'],
  ['French Defense', 'e2e4 e7e6', 'black'],
  ['Caro-Kann Defense', 'e2e4 c7c6', 'black'],
  ["Queen's Pawn Game: 1...d5", 'd2d4 d7d5', 'black'],
].map(([name, line, side]) => ({ name, uci: line.split(' '), side }));

/** Gambits for chess.com 700-1000 (Lichess about 1000-1400): lines where defenders at that level often go wrong.
 *  The November 2026 build kept 8 of 12 candidates (at least 2,000 games at the line's end at Lichess 1000-1399 and
 *  the gambit side scoring 50%; the Danish always), .coordination/trees-spec.md section 15. Dropped for scoring
 *  under 50% there: Englund 48.4%, Albin Countergambit 46.1%, Budapest 48.4%, Traxler Counterattack 47.3%. */
export const GAMBITS = [
  ['Danish Gambit', 'e2e4 e7e5 d2d4 e5d4 c2c3', 'white'],
  ['Evans Gambit', 'e2e4 e7e5 g1f3 b8c6 f1c4 f8c5 b2b4', 'white'],
  ['Scotch Gambit', 'e2e4 e7e5 g1f3 b8c6 d2d4 e5d4 f1c4', 'white'],
  ['Two Knights: Knight Attack (Fried Liver)', 'e2e4 e7e5 g1f3 b8c6 f1c4 g8f6 f3g5', 'white'],
  ['Smith-Morra Gambit', 'e2e4 c7c5 d2d4 c5d4 c2c3', 'white'],
  ["King's Gambit", 'e2e4 e7e5 f2f4', 'white'],
  ['Blackmar-Diemer Gambit', 'd2d4 d7d5 e2e4', 'white'],
  ['Stafford Gambit', 'e2e4 e7e5 g1f3 g8f6 f3e5 b8c6', 'black'],
].map(([name, line, side]) => ({ name, uci: line.split(' '), side }));

/** The 4 candidates the November 2026 data dropped (scores above). Not offered, but the tree build still counts them
 *  (its reduce step decides again from the data), after the others so their mask bits stay. */
export const DROPPED_GAMBITS = [
  ['Englund Gambit', 'd2d4 e7e5', 'black'],
  ['Albin Countergambit', 'd2d4 d7d5 c2c4 e7e5', 'black'],
  ['Budapest Gambit', 'd2d4 g8f6 c2c4 e7e5', 'black'],
  ['Traxler Counterattack', 'e2e4 e7e5 g1f3 b8c6 f1c4 g8f6 f3g5 f8c5', 'black'],
].map(([name, line, side]) => ({ name, uci: line.split(' '), side }));

/** What the tree build (scripts/build_opening_trees.js) counts: one mask bit each, in this order. The app offers
 *  POPULAR and GAMBITS; the files that were built tell it which of these have a tree (matched by line and side). */
export const TREE_OPENINGS = [...POPULAR, ...GAMBITS, ...DROPPED_GAMBITS];

/** Lines that extend an opening with a tree, offered in its place: [name, UCI line, side, the built opening whose
 *  tree serves them]. The tree files are keyed by position, so such a line is read from the built opening's files
 *  with no build of its own (and no mask bit: not part of TREE_OPENINGS). The data runs to the base's max_ply, then
 *  the engine plays on as past any opening's data. A variant may share its base's name (the Danish's does): openings
 *  are told apart by line and side everywhere, never by name; a search still finds the book's plain line.
 *  The Danish: 4.Bc4 and 5.Bxb2 when Black takes the third pawn (the user's choice, 2026-12-13); Black declining is
 *  what Learn's "Declines it" and Test drill. */
export const TREE_VARIANTS = [
  ['Danish Gambit', 'e2e4 e7e5 d2d4 e5d4 c2c3 d4c3 f1c4 c3b2 c1b2', 'white', 'Danish Gambit'],
].map(([name, line, side, base]) => ({ name, uci: line.split(' '), side, base: TREE_OPENINGS.find(o => o.name === base).uci }));

/** The gambits group the page offers: the variants, then the gambits, the plain Danish left to a search (its line
 *  to 5.Bxb2 stands in for it). */
export const OFFERED_GAMBITS = [...TREE_VARIANTS, ...GAMBITS.filter(g => g.name !== 'Danish Gambit')];

/** The line whose tree serves (uci, side): a variant's base line when it is exactly a variant, else uci itself. */
export function treeLine(uci, side) {
  const line = uci.join(' ');
  return TREE_VARIANTS.find(v => v.side === side && v.uci.join(' ') === line)?.base ?? uci;
}

export function labelFor(loss) {
  return loss >= BLUNDER ? 'blunder' : loss >= MISTAKE ? 'mistake' : loss >= INACCURACY ? 'inaccuracy' : 'good';
}

const ROLES = ['queen', 'rook', 'bishop', 'knight', 'pawn'];
const COUNT_WORDS = ['', 'a', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
/** ['knight', 'pawn', 'pawn'] → "a knight and two pawns" */
function pieces(roles) {
  const parts = ROLES.filter(r => roles.includes(r)).map(r => {
    const n = roles.filter(x => x === r).length;
    return n === 1 ? `a ${r}` : `${COUNT_WORDS[n] ?? n} ${r}s`;
  });
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
}
/** The pieces of `colour` on `a` that `b` has fewer of. */
function gone(a, b, colour) {
  const out = [];
  for (const r of ROLES) for (let n = a.board.pieces(colour, r).size() - b.board.pieces(colour, r).size(); n > 0; n--) out.push(r);
  return out;
}

/** What a wrong move costs, in plain words: mate when the engine's line mates, else the material it drops once the
 * punishment is played ("drops a knight for a pawn"; only when that's clear: the line's next move isn't a capture
 * taking some back), else the win % it gives away. before: the board before the move; after: after it; res: the
 * search of `after` (their move); shown: the punishment's plies ({uci}). */
export function costText(before, after, res, shown, loss) {
  if (res.mate_in != null && res.mate_in > 0) return `allows mate in ${res.mate_in}`;
  const me = before.turn, them = me === 'white' ? 'black' : 'white';
  const bal = b => material(b, me) - material(b, them);
  const b = copy(after);
  for (const p of shown) push(b, parseUci(b, p.uci));
  const next = (res.pv ?? [])[shown.length];
  let nextTakes = false;
  if (next) {
    try {
      nextTakes = isCapture(b, parseUci(b, next));
    } catch { /* a pv that stops making sense: no move after */ }
  }
  // like for like taken off both sides: a knight and a pawn for a knight is a pawn
  const lost = gone(before, b, me), won = gone(before, b, them);
  for (let i = lost.length - 1; i >= 0; i--) {
    const k = won.indexOf(lost[i]);
    if (k >= 0) { won.splice(k, 1); lost.splice(i, 1); }
  }
  if (bal(before) - bal(b) >= 100 && !nextTakes && lost.length) return `drops ${pieces(lost)}${won.length ? ` for ${pieces(won)}` : ''}`;
  return `gives away ${Math.round(loss)}% of your winning chances`;
}

const startBoard = () => boardFromFen(START_KEY + ' 0 1');

/** The board after UCI moves from the start, with each move's SAN; BadRequest for an illegal one. */
export function replay(ucis) {
  if (ucis.length > MAX_PLIES) throw new BadRequest(`at most ${MAX_PLIES} moves`);
  const board = startBoard(), sans = [];
  for (const u of ucis) {
    let m;
    try {
      m = parseUci(board, u);
    } catch {
      throw new BadRequest(`illegal move ${u}`);
    }
    if (m.null) throw new BadRequest('no null moves');
    sans.push(san(board, m));
    push(board, m);
  }
  return { board, sans };
}

let named = null;     // [{eco, name, uci}] every named book position with its shortest line, built once per tree

/** Every named opening in the loaded tree, breadth first from the start (so each name gets its shortest line). */
export function namedOpenings() {
  if (named) return named;
  const seen = new Set([START_KEY]), out = [], have = new Set();
  let level = [{ board: startBoard(), line: [] }];
  while (level.length) {
    const next = [];
    for (const { board, line } of level) {
      for (const u of bookMoves(fenKey(fen(board)))) {
        const b = copy(board);
        push(b, parseUci(b, u));
        const key = fenKey(fen(b));
        if (seen.has(key)) continue;
        seen.add(key);
        const l = [...line, u], nm = nameOf(key);
        if (nm && !have.has(nm.name)) { have.add(nm.name); out.push({ eco: nm.eco, name: nm.name, uci: l }); }
        next.push({ board: b, line: l });
      }
    }
    level = next;
  }
  named = out;
  return out;
}
/** For tests: forget the list made from an earlier tree. */
export const resetNamed = () => { named = null; };

/** The popular list when `query` is empty, else the named openings whose name has every word of it, shortest line
 * first. Each: {name, eco?, uci, san, side}. */
export function openings(query = '', limit = 40) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const list = !words.length ? POPULAR
    : namedOpenings().filter(o => words.every(w => o.name.toLowerCase().includes(w)))
      .sort((a, b) => a.uci.length - b.uci.length || (a.name < b.name ? -1 : 1)).slice(0, limit)
      .map(o => ({ ...o, side: o.uci.length % 2 ? 'white' : 'black' }));
  return list.map(o => ({ ...o, san: replay(o.uci).sans }));
}

export class Trainer {
  /** lichess: a LichessExplorer (or anything with moves(fen, ratings)); engine: an explore.js Explorer; trees: an
   * OpeningTrees (the built-in data, read before Lichess is asked) or null. */
  constructor(lichess, engine, trees = null, { parallel = true } = {}) {
    this.lichess = lichess;
    this.engine = engine;
    this.trees = trees;
    this.parallel = parallel;          // the replies' searches at once (the work ahead's trainer goes one at a time)
  }

  /** The moves players make in a position, in the explorer's shape: from the opening's built-in tree when it covers
   * the position, else Lichess's explorer. Without a token, a position the tree doesn't cover comes back as
   * `beyond: true` with no moves (the tree is as far as the data goes); a tree that can't be read, with no token to
   * use instead, is an ExplorerError. An opening without a tree: Lichess only (NoToken as before). */
  async source(line, side, fenStr, ratings) {
    let tree = null, missing = null;
    if (this.trees) {
      try {
        tree = await this.trees.for(line, side);
        const s = tree && await tree.moves(fenStr, ratings);
        if (s) return s;
      } catch (e) {
        if (!(e instanceof TreeMissing)) throw e;
        missing = e;
      }
    }
    try {
      return await this.lichess.moves(fenStr, ratings);
    } catch (e) {
      if (!(e instanceof NoToken)) throw e;
      if (missing) throw new ExplorerError("Couldn't load this opening's data. Check the connection and Retry.");
      if (tree) return { total: 0, moves: [], opening: null, beyond: true };
      throw e;
    }
  }

  /** Whether a Lichess token is saved (the live explorer can be asked). An explorer that can't say: no. */
  async hasToken() {
    return typeof this.lichess.hasToken === 'function' ? !!(await this.lichess.hasToken()) : false;
  }

  /** Whether the opening's file for `band` has the position after `u` with at least MIN_GAMES games (a drill without
   * a token goes on from there with the players' replies). The file can't be read: no. */
  async covered(tree, board, u, band) {
    const b = copy(board);
    push(b, parseUci(b, u));
    try {
      const s = await tree.moves(fen(b), [band]);
      return !!s && s.total >= MIN_GAMES;
    } catch (e) {
      if (e instanceof TreeMissing) return false;
      throw e;
    }
  }

  /** Win % the side to move gives away playing `u` rather than the engine's move; a move only a deep search sees through
   * has its loss from the list (opening-mistakes.js). */
  async loss(board, u) {
    const known = DEEP_MISTAKES[fenKey(fen(board))];
    if (known) {
      if (known.loses[u]) return known.loses[u];
      if (known.best === u) return 0;
    }
    const mover = board.turn, opp = mover === 'white' ? 'black' : 'white';
    const [main, ranks] = await this.engine.evaluate(board);
    const best = povWinPct(main.eval_cp, main.mate_in, mover, mover);
    let after = afterFromLine(ranks, u, main.nodes);
    if (!after) {
      const b = copy(board);
      push(b, parseUci(b, u));
      [after] = await this.engine.evaluate(b);
    }
    return Math.max(0, best - povWinPct(after.eval_cp, after.mate_in, opp, mover));
  }

  /** The moves the search's MultiPV lines put within `tol` win % of its best, in its order (UCI). */
  async goodMoves(board, tol = ALSO_OK) {
    const mover = board.turn, opp = mover === 'white' ? 'black' : 'white';
    const [main, ranks] = await this.engine.evaluate(board);
    const best = povWinPct(main.eval_cp, main.mate_in, mover, mover), out = [];
    const loses = DEEP_MISTAKES[fenKey(fen(board))]?.loses ?? {};
    for (const r of ranks) {
      if (loses[uciOf(parseUci(board, r.move))]) continue;
      const after = afterFromLine(ranks, r.move, main.nodes);
      if (after && best - povWinPct(after.eval_cp, after.mate_in, opp, mover) <= tol) out.push(uciOf(parseUci(board, r.move)));
    }
    return out;
  }

  /** The engine's move; where a deep search was made (opening-mistakes.js), its move. */
  async best(board) {
    const known = DEEP_MISTAKES[fenKey(fen(board))];
    if (known) return known.best;
    const [main] = await this.engine.evaluate(board);
    return main.best_move ?? null;
  }

  /** The trainer's view of the position after `history`; see the top of the file. */
  async position({ line, side, band, history, stayInBook = true, extra = 10 }) {
    if (!BANDS.includes(band)) throw new BadRequest(`band: one of ${BANDS.join(', ')}`);
    if (side !== 'white' && side !== 'black') throw new BadRequest('side: white or black');
    replay(line);
    const { board, sans } = replay(history);
    const ply = history.length, onLine = history.every((u, i) => u === line[i]);
    const mine = board.turn === side;
    const out = { fen: fen(board), ply, sans, turn: board.turn, mine, on_line: onLine && ply < line.length,
                  band: bandLabel(band), end: null };
    // end_kind: why it ended. 'extra' (the stretch after the line is played) can go on with a bigger `extra`
    // (the page's Keep playing), up to MAX_PLIES, 'cap'
    if (isGameOver(board)) return { ...out, end: 'The game is over.', end_kind: 'over' };
    if (ply >= MAX_PLIES) return { ...out, end: `The trainer stops at move ${MAX_PLIES / 2}: play it on in the analysis if you like.`, end_kind: 'cap' };
    if (ply >= line.length + extra) return { ...out, end: "End of the line: you're into the middlegame.", end_kind: 'extra' };

    let lastLoss = null;
    if (ply && mine) {
      const { board: prev } = replay(history.slice(0, -1));
      lastLoss = await this.loss(prev, history[ply - 1]);
      out.last = { uci: history[ply - 1], san: sans[ply - 1], loss: pyRound(lastLoss, 1), label: labelFor(lastLoss),
                   on_line: onLine };
    }
    // the opening's built-in data, when it has some and no token lets the live explorer go past it
    const tree = this.trees ? await this.trees.for(line, side) : null;
    const offline = async () => !!tree && !(await this.hasToken());
    if (mine) {
      out.expected = await this.myMove(board, line, ply, onLine, lastLoss, { tree, band, offline });
      return out;
    }
    const stats = await this.source(line, side, fen(board), [band]);
    out.games = stats.total;
    out.opening = stats.opening?.name ?? null;
    const lineMove = onLine && ply < line.length ? line[ply] : null;
    out.forced = stayInBook ? lineMove : null;
    if (!out.forced && (stats.beyond || (stats.total < MIN_GAMES && await offline()))) {
      // no games at this level (or too few to go by) and no token to ask further: the engine plays for them
      const u = await this.best(board);
      if (!u) throw new Error('no move found here');
      const r = await this.reply(board, u, san(board, parseUci(board, u)), 0, 1);
      const note = stats.total ? `Only ${stats.total} ${stats.total === 1 ? 'game' : 'games'} at this level from here: the engine replies.` : ENGINE_NOTE;
      return { ...out, replies: [{ ...r, source: 'engine' }], note };
    }
    if (stats.total < MIN_GAMES && !out.forced) {
      return { ...out, end: `Players at this level rarely reach this position (${stats.total} ${stats.total === 1 ? 'game' : 'games'}): the line ends here.`, end_kind: 'data' };
    }
    out.replies = await this.replies(board, stats, lineMove);
    return out;
  }

  /** data: {tree, band, offline} for the built-in data's checks (position()); left out, none are made. */
  async myMove(board, line, ply, onLine, lastLoss, data = null) {
    let u = null, source = 'engine', strong = null;
    if (onLine && ply < line.length) [u, source] = [line[ply], 'book'];
    else if (lastLoss !== null && lastLoss >= PUNISH) [u, source] = [await this.best(board), 'punish'];
    else {
      const s = await this.source(line, board.turn, fen(board), STRONG);
      strong = s.moves.slice(0, 4).map(m => ({ san: m.san, share: pyRound(m.share, 3) }));
      const top = s.total >= MIN_GAMES ? s.moves[0] : null;
      if (top) {
        // their move when the engine nearly agrees, or when it's theory (most of them choose it) and no
        // blunder: the trainer teaches what you'll meet over the board, a gambit's theory included. A listed deep
        // mistake is never taught, however many play it
        const cand = uciOf(parseUci(board, top.uci)), l = await this.loss(board, cand);
        const listed = DEEP_MISTAKES[fenKey(fen(board))]?.loses[cand];
        if (!listed && (l <= POPULAR_OK || (top.share >= THEORY_SHARE && l < BOOK_MAX))) [u, source] = [cand, 'popular'];
      }
      if (!u) u = await this.best(board);
    }
    if (!u) throw new Error('no move found here');
    if (source === 'book') return { uci: u, san: san(board, parseUci(board, u)), source };
    // the other moves within ALSO_OK of the engine's best
    let also = (await this.goodMoves(board)).filter(x => x !== u), covered = false;
    if (data?.tree && !(await this.covered(data.tree, board, u, data.band)) && await data.offline()) {
      // the move leads where the band's file has no games and no token lets the drill ask further: an equally good
      // move that stays in the file instead, the one chosen still right
      for (const x of also) {
        if (!(await this.covered(data.tree, board, x, data.band))) continue;
        also = [u, ...also.filter(y => y !== x)];
        // not the strong players' move any more but one the engine rates as good (a punishing move stays punishing)
        if (source === 'popular') source = 'engine';
        [u, covered] = [x, true];
        break;
      }
    }
    const out = { uci: u, san: san(board, parseUci(board, u)), source };
    if (covered) out.covered = true;
    if (strong && strong.length) out.strong = strong;
    if (also.length) out.also = also.map(x => ({ uci: x, san: san(board, parseUci(board, x)) }));
    return out;
  }

  /** A move tried on your turn that isn't the one to play (Test mode), judged:
   *    loss, label      the win % it gives away against the engine's best, and its label (labelFor)
   *    ok               the line's own move while on the line (never searched: a gambit's sacrifice is the line),
   *                     or off the line and within ALSO_OK of the best: as good, it counts as right
   *    line_move_ok     on the line, not the line's move but a fine one (under INACCURACY): try again, nothing lost on
   *                     the board, but it counts as a miss on purpose (the page's otMiss): what's drilled is the line,
   *                     so the position comes back for practice
   *    punish           an inaccuracy or worse: how the engine punishes it, the first PUNISH_PLIES of its line after
   *                     the move ([{uci, san}], their move first), with `cost`, what it costs in plain words
   * opening: the opening whose data says what is book, when `line` is one of its lessons (guided-lines.js), not its own
   * moves; two openings may share a lesson's moves, so it is named, not looked up.
   * The position's search (cached from the turn's own request) has the move among its lines most of the time; the
   * position after the move is searched otherwise, and for a punishment (cached too). */
  async judge({ line, side, history, move, opening = line }) {
    if (side !== 'white' && side !== 'black') throw new BadRequest('side: white or black');
    replay(line);
    replay(opening);
    const { board } = replay(history);
    if (board.turn !== side) throw new BadRequest("it isn't your move");
    if (typeof move !== 'string') throw new BadRequest('move: a UCI move');
    let m;
    try {
      m = parseUci(board, move);
    } catch {
      throw new BadRequest(`illegal move ${move}`);
    }
    if (m.null) throw new BadRequest('no null moves');
    const u = uciOf(m), ply = history.length;
    const onLine = history.every((x, i) => x === line[i]) && ply < line.length;
    // the line's own move, still on the line: right, whatever the engine thinks of it (a gambit's pawn sacrifices
    // are the line); no search
    if (onLine && u === line[ply]) return { uci: u, san: san(board, m), loss: 0, label: 'good', ok: true, line_move_ok: false, punish: null, cost: null };
    const loss = await this.loss(board, u), label = labelFor(loss);
    const out = { uci: u, san: san(board, m), loss: pyRound(loss, 1), label, ok: !onLine && loss <= ALSO_OK,
                  line_move_ok: onLine && u !== line[ply] && loss < INACCURACY, punish: null, cost: null };
    // a book move (strong players choose it BOOK_SHARE of the time or more) is never a mistake however the engine
    // rates it, short of a blunder: off the line it's right; on it, a fine move that isn't the line's (try again).
    // One a deep search refutes (opening-mistakes.js) is, however many play it
    if (!DEEP_MISTAKES[fenKey(fen(board))]?.loses[u] && !out.ok && !out.line_move_ok && loss < BOOK_MAX && await this.bookShare(opening, board, u) >= BOOK_SHARE) {
      return onLine ? { ...out, label: 'good', line_move_ok: true, book: true } : { ...out, label: 'good', ok: true, book: true };
    }
    if (label === 'good') return out;
    const after = copy(board);
    push(after, m);
    if (isGameOver(after)) return out;
    const [res] = await this.engine.evaluate(after);
    const pv = [], b = copy(after);
    for (const x of res.pv ?? []) {
      if (pv.length >= PUNISH_PLIES) break;
      let mv;
      try {
        mv = parseUci(b, x);
      } catch {
        break;
      }
      pv.push({ uci: uciOf(mv), san: san(b, mv) });
      push(b, mv);
    }
    // end on their move, so the punishment has the last word
    if (pv.length % 2 === 0) pv.pop();
    out.punish = pv.map(({ uci, san }) => ({ uci, san }));
    out.cost = costText(board, after, res, pv, loss);
    return out;
  }

  /** How often strong players (STRONG) choose `u` here: 0 when the position has too few games or no data. */
  async bookShare(line, board, u) {
    let s;
    try {
      s = await this.source(line, board.turn, fen(board), STRONG);
    } catch (e) {
      if (e instanceof NoToken || e instanceof ExplorerError) return 0;
      throw e;
    }
    if (!s || s.total < MIN_GAMES) return 0;
    const m = s.moves.find(x => uciOf(parseUci(board, x.uci)) === u);
    return m ? m.share : 0;
  }

  /** Learn's "Declines it": the replies players in the band make instead of the line's move, at each of the
   * opponent's moves on the line (not either side's first move: 1...c5 against 1.e4 e5 lines is another opening, not
   * a decline of it), most common first, at most
   * DECLINE_MAX each, DECLINE_SHARE of the games or more, where the position has MIN_GAMES. From the built-in data
   * (or Lichess with a token); a position with neither is skipped. [{ply, uci, san, share, games}] in line order. */
  async declines({ line, side, band }) {
    if (!BANDS.includes(band)) throw new BadRequest(`band: one of ${BANDS.join(', ')}`);
    if (side !== 'white' && side !== 'black') throw new BadRequest('side: white or black');
    const { board } = replay([]), out = [], asks = [];
    replay(line);
    for (let ply = 0; ply < line.length; ply++) {
      if (ply >= 2 && board.turn !== side) {
        let stats = null;
        try {
          stats = await this.source(line, side, fen(board), [band]);
        } catch (e) {
          if (!(e instanceof NoToken)) throw e;
        }
        const seen = stats ? stats.moves.map(m => ({ ...m, uci: uciOf(parseUci(board, m.uci)) })) : [];
        if (stats && stats.total >= MIN_GAMES) {
          const off = seen.filter(m => m.uci !== line[ply] && m.share >= DECLINE_SHARE).slice(0, DECLINE_MAX);
          for (const m of off) out.push({ ply, uci: m.uci, san: m.san, share: pyRound(m.share, 3), games: m.games });
        }
        // the engine's best answer when it isn't the line's move, however rarely it's played at this level (4.Bc4
        // d5 against the Danish): the decline that tests the line hardest is worth knowing. Searched together below;
        // a position the engine crashes on has none
        const at = copy(board);
        asks.push(this.best(at).catch(e => { if (e instanceof NoEvalError) return null; throw e; }).then(best => {
          if (!best || best === line[ply] || out.some(x => x.ply === ply && x.uci === best)) return null;
          const m = seen.find(x => x.uci === best);
          return { ply, uci: best, san: san(at, parseUci(at, best)), share: m ? pyRound(m.share, 3) : 0, games: m ? m.games : 0, engine: true };
        }));
      }
      push(board, parseUci(board, line[ply]));
    }
    for (const x of await Promise.all(asks)) if (x) out.push(x);
    // line order, the band's declines before the engine's at the same move
    return out.sort((a, b) => a.ply - b.ply || !!a.engine - !!b.engine);
  }

  /** The band's replies worth drilling, with the line's move (`lineMove`, on the line) always among them. */
  async replies(board, stats, lineMove) {
    const kept = [];
    let cover = 0;
    for (const m of stats.moves) {
      const u = uciOf(parseUci(board, m.uci));
      const keep = u === lineMove || (m.share >= REPLY_SHARE && kept.length < REPLY_MAX && cover < REPLY_COVER);
      if (!keep) continue;
      cover += m.share;
      kept.push([u, m.san, m.games, m.share]);
    }
    if (lineMove && !kept.some(k => k[0] === lineMove)) kept.push([lineMove, san(board, parseUci(board, lineMove)), 0, 0]);
    // the position's own search first (every reply's loss needs it), then the replies' searches side by side: a
    // pool of several engines (the desktop's) runs them at once, a single one (a phone's) in turn as before
    if (this.parallel) await this.engine.evaluate(board);
    const picked = this.parallel ? await Promise.all(kept.map(k => this.reply(board, ...k)))
      : await kept.reduce(async (acc, k) => [...await acc, await this.reply(board, ...k)], Promise.resolve([]));
    for (const p of picked) if (p.uci === lineMove) p.line = true;
    return picked;
  }

  async reply(board, u, s, games, share) {
    const loss = await this.loss(board, u);
    return { uci: u, san: s, games, share: pyRound(share, 3), loss: pyRound(loss, 1), label: labelFor(loss), punish: loss >= PUNISH };
  }
}
