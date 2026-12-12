// The opening trees against the live Lichess explorer for the same month (.coordination/trees-spec.md section 11):
//
//   node scripts/check_opening_trees.js --token-file <path> [--dir data/opening-trees/<TAG>] [--bands 1000,1400,1800]
//                                       [--out report.md] [--only <id>,...]
//
// For each opening in the folder's index.json: the line's positions with the opponent to move and the two most
// common off-line ones, at each band (the band files), and the line's positions with the trained side to move and
// the two most common off-line ones (the strong file). Each is asked of the explorer with since/until the trees'
// month, the trees' speeds and the band's ratings (STRONG for the strong file), moves=12: one request at a time,
// 1 s apart, a minute's pause after a 429. Pass: the position's total within 2% (or 5 games), and each of the
// explorer's top 5 moves' games within 2% (or 5 games) of the file's (a move the file doesn't keep, under its 1%
// cut, passes when the explorer has it under 1% too). The token is read from the file and sent to Lichess only.
// Exits 2 when Lichess refuses the token (401), 1 when any position fails.

import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

import { boardFromFen, fen, parseUci, push, san } from '../js/core/chess.js';
import { START_KEY } from '../js/core/opening-tree.js';
import { STRONG } from '../js/server/opening-trainer.js';
import { OpeningTrees } from '../js/server/opening-trees.js';
import { TAG } from './opening_trees_asset.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const { values: args } = parseArgs({ options: {
  'token-file': { type: 'string' }, dir: { type: 'string', default: join(ROOT, 'data', 'opening-trees', TAG) },
  bands: { type: 'string', default: '1000,1400,1800' }, out: { type: 'string' }, only: { type: 'string' },
} });
if (!args['token-file']) throw new Error('--token-file <path>: a file with a Lichess API token');

const URL_ = 'https://explorer.lichess.ovh/lichess';
const GAP_MS = 1000, BLOCK_MS = 60_000, TOP = 5, REL = 0.02, ABS = 5, OFF = 2;
const dir = resolve(args.dir), token = readFileSync(args['token-file'], 'utf8').trim();
const index = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'));
const trees = new OpeningTrees({ index: async () => index, read: async rel => readFileSync(join(dir, rel)) });
const bands = args.bands.split(',').map(Number);
const only = args.only ? new Set(args.only.split(',')) : null;

class Refused extends Error {}
const sleep = ms => new Promise(r => setTimeout(r, ms));
let last = 0, asked = 0;

/** One explorer answer: {total, moves: Map san -> games}. One request at a time, GAP_MS apart. */
async function live(fenStr, ratings) {
  const params = new URLSearchParams({ variant: 'standard', fen: fenStr, speeds: index.speeds.join(','),
    ratings: ratings.join(','), since: index.month, until: index.month, moves: '12', topGames: '0', recentGames: '0' });
  for (let attempt = 0; ; attempt++) {
    const wait = last + GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
    asked++;
    let r;
    try {
      r = await fetch(`${URL_}?${params}`, { headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'opening-trees-check' },
        signal: AbortSignal.timeout(30_000) });
    } catch (e) {
      if (attempt >= 4) throw e;
      await sleep(5000 * (attempt + 1));
      continue;
    }
    if (r.status === 429) { console.error('429: waiting a minute'); await sleep(BLOCK_MS); continue; }
    if (r.status === 401 || r.status === 403) throw new Refused(`Lichess answered ${r.status}`);
    if (!r.ok) {
      if (attempt >= 4) throw new Error(`the explorer answered ${r.status}`);
      await sleep(5000 * (attempt + 1));
      continue;
    }
    const raw = await r.json(), n = m => (m.white ?? 0) + (m.draws ?? 0) + (m.black ?? 0);
    return { total: n(raw), moves: (raw.moves ?? []).map(m => ({ san: m.san, games: n(m) })).sort((a, b) => b.games - a.games) };
  }
}

const close = (a, b) => Math.abs(a - b) <= Math.max(ABS, REL * Math.max(a, b));

/** The comparison of one position: {ok, total: [tree, live], bad: [text]}. */
function compare(t, l) {
  const bad = [];
  if (!close(t.total, l.total)) bad.push(`total ${t.total} vs ${l.total}`);
  const tm = new Map(t.moves.map(m => [m.san, m.games]));
  for (const m of l.moves.slice(0, TOP)) {
    const g = tm.get(m.san);
    if (g === undefined) {
      // the file keeps at most 8 moves with 1% each (and the line's move)
      if (l.total && m.games >= 0.01 * l.total * 1.05 && t.moves.length < 8) bad.push(`${m.san} missing (${m.games})`);
    } else if (!close(g, m.games)) bad.push(`${m.san} ${g} vs ${m.games}`);
  }
  return { ok: !bad.length, bad };
}

const boardAt = ucis => {
  const b = boardFromFen(START_KEY + ' 0 1');
  for (const u of ucis) push(b, parseUci(b, u));
  return b;
};
const sanLine = ucis => {
  const b = boardFromFen(START_KEY + ' 0 1'), out = [];
  for (const u of ucis) { const m = parseUci(b, u); out.push(san(b, m)); push(b, m); }
  return out.join(' ');
};

