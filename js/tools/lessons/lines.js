// Which lines to teach: the positions players reach within the opponent's first replies, our move in each (the same as
// Practice's, positions.js), then lines chosen greedily, each time the one that adds the most coverage
// (coverage.js worth()), and each line played on until it ends on something (ends.js).

import { ALSO_OK, MIN_GAMES } from '../../server/opening-trainer.js';
import { REPLIES, Taught, covered, measure, worth } from './coverage.js';
import { balance, pending, won } from './ends.js';
import { fits } from './positions.js';

export const TARGET = 0.85;            // stop at this coverage...
export const MIN_GAIN = 0.01;          // ...or when the best line left adds less than this...
export const MAX_LINES = 20;           // ...or at this many lines
export const REACH = 0.003;            // positions rarer than this aren't worth a line of their own
export const MUST = 0.05;              // a reply met this often (of all games) in the first MUST_REPLIES gets a line
export const MUST_REPLIES = 2;         // unless the shadow handles it...
export const MAIN = 0.15;              // ...and one met this often gets its line first, handled or not: it is the opening
export const MAX_PLIES = 24;
export const OWN_MOVES = 3;            // a line has this many moves of ours from the reply that sets it apart...
export const LEVEL_MOVES = 4;          // ...and this many when it ends with nothing won...
export const LEVEL_REPLIES = 6;        // ...and at least this many replies in all: it should reach a developed game
const BETTER = 1;                      // pawns up that count as something won
export const DANGER = 15;              // win % the usual move throws away: a rare reply worth a warning
const SYSTEM_GAIN = 0.1;               // a move is swapped for one right after this share more of the replies
const TRY = 40;                        // candidate lines measured each time, the most often met ones
const SYSTEM_SHARE = 0.1;              // a move taught for being the same everywhere is one strong players play this often

/** The positions of ours within `replies` replies that come up in REACH of the games: [{node, mass, level, x, reply}],
 * `x` and `reply` the most common way there; each has its move chosen. */
export async function reachable(P, root, { replies = REPLIES, reach = REACH } = {}) {
  const all = [], seen = new Set();
  let level = new Map([[root.key, { node: root, mass: 1 }]]);
  for (let k = 1; k <= replies; k++) {
    const ys = new Map(), xs = [...level.values()].filter(x => !x.node.over);
    await Promise.all(xs.map(x => P.stats(x.node)));
    for (const { node: x, mass } of xs) {
      const s = P.statsNow(x);
      if (s.total < MIN_GAMES) continue;
      for (const m of s.moves) {
        const y = P.child(x, m.uci), p = mass * m.share;
        if (!ys.has(y.key)) ys.set(y.key, { node: y, mass: 0, level: k, best: 0 });
        const e = ys.get(y.key);
        e.mass += p;
        if (p > e.best) Object.assign(e, { best: p, x, reply: m.uci, share: m.share });
      }
    }
    const kept = [...ys.values()].filter(y => y.mass >= reach && !y.node.over && !seen.has(y.node.key)).sort((a, b) => b.mass - a.mass);
    await Promise.all(kept.map(y => P.choose(y.node, y.x, y.reply)));
    await system(P, kept);
    level = new Map();
    for (const y of kept) {
      seen.add(y.node.key);
      if (!y.node.choice) continue;
      all.push(y);
      const x = P.child(y.node, y.node.choice.uci), had = level.get(x.key);
      if (had) had.mass += y.mass;
      else level.set(x.key, { node: x, mass: y.mass });
    }
  }
  return all;
}

/** Among moves about equally good, the one that is also right after the opponent's other replies: fewer different
 * moves to remember. Only a move strong players do play there, never instead of theory or a punishment; Practice
 * counts it right too (within ALSO_OK). Marked in the choice: system {instead_of, also_after: [replies]}. */
