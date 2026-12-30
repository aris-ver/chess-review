// The engine as the lesson scripts ask it (scripts/check_guided_lines.js, plan_lessons.js): pawns for the side to move and
// the best move, at NODES per position (default 500,000), JOBS engines at once. Answers are kept in
// data/lesson-evals.jsonl, so a second run asks only about what changed.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';

import { ROOT, stockfishPath } from '../desktop/paths.js';

const NODES = Number(process.env.NODES || 500_000);
export const MATE = 100;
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
export async function scorer() {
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
