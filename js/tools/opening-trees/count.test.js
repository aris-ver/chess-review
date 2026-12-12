import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeMove, hash64 } from '../../core/tree-file.js';
import { START_KEY } from '../../core/opening-tree.js';
import { Counter, MAX_PLY, REACH_EXTRA, gameMask, openingList, walk, walkLimit } from './count.js';
import { pgnGame } from './fixture.js';
import { parseGame } from './pgn.js';
import { AggTable } from './table.js';
import { Chess, san as sanIO } from '../../vendor/chessops.js';
import { parseUci } from '../../core/chess.js';

/** The SAN of UCI move `u` after the UCI moves `before`. */
function sanOf(before, u) {
  const pos = Chess.default();
  for (const x of before) pos.play(parseUci(pos, x));
  const m = parseUci(pos, u);
  return sanIO.makeSan(pos, m.from === 4 && m.to === 6 ? { from: 4, to: 7 } : m);
}

const OPENINGS = openingList();
const bit = id => { const o = OPENINGS.find(x => x.id === id); assert.ok(o, id); return 1 << o.bit; };
const ids = mask => OPENINGS.filter(o => !o.gambit && mask & 1 << o.bit).map(o => o.id);
const maskOf = sans => gameMask(OPENINGS, walk(sans).moves);

test('openings: ids, reach, walk limit', () => {
  assert.equal(OPENINGS.length, 27);
  assert.equal(OPENINGS.filter(o => o.gambit).length, 12);
  assert.equal(OPENINGS[0].id, 'w-italian-game');
  assert.ok(OPENINGS.some(o => o.id === 'b-queens-pawn-game-1-d5'));
  assert.ok(OPENINGS.some(o => o.id === 'w-scandinavian-defense-3-nc3'));
  for (const o of OPENINGS) assert.equal(o.reach, Math.min(MAX_PLY, o.uci.length + REACH_EXTRA));
  assert.equal(walkLimit(OPENINGS), 18);                           // the Traxler: 8 plies + 10
});

test('D2: Black leaves the Italian at ply 1: in the Italian set', () => {
  const m = maskOf(['e4', 'c5', 'Nf3', 'd6']);
  assert.ok(m & bit('w-italian-game'));
  assert.ok(m & bit('w-sicilian-defense-2-nf3'));
  assert.ok(m & bit('b-sicilian-defense'));
  assert.ok(m & bit('b-queens-pawn-game-1-d5'));           // White left that line at ply 0
  assert.equal(m & bit('b-scandinavian-defense'), 0);       // Black played c5, not d5
  assert.equal(m & bit('b-italian-game-two-knights-defense'), 0);
  assert.equal(m & bit('w-london-system'), 0);
});

test('D2: White leaves the Italian at ply 2: out, still in the Black openings\' sets', () => {
  const m = maskOf(['e4', 'e5', 'Bc4', 'Nf6']);
  for (const id of ['w-italian-game', 'w-scotch-game', 'w-ruy-lopez']) assert.equal(m & bit(id), 0, id);
  assert.ok(m & bit('b-italian-game-two-knights-defense'));
  assert.ok(m & bit('b-queens-pawn-game-1-d5'));
  assert.equal(m & bit('b-french-defense'), 0);
  // the White lines Black left at ply 1 keep the game; 1.d4 lines White left at ply 0 don't
  assert.deepEqual(ids(m).sort(), ['b-italian-game-two-knights-defense', 'b-queens-pawn-game-1-d5',
    'w-caro-kann-defense-advance-variation', 'w-french-defense-advance-variation', 'w-scandinavian-defense-3-nc3',
    'w-sicilian-defense-2-nf3']);
});

test('D2: a trained-side move after the opponent left the line changes nothing', () => {
  // 1.e4 e5 (Black left the Scandinavian 3.Nc3 line at ply 1) 2.d4: White's own later move is off the line too
  assert.ok(maskOf(['e4', 'e5', 'd4', 'exd4']) & bit('w-scandinavian-defense-3-nc3'));
  assert.equal(maskOf(['d4', 'Nf6', 'c4']) & bit('w-queens-gambit'), bit('w-queens-gambit'));
});

