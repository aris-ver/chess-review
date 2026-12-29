// Checks the opening trainer's guided lines (js/server/guided-lines.js) with the engine: every move of yours against the
// engine's best there, in pawns. A move to find that isn't the best is listed with what is, so a line never teaches a
// mistake and never asks for a move with an equally good rival unnoticed. Their moves are listed too: a mistake of
// theirs should be one the line says something about.
//
//   node scripts/check_guided_lines.js [line id ...]      (NODES per position, default 500,000; JOBS engines at once)
//
// Exits 1 when a move to find gives away more than LIMIT pawns and leaves you less than GOOD pawns up.

import { spawn } from 'node:child_process';
import { cpus } from 'node:os';

import { boardFromFen, copy, fen, parseUci, push, san } from '../js/core/chess.js';
import { START_KEY } from '../js/core/opening-tree.js';
import { stockfishPath } from '../js/desktop/paths.js';
import { GUIDED } from '../js/server/guided-lines.js';

const NODES = Number(process.env.NODES || 500_000), LIMIT = 0.6, GOOD = 1, MATE = 100;
const JOBS = Number(process.env.JOBS || Math.max(1, Math.min(8, Math.floor(cpus().length * 2 / 3))));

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
  /** Pawns for the side to move, and the engine's move; `only`: that move alone searched. */
  async score(f, only = null) {
    const out = await this.ask(['ucinewgame', `position fen ${f}`, `go nodes ${NODES}${only ? ` searchmoves ${only}` : ''}`], 'bestmove');
    const m = out.map(l => l.match(/ score (cp|mate) (-?\d+) (?!lowerbound|upperbound)/)).filter(Boolean).at(-1);
    const v = m[1] === 'cp' ? m[2] / 100 : Math.sign(m[2]) * MATE;
    return { v, best: out.at(-1).split(' ')[1] };
  }
}

const asked = process.argv.slice(2), tasks = new Map();
const lines = GUIDED.flatMap(g => g.lines.map(l => ({ ...l, side: g.side }))).filter(l => !asked.length || asked.includes(l.id));
for (const l of lines) {
  const b = boardFromFen(START_KEY + ' 0 1');
  l.at = l.moves.map(m => {
    const f = fen(b), k = `${f}|${m.uci}`;
    if (!tasks.has(k)) tasks.set(k, { f, uci: m.uci, board: copy(b) });
    push(b, parseUci(b, m.uci));
    return tasks.get(k);
  });
}
const queue = [...tasks.values()];
await Promise.all(Array.from({ length: JOBS }, async () => {
  const e = new Engine();
  await e.ask(['uci'], 'uciok');
  await e.ask(['setoption name Hash value 128', 'isready'], 'readyok');
  for (let t; (t = queue.shift());) {
    const best = await e.score(t.f), own = best.best === t.uci ? best : await e.score(t.f, t.uci);
    Object.assign(t, { v: own.v, loss: Math.max(0, best.v - own.v), best: san(t.board, parseUci(t.board, best.best)) });
  }
  e.p.stdin.write('quit\n');
}));

let bad = 0;
for (const l of lines) {
  console.log(`\n${l.id}: ${l.name}`);
  l.moves.forEach((m, i) => {
    const t = l.at[i], mine = (i % 2 === 0) === (l.side === 'white'), find = mine && i >= l.show;
    const wrong = find && t.loss > LIMIT && t.v < GOOD;
    if (wrong) bad++;
    const score = Math.abs(t.v) >= MATE ? 'mate' : (t.v > 0 ? '+' : '') + t.v.toFixed(2);
    console.log(`  ${`${Math.floor(i / 2) + 1}${i % 2 ? '...' : '.'}${m.san}`.padEnd(13)}${(mine ? find ? 'find' : 'shown' : 'theirs').padEnd(8)}${score.padStart(6)}`
      + `${t.best === m.san ? '  best' : `  -${t.loss.toFixed(2)} (best ${t.best})`}${wrong ? '  <-- too much' : ''}`);
  });
}
console.log(`\n${lines.length} lines, ${tasks.size} positions, ${bad} moves to find that give too much away`);
process.exit(bad ? 1 : 0);
