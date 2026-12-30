// What a lesson's text leaves the learner alone with (scripts/check_guided_lines.js --advice). A text that recommends a
// move is true as long as the move is sound; it is still bad advice when a natural reply to it has one good answer and
// nothing says which. So each move a text names is played on:
//   yours    the other side's best replies (within REPLY of the best, REPLIES at most), and then your answer
//   theirs   (a better move than the line's) your answer to it
// An answer is asked for when every other move is GAP worse and leaves you under ENOUGH. It is given when the text names
// it, a claim of the text plays it, or some lesson of the opening has the position; and it needs none when it is the one
// legal move or the one way to take back.
import { boardFromFen, copy, fen, isCapture, isGameOver, legalMoves, parseUci, push, san, uci } from '../../core/chess.js';
import { fenKey } from '../../core/fen.js';
import { boardsOf } from './texts.js';

export const GAP = 1, ENOUGH = 1.5, REPLY = 0.4, REPLIES = 3;
export const END_WORDS = 35;

const after = (f, u) => { const b = boardFromFen(f); push(b, parseUci(b, u)); return b; };
const bare = s => s.replace(/[+#]+$/, '');
/** The moves an engine's claim names, as [{fen, uci, san}]; not the one it calls a mistake. */
const named = t => (t.type === 'sound' ? t.moves : ['best', 'improves', 'forced'].includes(t.type) ? [t.move] : []);

/** What to ask the engine about: [{where, text, said: the move, board: after it, mine, given: Set of position + move}]. */
export function questions(set, tasks) {
  const taught = new Set();
  for (const l of set.lines) {
    const { boards } = boardsOf(l);
    boards.slice(0, -1).forEach(b => { if (b.turn === set.side) taught.add(fenKey(fen(b))); });
  }
  const byText = Map.groupBy(tasks, t => `${t.where}\n${t.text}`), out = new Map();
  for (const ts of byText.values()) {
    const moves = ts.flatMap(t => named(t.task).map(m => ({ ...m, again: t.again }))), given = new Set(moves.map(m => `${fenKey(m.fen)} ${m.uci}`));
    for (const m of moves) {
      const board = after(m.fen, m.uci), key = `${fenKey(fen(board))}\n${ts[0].text}`;
      if (!m.again && !out.has(key) && !isGameOver(board)) out.set(key, { where: ts[0].where, text: ts[0].text, said: m.san, board, mine: board.turn !== set.side, given, taught });
    }
  }
  return [...out.values()];
}

/** The best move of a position and how far behind the next one is: {v, best, next}; next null when it is the one legal move. */
async function top(b, score) {
  const { v, best } = await score(fen(b)), rest = legalMoves(b).map(uci).filter(u => u !== best);
  return { v, best, rest, next: rest.length ? (await score(fen(b), rest)).v : null };
}

/** The positions after a question's move where the learner needs an answer the text doesn't give: [{where, said}]. */
export async function unanswered(q, score) {
  const spots = [];
  if (!q.mine) spots.push({ b: q.board, path: q.said, to: null });
  else {
    let left = legalMoves(q.board).map(uci), first = null;
    for (let i = 0; i < REPLIES && left.length; i++) {
      const { v, best } = await score(fen(q.board), i ? left : null);
      if (first !== null && first - v > REPLY) break;
      first ??= v;
      const m = parseUci(q.board, best), b = copy(q.board);
      push(b, m);
      spots.push({ b, path: `${q.said} ${san(q.board, m)}`, to: isCapture(q.board, m) ? m.to : null });
      left = left.filter(u => u !== best);
    }
  }
  const out = [];
  for (const { b, path, to } of spots) {
    const key = fenKey(fen(b));
    if (isGameOver(b) || q.taught.has(key) || [...q.given].some(g => g.startsWith(`${key} `))) continue;
    const t = await top(b, score);
    if (t.next === null || t.v - t.next < GAP || t.next >= ENOUGH) continue;
    const m = parseUci(b, t.best), s = san(b, m);
    if (m.to === to && !t.rest.some(u => parseUci(b, u).to === to)) continue;
    if (new RegExp(`(?<![\\w])${bare(s).replace(/[=]/g, '\\=')}(?!\\w)`).test(q.text)) continue;
    const p = x => (Math.abs(x) >= 100 ? 'mate' : (x > 0 ? '+' : '') + x.toFixed(1));
    out.push({ where: q.where, said: `after ${path}, only ${s} is good (${p(t.v)}, the next ${p(t.next)})` });
  }
  return out;
}
