// The line finder's engine: a few one-thread Stockfish processes behind one queue, every search's answer kept on disk
// by position and settings, so a rerun asks the engine nothing and gives the same lines. Fixed nodes, one thread and
// a new game before each search: the same position always gets the same answer, whatever was searched before it.

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

import { boardFromFen } from '../../core/chess.js';
import { evaluateMultipv } from '../../core/evals.js';

class Process {
  constructor(path) {
    this.p = spawn(path);
    this.dead = false;
    this.buf = '';
    this.p.stdin.on('error', () => {});
    this.p.on('error', () => this.end());
    this.p.on('exit', () => this.end());
    this.p.stdout.on('data', d => {
      this.buf += d;
      for (let i; (i = this.buf.indexOf('\n')) >= 0; this.buf = this.buf.slice(i + 1)) this.on?.(this.buf.slice(0, i).trim());
    });
  }
  end() {
    this.dead = true;
    this.fail?.(new Error('the engine died'));
  }
  ask(cmds, end) {
    return new Promise((resolve, reject) => {
      const out = [];
      this.fail = reject;
      if (this.dead) return reject(new Error('the engine died'));
      this.on = l => { out.push(l); if (l.startsWith(end)) resolve(out); };
      for (const c of cmds) this.p.stdin.write(c + '\n');
    });
  }
}

/** search(fen, nodes, multipv) → [{move, eval_cp, mate_in, pv}], best first, from the side to move's point of view;
 * [] for a position the engine can't search. path: Stockfish; cache: the file the answers are kept in (one JSON line
 * each), or null. */
export class Engines {
  constructor({ path, jobs = 6, hash = 128, cache = null }) {
    Object.assign(this, { path, jobs, hash, cache });
    this.known = new Map();
    this.asked = 0;                    // searches the engine ran, not counting the ones from the cache
    this.queue = [];
    this.running = 0;
    this.idle = [];
    if (cache && existsSync(cache)) {
      for (const l of readFileSync(cache, 'utf8').split('\n')) {
        if (!l) continue;
        try {
          const [k, v] = JSON.parse(l);
          this.known.set(k, v);
        } catch { /* a line cut short when a run was stopped: searched again */ }
      }
      // a cut line has no line break: the next answer starts on its own line
      appendFileSync(cache, '\n');
    }
  }

  search(fen, nodes, multipv = 1) {
    // the move counters don't matter to a search this short: positions reached by other move orders share the answer
    const f = fen.split(' ').slice(0, 4).join(' ') + ' 0 1', k = `${nodes}/${multipv}/${f}`;
    let v = this.known.get(k);
    if (v === undefined) {
      v = new Promise((resolve, reject) => this.queue.push({ f, nodes, multipv, k, resolve, reject }));
      this.known.set(k, v);
      this.pump();
    }
    return v;
  }

  pump() {
    while (this.queue.length && this.running < this.jobs) {
      this.running++;
      const t = this.queue.shift();
      this.run(t).then(t.resolve, t.reject).finally(() => { this.running--; this.pump(); });
    }
  }

  async start() {
    const e = new Process(this.path);
    await e.ask(['uci'], 'uciok');
    await e.ask([`setoption name Hash value ${this.hash}`, 'setoption name Threads value 1', 'isready'], 'readyok');
    return e;
  }

  async run({ f, nodes, multipv, k }) {
    let ranks = [];
    // the engine crashes on a few positions: tried again with fewer nodes, then left without an answer
    for (const n of [nodes, nodes / 2, nodes / 4]) {
      const e = this.idle.pop() ?? await this.start();
      try {
        const lines = await e.ask([`setoption name MultiPV value ${multipv}`, 'ucinewgame', `position fen ${f}`, `go nodes ${Math.round(n)}`], 'bestmove');
        this.idle.push(e);
        ranks = evaluateMultipv(boardFromFen(f), lines)[1].map(({ move, eval_cp, mate_in, pv }) => ({ move, eval_cp, mate_in, pv: pv.slice(0, 12) }));
        break;
      } catch (err) {
        if (!e.dead) throw err;
      }
    }
    this.asked++;
    this.known.set(k, ranks);
    if (this.cache) appendFileSync(this.cache, JSON.stringify([k, ranks]) + '\n');
    return ranks;
  }

  quit() {
    for (const e of this.idle) e.p.stdin.write('quit\n');
  }
}
