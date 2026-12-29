// One opening from data to lessons: lines picked, played out, each move's fact sheet, and the numbers to judge them by.

import { fenKey } from '../../core/fen.js';
import { MIN_GAMES } from '../../server/opening-trainer.js';
import { covered, measure, shadowOf, Taught } from './coverage.js';
import { apartAt, dangers, ending, pickLines, playOut } from './lines.js';
import { moveSheet } from './sheet.js';

const r3 = x => Math.round(x * 1000) / 1000;
const split = c => ({ covered: r3(covered(c)), through: c.through.map(r3), line: r3(c.line), shadow: r3(c.shadow), won: r3(c.won), missed: r3(c.miss + c.tail),
                      dry: r3(c.dry), unlisted: r3(c.unlisted) });

/** P: Positions of the opening's side; opening: {id, name, uci, side}. Returns what data/lessons/<id>.json holds. */
export async function findLessons(P, opening, opts = {}) {
  const root = P.walk(opening.uci), plies = opening.uci.length;
  if (root.ours) throw new Error(`${opening.name}: the line must end on a move of the side trained`);
  const picked = await pickLines(P, root, opts), { taught, all } = picked;
  const none = new Taught(), ends = [];
  for (const [i, l] of picked.lines.entries()) {
    l.apart = apartAt(picked.lines, i);
    Object.assign(l, await playOut(P, l.steps, l.apart, { opening: plies, replies: opts.replies }));
    ends.push(await ending(P, P.child(l.steps.at(-1).y, l.steps.at(-1).y.choice.uci)));
  }
  const shadow = (x, reply, y) => shadowOf(P, taught, x, reply, y);
  // the shadows' statistics are all there by now, but a warning may ask for one no coverage did
  for (const l of picked.lines) for (const s of l.steps) await P.stats(s.x);

  const lines = [];
  for (const [i, l] of picked.lines.entries()) {
    const moves = [], asks = [];
    let n = P.start, share = 1, known = true;
    opening.uci.forEach((u, k) => { asks.push([n, u, { ply: k + 1, book: true }]); n = P.child(n, u); });
    l.steps.forEach(({ x, reply, y }, k) => {
      const ply = plies + 2 * k + 1, seen = P.statsNow(x), m = seen?.moves.find(z => z.uci === reply);
      if (seen?.total >= MIN_GAMES && m) { if (known) share *= m.share; } else known = false;
      // what the player would do here without this line: the shadow among the lines before it
      const others = picked.lines.filter((_, j) => j !== i).flatMap(o => o.steps).filter(s => s.x === x && s.reply !== reply);
      const usual = others.sort((a, b) => sharesOf(P, x, b.reply) - sharesOf(P, x, a.reply))[0];
      asks.push([x, reply, { ply }], [y, y.choice.uci, { ply: ply + 1, from: { x, reply }, habit: usual ? usual.y.choice.uci : null }]);
    });
    moves.push(...await Promise.all(asks.map(([p, u, o]) => moveSheet(P, p, u, o))));
    const show = plies + 2 * l.apart, own = l.steps.map(s => s.y);
    lines.push({
      id: `${opening.id}-${i + 1}`, san: moves.map(m => m.san), met: r3(all.find(e => e.node === l.steps[l.apart].y)?.mass ?? 0), share: r3(share), adds: r3(l.gain), coverage: r3(l.coverage),
      ...(l.must ? { must: true } : {}), show, apart: { ply: show + 1, reply: moves[show].san },
      end: { ply: moves.length, ...ends[i], ...l.end },
      check: doubts(moves, plies, ends[i]),
      by_engine: own.filter(y => y.choice.strong < MIN_GAMES).length, ours: own.length, moves,
    });
  }
  const [zero] = await measure(P, root, [none], opts);
  const at = k => lines[Math.min(k, lines.length) - 1]?.coverage ?? 0;
  const own = new Map(picked.lines.flatMap(l => l.steps.slice(0, opts.replies ?? 4)).map(s => [s.y.key, s.y]));
  return {
    id: opening.id, name: opening.name, side: opening.side, uci: opening.uci, games: (await P.stats(root)).total,
    settings: { nodes: P.nodes, habit_nodes: P.habitNodes, ...opts }, lines,
    coverage: { curve: lines.map(l => l.coverage), at6: at(6), at8: at(8), at12: at(12), ...split(picked.left), stop: picked.stop,
                more: picked.more.map(r3),
                // of the games the data can follow, not the ones it loses sight of
                followed: r3(covered(picked.left) / Math.max(1e-9, 1 - picked.left.dry - picked.left.unlisted)), before: split(zero) },
    positions: own.size, by_engine: [...own.values()].filter(y => y.choice.strong < MIN_GAMES).length,
    missed: [...picked.left.missed.values()].sort((a, b) => b.mass - a.mass).slice(0, 10).map(m => {
      const e = all.find(z => z.node === m.node);
      return { share: r3(m.mass), reply_no: m.level, ...(e ? { reply: P.san(e.x, e.reply) } : {}), fen: m.node.fen };
    }),
    dangers: (await dangers(P, taught, picked.lines, all, shadow)).slice(0, 20),
    // where Practice shows another move (positions.js THEORY_SHARE); it counts the lesson's right too
    practice_differs: [...own.values()].filter(y => y.choice.practice).map(y => ({ fen: y.fen, taught: P.san(y, y.choice.uci), practice: P.san(y, y.choice.practice) })),
    systems: [...own.values()].filter(y => y.choice.system).length,
  };
}

/** What in a line needs a look before it is taught: a move of ours that gives away a pawn or more, an end where we are
 * worse. */
function doubts(moves, plies, end) {
  const out = moves.slice(plies).filter(m => m.by === 'us' && m.loses_pawns >= 1).map(m => ({ ply: m.ply, san: m.san, loses_pawns: m.loses_pawns, best: m.best.san }));
  if (['worse', 'lost'].includes(end.result)) out.push({ end: end.result, pawns: end.pawns });
  return out;
}

const sharesOf = (P, x, u) => P.statsNow(x)?.moves.find(m => m.uci === u)?.share ?? 0;

/** Written lines (guided-lines.js) against the finder: at each of our moves past the opening, whether they agree.
 * [{line, ply, theirs: the written move, finder, loses, also}] for the ones that don't, and `taught`: how many of the
 * line's first replies the finder's lines teach too. */
export async function compareWritten(P, opening, written, lessons) {
  const keys = new Set(lessons.lines.flatMap(l => l.moves.filter(m => m.by === 'us').map(m => fenKey(m.fen))));
  const out = [];
  for (const w of written) {
    let n = P.start, from = null, reply = null, taught = 0, replies = 0;
    const differ = [];
    for (const [i, m] of w.moves.entries()) {
      if (n.ours && i >= opening.uci.length) {
        const c = await P.choose(n, from, reply);
        replies++;
        if (keys.has(n.key)) taught++;
        if (c.uci !== m.uci) differ.push({ ply: i + 1, written: m.san, finder: P.san(n, c.uci), source: c.source, loses: Math.round(await P.loss(n, m.uci) * 10) / 10, as_good: c.also.includes(m.uci) });
      }
      [from, reply] = [n, m.uci];
      n = P.child(n, m.uci);
    }
    out.push({ id: w.id, name: w.name, moves: replies, taught, differ });
  }
  return out;
}