async function system(P, ys) {
  const groups = Map.groupBy(ys.filter(y => y.node.choice), y => y.x.key);
  for (const g of groups.values()) {
    const moves = [...new Set(g.map(y => y.node.choice.uci))];
    if (moves.length < 2) continue;
    const first = new Map(g.map(y => [y, y.node.choice.uci])), right = new Map();
    const x0 = u => g.find(y => first.get(y) === u).node;     // the most common position it was chosen in
    await Promise.all(moves.flatMap(u => g.map(async y => right.set(`${u} ${y.node.key}`, first.get(y) === u || (fits(x0(u), y.node, u) && await P.good(y.node, u))))));
    const after = u => g.filter(y => right.get(`${u} ${y.node.key}`));
    const score = u => after(u).reduce((n, y) => n + y.share, 0);
    for (const y of g) {
      const c = y.node.choice, s = await P.stats(y.node), games = u => s.moves.find(m => m.uci === u)?.share ?? 0;
      if (c.source === 'punish' || c.theory) continue;
      const u = moves.filter(m => m !== c.uci && right.get(`${m} ${y.node.key}`) && score(m) > score(c.uci) + SYSTEM_GAIN
        && (s.total < MIN_GAMES || games(m) >= Math.max(SYSTEM_SHARE, games(c.uci) / 3))).sort((a, b) => score(b) - score(a))[0];
      if (!u || (await P.covered(y.node, c.uci) && !await P.covered(y.node, u))) continue;
      y.node.choice = { ...c, uci: u, also: [c.uci, ...c.also.filter(x => x !== u)],
                        system: { instead_of: c.uci, also_after: after(u).filter(o => o !== y).map(o => P.san(o.x, o.reply)) } };
    }
  }
}

/** The replies and our moves to `y` and on through the most common replies: [{x, reply, y}], `replies` long unless the
 * game ends. ways: key → reachable()'s entry. */
export async function pathThrough(P, root, ways, y, replies = REPLIES) {
  const steps = [];
  for (let e = y; ;) {
    steps.unshift({ x: e.x, reply: e.reply, y: e.node });
    if (e.x === root) break;
    // the position of ours whose move led to e.x: the most common one
    e = ways.before.get(e.x.key);
  }
  while (steps.length < replies) {
    const n = steps.at(-1).y, x = P.child(n, n.choice.uci), step = await onward(P, x);
    if (!step) break;
    steps.push(step);
  }
  return steps;
}

/** The next step of a line from `x` (their turn): the most common reply, or the engine's where players' games run out or
 * `engine` asks for it. */
async function onward(P, x, engine = false) {
  if (x.over) return null;
  const s = await P.stats(x), popular = !engine && s.total >= MIN_GAMES;
  const reply = popular ? s.moves[0].uci : (await P.ranks(x))[0]?.uci;
  if (!reply) return null;
  const y = P.child(x, reply);
  return y.over || !await P.choose(y, x, reply) ? null : { x, reply, y };
}

function index(P, all) {
  const before = new Map();
  for (const e of [...all].sort((a, b) => b.mass - a.mass)) {
    const x = P.child(e.node, e.node.choice.uci);
    if (!before.has(x.key)) before.set(x.key, e);
  }
  return { before };
}

/** The lines worth teaching, best first:
 *   {lines: [{steps, gain, coverage, must?}], taught, stop: 'target' | 'gain' | 'max' | 'none', left: the coverage at the
 *    end, more: the coverage after each line that would come next, up to maxLines, had it not stopped, all: reachable()} */
