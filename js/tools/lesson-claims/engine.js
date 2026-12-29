// The claims the engine settles (claims.js hands them over as tasks, their moves already legal).
//   score(fen, only?) → {v}: pawns for the side to move (a mate: 100), `only` limiting the search to these moves (UCI);
//   without `only`, `best` too: its move (UCI)
// Thresholds, in pawns:
export const LIMITS = {
  best: 0.1,       // best: the engine's own choice, or within this of it
  sound: 0.6,      // plan, alternative, threat: gives away no more than this
  threat: 1,       // threat: gains at least this when the other side passes (and is sound, or mates or wins something
                   //   by itself: the other of two threats)
  improves: 0.3,   // improves: at least this much better than the line's move
  mistake: 1,      // mistake: gives away at least this
  forced: 1,       // forced: every other move is at least this much worse
  equal: 0.6,      // equal: neither side is ahead by more
};

const p = n => (Math.abs(n) >= 100 ? 'mate' : (n > 0 ? '+' : '') + n.toFixed(2));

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
      return { ok: (task.wins || r.loss <= LIMITS.sound) && r.v - now >= LIMITS.threat, why: `${task.move.san} ${p(r.v)} against ${p(now)} now, best ${r.top.best} ${p(r.top.v)}` };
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
