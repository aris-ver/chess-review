// The opening trainer's guided lines (Learn): each line shown with arrows and a reason up to `show`, then found by the
// player, then replayed with no arrows, hints or mistakes. The page runs the lesson (index.html, og*); the server only
// hands out this data and judges wrong moves (Trainer.judge).
//
// One file per opening, lessons/<id>.js, listed in lessons/index.js; the format, the claims and the voice are in
// lessons/README.md. This is the code they share: a file's lines played through, and the two shapes the page gets:
// the list for the tiles (summary) and an opening's own lessons, once it's opened (lessonsOf).
//
// The words are written by hand, for these positions: why a move is played and what the opponent's move threatens
// aren't things the engine can say. What they claim is proved (js/tools/lesson-claims/, in npm test and
// scripts/check_guided_lines.js, which also checks the moves with the engine).

import { boardFromFen, legalMoves, push, san, uci as uciOf } from '../core/chess.js';
import { START_KEY } from '../core/opening-tree.js';

/** The board after a SAN line, with its UCI moves; an Error names a move that isn't legal. */
export function playSans(sans) {
  const board = boardFromFen(START_KEY + ' 0 1'), uci = [];
  for (const s of sans) {
    const m = legalMoves(board).find(x => san(board, x) === s);
    if (!m) throw new Error(`${s} isn't legal after ${uci.join(' ')}`);
    uci.push(uciOf(m));
    push(board, m);
  }
  return { board, uci };
}

/** Show me why, on a move of theirs: the moves played instead of it from the position before, with arrows and a text on the last. */
const whyOf = (before, { play, arrows = [], say, claims = [] }) => {
  const san = play.split(' ');
  return { san, uci: playSans([...before, ...san]).uci.slice(before.length), arrows, say, claims };
};

/** A lesson file as the code uses it: {id, uci: [...], side, gives, branches, lines}, each line with its branch's `group` and
 * its moves as {san, uci, note, arrows, claims}, `open` too where the note is said at once, and `why` (whyOf); `claims` stay on this side (summary, lessonsOf). */
export function prepare(id, { uci, side, gives = {}, branches, lines }) {
  return {
    id, uci: uci.split(' '), side, gives, branches,
    lines: lines.map(l => {
      const { uci: played } = playSans(l.moves.map(m => m[0])), branch = branches.find(b => b.id === l.branch);
      if (!branch) throw new Error(`${l.id}: no branch ${l.branch}`);
      return { ...l, group: branch.group ?? null,
               moves: l.moves.map(([s, note, arrows = [], claims = [], open = '', why = null], i, all) => ({ san: s, uci: played[i], note, arrows, claims, ...(open === 'open' && { open: true }),
                 ...(why && { why: whyOf(all.slice(0, i).map(m => m[0]), why) }) })) };
    }),
  };
}

const head = l => ({ id: l.id, name: l.name, gain: l.gain, branch: l.branch, group: l.group });

/** What the tiles and the list of lessons need. own: how many of the opening's moves every line has, so how far
 * Practice keeps the opponent on them (the Danish: 3.c3, as taking the pawns or not is Black's choice). */
export function summary({ id, uci, side, lines }) {
  const n = uci.findIndex((u, i) => lines.some(l => l.moves[i]?.uci !== u));
  return { id, uci, side, own: n < 0 ? uci.length : n, lines: lines.map(head) };
}

/** An opening's lessons in full. */
export const lessonsOf = set => ({
  id: set.id,
  lines: set.lines.map(l => ({ ...head(l), show: l.show, end: l.end, moves: l.moves.map(({ claims, why, ...m }) => (why ? { ...m, why: { san: why.san, uci: why.uci, arrows: why.arrows, say: why.say } } : m)) })),
});
