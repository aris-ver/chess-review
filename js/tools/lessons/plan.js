// An opening's written lessons against what players at Lichess 1000-1599 reply, for scripts/plan_lessons.js:
//   gaps      replies met in a share of all games or more, where no lesson has your answer
//   adds      what each lesson adds: the games in which you'd be without an answer if it went
//   moments   where a learner stops to ask: a piece of yours that looks free and isn't (a tip?), and a move of theirs that
//             leaves something, or gives something, with no `open` note (README.md, "The file")
import { boardFromFen, copy, fen, isCapture, isCheck, legalMoves, parseUci, pieceTypeAt, push, san, uci } from '../../core/chess.js';
import { MIN_GAMES } from '../../server/opening-trainer.js';
import { boardsOf } from '../lesson-claims/texts.js';

const VALUE = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9, king: 0 };

/** Your moves in `lines` past the opening's own, by position; the last position of a line counts as known. */
export function taughtBy(P, lines, plies) {
  const moves = new Map(), ends = new Set();
  for (const l of lines) {
    let n = P.start;
    l.moves.forEach((m, i) => {
      if (n.ours && i >= plies) moves.set(n.key, m.uci);
      n = P.child(n, m.uci);
    });
    ends.add(n.key);
  }
  return { moves, ends };
}

/** The games through the opponent's first `replies` replies: {known: the share with an answer from `taught` all the way,
 * blind: where the data ends, missed: Map of position to {share, path, x, reply, y}}. */
export async function follow(P, root, taught, replies) {
  const out = { known: 0, blind: 0, missed: new Map() };
  async function go(n, share, k, path) {
    if (k === replies || taught.ends.has(n.key)) { out.known += share; return; }
    const s = await P.stats(n);
    if (s.total < MIN_GAMES) { out.blind += share; return; }
    let rest = 1;
    for (const m of s.moves) {
      rest -= m.share;
      const y = P.child(n, m.uci), u = taught.moves.get(y.key), here = [...path, P.san(n, m.uci)], w = share * m.share;
      if (y.over) out.known += w;
      else if (u) await go(P.child(y, u), w, k + 1, [...here, P.san(y, u)]);
      else {
        const e = out.missed.get(y.key) ?? { share: 0, path: here, x: n, reply: m.uci, y };
        e.share += w;
        out.missed.set(y.key, e);
      }
    }
    out.blind += share * Math.max(0, rest);
  }
  await go(root, 1, 0, []);
  return out;
}

/** What the lessons have you play after their other replies in the same place: the moves of habit legal here too. */
export function habits(P, taught, x, y, stats) {
  const legal = new Set(legalMoves(boardFromFen(y.fen)).map(uci)), out = new Set();
  for (const m of stats.moves) {
    const u = taught.moves.get(P.child(x, m.uci).key);
    if (u && legal.has(u)) out.add(u);
  }
  return [...out];
}

const free = (b, m) => {        // a capture that looks as if it wins something: nothing takes back, or it takes the dearer piece
  if (!isCapture(b, m)) return false;
  const got = VALUE[pieceTypeAt(b, m.to) ?? 'pawn'], by = VALUE[pieceTypeAt(b, m.from)], c = copy(b);
  push(c, m);
  const back = legalMoves(c).some(y => y.to === m.to);
  return (got >= 3 && (!back || got > by)) || (got >= 1 && !back && by < 9);
};
/** Whether taking a piece that just moved (it took `got`) leaves its side a pawn or more down, what takes back counted. */
const loses = (b, y, got) => {
  const c = copy(b);
  push(c, y);
  const again = legalMoves(c).some(z => z.to === y.to) ? VALUE[pieceTypeAt(b, y.from)] : 0;
  return VALUE[pieceTypeAt(b, y.to)] - got - again >= 1;
};
const bare = s => s.replace(/[+#]+$/, '');

/** Boards worth a look: [{kind: 'tip' | 'strange', where, board, move, text, taken: moves that look free}]. */
export function moments(set) {
  const out = new Map();
  for (const l of set.lines) {
    const { boards } = boardsOf(l);
    l.moves.forEach((m, i) => {
      const b = boards[i], where = `${l.id} ${(i >> 1) + 1}${i % 2 ? '...' : '.'}${m.san}`;
      if (b.turn === set.side || i < 3) return;
      const caps = legalMoves(b).filter(x => uci(x) !== m.uci && free(b, x)), prev = l.moves[i - 1];
      const texts = [prev.note, m.note, m.why?.say ?? '', prev.why?.say ?? '', l.moves[i + 1]?.note ?? ''].join(' ');
      for (const x of caps) if (!texts.includes(bare(san(b, x)))) out.set(`t ${fen(b)} ${uci(x)}`, { kind: 'tip', where, board: b, move: x, text: texts });
      const c = copy(b), mine = parseUci(b, m.uci);
      push(c, mine);
      const gives = legalMoves(c).some(y => y.to === mine.to && loses(c, y, VALUE[pieceTypeAt(b, mine.to) ?? 'king']));
      // out of check, or taking back, needs no explaining
      const plain = isCheck(b) || (isCapture(boards[i - 1], parseUci(boards[i - 1], prev.uci)) && prev.uci.slice(2, 4) === m.uci.slice(2, 4));
      if (i > l.show && !m.open && !plain && (gives || caps.some(x => VALUE[pieceTypeAt(b, x.to) ?? 'pawn'] >= 3))) out.set(`s ${fen(b)} ${m.uci}`, { kind: 'strange', where, board: b, move: mine, gives });
    });
  }
  return [...out.values()];
}
