// The opening trainer's work ahead (trainer-ahead.js): what it works out while you think, in what order and how much,
// that it waits for the drill's own requests on one engine, and stops when you play elsewhere.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { boardFromFen, fen, legalMoves, parseUci, push, uci as uciOf } from '../core/chess.js';
import { fenKey } from '../core/fen.js';
import { START_KEY } from '../core/opening-tree.js';
import { NoToken } from './lichess-explorer.js';
import { Trainer } from './opening-trainer.js';
import { AHEAD_MAX, AHEAD_REPLIES, Ahead, NoLookahead, Stale, noLichess } from './trainer-ahead.js';

const ITALIAN = 'e2e4 e7e5 g1f3 b8c6 f1c4'.split(' ');
const keyAfter = ucis => {
  const b = boardFromFen(START_KEY + ' 0 1');
  for (const u of ucis) push(b, parseUci(b, u));
  return fenKey(fen(b));
};

/** Every position level, first legal move best; `slow`: each search waits until released. Records the searches. */
function engine({ slow = false } = {}) {
  const searched = [], gates = [];
  return {
    searched, gates,
    async evaluate(board) {
      searched.push(fenKey(fen(board)));
      if (slow) await new Promise(r => gates.push(r));
      const best = uciOf(legalMoves(board)[0]);
      return [{ nodes: 1, eval_cp: 0, mate_in: null, best_move: best, pv: [best] }, []];
    },
  };
}

/** Black's replies after 1.e4: four of them, so AHEAD_REPLIES matters. */
const lichess = {
  async moves(f) {
    if (fenKey(f) !== keyAfter(['e2e4'])) return { total: 0, moves: [] };
    const rows = [['e5', 'e7e5', 40], ['c5', 'c7c5', 30], ['e6', 'e7e6', 20], ['c6', 'c7c6', 10]];
    return { total: 100, opening: null, moves: rows.map(([san, uci, games]) => ({ san, uci, games, share: games / 100 })) };
  },
};
const req = { line: ITALIAN, side: 'white', band: 1000, history: [], stayInBook: false, extra: 10 };
const over = lich => gated => new Trainer(lich, gated, null, { parallel: false });
const tf = over(lichess);

test('works out their turn after the move to play, then your turn after their likeliest replies', async () => {
  const ahead = new Ahead(), eng = engine();
  await ahead.run(eng, tf, req);
  assert.deepEqual(ahead.done, [['e2e4'], ['e2e4', 'e7e5'], ['e2e4', 'c7c5'], ['e2e4', 'e7e6']]);
  assert.equal(AHEAD_REPLIES, 3);
  assert.ok(ahead.done.length <= AHEAD_MAX);
  // Learn mode keeps them on the line: only the line's reply
  const learn = new Ahead();
  await learn.run(engine(), tf, { ...req, stayInBook: true });
  assert.deepEqual(learn.done, [['e2e4'], ['e2e4', 'e7e5']]);
});

test("on one engine it waits for the drill's own request; a request elsewhere stops it", async () => {
  const ahead = new Ahead(), eng = engine({ slow: true });
  let release;
  const own = ahead.fore(['e2e4'], () => new Promise(r => { release = r; }));
  const run = ahead.run(eng, tf, req);
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(eng.searched, [], 'nothing searched while the drill\'s own request runs');
  release();
  await own;
  // now it searches: the start position, then 1.e4's
  for (let i = 0; i < 50 && !eng.gates.length; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(eng.searched.length, 1);
  // you played 1.d4 instead: the work ahead stops before its next position
  await ahead.fore(['d2d4'], async () => null);
  while (eng.gates.length) { eng.gates.shift()(); await new Promise(r => setTimeout(r, 5)); }
  await run;
  assert.deepEqual(ahead.done, []);
});

test('several engines: it runs beside the drill\'s own requests; a newer prefetch replaces it', async () => {
  const ahead = new Ahead({ concurrent: true }), eng = engine();
  let release;
  const own = ahead.fore([], () => new Promise(r => { release = r; }));
  await ahead.run(eng, tf, req);
  assert.equal(ahead.done.length, 4, 'done without waiting');
  release();
  await own;
  // a second run replaces the first (the first's gen is old)
  const slow = engine({ slow: true });
  const first = ahead.run(slow, tf, req);
  const second = ahead.run(engine(), tf, req);
  await second;
  while (slow.gates.length) { slow.gates.shift()(); await new Promise(r => setTimeout(r, 5)); }
  await first;
  assert.equal(ahead.done.length, 4);
});

test('a stopped run makes no more searches: the next one throws Stale', async () => {
  const ahead = new Ahead({ concurrent: true }), eng = engine({ slow: true });
  const run = ahead.run(eng, tf, req);
  // its searches: the start position (your turn), then 1.e4's; stop while the second is under way
  for (let i = 0; i < 100 && eng.searched.length < 2; i++) { while (eng.gates.length) eng.gates.shift()(); await new Promise(r => setTimeout(r, 5)); }
  assert.equal(eng.searched.length, 2);
  ahead.stop();
  for (let i = 0; i < 20; i++) { while (eng.gates.length) eng.gates.shift()(); await new Promise(r => setTimeout(r, 5)); }
  await run;
  assert.equal(eng.searched.length, 2, 'nothing searched after the stop');
  await assert.rejects(ahead.gate(engine(), () => false).evaluate(boardFromFen(START_KEY + ' 0 1')), Stale);
});

test('the work ahead never asks Lichess', async () => {
  const asked = [];
  const live = { async moves(f) { asked.push(f); return lichess.moves(f); }, hasToken: async () => true };
  const ahead = new Ahead();
  await ahead.run(engine(), over(noLichess(live)), req);
  assert.deepEqual(asked, []);
  assert.deepEqual(ahead.done, [], 'no built-in data: nothing worked out');
  await assert.rejects(noLichess(live).moves('x'), NoLookahead);
  assert.equal(await noLichess(live).hasToken(), true);
});

test('with no token the work ahead says NoToken, as the explorer does, so past the data the engine replies', async () => {
  const asked = [];
  const none = { async moves(f) { asked.push(f); throw new Error('asked'); }, hasToken: () => false };
  await assert.rejects(noLichess(none).moves('x'), NoToken);
  await assert.rejects(noLichess({}).moves('x'), NoToken);
  assert.deepEqual(asked, []);
});