export async function pickLines(P, root, { target = TARGET, minGain = MIN_GAIN, maxLines = MAX_LINES, must: often = MUST, main: always = MAIN, replies = REPLIES } = {}) {
  const all = await reachable(P, root, { replies }), ways = index(P, all);
  const mass = new Map(all.map(e => [e.node.key, e.mass]));
  const candidates = await Promise.all(all.map(async e => ({ e, steps: await pathThrough(P, root, ways, e, replies) })));
  const lines = [], more = [];
  let taught = new Taught(), [now] = await measure(P, root, [taught], { replies }), stop = null;

  /** The best line to add to `taught` (given `through`, one of those replies and on through the most common ones, or
   * through any when the most common ones only lead back into a line already taught): {steps, taught, now}, or null. */
  const next = async (taught, now, least, through = null) => {
    // what a line could add: its positions from the first one the player gets wrong now; the ones habit handles little
    const fresh = c => {
      let lost = false;
      return c.steps.reduce((n, { y }) => {
        lost ||= now.missed.has(y.key);
        return n + (taught.at.has(y.key) ? 0 : (mass.get(y.key) ?? 0) * (lost ? 1 : 0.1));
      }, 0);
    };
    const own = new Map(candidates.map(c => [c.e, c.steps]));
    const bypassed = m => own.get(m).every(s => s.y === m.node || taught.at.has(s.y.key));
    const tries = candidates.map(c => ({ ...c, fresh: fresh(c) })).filter(c => c.fresh > 0
      && (!through || through.includes(c.e) || through.some(m => bypassed(m) && c.steps.some(s => s.y === m.node)))).sort((a, b) => b.fresh - a.fresh).slice(0, TRY);
    if (!tries.length) return null;
    const sets = tries.map(c => taught.with(c.steps)), got = await measure(P, root, sets, { replies });
    let k = -1;
    got.forEach((g, i) => {
      // enough coverage, or at least half of it with more of it taught than left to habit; a line that only spells out
      // what habit already gets right isn't worth the player's time
      const adds = covered(g) - covered(now), enough = adds >= least || (adds >= least / 2 && worth(g) - worth(now) >= least);
      if ((through || enough) && (k < 0 || worth(g) > worth(got[k]) + 1e-9)) k = i;
    });
    if (k < 0) return null;
    return { steps: tries[k].steps, taught: sets[k], now: got[k] };
  };

  for (;;) {
    // a reply met often and not handled: its line comes in, whatever it adds
    const early = all.filter(e => e.level <= MUST_REPLIES && !taught.at.has(e.node.key)), main = early.filter(e => e.mass >= always);
    const must = main.length ? main : early.filter(e => e.mass >= often && (now.missed.get(e.node.key)?.mass ?? 0) >= often / 2);
    const room = maxLines - lines.length;
    if (covered(now) >= target) stop ??= 'target';
    if (room <= 0) stop ??= 'max';
    if (room <= 0 || (stop && !must.length)) break;
    const forced = !!stop || main.length > 0 || must.length >= room;
    const got = await next(taught, now, minGain, forced ? must : null);
    if (!got) {
      if (forced) break;
      stop = all.some(e => !taught.at.has(e.node.key)) ? 'gain' : 'none';
      continue;                        // the replies that must be in still come in
    }
    lines.push({ steps: got.steps, gain: covered(got.now) - covered(now), coverage: covered(got.now), ...(forced ? { must: true } : {}) });
    ({ taught, now } = got);
  }
  for (let t = taught, n = now; lines.length + more.length < maxLines;) {
    const got = await next(t, n, 0.001);
    if (!got) break;
    more.push(covered(got.now));
    [t, n] = [got.taught, got.now];
  }
  return { lines, taught, stop, left: now, more, all };
}

/** A chosen line played on to its end: the opening's moves, the steps, then on while the position is tactical, or
 * until our moves from the reply that sets it apart (`apart`, an index into steps) are OWN_MOVES.
 * Returns {steps, end: {why: 'won' | 'quiet' | 'cap' | 'over', pending}}. Cut short once won. */
export async function playOut(P, steps, apart, { opening, replies = REPLIES, maxPlies = MAX_PLIES } = {}) {
  const out = [], room = Math.floor((maxPlies - opening) / 2);
  let good = null;                     // the last place to stop at if it never gets quiet: no check, nothing of ours loose
  for (let i = 0; ; i++) {
    const x = out.length ? after(P, out.at(-1)) : null;
    if (x) {
      const enough = out.length - apart >= OWN_MOVES;
      if (x.over) return { steps: out, end: { why: 'over', pending: null } };
      if (enough) {
        if (await won(P, x)) return { steps: out, end: { why: 'won', pending: null } };
        if (out.length >= replies) {
          const p = await pending(P, x, out.at(-1).y.choice.uci);
          if (!p && (out.length >= Math.max(apart + LEVEL_MOVES, replies + LEVEL_REPLIES - REPLIES) || out.length >= room || (await P.value(x)).pawns >= BETTER)) return { steps: out, end: { why: 'quiet', pending: null } };
          if (p === 'threat' || p === 'their check') good = { steps: [...out], end: { why: 'cap', pending: p } };
          if (out.length >= room) return good ?? { steps: out, end: { why: 'cap', pending: p } };
        }
      }
    }
    const tactical = x && i >= replies && await pending(P, x, out.at(-1).y.choice.uci);
    const step = steps[i] ?? await onward(P, x, !!tactical);
    if (!step) return { steps: out, end: { why: 'over', pending: null } };
    out.push(step);
  }
}

