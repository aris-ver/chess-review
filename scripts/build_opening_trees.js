// The opening trainer's trees from a Lichess database month (.coordination/trees-spec.md, docs/openings.md):
//
//   node scripts/build_opening_trees.js run    [--work ~/opening-trees-work] [--streams 4] [--range-mib 256] [--ranges a-b]
//   node scripts/build_opening_trees.js reduce [--work ...] [--jobs 6] [--min-games 20] [--ranges a-b]
//   node scripts/build_opening_trees.js build  [--work ...] [--out data/opening-trees/<TAG>] [--min-games 20] [--gambit-games 2000]
//   node scripts/build_opening_trees.js report [--work ...]
//   node scripts/build_opening_trees.js pack   [--out data/opening-trees/<TAG>] [--tar data/<TAG>.tar]
//
// `run` counts the dump range by range (256 MiB of it each), --streams at once, and can be stopped any time: a start
// skips the ranges done and redoes those in flight. Run it in the background on the WSL disk:
//   nohup node scripts/build_opening_trees.js run > ~/opening-trees-work/run.log 2>&1 &
// `reduce` sums the ranges by partition, `build` writes the files and index.json, `report` writes report.md, all
// in the work dir but the files. `pack` makes the release asset from build's output folder: a plain tar of
// opening-trees/index.json and opening-trees/*.bin, and prints its sha256 (scripts/opening_trees_asset.js,
// scripts/upload_opening_trees.sh). The logic is in js/tools/opening-trees/.

import { homedir } from 'node:os';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

import { bookTreeFromDir } from '../js/desktop/book.js';
import { openingList } from '../js/tools/opening-trees/count.js';
import { GAMBIT_GAMES, MIN_GAMES, build } from '../js/tools/opening-trees/reduce.js';
import { report } from '../js/tools/opening-trees/report.js';
import { ASSET, TAG, packTrees } from './opening_trees_asset.js';
import { DUMP_URL, parseRanges, reduce, run } from '../js/tools/opening-trees/run.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const { values: args, positionals } = parseArgs({ allowPositionals: true, options: {
  work: { type: 'string', default: join(homedir(), 'opening-trees-work') }, url: { type: 'string', default: DUMP_URL },
  streams: { type: 'string', default: '4' }, 'range-mib': { type: 'string', default: '256' }, ranges: { type: 'string' },
  jobs: { type: 'string', default: '6' }, 'gambit-games': { type: 'string', default: String(GAMBIT_GAMES) }, 'min-games': { type: 'string', default: String(MIN_GAMES) }, out: { type: 'string' }, tar: { type: 'string' },
} });

const int = (name, min = 1) => {
  const v = Number(args[name]);
  if (!Number.isInteger(v) || v < min) throw new Error(`--${name} ${args[name]}: a whole number, at least ${min}`);
  return v;
};
const work = resolve(args.work), cmd = positionals[0];
const stamp = s => console.log(`${new Date().toISOString().slice(11, 19)} ${s}`);

if (cmd === 'run') {
  const streams = int('streams');
  if (streams > 5) throw new Error('--streams: at most 5 (database.lichess.org answers a sixth connection with 429)');
  const r = await run({ work, url: args.url, streams, rangeMiB: int('range-mib'), ranges: parseRanges(args.ranges), log: stamp });
  if (r.failed.length) { stamp(`failed ranges (start again to retry them): ${r.failed.map(f => f.index).join(', ')}`); process.exitCode = 1; }
} else if (cmd === 'reduce') {
  await reduce({ work, jobs: int('jobs'), minGames: int('min-games'), ranges: parseRanges(args.ranges), log: stamp });
} else if (cmd === 'build') {
  const meta = JSON.parse(readFileSync(join(work, 'meta.json'), 'utf8'));
  const month = /(\d{4}-\d{2})\.pgn\.zst$/.exec(meta.url)?.[1] ?? 'unknown';
  const out = resolve(args.out ?? join(ROOT, 'data', 'opening-trees', `opening-trees-${month}`));
  const { warnings, files, gambits } = build({ work, out, openings: openingList(), minGames: int('min-games'),
    gambitGames: int('gambit-games', 0), log: () => {} });
  for (const g of gambits) stamp(`gambit ${g.name}: ${g.games} games at 1000-1399, ${(100 * g.score).toFixed(1)}%, ${g.kept ? 'kept' : 'dropped'} (${g.why})`);
  const total = files.reduce((s, f) => s + f.bytes, 0);
  stamp(`build: ${files.length} files, ${(total / 1048576).toFixed(1)} MiB, largest ${files.reduce((m, f) => f.bytes > m.bytes ? f : m).id}` +
    ` ${files.reduce((m, f) => f.bytes > m.bytes ? f : m).file} ${(Math.max(...files.map(f => f.bytes)) / 1048576).toFixed(2)} MiB, into ${out}`);
  for (const w of warnings) stamp(`warning: ${w}`);
} else if (cmd === 'report') {
  const book = join(ROOT, 'data', 'book');
  report({ work, bookTree: existsSync(book) ? bookTreeFromDir(book) : null });
  stamp(`report: ${join(work, 'report.md')}`);
} else if (cmd === 'pack') {
  const out = resolve(args.out ?? join(ROOT, 'data', 'opening-trees', TAG));
  const tar = resolve(args.tar ?? join(ROOT, 'data', ASSET));
  const r = packTrees(out, tar);
  stamp(`pack: ${r.files} files, ${(r.bytes / 1048576).toFixed(1)} MiB, ${r.file}`);
  console.log(`sha256 ${r.sha256}`);
} else {
  console.error('usage: node scripts/build_opening_trees.js run|reduce|build|report|pack [options] (see the top of this file)');
  process.exitCode = 2;
}