/** Count games into a table; its entries as objects. */
function counted(...games) {
  const table = new AggTable(12), c = new Counter({ openings: OPENINGS, table });
  for (const [sans, opts] of games) c.add(parseGame(pgnGame(sans, opts), walkLimit(OPENINGS)));
  return Array.from(table.used(), i => ({ hi: table.hi[i], lo: table.lo[i], move: table.mg[i] & 0xffff, group: table.mg[i] >>> 16,
    white: table.w[i], draws: table.d[i], black: table.b[i], rsum: table.r[i], mask: table.m[i], ply: table.p[i] }));
}

test('reach by ply: a bit only while the ply is under the opening\'s reach', () => {
  const line = 'e4 d5 exd5 Qxd5 Nc3 Qa5 d4 Nf6 Nf3 c6 Bc4 Bf5 Bd2 e6 Qe2 Bb4 O-O-O Nbd7'.split(' ');
  const recs = counted([line, {}]);
  assert.equal(recs.length, 18);                                   // plies 0..17 only
  const at = p => recs.find(r => r.ply === p).mask;
  const scandi = bit('b-scandinavian-defense'), nc3 = bit('w-scandinavian-defense-3-nc3');
  assert.ok(at(11) & scandi);
  assert.equal(at(12) & scandi, 0);                                // reach 2 + 10
  assert.ok(at(14) & nc3);
  assert.equal(at(15) & nc3, 0);                                   // reach 5 + 10
  assert.ok(at(16) & bit('w-evans'));                       // Black left the Evans at ply 1; reach 7 + 10
  assert.equal(at(17), 0);                                         // no opening in its sets reaches ply 17: still counted
});

test('gambits: lines legal, masks past bit 15 kept in the table', () => {
  for (const o of OPENINGS) assert.equal(walk(o.uci.map((u, i) => sanOf(o.uci.slice(0, i), u))).error, null, o.name);
  const trax = 'e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 Bc5 Nxf7'.split(' '), m = maskOf(trax);
  const t = bit('b-traxler');
  assert.ok(OPENINGS.find(o => o.id === 'b-traxler').bit > 15);
  assert.ok(m & t);
  assert.ok(m & bit('w-fried-liver'));
  const recs = counted([trax, {}]);
  assert.ok((recs.find(r => r.ply === 8).mask & t) >>> 0, 'the Traxler bit survives the table');
});

test('a repeated position is counted once, with its first ply and its last move', () => {
  const recs = counted([['Nf3', 'Nf6', 'Ng1', 'Ng8', 'e4', 'e5'], { result: '0-1', white: 1400, black: 1500 }]);
  const [hi, lo] = hash64(START_KEY);
  const start = recs.filter(r => r.hi === hi && r.lo === lo);
  assert.equal(start.length, 1);
  assert.equal(start[0].move, encodeMove('e2e4'));
  assert.equal(start[0].ply, 0);
  assert.deepEqual([start[0].white, start[0].draws, start[0].black, start[0].rsum], [0, 0, 1, 1400]);
  assert.equal(recs.length, 5);                                    // 6 plies, one repeat
});

test('a transposition is counted at the shared position', () => {
  const recs = counted([['Nf3', 'd5', 'd4', 'Nf6'], { white: 1500, black: 1600 }], [['d4', 'd5', 'Nf3', 'Nf6'], { white: 1500, black: 1650 }]);
  const shared = recs.filter(r => r.ply === 3);
  assert.equal(shared.length, 1);
  assert.equal(shared[0].move, encodeMove('g8f6'));
  assert.equal(shared[0].white, 2);
  assert.equal(shared[0].rsum, 1600 + 1650);                       // the mover's rating: Black's
  assert.ok(shared[0].mask & bit('b-queens-pawn-game-1-d5'));      // both games are in its set
  assert.equal(shared[0].mask & bit('w-london-system'), 0);        // White left it in both (Nf3 at ply 0 and ply 2)
});
