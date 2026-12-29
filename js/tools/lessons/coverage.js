// How much of what a player meets a set of lessons covers: over the opponent's first `replies` moves, the share of
// games in which the player knows a good move at every one of their turns. A move is known when
//   line     the position is on a taught line, by whatever move order it was reached
//   shadow   it isn't, but the move the lessons taught in its shadow is still good. The shadow is the position the
//            player takes it for: from the same place, the one after the same reply when that was taught, else after
//            the most common taught reply whose move does the same job here (shadowOf()). It carries on from there
//            (the shadow of the next position is found from it)
//   won      a taught line got here and the game is already won (ends.js): nothing more to learn
// The rest is counted too: `miss`, `dry` (the data has too few games to say what players reply), `unlisted` (replies
// too rare for the data files to name) and `tail` (branches under EPS, not followed). They add up to 1.

import { isCheckmate } from '../../core/chess.js';
import { MIN_GAMES } from '../../server/opening-trainer.js';
import { wonNow } from './ends.js';
import { fits } from './positions.js';

export const REPLIES = 4;
export const EPS = 0.0005;

/** The positions the chosen lines teach a move in, and the replies they show. */
export class Taught {
  constructor(from = null) {
    this.at = new Set(from?.at);
    this.shown = new Map([...from?.shown ?? []].map(([k, v]) => [k, [...v]]));
  }
  /** steps: [{x, reply, y}]: their position, the reply, ours after it. */
  add(steps) {
    for (const { x, reply, y } of steps) {
      this.at.add(y.key);
      if (!this.shown.has(x.key)) this.shown.set(x.key, []);
      if (!this.shown.get(x.key).includes(reply)) this.shown.get(x.key).push(reply);
    }
    return this;
  }
  with(steps) {
    return new Taught(this).add(steps);
  }
}

/** The position a player takes for the one after `reply`, when `s` is what they took the last one for: after the
 * same reply if that was taught, else after the most common taught reply whose move would do the same job in the real
 * position `y` (fits(): with 4...d5 5.exd5 taught, nobody looks for a pawn to take after 4...Be7). null when no taught
 * line goes on from `s` that way; undefined when the data to say isn't there yet. */
export function shadowOf(P, taught, s, reply, y) {
  const known = u => {
    const c = P.child(s, u);
    return c && taught.at.has(c.key) && fits(c, y, c.choice.uci) ? c : null;
  };
  const same = known(reply);
  if (same) return same;
  const st = P.statsNow(s);
  if (!st) return undefined;
  for (const u of [...st.moves.map(m => m.uci), ...taught.shown.get(s.key) ?? []]) {
    const c = known(u);
    if (c) return c;
  }
  return null;
}

/** Shares of 1: {line, shadow, won, miss, dry, unlisted, tail, through, missed}; `through` what is covered through the
 * first reply, the first two...; `missed` the positions the misses happen in
 * (key → {node, mass, level}). What isn't known yet is noted in P (settle() and ask again). */
export function coverage(P, root, taught, { replies = REPLIES, eps = EPS } = {}) {
  const out = { line: 0, shadow: 0, won: 0, miss: 0, dry: 0, unlisted: 0, tail: 0, through: [], missed: new Map() };
  let states = new Map([['', { x: root, s: root, shadow: false, mass: 1 }]]);
  for (let level = 1; level <= replies; level++) {
    const next = new Map();
    for (const { x, s, shadow, mass } of states.values()) {
      if (x.over) {
        out[isCheckmate(x.board) ? 'won' : 'miss'] += mass;
        continue;
      }
      if (x === s && level > 1 && wonNow(P, x)) { out.won += mass; continue; }
      const st = P.statsNow(x);
      if (!st || st.total < MIN_GAMES) { out.dry += mass; continue; }
      let rest = 1;
      for (const m of st.moves) {
        rest -= m.share;
        const p = mass * m.share;
        if (p < eps) { out.tail += p; continue; }
        const y = P.child(x, m.uci), on = taught.at.has(y.key);
        const ys = on ? y : shadowOf(P, taught, s, m.uci, y), u = ys?.choice?.uci;
        if (!u || !(on || y.choice?.uci === u || P.goodNow(y, u))) {
          out.miss += p;
          const had = out.missed.get(y.key);
          if (had) had.mass += p;
          else out.missed.set(y.key, { node: y, mass: p, level });
          continue;
        }
        const nx = P.child(y, u), ns = on ? nx : P.child(ys, u), dark = shadow || !on, id = `${nx.key}|${ns.key}|${dark}`;
        const had = next.get(id);
        if (had) had.mass += p;
        else next.set(id, { x: nx, s: ns, shadow: dark, mass: p });
      }
      out.unlisted += mass * Math.max(0, rest);
    }
    states = next;
    out.through.push([...states.values()].reduce((n, s) => n + s.mass, out.won));
  }
  for (const { shadow, mass } of states.values()) out[shadow ? 'shadow' : 'line'] += mass;
  return out;
}

export const covered = c => c.line + c.shadow + c.won;

/** What lines are chosen by: coverage, a move known only by habit counting half. By plain coverage the first line of
 * the Scandinavian was a rare check whose answers happen to be fine against everything else: right on paper, and no
 * way to teach it. */
export const HABIT = 0.5;
export const worth = c => c.line + c.won + HABIT * c.shadow;

/** coverage() with everything it needs got first. `sets` are measured together, so what they need is asked for at once. */
export async function measure(P, root, sets, opts) {
  for (;;) {
    const out = sets.map(t => coverage(P, root, t, opts));
    if (!await P.settle()) return out;
  }
}
