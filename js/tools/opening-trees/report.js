// report.md: the run, the files, the live comparison (scripts/check_opening_trees.js, when it has run) and the
// 1150-1350 ranking checked against the claims POPULAR was chosen on (trees-spec section 11).

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { boardFromFen, fen, parseUci, push, san } from '../../core/chess.js';
import { fenKey } from '../../core/fen.js';
import { START_KEY, loadTree, nameOf } from '../../core/opening-tree.js';
import { POPULAR } from '../../server/opening-trainer.js';
import { openingList } from './count.js';
import { Ranking } from './ranking.js';
import { doneRanges } from './run.js';

const pct = (a, b) => b ? `${(100 * a / b).toFixed(1)}%` : '-';
const n = v => Number(v).toLocaleString('en-US');

/** SAN and the book name of a UCI prefix. */
function describe(prefix) {
  const board = boardFromFen(START_KEY + ' 0 1'), sans = [];
  for (const u of prefix.split(' ')) {
    const m = parseUci(board, u);
    sans.push((board.turn === 'white' ? `${board.fullmoves}.` : sans.length ? '' : `${board.fullmoves}...`) + san(board, m));
    push(board, m);
  }
  return { san: sans.join(' '), name: nameOf(fenKey(fen(board)))?.name ?? '' };
}

/** The ranking's checks: lines of markdown and the flags raised. */
export function rankingSection(r, openings = openingList(POPULAR)) {
  const L = [], flags = [], g = r.games, share = p => r.get(p) / g;
  L.push(`Games kept with both players rated 1150-1350: ${n(g)}.`, '');
  const firsts = [...r.prefixes.entries()].filter(([k]) => !k.includes(' ')).sort((a, b) => b[1] - a[1]);
  L.push('First moves: ' + firsts.slice(0, 6).map(([k, v]) => `${describe(k).san} ${pct(v, g)}`).join(', ') + '.');
  if (share('e2e4') < 0.55 || firsts[0]?.[0] !== 'e2e4') flags.push(`1.e4 at ${pct(r.get('e2e4'), g)} (claim 66%; flag under 55% or not first)`);
  const e4 = r.get('e2e4'), replies = ['d7d5', 'c7c5', 'e7e6', 'c7c6'];
  L.push(`1...d5/c5/e6/c6 of 1.e4 games: ${replies.map(m => `${describe('e2e4 ' + m).san} ${pct(r.get('e2e4 ' + m), e4)}`).join(', ')}; together ` +
    `${pct(replies.reduce((s, m) => s + r.get('e2e4 ' + m), 0), e4)} (claim 34%).`);
  for (const m of replies) if (r.get('e2e4 ' + m) < 0.03 * e4) flags.push(`1.e4 ${m} under 3% of 1.e4 games`);
  for (const d of ['e7e6', 'c7c6']) {
    const nf3 = r.get(`e2e4 ${d} g1f3`), d4 = r.get(`e2e4 ${d} d2d4`), ratio = d4 ? nf3 / d4 : 0;
    L.push(`After ${describe('e2e4 ' + d).san}: 2.Nf3 ${n(nf3)}, 2.d4 ${n(d4)}, ratio ${ratio.toFixed(2)} ("nearly as common").`);
    if (ratio < 0.6) flags.push(`2.Nf3/2.d4 after 1.e4 ${d} at ${ratio.toFixed(2)} (flag under 0.6)`);
  }
  const d4d5 = r.get('d2d4 d7d5'), c4 = r.get('d2d4 d7d5 c2c4');
  L.push(`2.c4 after 1.d4 d5: ${pct(c4, d4d5)} (claim under a quarter).`);
  if (c4 >= 0.25 * d4d5) flags.push(`2.c4 reaches ${pct(c4, d4d5)} of 1.d4 d5`);
  const kid = r.get('d2d4 g8f6 c2c4 g7g6');
  L.push(`King's Indian (1.d4 Nf6 2.c4 g6) reach: ${pct(kid, g)} (claim 0.2%); Vienna (1.e4 e5 2.Nc3): ` +
    `${pct(r.get('e2e4 e7e5 b1c3'), g)}; QGD (1.d4 d5 2.c4 e6): ${pct(r.get('d2d4 d7d5 c2c4 e7e6'), g)}. ` +
    'Reach counts move orders, not transpositions.');
  if (kid >= 0.005 * g) flags.push(`King's Indian reaches ${pct(kid, g)}`);
  L.push('', '| POPULAR line | side | reach |', '|---|---|---|');
  const least = {};
  for (const o of openings) {
    const v = r.get(o.uci.join(' '));
    L.push(`| ${o.name} (${describe(o.uci.join(' ')).san}) | ${o.side} | ${pct(v, g)} |`);
    least[o.side] = Math.min(least[o.side] ?? Infinity, v);
  }
  const listed = new Set(openings.flatMap(o => o.uci.map((_, i) => o.uci.slice(0, i + 1).join(' '))));
  for (const [k, v] of r.prefixes) {
    if (listed.has(k)) continue;
    const plies = k.split(' ').length, side = plies % 2 ? 'white' : 'black', d = describe(k);
    if (d.name && v >= 1.5 * least[side]) flags.push(`${d.san} (${d.name}, ${side}) reaches ${pct(v, g)}, 1.5x the least-reached POPULAR ${side} line`);
  }
  for (let depth = 1; depth <= 6; depth++) {
    const rows = [...r.prefixes.entries()].filter(([k]) => k.split(' ').length === depth).sort((a, b) => b[1] - a[1]).slice(0, 25);
    L.push('', `Most reached at ${depth} ${depth > 1 ? 'plies' : 'ply'}:`, '', '| moves | name | games | reach |', '|---|---|---|---|');
    for (const [k, v] of rows) { const d = describe(k); L.push(`| ${d.san} | ${d.name} | ${n(v)} | ${pct(v, g)} |`); }
  }
  return { lines: L, flags };
}

