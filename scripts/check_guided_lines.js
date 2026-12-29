// Checks the opening trainer's guided lines (js/server/lessons/, README.md there), three ways:
//   texts    every text's claims against the board, and its words against its claims (js/tools/lesson-claims/)
//   claims   the ones only the engine can settle: best, threat, equal... (engine.js there has the thresholds)
//   moves    every move of yours against the engine's best there, in pawns. A move to find that isn't the best is listed
//            with what is, so a line never teaches a mistake and never asks for a move with an equally good rival
//            unnoticed. Their moves are listed too: a mistake of theirs should be one the line says something about.
// It also lists the waivers, and the texts with a word only a reader can judge.
//
//   node scripts/check_guided_lines.js [--no-engine] [--brief] [opening or line id ...]
//
// An opening's id finds its file whether lessons/index.js lists it yet or not. --brief: no table of the moves, only those
// that fail. NODES per position (default 500,000), JOBS engines at once; answers are kept in data/lesson-evals.jsonl, so
// a second run asks only about what changed.
//
// Exits 1 on a problem with a text or a claim, or a move to find that gives away more than LIMIT pawns and leaves you
// less than GOOD pawns up.

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';

import { boardFromFen, fen, parseUci, san } from '../js/core/chess.js';
import { ROOT, stockfishPath } from '../js/desktop/paths.js';
import { LESSONS, loadLessons } from '../js/server/lessons/index.js';
import { settle } from '../js/tools/lesson-claims/engine.js';
import { boardsOf, checkSet } from '../js/tools/lesson-claims/texts.js';

const NODES = Number(process.env.NODES || 500_000), LIMIT = 0.6, GOOD = 1, MATE = 100;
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
  const asked = new Map(), engineName = engines[0].name;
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
for (const { s, problems, waivers, judged } of checks) {
  console.log(`\n${s.id}: ${s.lines.length} lines, ${problems.length} problems with the texts, ${waivers.length} waivers`);
  for (const p of problems) console.log(`  ${p.where}: ${p.problem}${p.text ? `\n      "${p.text}"` : ''}`);
  for (const w of waivers) console.log(`  waived  ${w.where}: "${w.word}", ${w.reason}`);
  for (const j of judged) console.log(`  read    ${j.where}: "${j.word}" in "${j.text}"`);
  bad += problems.length;
}
if (flags.includes('--no-engine')) process.exit(bad ? 1 : 0);

const { score, asked, quit } = await scorer();
console.log('\nClaims the engine settles');
for (const [where, claim, r] of await Promise.all(checks.flatMap(c => c.tasks).map(async t => [t.where, t.claim, await settle(t.task, score)]))) {
  if (!r.ok) bad++;
  console.log(`  ${r.ok ? 'ok   ' : 'FALSE'} ${where}: ${claim}  (${r.why})`);
}

let wrongs = 0, count = 0;
for (const s of sets) for (const l of s.lines) {
  count++;
  if (!brief) console.log(`\n${l.id}: ${l.name}`);
  const { boards } = boardsOf(l), at = await Promise.all(l.moves.map(async (m, i) => {
    const f = fen(boards[i]), best = await score(f), own = best.best === m.uci ? best : await score(f, [m.uci]);
    return { v: own.v, loss: Math.max(0, best.v - own.v), best: san(boards[i], parseUci(boardFromFen(f), best.best)) };
  }));
  l.moves.forEach((m, i) => {
    const t = at[i], mine = (i % 2 === 0) === (s.side === 'white'), find = mine && i >= l.show;
    const wrong = find && t.loss > LIMIT && t.v < GOOD;
    if (wrong) wrongs++;
    if (brief && !wrong) return;
    const v = Math.abs(t.v) >= MATE ? 'mate' : (t.v > 0 ? '+' : '') + t.v.toFixed(2);
    console.log(`  ${brief ? `${l.id} ` : ''}${`${Math.floor(i / 2) + 1}${i % 2 ? '...' : '.'}${m.san}`.padEnd(13)}${(mine ? find ? 'find' : 'shown' : 'theirs').padEnd(8)}${v.padStart(6)}`
      + `${t.best === m.san ? '  best' : `  -${t.loss.toFixed(2)} (best ${t.best})`}${wrong ? '  <-- too much' : ''}`);
  });
}
console.log(`\n${count} lines, ${asked.size} searches, ${bad} problems with texts and claims, ${wrongs} moves to find that give too much away`);
quit();
process.exitCode = bad || wrongs ? 1 : 0;
