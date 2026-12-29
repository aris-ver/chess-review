// A line's moves against the engine's best ones (scripts/check_guided_lines.js asks it). In pawns:
export const LIMIT = 0.6;     // yours, shown or to find, may give away no more than this...
export const GOOD = 1;        // ...unless you find it yourself and are still this far ahead;
                              // a shown one may if the file says why: gives: { '4.Bc4': 'the gambit' }
export const GIVES_MAX = 1.5; // ...and never more than this: a gambit costs about a pawn, a blunder isn't one
export const MISTAKE = 1;     // theirs giving away this much is a mistake, and some text of the line has to say so, with a
                              // `mistake` or `improves` claim for it

/** What a text that speaks of a mistake says. */
const SPEAKS = /\b(mistakes?|blunders?|better|tougher|stronger|should|loses?|instead|improves?|wrong|errors?|slips?)\b/i;

/** The moves of line `l` of `set`, judged: [{move, who, v, loss, best, mistake, given, problem}].
 *   evals   by ply: {fen, v (after this move), top (with the best one), loss, best (SAN)}, for the side to move
 *   tasks   the line's claims for the engine (texts.js, checkSet)
 *   used    gathers the `gives` that were needed */
export function checkMoves(set, l, evals, tasks, used = new Set()) {
  return l.moves.map((m, i) => {
    const e = evals[i], move = `${(i >> 1) + 1}${i % 2 ? '...' : '.'}${m.san}`, mine = (i % 2 === 0) === (set.side === 'white');
    const out = { move, who: mine ? (i >= l.show ? 'find' : 'shown') : 'theirs', v: e.v, loss: e.loss, best: e.best === m.san ? null : e.best };
    if (mine) {
      if (e.loss <= LIMIT || (out.who === 'find' && e.v >= GOOD)) return out;
      const why = set.gives[move.replace(/[+#]$/, '')] ?? set.gives[move];
      if (out.who === 'shown' && e.loss <= GIVES_MAX && why?.length >= 8) {
        for (const k of [move, move.replace(/[+#]$/, '')]) if (k in set.gives) used.add(k);
        return { ...out, given: why };
      }
      return { ...out, problem: out.who === 'shown' && e.loss <= GIVES_MAX ? `gives too much away (or say why: gives: { '${move}': '...' })` : 'gives too much away' };
    }
    if (e.loss < MISTAKE) return out;
    const said = tasks.some(({ text, task: t }) => SPEAKS.test(text)
      && [t.type === 'mistake' && t.move, t.type === 'improves' && t.than].some(x => x && x.fen === e.fen && x.uci === m.uci));
    return { ...out, mistake: true, ...(said ? {} : { problem: `no text says so: claim mistake, or improves ${(i >> 1) + 1}${i % 2 ? '...' : '.'}${e.best}` }) };
  });
}
