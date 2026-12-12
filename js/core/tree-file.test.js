import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeMove, decodeTree, encodeMove, encodeTree, hash64, TreeWriter } from './tree-file.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -';

test('hash64: fixed vectors (cyrb53 lanes h2, h1)', () => {
  assert.deepEqual(hash64(''), [1217125560, 451841411]);
  assert.deepEqual(hash64('a'), [1344023463, 2194241793]);
  assert.deepEqual(hash64(START), [2159666583, 706075908]);
});

test('moves: u16 round trip, castling as the king step, promotions', () => {
  for (const u of ['e2e4', 'e1g1', 'e8c8', 'a7a8q', 'h2h1n', 'b7c8r', 'g2g1b', 'a1h8']) assert.equal(decodeMove(encodeMove(u)), u);
  assert.equal(encodeMove('e2e4'), 12 | 28 << 6);
  assert.equal(encodeMove('a7a8q'), 48 | 56 << 6 | 4 << 12);
});

function sample() {
  const keys = [START, 'k7/8/8/8/8/8/8/K7 w - -', 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -'];
  const positions = keys.map((k, i) => {
    const [hi, lo] = hash64(k);
    return { key: k, hi, lo, white: 100 + i, draws: 20, black: 300000 + i,
      moves: [{ move: encodeMove('e2e4'), white: 50, draws: 10, black: 200, avg: 1534 },
        { move: encodeMove('e1g1'), white: 3, draws: 0, black: 1, avg: 2950 }].slice(0, i + 1) };
  });
  positions.sort((a, b) => a.hi - b.hi || a.lo - b.lo);
  return positions;
}

test('round trip: header, totals, moves; lookup hit and miss', () => {
  const positions = sample();
  const meta = { id: 'w-italian-game', file: '1200', side_to_move: 'black', max_ply: 15, month: '2026-11', min_games: 20, groups: [1200] };
  const t = decodeTree(encodeTree(meta, positions));
  assert.deepEqual(t.meta, { ...meta, positions: 3 });
  assert.equal(t.size, 3);
  for (const p of positions) {
    const e = t.lookup(p.key);
    assert.deepEqual([e.white, e.draws, e.black], [p.white, p.draws, p.black]);
    assert.deepEqual(e.moves.map(m => [m.move, m.white, m.draws, m.black, m.avg]), p.moves.map(m => [m.move, m.white, m.draws, m.black, m.avg]));
    assert.equal(e.moves[0].uci, 'e2e4');
  }
  assert.equal(t.lookup('8/8/8/8/8/8/8/8 w - -'), null);
  assert.equal(t.find(0, 0), -1);
});

test('an empty file, a byte-shifted copy, a bad one', () => {
  const t = decodeTree(encodeTree({ id: 'x' }, []));
  assert.equal(t.size, 0);
  assert.equal(t.lookup(START), null);
  const raw = encodeTree({ id: 'y' }, sample()), shifted = new Uint8Array(raw.length + 1);
  shifted.set(raw, 1);
  assert.equal(decodeTree(shifted.subarray(1)).lookup(START).white, sample().find(p => p.key === START).white);
  assert.throws(() => decodeTree(new Uint8Array(20)), /not an opening tree/);
});

test('TreeWriter: positions must come in order', () => {
  const w = new TreeWriter();
  w.add(5, 5, 1, 0, 0, []);
  assert.throws(() => w.add(5, 5, 1, 0, 0, []), /out of order/);
  assert.throws(() => w.add(4, 9, 1, 0, 0, []), /out of order/);
});