/** Write work/report.md; `bookTree` (book_tree.json's object) names the prefixes. Returns its text. */
export function report({ work, bookTree = null }) {
  if (bookTree) loadTree(bookTree);
  const meta = JSON.parse(readFileSync(join(work, 'meta.json'), 'utf8'));
  const names = doneRanges(work), count = Math.ceil(meta.length / meta.range_bytes);
  const stats = names.map(r => JSON.parse(readFileSync(join(work, 'ranges', r, 'stats.json'), 'utf8')));
  const sum = k => stats.reduce((s, x) => s + x[k], 0);
  const skipped = {};
  for (const s of stats) for (const [k, v] of Object.entries(s.skipped)) skipped[k] = (skipped[k] ?? 0) + v;
  const runs = existsSync(join(work, 'runs.jsonl')) ? readFileSync(join(work, 'runs.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
  const wall = runs.reduce((s, r) => s + r.seconds, 0), wallBytes = runs.reduce((s, r) => s + r.bytes, 0);
  const L = ['# Opening trees: report', '', `Source: ${meta.url} (ETag ${meta.etag}, ${n(meta.length)} bytes).`, '', '## Run', '',
    `- Ranges: ${names.length} of ${count} done (${meta.range_bytes / 1048576} MiB each).`,
    `- Bytes counted: ${n(sum('bytes'))} compressed (${n(sum('read'))} read, overlap at range edges included).`,
    `- Games seen: ${n(sum('games'))}; kept: ${n(sum('kept'))}; skipped: ` + Object.entries(skipped).map(([k, v]) => `${k} ${n(v)}`).join(', ') + '.',
    `- SAN that didn't parse (walk ended there): ${n(sum('san_errors'))}.`,
    `- Wall time: ${(wall / 3600).toFixed(2)} h over ${runs.length} start(s), ${(wallBytes / 1e6 / (wall || 1)).toFixed(2)} MB/s; ` +
      `per range ${(sum('seconds') / Math.max(1, stats.length)).toFixed(0)} s on average, ${(sum('bytes') / 1e6 / Math.max(1, sum('seconds'))).toFixed(2)} MB/s per stream.`,
    ''];
  if (existsSync(join(work, 'build.json'))) {
    const b = JSON.parse(readFileSync(join(work, 'build.json'), 'utf8'));
    const total = b.files.reduce((s, f) => s + f.bytes, 0);
    L.push('## Files', '', `Built ${b.built} into ${b.out}, MIN_GAMES ${b.min_games}; ${b.files.length} files, ${(total / 1048576).toFixed(1)} MiB in all.`, '');
    if (b.warnings.length) L.push('Warnings: ' + b.warnings.join('; ') + '.', '');
    if (b.over.length) L.push('**Over 24 MiB:** ' + b.over.join('; ') + '.', '');
    L.push('| opening | file | positions | deepest ply | bytes | games at root |', '|---|---|---|---|---|---|');
    for (const f of b.files) L.push(`| ${f.name} | ${f.file} | ${n(f.positions)} | ${f.deepest} | ${n(f.bytes)} | ${n(f.root_games)} |`);
    L.push('');
    if (b.gambits?.length) {
      L.push('## Gambits', '', `At Lichess bands 1000 + 1200 (1000-1399), at the position after the line. Ship rule: at least ` +
        `${n(b.gambit_games)} games and the gambit side scoring at least 50%; the Danish always.`, '',
        '| gambit | side | line | book name there | games | gambit side W/D/L | score | kept |', '|---|---|---|---|---|---|---|---|');
      for (const g of b.gambits) {
        const d = describe(g.uci.join(' ')), [w, l] = g.side === 'white' ? [g.white, g.black] : [g.black, g.white];
        L.push(`| ${g.name} | ${g.side} | ${d.san} | ${d.name} | ${n(g.games)} | ${n(w)}/${n(g.draws)}/${n(l)} | ${(100 * g.score).toFixed(1)}% | ${g.kept ? 'yes' : 'no'} (${g.why}) |`);
      }
      const gone = b.gambits.filter(g => !g.kept);
      L.push('', gone.length ? `Dropped (to leave GAMBITS): ${gone.map(g => `${g.name} (${g.why})`).join('; ')}.` : 'None dropped.', '');
    }
  }
  L.push('## Live comparison', '');
  const cmp = join(work, 'comparison.md');
  L.push(existsSync(cmp) ? readFileSync(cmp, 'utf8').trim() : 'Pending: scripts/check_opening_trees.js has not run.', '');
  L.push('## Ranking for Lichess 1150-1350, both players', '');
  const r = Ranking.merge(names.map(x => JSON.parse(readFileSync(join(work, 'ranges', x, 'ranking.json'), 'utf8'))));
  if (r.games) {
    const { lines, flags } = rankingSection(r);
    L.push(flags.length ? '**Flags:**\n\n' + flags.map(f => `- ${f}`).join('\n') : 'No opening flagged as moved.', '', ...lines);
  } else L.push('No games.');
  const text = L.join('\n') + '\n';
  writeFileSync(join(work, 'report.md'), text);
  return text;
}
