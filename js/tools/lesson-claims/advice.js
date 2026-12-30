// What a lesson's text leaves the learner alone with (scripts/check_guided_lines.js --advice). A text that recommends a
// move is true as long as the move is sound; it is still bad advice when a natural reply to it has one good answer and
// nothing says which. So each move a text names is played on:
//   yours    the other side's best replies (within REPLY of the best, REPLIES at most), and then your answer
//   theirs   (a better move than the line's) your answer to it
// An answer is asked for when every other move is GAP worse and leaves you under ENOUGH. It is given when the text names
// it, a claim of the text plays it, or some lesson of the opening has the position; and it needs none when it is the one
// legal move or the one way to take back.
import { attacks, boardFromFen, copy, fen, isCapture, isGameOver, legalMoves, parseUci, pieceTypeAt, push, san, uci } from '../../core/chess.js';
import { fenKey } from '../../core/fen.js';
import { MATE } from '../lesson-scores.js';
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

// ---- the plan of an `end` ------------------------------------------------------------------------------------------
// "Bring out the knight to d2" is good advice only if it still is after the other side's best reply. The first move the
// text recommends is read from its words, and played after each of the best replies: it fails when it gives FAILS or
// more away and leaves you under KEEPS, or misses a mate, unless the text (or a claim of it) speaks of that reply
// or anyone sees what it asks for (plain).
export const FAILS = 1, KEEPS = 0.75, ANSWERS = 4, NEAR = 0.6;

const PIECES = { king: 'K', queen: 'Q', rook: 'R', rooks: 'R', bishop: 'B', knight: 'N', pawn: '' };
/** The board with the move given to the other side, or null when that leaves a king in check. */
function passed(b) {
  const f = fen(b).split(' ');
  f[1] = f[1] === 'w' ? 'b' : 'w'; f[3] = '-';
  try { return boardFromFen(f.join(' ')); } catch { return null; }
}
/** What a text's words recommend first: a function of a move's SAN; null when they name no move. Sentences with "if" and
 *  what speaks of the past or of the other side are left out. */
export function planOf(text) {
  const found = [];
  let from = 0;
  for (const part of text.split(/(?<=[.;]) /)) {
    const at = from;
    from += part.length + 1;
    if (/\b(if|unless|remember|when black|when white|after|may be|would)\b/i.test(part)) continue;
    const add = (re, test) => { for (const m of part.matchAll(re)) if (test(m)) found.push({ i: at + m.index, test: test(m), said: m[0] }); };
    add(/(?<!can't |can |cannot |to |may |could |not )\bcastle\b(?! (?:any|yet))( long)?/gi, m => s => (m[1] ? s === 'O-O-O' : s.startsWith('O-O')));
    add(/(?<![\w.]|\d\.{3})(?:\.{3})?(O-O-O|O-O|[KQRBN][a-h1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8])(?![\w])/g, m => s => s === m[1]);
    // "bring out the knight to d2", "put a rook on d1"; not "the knight on c6 is pinned"
    add(/\b(?:bring|put|play|move|get|step|drop|chase|and|then|next)\b((?:(?!\b(?:king|queen|rooks?|bishop|knight|pawn)\b)[^.,:])*?)\b(king|queen|rooks?|bishop|knight)\b((?:(?!\b(?:king|queen|rooks?|bishop|knight|pawn|from|hits?|attacks?|guards?|looks?|stands?|is|at)\b)[^.,:])*?) (to|on|over) ([a-h][1-8])\b/gi,
      m => (/^(and|then|next)/i.test(m[0]) && m[4].toLowerCase() === 'on' ? null : s => s.startsWith(PIECES[m[2].toLowerCase()]) && s.endsWith(m[5])));
    add(/\b(?:jump|step|go|come)(?: \w+)? to ([a-h][1-8])\b/gi, m => s => /^[KQRBN]/.test(s) && s.endsWith(m[1]));
    add(/\b(?:push|play|with|by)(?: your pawn| the pawn)?(?: to)? ([a-h][1-8])\b/gi, m => s => s === m[1]);
    add(/\btake (?:[\w' ]*?)on ([a-h][1-8])\b/gi, m => s => s.includes('x') && s.endsWith(m[1]));
  }
  return found.sort((a, b) => a.i - b.i)[0] ?? null;
}

const WORTH = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9, king: 99 };
/** Whether anyone sees that `reply` has to be answered first: it took something and you take back there, or it attacks a
 *  piece of yours worth as much as the one that moved, or more, and your answer moves that piece or takes the attacker. */
function plain(b, reply, q, answer) {
  if (answer.to === reply.to) return true;
  const by = pieceTypeAt(q, reply.to);
  return q.board[q.turn].has(answer.from) && attacks(q, reply.to).has(answer.from) && WORTH[pieceTypeAt(q, answer.from)] >= WORTH[by];
}

/** Whether the plan of line `l`'s `end` stands: [{where, said}], one for each good reply it fails to. */
export async function planFails(set, l, score) {
  const b = boardsOf(l).boards.at(-1), plan = planOf(l.end), out = [];
  if (!plan || isGameOver(b) || b.turn === set.side) return out;
  const mine = q => legalMoves(q).filter(m => plan.test(bare(san(q, m)))).map(m => uci(m));
  const still = passed(b);
  if (still && !mine(still).length) return out;             // the words were read wrong, or it takes two moves
  let left = legalMoves(b).map(uci), first = null;
  for (let i = 0; i < ANSWERS && left.length; i++) {
    const { v, best } = await score(fen(b), i ? left : null);
    if (first !== null && first - v > NEAR) break;
    first ??= v;
    left = left.filter(u => u !== best);
    const m = parseUci(b, best), theirs = bare(san(b, m)), q = copy(b);
    push(q, m);
    if (isGameOver(q)) continue;
    const to = theirs.slice(-2), named = new RegExp(`(?<!\\w)${theirs}(?!\\w)|\\bif\\b[^.]*\\b${to}\\b`, 'i').test(l.end);
    const moves = mine(q), claimed = (l.claims?.end ?? []).some(c => bare(c.match(/^if (\S+?):? /)?.[1] ?? '') === theirs);
    if (named || claimed || !moves.length) continue;
    const t = await score(fen(q)), p = moves.includes(t.best) ? t : await score(fen(q), moves);
    const misses = t.v >= MATE && p.v < MATE;
    if (!misses && (t.v - p.v < FAILS || p.v >= KEEPS)) continue;
    if (!misses && plain(b, m, q, parseUci(q, t.best))) continue;
    const show = x => (Math.abs(x) >= MATE ? (x > 0 ? 'mate' : 'mated') : (x > 0 ? '+' : '') + x.toFixed(1));
    out.push({ where: `${l.id} end`, said: `"${plan.said}" fails to ${theirs}: ${show(p.v)}, and ${san(q, parseUci(q, t.best))} is ${show(t.v)}` });
  }
  return out;
}