/** The positions to check for one opening and file: the line's positions with `stm` to move, then the two off-line
 * positions with `stm` to move that the most games reach in one or two steps off the line (the file's moves). */
async function positionsFor(o, file, stm, ratings) {
  const oppRatings = file === 'strong' ? [bands[0]] : ratings;     // the opponent's moves off the line: a band's
  const t = await trees.for(o.uci, o.side), out = [];
  const onLine = [];
  for (let p = 0; p <= o.uci.length; p++) {
    const b = boardAt(o.uci.slice(0, p));
    if (b.turn === stm) onLine.push(o.uci.slice(0, p));
  }
  for (const h of onLine) out.push({ hist: h, line: true });
  // off the line: from each line position, a move that leaves the line (at stm's turn) or, at the other side's turn,
  // its move off the line and stm's position after it
  const cand = new Map();
  for (let p = 0; p < o.uci.length; p++) {
    const h = o.uci.slice(0, p), b = boardAt(h);
    const r = b.turn === o.side ? STRONG : oppRatings;
    const s = await t.moves(fen(b), r);
    if (!s) continue;
    for (const m of s.moves) {
      if (m.uci === o.uci[p]) continue;
      const h2 = [...h, m.uci], b2 = boardAt(h2);
      if (b2.turn === stm) { cand.set(h2.join(' '), { hist: h2, games: m.games }); continue; }
      const s2 = await t.moves(fen(b2), b2.turn === o.side ? STRONG : oppRatings);
      for (const m2 of s2?.moves ?? []) {
        const h3 = [...h2, m2.uci];
        if (!cand.has(h3.join(' '))) cand.set(h3.join(' '), { hist: h3, games: Math.min(m.games, m2.games) });
      }
    }
  }
  const off = [...cand.values()].sort((a, b) => b.games - a.games);
  let n = 0;
  for (const c of off) {
    if (n >= OFF) break;
    const s = await t.moves(fen(boardAt(c.hist)), file === 'strong' ? STRONG : ratings);
    if (!s || !s.moves.length) continue;          // not in the file, or a stub: nothing to compare
    out.push({ hist: c.hist, line: false });
    n++;
  }
  return out;
}

const rows = [];
let fails = 0, pending = null;
try {
  for (const o of index.openings) {
    if (only && !only.has(o.id)) continue;
    const t = await trees.for(o.uci, o.side), opp = o.side === 'white' ? 'black' : 'white';
    const files = [...bands.filter(b => o.files[String(b)]).map(b => ({ file: String(b), ratings: [b], stm: opp })),
      { file: 'strong', ratings: STRONG, stm: o.side }];
    for (const f of files) {
      for (const p of await positionsFor(o, f.file, f.stm, f.ratings)) {
        const fenStr = fen(boardAt(p.hist));
        const tv = await t.moves(fenStr, f.ratings);
        if (!tv) { rows.push({ o, f, p, tree: null }); continue; }
        const lv = await live(fenStr, f.ratings);
        const c = compare(tv, lv);
        if (!c.ok) fails++;
        rows.push({ o, f, p, tree: tv, live: lv, ...c });
        console.error(`${o.id} ${f.file} ${sanLine(p.hist) || '(start)'}: ${tv.total} vs ${lv.total} ${c.ok ? 'ok' : 'FAIL ' + c.bad.join('; ')}`);
      }
    }
  }
} catch (e) {
  if (!(e instanceof Refused)) throw e;
  pending = e.message;
}

const lines = ['## Live comparison', '',
  `Explorer: since=until=${index.month}, speeds=${index.speeds.join(',')}, the band's ratings (strong: ${STRONG.join(',')}), ` +
  `moves=12. Pass: total and each of the top ${TOP} moves within ${REL * 100}% or ${ABS} games. ${asked} requests.`, ''];
if (pending) lines.push(`Pending: ${pending} (the token was refused), after ${rows.length} positions.`, '');
lines.push('| opening | file | position | tree | live | result |', '|---|---|---|---:|---:|---|');
for (const r of rows) {
  const pos = (sanLine(r.p.hist) || '(start)') + (r.p.line ? '' : ' (off the line)');
  if (!r.tree) { lines.push(`| ${r.o.id} | ${r.f.file} | ${pos} | not in file | | skipped |`); continue; }
  lines.push(`| ${r.o.id} | ${r.f.file} | ${pos} | ${r.tree.total} | ${r.live.total} | ${r.ok ? 'ok' : 'FAIL: ' + r.bad.join('; ')} |`);
}
const checked = rows.filter(r => r.tree).length;
lines.push('', `${checked} positions compared, ${checked - fails} pass, ${fails} fail.`);
const text = lines.join('\n') + '\n';
if (args.out) writeFileSync(args.out, text); else process.stdout.write(text);
process.exitCode = pending ? 2 : fails ? 1 : 0;
