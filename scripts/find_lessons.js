// Finds the lines worth teaching in each opening of the trainer: from the built game data (data/opening-trees) and the
// engine, the lines that cover most of what players at Lichess 1000-1599 reply, with a fact sheet per move for whoever
// writes the lesson (docs/openings.md, "Finding the lines"). Offline; nothing here ships with the app.
//
//   node scripts/find_lessons.js [opening id or name ...] [--target 0.85] [--max-lines 20] [--min-gain 0.01]
//                                [--must 0.05] [--nodes 500000] [--jobs 6]
//
// Writes data/lessons/<id>.json, <id>.md and summary.md. The engine's answers are kept in data/lessons/engine.jsonl: a
// run that was stopped goes on from there, and a finished one repeats itself in seconds.

import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { ROOT, bundled, stockfishPath } from '../js/desktop/paths.js';
import { allLessons } from '../js/server/lessons/index.js';
import { GAMBITS, POPULAR } from '../js/server/opening-trainer.js';
import { OpeningTrees } from '../js/server/opening-trees.js';
import { Engines } from '../js/tools/lessons/engine.js';
import { MAX_LINES, MIN_GAIN, MUST, TARGET } from '../js/tools/lessons/lines.js';
import { compareWritten, findLessons } from '../js/tools/lessons/opening.js';
import { NODES, Positions, treeData } from '../js/tools/lessons/positions.js';
import { openingText, summaryText } from '../js/tools/lessons/report.js';

const { values: v, positionals } = parseArgs({ allowPositionals: true, options: {
  target: { type: 'string', default: String(TARGET) }, 'max-lines': { type: 'string', default: String(MAX_LINES) },
  'min-gain': { type: 'string', default: String(MIN_GAIN) }, must: { type: 'string', default: String(MUST) }, nodes: { type: 'string', default: String(NODES) }, jobs: { type: 'string', default: '6' },
} });
const opts = { target: Number(v.target), maxLines: Number(v['max-lines']), minGain: Number(v['min-gain']), must: Number(v.must) };
const nodes = Number(v.nodes), jobs = Number(v.jobs);
if (!(opts.target > 0 && opts.maxLines > 0 && opts.minGain >= 0 && opts.must > 0 && nodes > 0 && jobs > 0)) throw new Error('a number is missing or out of range');

const TREES = bundled({ packaged: false }).trees, OUT = join(ROOT, 'data', 'lessons');
mkdirSync(OUT, { recursive: true });
if (lstatSync(OUT).isSymbolicLink()) throw new Error(`${OUT} is a link to another checkout: not written to`);

const index = JSON.parse(readFileSync(join(TREES, 'index.json'), 'utf8'));
const trees = new OpeningTrees({ index: async () => index, read: async f => readFileSync(join(TREES, f)) });
const offered = [...POPULAR, ...GAMBITS].map(o => ({ ...o, id: index.openings.find(e => e.side === o.side && e.uci.join() === o.uci.join())?.id }));
for (const o of offered) if (!o.id) throw new Error(`${o.name}: no built data in ${TREES}`);

const asked = positionals.map(a => {
  const w = a.toLowerCase(), o = offered.find(o => o.id === w) ?? offered.find(o => o.name.toLowerCase() === w);
  if (!o) throw new Error(`no opening ${a}: one of ${offered.map(o => o.id).join(', ')}`);
  return o;
});

const guided = await allLessons();
const engine = new Engines({ path: stockfishPath({ packaged: false }), jobs, cache: join(OUT, 'engine.jsonl') });
for (const o of asked.length ? asked : offered) {
  const t = Date.now(), before = engine.asked;
  const P = new Positions({ data: treeData(await trees.for(o.uci, o.side)), engine, side: o.side, nodes });
  const r = await findLessons(P, o, opts);
  const written = guided.find(g => g.id === o.id);
  if (written) r.written = await compareWritten(P, o, written.lines, r);
  writeFileSync(join(OUT, `${o.id}.json`), JSON.stringify(r, null, 1) + '\n');
  writeFileSync(join(OUT, `${o.id}.md`), openingText(r));
  const done = new Set(readdirSync(OUT));
  writeFileSync(join(OUT, 'summary.md'), summaryText(offered.filter(x => done.has(`${x.id}.json`)).map(x => JSON.parse(readFileSync(join(OUT, `${x.id}.json`), 'utf8')))));
  console.log(`${o.name} (${o.side}): ${r.lines.length} lines, ${Math.round(100 * r.coverage.covered)}% covered, stop: ${r.coverage.stop}, `
    + `${engine.asked - before} searches, ${Math.round((Date.now() - t) / 1000)} s`);
}
engine.quit();
