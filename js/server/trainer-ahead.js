import { NoToken } from './lichess-explorer.js';

// The opening trainer's work ahead: while you think over your move, the positions the drill most likely reaches next
// are worked out (their searches cached), so the answer to your move, and your next turn after their reply, come
// back at once. The page asks for it at each of your turns (POST /api/trainer/prefetch); routes-trainer.js runs
// the trainer's own requests through fore().
//
// What it works out, in order, at most AHEAD_MAX positions: their turn after the move to play; your turn after each of
// their likeliest replies to it (AHEAD_REPLIES, by share; the forced one when they keep to the line); then the same
// for each equally good move (`also`). It goes one search at a time, and on a pool of one engine (a phone's) it waits
// while one of the drill's own requests runs, so it never holds up the real thing by more than one search. A newer
// prefetch replaces it, and so does a request for a position outside what it's working out (you played something
// else, or their reply is in and your turn after it is asked for): it stops at its next search (a stale run's
// searches throw Stale). It never asks the Lichess explorer (noLichess): only the built-in data and the engine, so a
// token user's drill on an opening without built-in data gets no work ahead, and can't hit Lichess's rate limit.

export const AHEAD_MAX = 8;
export const AHEAD_REPLIES = 3;

const extends_ = (h, base) => h.length >= base.length && base.every((u, i) => h[i] === u);

/** A replaced or stopped run's search: not made. */
export class Stale extends Error {}
/** The work ahead asked for something only the Lichess explorer has: it doesn't go there. */
export class NoLookahead extends Error {}

/** The explorer as the work ahead sees it: whether a token is saved (that changes what the drill does past the
 * built-in data), but no requests. With no token it says so (NoToken), as the real one does, so past the built-in
 * data the trainer goes on with the engine's replies and that work ahead is still done. */
export const noLichess = lichess => {
  const hasToken = () => (typeof lichess.hasToken === 'function' ? lichess.hasToken() : false);
  return {
    async moves() {
      if (!(await hasToken())) throw new NoToken('no Lichess API token set');
      throw new NoLookahead('the work ahead never asks Lichess');
    },
    hasToken,
  };
};

export class Ahead {
  /** concurrent: the engine pool has more than one engine, so the work ahead needn't wait for the drill's own. */
  constructor({ concurrent = false } = {}) {
    this.concurrent = concurrent;
    this.fg = 0;                 // the drill's own requests under way
    this.waiters = [];
    this.gen = 0;                // the current prefetch; an older one stops
    this.base = null;            // the history it works from
    this.moves = null;           // and your moves from there it works out (once known)
    this.done = [];              // histories worked out by the current one (for tests and the log)
  }

  /** The drill's own request for the position after `history`, run as fn(): the work ahead pauses meanwhile (one
   * engine), and stops when the position isn't one it's working towards. */
  async fore(history, fn) {
    if (this.base && !this.towards(history)) this.stop();
    this.fg++;
    try {
      return await fn();
    } finally {
      if (!--this.fg) for (const w of this.waiters.splice(0)) w();
    }
  }

  /** Whether the position after `history` is on the way the current work ahead goes. */
  towards(history) {
    if (!extends_(history, this.base)) return false;
    // their reply is known once your turn after it is asked for: the rest (your turn after their other replies) is
    // work for nothing, which on one engine would only hold up what comes next
    if (history.length >= this.base.length + 2) return false;
    return !this.moves || history.length === this.base.length || this.moves.includes(history[this.base.length]);
  }

  stop() {
    this.gen++;
    this.base = this.moves = null;
  }

  /** Resolves once nothing of the drill's own runs (at once on a pool of several engines). */
  idle() {
    return this.concurrent || !this.fg ? Promise.resolve() : new Promise(r => this.waiters.push(r));
  }

  /** engine, gated: each search of the work ahead waits for idle(), and throws Stale once live() says the run is over. */
  gate(engine, live = () => true) {
    return {
      evaluate: async board => {
        if (!live()) throw new Stale('the work ahead was replaced');
        await this.idle();
        if (!live()) throw new Stale('the work ahead was replaced');
        return engine.evaluate(board);
      },
    };
  }

  /** Works out what follows your turn at `req.history`; trainerFor(engine): a Trainer over the engine given (this run's
   * gate over the drill's engine). req: position()'s arguments. Resolves when done or replaced. */
  async run(engine, trainerFor, req) {
    const gen = ++this.gen;
    this.base = req.history;
    this.moves = null;
    this.done = [];
    const live = () => gen === this.gen;
    const trainer = trainerFor(this.gate(engine, live));
    const visit = async history => {
      if (!live() || this.done.length >= AHEAD_MAX) return null;
      await this.idle();
      if (!live()) return null;
      try {
        const p = await trainer.position({ ...req, history });
        if (live()) this.done.push(history);
        return p;
      } catch {
        return null;       // a failure here is the real request's to report
      }
    };
    const me = await visit(req.history);
    if (!me || !me.mine || me.end || !me.expected) return;
    this.done = [];        // the turn itself was asked for already: it isn't work ahead
    const moves = [me.expected.uci, ...(me.expected.also ?? []).map(a => a.uci)];
    if (!live()) return;
    this.moves = moves;
    for (const u of moves) {
      const h = [...req.history, u], them = await visit(h);
      if (!them || them.mine || them.end || !them.replies) continue;
      const likely = them.forced ? them.replies.filter(r => r.uci === them.forced)
        : [...them.replies].sort((a, b) => b.share - a.share).slice(0, AHEAD_REPLIES);
      for (const r of likely) await visit([...h, r.uci]);
    }
    if (live()) this.base = this.moves = null;
  }
}
