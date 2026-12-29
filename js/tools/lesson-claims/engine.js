// The claims the engine settles (claims.js hands them over as tasks, their moves already legal).
//   score(fen, only?) → {v}: pawns for the side to move (a mate: 100), `only` limiting the search to these moves (UCI);
//   without `only`, `best` too: its move (UCI)
import { boardFromFen, copy, fen, isCapture, isCheck, isGameOver, parseUci, push, san } from '../../core/chess.js';
import { count, points } from './claims.js';

// Thresholds, in pawns:
export const LIMITS = {
  best: 0.1,       // best: the engine's own choice, or within this of it
  sound: 0.6,      // plan, alternative, threat: gives away no more than this
  threat: 1,       // threat: gains at least this when the other side passes, and more than a free move does: it mates, or it
                   //   wins something by itself or by the piece's next moves (Nf3 in a gambit gains as much: that's a plan)
  improves: 0.3,   // improves: at least this much better than the line's move
  mistake: 1,      // mistake: gives away at least this
  forced: 1,       // forced: every other move is at least this much worse
  equal: 0.6,      // equal: neither side is ahead by more
};

export const FOLLOW = 8;      // wins, material: what was won is still there after this many plies of the engine's best play,
const SETTLE = 6;             // and up to so many more while there is a check or a capture on

const p = n => (Math.abs(n) >= 100 ? 'mate' : (n > 0 ? '+' : '') + n.toFixed(2));

/** The engine's best play from a position: {boards, moves, v}, the last board quiet; v: a mate it saw at the start, for the
 * side to move there (100, -100), or 0. */
async function follow(f, score, plies = FOLLOW) {
  const b = boardFromFen(f), boards = [copy(b)], moves = [];
  let first = null;
  for (let i = 0; i < plies + SETTLE && !isGameOver(b); i++) {
    const { v, best } = await score(fen(b)), m = parseUci(b, best);
    first ??= v;
    if (i >= plies && !isCheck(b) && !isCapture(b, m)) break;
    moves.push(m);
    push(b, m);
    boards.push(copy(b));
  }
  return { boards, moves, v: Math.abs(first ?? 0) >= 100 ? first : 0 };
}
const has = (b, side) => points(count(b, side));

/** Whether the engine agrees with a claim's task: {ok, why}, `why` the numbers either way. */
export async function settle(task, score) {
  const own = async m => { const top = await score(m.fen); return { top, v: top.best === m.uci ? top.v : (await score(m.fen, [m.uci])).v }; };
  const loss = async m => { const { top, v } = await own(m); return { top, v, loss: Math.max(0, top.v - v) }; };
  switch (task.type) {
    case 'best': {
      const r = await loss(task.move);
      return { ok: r.top.best === task.move.uci || r.loss <= LIMITS.best, why: `${task.move.san} ${p(r.v)}, best ${r.top.best} ${p(r.top.v)}` };
    }
    case 'sound':
      for (const m of task.moves) {
        const r = await loss(m);
        if (r.loss > LIMITS.sound) return { ok: false, why: `${m.san} ${p(r.v)} gives away ${r.loss.toFixed(2)} (best ${r.top.best} ${p(r.top.v)})` };
      }
      return { ok: true, why: `sound: ${task.moves.map(m => m.san).join(' ')}` };
    case 'threat': {
      const r = await loss(task.move), now = -(await score(task.now)).v;
      const why = `${task.move.san} ${p(r.v)} against ${p(now)} now, best ${r.top.best} ${p(r.top.v)}`;
      if (r.v - now < LIMITS.threat || (!task.wins && r.loss > LIMITS.sound)) return { ok: false, why };
      if (task.wins || r.v >= 100) return { ok: true, why };
      // not a capture that wins: the piece must take something in the moves that follow, and keep it
      const b = boardFromFen(task.move.fen), m = parseUci(b, task.move.uci);
      push(b, m);
      const { boards, moves } = await follow(fen(b), score, 6);
      let sq = m.to, takes = false;
      moves.forEach((x, i) => {
        if (i % 2 && x.from === sq) { takes ||= isCapture(boards[i], x); sq = x.to; }
        if (!(i % 2) && x.to === sq) sq = null;
      });
      return { ok: takes && has(boards.at(-1), task.side) > has(b, task.side), why: `${why}${takes ? '' : ': it takes nothing in the moves that follow (a plan?)'}` };
    }
    case 'holds': {
      const { boards, moves, v } = await follow(task.fen, score), line = moves.map((m, i) => san(boards[i], m)).join(' ');
      const mate = v && (boardFromFen(task.fen).turn === task.side ? v : -v);
      return { ok: mate ? mate > 0 : has(boards.at(-1), task.side) >= task.want, why: `then ${line || 'nothing'}: ${mate ? `mate, for ${mate > 0 ? task.side : 'the other side'}` : `${has(boards.at(-1), task.side)} points up, ${task.want} said`}` };
    }
    case 'improves': {
      const a = await own(task.move), b = await own(task.than);
      return { ok: a.v - b.v >= LIMITS.improves, why: `${task.move.san} ${p(a.v)}, ${task.than.san} ${p(b.v)}` };
    }
    case 'mistake': {
      const r = await loss(task.move);
      return { ok: r.loss >= LIMITS.mistake, why: `${task.move.san} ${p(r.v)}, best ${r.top.best} ${p(r.top.v)}` };
    }
    case 'forced': {
      const a = await own(task.move), b = await score(task.move.fen, task.others);
      return { ok: a.v - b.v >= LIMITS.forced, why: `${task.move.san} ${p(a.v)}, the best other move ${p(b.v)}` };
    }
    case 'eval': {
      const { v } = await score(task.fen), mine = task.turn === task.side ? v : -v;
      return { ok: task.within ? Math.abs(mine) <= LIMITS.equal : mine >= task.least, why: `${p(mine)} for ${task.side}` };
    }
    default: throw new Error(`no such task: ${task.type}`);
  }
}
