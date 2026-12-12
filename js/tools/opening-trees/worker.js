// Worker thread of run.js: one range (its HTTP stream, parse and count) or one reduce partition.

import { parentPort, workerData } from 'node:worker_threads';
import { openingList } from './count.js';
import { runRange } from './range.js';
import { reducePartition } from './reduce.js';
import { SourceChanged, httpSource } from './source.js';

const d = workerData;
try {
  if (d.kind === 'range') {
    const source = httpSource({ url: d.url, length: d.length, etag: d.etag });
    const stats = await runRange({ source, index: d.index, start: d.start, end: d.end, dir: d.dir, openings: openingList(),
      onProgress: b => parentPort.postMessage({ progress: b }), log: s => parentPort.postMessage({ log: s }), ...d.options });
    parentPort.postMessage({ done: stats });
  } else if (d.kind === 'reduce') {
    parentPort.postMessage({ done: reducePartition({ work: d.work, p: d.p, ranges: d.ranges, openings: openingList(), minGames: d.minGames }) });
  } else {
    throw new Error(`unknown job ${d.kind}`);
  }
} catch (e) {
  parentPort.postMessage({ error: e.stack || e.message, fatal: e instanceof SourceChanged });
}
