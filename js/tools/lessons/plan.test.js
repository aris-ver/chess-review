import assert from 'node:assert/strict';
import { test } from 'node:test';

import { prepare } from '../../server/guided-lines.js';
import { follow, habits, moments, taughtBy } from './plan.js';
import { Positions } from './positions.js';

const line = (id, sans, show = 3) => ({ id, branch: 'a', name: id, gain: 'g', show, end: '', moves: sans.split(' ').map(s => [s, 'x']) });
const set = prepare('w-test', { uci: 'e2e4', side: 'white', branches: [{ id: 'a', name: 'a' }],
  lines: [line('open', 'e4 e5 Nf3 Nc6 Bc4'), line('scandi', 'e4 d5 exd5 Qxd5 Nc3')] });
const games = { '': [['e7e5', 60], ['d7d5', 30], ['c7c5', 10]], 'e7e5 g1f3': [['b8c6', 50], ['d7d6', 50]], 'd7d5 e4d5': [['d8d5', 100]] };
async function positions() {
  const P = new Positions({ data: null, engine: null, side: 'white', nodes: 1 }), at = new Map(), root = P.walk(['e2e4']);
  for (const [path, moves] of Object.entries(games)) at.set(P.walk(path ? path.split(' ') : [], root).key, moves);
  P.stats = async n => { const m = at.get(n.key) ?? [], total = m.reduce((t, x) => t + x[1], 0); return { total, moves: m.map(([uci, g]) => ({ uci, games: g, share: g / total })) }; };
  return { P, root };
}

test('the games with an answer all the way, and the replies without one', async () => {
  const { P, root } = await positions(), all = taughtBy(P, set.lines, 1), r = await follow(P, root, all, 2);
  assert.equal(Math.round(100 * r.known), 60);                    // 1...e5 2.Nf3 Nc6 is 30, the Scandinavian 30
  assert.deepEqual([...r.missed.values()].map(m => [m.path.join(' '), Math.round(100 * m.share)]), [['e5 Nf3 d6', 30], ['c5', 10]]);
  const m = [...r.missed.values()][0];
  assert.deepEqual(habits(P, all, m.x, m.y, await P.stats(m.x)), ['f1c4']);
  const less = await follow(P, root, taughtBy(P, set.lines.slice(0, 1), 1), 2);
  assert.equal(Math.round(100 * less.known), 30);
});

test('a piece that looks free, and a move that gives one', () => {
  const s = prepare('w-test', { uci: 'e2e4', side: 'white', branches: [{ id: 'a', name: 'a' }],
    lines: [line('legal', 'e4 e5 Nf3 d6 Bc4 Bg4 Nc3 g6 Nxe5 h6 Bxf7+ Ke7'), line('gives', 'e4 e5 Nf3 Nc6 Bc4 Nf6 Nc3 Nxe4 Nxe4')] });
  const m = moments(s).map(x => `${x.kind} ${x.where}`);
  assert(m.includes('tip legal 5...h6'));                         // 5...Bxd1 takes the queen
  assert(m.includes('strange legal 5...h6'));
  assert(m.includes('strange gives 4...Nxe4'));
});
