// Checks the opening trainer's guided lines (js/server/lessons/, README.md there), three ways:
//   texts    every text's claims against the board, and its words against its claims (js/tools/lesson-claims/)
//   claims   the ones only the engine can settle: best, threat, equal... (engine.js there has the thresholds)
//   moves    every move against the engine's best there, in pawns (moves.js there): none of yours, shown or to find, may
//            give much away unless the file says why (`gives`), and a mistake of theirs has to be one the line speaks of
// It also lists the waivers, and the texts with a word only a reader can judge.
//
//   node scripts/check_guided_lines.js [--no-engine] [--brief] [opening or line id ...]
//
// An opening's id finds its file whether lessons/index.js lists it yet or not. --brief: no table of the moves, only those
// that fail, those excused and their mistakes; and no engine claims that hold. NODES per position (default 500,000), JOBS
// engines at once; answers are kept in data/lesson-evals.jsonl, so a second run asks only about what changed.
//
// Exits 1 on a problem with a text, a claim or a move.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';

import { boardFromFen, fen, parseUci, san } from '../js/core/chess.js';
import { ROOT, stockfishPath } from '../js/desktop/paths.js';
import { LESSONS, loadLessons } from '../js/server/lessons/index.js';
import { settle } from '../js/tools/lesson-claims/engine.js';
import { checkMoves } from '../js/tools/lesson-claims/moves.js';
import { boardsOf, checkSet } from '../js/tools/lesson-claims/texts.js';

const NODES = Number(process.env.NODES || 500_000), MATE = 100;
const JOBS = Number(process.env.JOBS || Math.max(1, Math.min(8, Math.floor(cpus().length * 2 / 3))));
const CACHE = join(ROOT, 'data', 'lesson-evals.jsonl');

class Engine {
  constructor() {
    this.p = spawn(stockfishPath({ packaged: false }));
    this.buf = '';
    this.p.stdout.on('data', d => {
      this.buf += d;
      for (let i; (i = this.buf.indexOf('\n')) >= 0; this.buf = this.buf.slice(i + 1)) this.on?.(this.buf.slice(0, i).trim());
    });
  }
  ask(cmds, end) {
    return new Promise(resolve => {
      const out = [];
      this.on = l => { out.push(l); if (l.startsWith(end)) resolve(out); };
      for (const c of cmds) this.p.stdin.write(c + '\n');
    });
  }
  async start() {
    const out = await this.ask(['uci'], 'uciok');
    await this.ask(['setoption name Hash value 128', 'isready'], 'readyok');
    this.name = out.find(l => l.startsWith('id name '))?.slice(8) ?? '?';
    return this;
  }
  /** Pawns for the side to move, and the engine's move; `only`: those moves alone searched. */
  async score(f, only = null) {
    const out = await this.ask(['ucinewgame', `position fen ${f}`, `go nodes ${NODES}${only ? ` searchmoves ${only.join(' ')}` : ''}`], 'bestmove');
    const m = out.map(l => l.match(/ score (cp|mate) (-?\d+) (?!lowerbound|upperbound)/)).filter(Boolean).at(-1);
    // mate 0: the side to move is mated already
    const v = m[1] === 'cp' ? m[2] / 100 : (m[2] > 0 ? 1 : -1) * MATE;
    return { v, best: out.at(-1).split(' ')[1] };
  }
}

/** score(fen, only?), shared out over JOBS engines, each question asked once and its answer kept in CACHE. */
async function scorer() {
  const engines = await Promise.all(Array.from({ length: JOBS }, () => new Engine().start())), free = [...engines], waiting = [];
  const cache = new Map(existsSync(CACHE) ? readFileSync(CACHE, 'utf8').split('\n').filter(Boolean).map(l => { const { k, ...r } = JSON.parse(l); return [k, r]; }) : []);
  mkdirSync(join(ROOT, 'data'), { recursive: true });
  // the engine's name says no build: its file does, so answers of another one are never used
  const asked = new Map(), engineName = `${engines[0].name} ${createHash('sha256').update(readFileSync(stockfishPath({ packaged: false }))).digest('hex').slice(0, 12)}`;
  const run = async (k, f, only) => {
    const e = free.pop() ?? await new Promise(res => waiting.push(res));
    const r = await e.score(f, only);
    if (waiting.length) waiting.shift()(e); else free.push(e);
    appendFileSync(CACHE, JSON.stringify({ k, ...r }) + '\n');
    return r;
  };
  const score = (f, only = null) => {
    const k = `${engineName}|${NODES}|${f}|${only ? [...only].sort().join(' ') : ''}`;
    if (!asked.has(k)) asked.set(k, cache.has(k) ? Promise.resolve(cache.get(k)) : run(k, f, only));
    return asked.get(k);
  };
  return { score, asked, quit: () => { for (const e of engines) e.p.stdin.write('quit\n'); } };
}