const after = (P, s) => P.child(s.y, s.y.choice.uci);

/** The reply that sets a line apart from the ones before it: the first position of ours none of them teaches. */
export function apartAt(lines, i) {
  const seen = new Set(lines.slice(0, i).flatMap(l => l.steps.map(s => s.y.key)));
  const k = lines[i].steps.findIndex(s => !seen.has(s.y.key));
  return k < 0 ? 0 : k;
}

/** Where a line ends, from our side: {pawns, mate, win, material, result}. `material` in pawns, against theirs. */
export async function ending(P, n) {
  const v = await P.value(n), mated = n.over && v.win === 100;
  const result = mated || v.mate > 0 ? 'mate' : v.mate != null ? 'lost' : v.pawns >= 3 ? 'winning' : v.pawns >= 1 ? 'better'
    : v.pawns > -1 ? 'level' : 'worse';
  return { result, pawns: v.pawns, mate: v.mate, win: Math.round(v.win * 10) / 10, material: balance(n.board, P.side) / 100 };
}

/** Rare replies that need a warning though no line teaches them, along the taught lines' first `replies` replies:
 *   [{after: [san...], reply, share, mass, why: 'sound' | 'trap', loss, natural, answer}]
 *     trap    the move the player would make from habit (the shadow's) gives away DANGER win % or more and leaves them worse
 *     sound   the engine's best defence, and the shadow's move isn't good against it (or there is none) */
export async function dangers(P, taught, lines, all, shadow) {
  const out = [], seen = new Set(), mass = new Map(all.map(e => [e.node.key, e.mass]));
  for (const { steps } of lines) {
    const path = [];
    for (const [i, { x, reply, y }] of steps.entries()) {
      if (i >= REPLIES) break;
      if (!seen.has(x.key)) {
        seen.add(x.key);
        const s = await P.stats(x), [best] = await P.ranks(x), listed = s.total >= MIN_GAMES ? s.moves : [];
        const asks = listed.map(m => ({ uci: m.uci, share: m.share }));
        if (best && !asks.some(a => a.uci === best.uci)) asks.push({ uci: best.uci, share: 0 });
        const here = i ? mass.get(steps[i - 1].y.key) ?? 0 : 1;
        const found = await Promise.all(asks.map(async ({ uci, share }) => {
          const r = P.child(x, uci);
          if (r.over || taught.at.has(r.key) || share * here >= MUST) return null;
          const ys = shadow(x, uci, r), u = ys?.choice?.uci;
          const c = await P.choose(r, x, uci), sound = uci === best?.uci;
          if (u ? c?.uci === u || await P.good(r, u, ALSO_OK) : !sound) return null;
          const loss = u ? await P.loss(r, u) : null;
          const trap = loss >= DANGER && (await P.value(P.child(r, u))).win < 45;
          if (!sound && !trap) return null;
          return { after: [...path], reply: P.san(x, uci), share, mass: share * here, why: trap ? 'trap' : 'sound', sound,
                   natural: loss == null ? null : P.san(r, u), loss: loss == null ? null : Math.round(loss * 10) / 10,
                   answer: c && P.san(r, c.uci), eval: (await P.value(r)).pawns };
        }));
        out.push(...found.filter(Boolean));
      }
      path.push(P.san(x, reply), P.san(y, y.choice.uci));
    }
  }
  return out.sort((a, b) => b.mass - a.mass || (b.loss ?? 0) - (a.loss ?? 0));
}
