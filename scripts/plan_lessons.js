// What an opening's lessons still need, before and after they are written (js/server/lessons/README.md, "The order of
// work"): the common replies no lesson answers, what each lesson adds, and the moments a learner stops at.
//
//   node scripts/plan_lessons.js <opening id> [--share 0.02] [--replies 4] [--trees dir]
//
// A gap is fine when a move the lessons already teach there is good (within FINE pawns of the best); else it needs a
// lesson. Reads the built game data (data/opening-trees) and asks the engine (js/tools/lesson-scores.js: NODES, JOBS).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { boardFromFen, copy, fen, parseUci, push, san, uci } from '../js/core/chess.js';
import { bundled } from '../js/desktop/paths.js';
import { loadLessons } from '../js/server/lessons/index.js';
import { OpeningTrees } from '../js/server/opening-trees.js';
import { scorer } from '../js/tools/lesson-scores.js';
import { follow, habits, moments, taughtBy } from '../js/tools/lessons/plan.js';
import { Positions, treeData } from '../js/tools/lessons/positions.js';

const FINE = 0.6, TIP = 2.5, RARE = 0.003;
const { values: v, positionals: [id] } = parseArgs({ allowPositionals: true, options: { share: { type: 'string', default: '0.02' }, replies: { type: 'string', default: '4' }, trees: { type: 'string' } } });
if (!id) throw new Error('which opening? an id of js/server/lessons/');
const dir = v.trees ?? bundled({ packaged: false }).trees, index = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'));
const trees = new OpeningTrees({ index: async () => index, read: async f => readFileSync(join(dir, f)) });
const set = await loadLessons(id), e = index.openings.find(o => o.id === id);
const P = new Positions({ data: treeData(await trees.for(e.uci, e.side)), engine: null, side: e.side, nodes: 1 });
const root = P.walk(e.uci), plies = e.uci.length, all = taughtBy(P, set.lines, plies), replies = Number(v.replies);
const pc = x => `${(100 * x).toFixed(1)}%`, pawns = x => (Math.abs(x) >= 100 ? 'mate' : (x > 0 ? '+' : '') + x.toFixed(1));

const shares = await Promise.all([...Array(replies).keys()].map(k => follow(P, root, all, k + 1))), last = shares.at(-1);
console.log(`${id}: ${set.lines.length} lessons\n\nYour answer known all the way`);
shares.forEach((r, k) => console.log(`  through ${k + 1}: ${pc(r.known)} (no data ${pc(r.blind)})`));

const { score, quit } = await scorer();
const own = async (f, u) => { const t = await score(f); return t.best === u ? t : score(f, [u]); };
console.log(`\nReplies in ${pc(Number(v.share))} of games or more without a lesson`);
const gaps = [...last.missed.values()].filter(m => m.share >= Number(v.share)).sort((a, b) => b.share - a.share);
for (const line of await Promise.all(gaps.map(async m => {
  const f = m.y.fen, b = boardFromFen(f), t = await score(f), name = u => san(b, parseUci(b, u));
  const tried = await Promise.all(habits(P, all, m.x, m.y, await P.stats(m.x)).map(async u => ({ u, v: (await own(f, u)).v })));
  const fine = tried.sort((a, b) => b.v - a.v)[0];
  return `  ${pc(m.share).padStart(5)}  ${m.path.join(' ')}: ${fine && t.v - fine.v <= FINE ? `the usual ${name(fine.u)} is fine` : `NEEDS A LESSON${fine ? `, the usual ${name(fine.u)} gives ${(t.v - fine.v).toFixed(1)} away` : ''}`} (best ${name(t.best)} ${pawns(t.v)})`;
}))) console.log(line);

console.log(`\nLessons without which under ${pc(RARE)} of games lose their answer: each needs a reason`);
// at whichever reply it shows most: further on, the data of a rare line may have run out
const adds = await Promise.all(set.lines.map(async l => {
  const less = taughtBy(P, set.lines.filter(x => x !== l), plies);
  return [Math.max(...await Promise.all(shares.map(async (r, k) => r.known - (await follow(P, root, less, k + 1)).known))), l.id];
}));
for (const [a, l] of adds.sort((a, b) => a[0] - b[0]).filter(([a]) => a < RARE)) console.log(`  ${pc(Math.max(0, a)).padStart(5)}  ${l}`);

console.log('\nMoments a learner may stop at');
for (const line of await Promise.all(moments(set).map(async m => {
  const f = fen(m.board), s = san(m.board, m.move);
  if (m.kind === 'strange') return `  strange  ${m.where}: ${m.gives ? 'gives material' : 'leaves a piece that looks free'}, and no open note`;
  const [t, x] = await Promise.all([score(f), own(f, uci(m.move))]);
  if (t.v - x.v < TIP) return null;
  const c = copy(m.board);
  push(c, m.move);
  const back = san(c, parseUci(c, (await score(fen(c))).best));
  return m.text.includes(back.replace(/[+#]+$/, '')) ? null : `  tip      ${m.where}: ${s} looks free but loses ${pawns(t.v - x.v)}, to ${back}; no text says so`;
}))) if (line) console.log(line);
quit();