const flags = process.argv.slice(2).filter(a => a.startsWith('--')), ids = process.argv.slice(2).filter(a => !a.startsWith('--'));
const opening = ids.filter(id => /^[wb]-/.test(id)), lineIds = ids.filter(id => !/^[wb]-/.test(id)), brief = flags.includes('--brief');
const sets = [];
for (const id of opening.length ? opening : LESSONS) {
  const s = await loadLessons(id);
  sets.push({ ...s, lines: s.lines.filter(l => !lineIds.length || lineIds.includes(l.id)) });
}

let bad = 0;
const checks = sets.map(s => ({ s, ...checkSet(s) }));
for (const { s, problems, waivers, judged, tasks } of checks) {
  console.log(`\n${s.id}: ${s.lines.length} lines, ${problems.length} problems with the texts, ${waivers.length} waivers`);
  for (const p of problems) console.log(`  ${p.where}: ${p.problem}${p.text ? `\n      "${p.text}"` : ''}`);
  for (const w of waivers) console.log(`  waived  ${w.where}: "${w.word}", ${w.reason}`);
  for (const j of judged) console.log(`  read    ${j.where}: "${j.word}" in "${j.text}"`);
  if (flags.includes('--no-engine') && tasks.length) console.log(`  ${tasks.filter(t => !t.again).length} claims wait for the engine: not proved yet`);
  bad += problems.length;
}
if (flags.includes('--no-engine')) process.exit(bad ? 1 : 0);

const { score, asked, quit } = await scorer();
console.log('\nClaims the engine settles');
for (const [where, claim, r] of await Promise.all(checks.flatMap(c => c.tasks).filter(t => !t.again).map(async t => [t.where, t.claim, await settle(t.task, score)]))) {
  if (!r.ok) bad++;
  if (!brief || !r.ok) console.log(`  ${r.ok ? 'ok   ' : 'FALSE'} ${where}: ${claim}  (${r.why})`);
}

let wrongs = 0, count = 0;
const pawns = v => (Math.abs(v) >= MATE ? 'mate' : (v > 0 ? '+' : '') + v.toFixed(2));
for (const { s, tasks } of checks) {
  const used = new Set();
  for (const l of s.lines) {
    count++;
    if (!brief) console.log(`\n${l.id}: ${l.name}`);
    const { boards } = boardsOf(l), evals = await Promise.all(l.moves.map(async (m, i) => {
      const f = fen(boards[i]), best = await score(f), own = best.best === m.uci ? best : await score(f, [m.uci]);
      return { fen: f, v: own.v, top: best.v, loss: Math.max(0, best.v - own.v), best: san(boards[i], parseUci(boardFromFen(f), best.best)) };
    }));
    for (const r of checkMoves(s, l, evals, tasks.filter(t => t.line === l.id), used)) {
      if (r.problem) wrongs++;
      if (brief && !r.problem && !r.mistake && !r.given) continue;
      console.log(`  ${brief ? `${l.id} ` : ''}${r.move.padEnd(13)}${r.who.padEnd(8)}${pawns(r.v).padStart(6)}${r.best ? `  -${r.loss.toFixed(2)} (best ${r.best})` : '  best'}`
        + `${r.mistake ? '  their mistake' : ''}${r.given ? `  given: ${r.given}` : ''}${r.problem ? `  <-- ${r.problem}` : ''}`);
    }
  }
  for (const k of lineIds.length ? [] : Object.keys(s.gives).filter(x => !used.has(x))) {
    wrongs++;
    console.log(`  ${s.id} gives "${k}": no shown move of yours of that name gives that much away`);
  }
}
console.log(`\n${count} lines, ${asked.size} searches, ${bad} problems with texts and claims, ${wrongs} with moves`);
quit();
process.exitCode = bad || wrongs ? 1 : 0;
