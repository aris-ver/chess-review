// One range of the dump: its frames streamed, cut, decompressed, its games parsed and counted, the counts spilled to
// ranges/rNNNN.tmp/ by partition and the directory renamed to rNNNN when complete (the resume record).

import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Counter, walkLimit } from './count.js';
import { FrameCutter, GameCutter, frameText } from './frames.js';
import { parseGame } from './pgn.js';
import { Ranking } from './ranking.js';
import { RateLimited, SourceChanged } from './source.js';
import { AggTable } from './table.js';

export const rangeName = i => `r${String(i).padStart(4, '0')}`;
export const FLUSH_AT = 3_000_000;

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Count range `index` = bytes [start, end) of `source` into `dir`/rNNNN. Returns its stats. */
export async function runRange({ source, index, start, end, dir, openings, tableBits = 22, flushAt = FLUSH_AT,
  retries = 5, backoffMs = 5000, rateLimitMs = 60_000, onProgress = () => {}, log = () => {} }) {
  const name = rangeName(index), tmp = join(dir, `${name}.tmp`), final = join(dir, name);
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  const t0 = Date.now();
  const table = new AggTable(tableBits), limit = Math.min(flushAt, Math.floor(table.capacity * 0.75));
  const counter = new Counter({ openings, table }), ranking = new Ranking(), wl = walkLimit(openings);
  const stats = {
    range: index, start, end, bytes: 0, read: 0, frames: 0, games: 0, kept: 0,
    skipped: { speed: 0, result: 0, bot: 0, rating: 0, short: 0 }, san_errors: 0, san_samples: [],
    flushes: 0, records: 0, retries: 0, seconds: 0,
  };
  const games = new GameCutter(start === 0);
  let next = start, found = false, failures = 0;

  const count = text => {
    stats.games++;
    const g = parseGame(text, wl);
    if (g.skip) { stats.skipped[g.skip]++; return; }
    stats.kept++;
    const wk = counter.add(g);
    if (wk.error) {
      stats.san_errors++;
      if (stats.san_samples.length < 5) stats.san_samples.push(`${wk.error} after ${wk.moves.length} plies`);
    }
    ranking.add(g, wk.moves);
    if (table.size >= limit) { stats.records += table.flush(tmp); stats.flushes++; }
  };

  for (;;) {
    const cutter = new FrameCutter(next, { seek: !found });
    try {
      for await (const chunk of source.open(next)) {
        stats.read += chunk.length;
        for (const f of cutter.push(chunk)) {
          found = true;
          const text = frameText(f.zstd);
          if (f.offset < end) {
            for (const g of games.owned(text)) count(g);
            stats.bytes += f.size;
            stats.frames++;
            onProgress(f.size);
          } else {
            for (const g of games.after(text)) count(g);
          }
          next = f.offset + f.size;
          if (games.done) break;
        }
        if (games.done) break;
      }
      if (!games.done) {
        if (cutter.pending || next < source.size && found) throw new Error(`stream ended at ${next} of ${source.size}`);
        for (const g of games.finish()) count(g);       // the end of the file
      }
      break;
    } catch (e) {
      if (e instanceof SourceChanged) throw e;
      stats.retries++;
      if (e instanceof RateLimited) {
        log(`${name}: rate limited, waiting ${rateLimitMs / 1000} s`);
        await sleep(rateLimitMs);
        if (stats.retries > 30) throw e;
        continue;
      }
      if (++failures > retries) throw e;
      log(`${name}: ${e.message}; retry ${failures} of ${retries} from byte ${next}`);
      await sleep(backoffMs * 2 ** (failures - 1));
    }
  }
  stats.records += table.flush(tmp);
  stats.flushes++;
  stats.seconds = Math.round((Date.now() - t0) / 100) / 10;
  writeFileSync(join(tmp, 'ranking.json'), JSON.stringify(ranking));
  writeFileSync(join(tmp, 'stats.json'), JSON.stringify(stats, null, 1));
  if (existsSync(final)) rmSync(final, { recursive: true, force: true });
  renameSync(tmp, final);
  return stats;
}
