// The fact sheet's board facts on positions whose facts are plain to see.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { boardFromFen } from '../../core/chess.js';
import { board, fake, toUci } from './fakes.js';
import { moveFacts, moveSheet, pins } from './sheet.js';

const at = (list, square) => list.find(x => x.square === square);

test('a pin to the queen and a pin to the king', () => {
  const g4 = moveFacts(board('e4 e5 Nf3 d6 d4'), 'c8g4');
  assert.deepEqual(g4.pins, [{ side: 'white', piece: 'knight', square: 'f3', by: 'bishop', by_square: 'g4', to: 'queen', to_square: 'd1', absolute: false }]);
  assert.equal(g4.develops, true);
  const b4 = moveFacts(board('d4 Nf6 c4 e6 Nc3'), 'f8b4');
  assert.deepEqual([b4.pins.length, b4.pins[0].square, b4.pins[0].to, b4.pins[0].absolute], [1, 'c3', 'king', true]);
  // Be2 steps between the knight and the queen: the pin is gone
  assert.deepEqual(moveFacts(board('e4 e5 Nf3 d6 d4 Bg4'), 'f1e2').unpins.map(p => p.square), ['f3']);
  assert.deepEqual(pins(board('e4 e5 Nf3')), []);
});

test('a fork, and none by a piece that can be taken', () => {
  const f = moveFacts(boardFromFen('r3k3/8/8/3N4/8/8/8/4K3 w - - 0 1'), 'd5c7');
  assert.deepEqual(f.fork, [{ piece: 'king', square: 'e8' }, { piece: 'rook', square: 'a8' }]);
  assert.deepEqual(f.check, { double: false, by: [{ piece: 'knight', square: 'c7' }] });
  assert.equal(moveFacts(boardFromFen('r2qk3/8/8/3N4/8/8/8/4K3 w - - 0 1'), 'd5c7').fork, undefined);
});

test('a check blocked, and a line of our own shut', () => {
  const f = moveFacts(boardFromFen('4k3/8/8/8/1b6/8/2P5/4K3 w - - 0 1'), 'c2c3');
  assert.deepEqual(f.blocks, [{ piece: 'bishop', square: 'b4', from: { piece: 'king', square: 'e1' } }]);
  assert.deepEqual(f.attacks, [{ piece: 'bishop', square: 'b4', guarded: false, new: true }]);
  const n = moveFacts(boardFromFen('4k3/5p2/8/6N1/2B5/8/8/4K3 w - - 0 1'), 'g5e6');
  assert.deepEqual(n.shuts, [{ piece: 'bishop', square: 'c4', from: { piece: 'pawn', square: 'f7', side: 'black' } }]);
});

test('a discovered check and a discovered attack', () => {
  const f = moveFacts(boardFromFen('4k3/8/8/8/8/4N3/8/4RK2 w - - 0 1'), 'e3c4');
  assert.deepEqual(f.opens, [{ piece: 'rook', square: 'e1', onto: { piece: 'king', square: 'e8' }, check: true }]);
  assert.deepEqual(f.check, { double: false, by: [{ piece: 'rook', square: 'e1' }] });
  // the Danish: the pawn leaves e5 and the bishop on b2 hits g7
  const d = moveFacts(boardFromFen('4k2r/6p1/5n2/4P3/8/8/1B6/4K3 w - - 0 1'), 'e5f6');
  assert.deepEqual(d.opens, []);                                            // the pawn itself is in the way on f6
  assert.deepEqual(d.takes, { piece: 'knight', square: 'f6', trade: 3 });   // knight and pawn for a pawn: Bxf6 last
});

test('pieces left hanging, guarded and no longer guarded', () => {
  // 1.e4 Nf6 2.Nc3 guards e4; 2.e5 hits the knight
  const c3 = moveFacts(board('e4 Nf6'), 'b1c3');
  assert.deepEqual(c3.loose.before.white.map(p => p.square), ['e4']);
  assert.deepEqual(c3.loose.after.white, []);
  assert.deepEqual([at(c3.guards, 'e4').attacked, at(c3.guards, 'e4').new], [true, true]);
  const e5 = moveFacts(board('e4 Nf6'), 'e4e5');
  assert.deepEqual(e5.loose.after.black, [{ piece: 'knight', square: 'f6', by: 'exf6', worth: 2 }]);
  // the knight leaves c3: the pawn on e4 loses its guard
  assert.deepEqual(at(moveFacts(board('e4 Nf6 Nc3 a6'), 'c3a4').unguards, 'e4'), { piece: 'pawn', square: 'e4', attacked: true });
});

test('castling is the rook\'s move too; en passant and promotion', () => {
  const f = moveFacts(board('e4 e5 Nf3 Nc6 Bc4 Bc5'), 'e1g1');
  assert.deepEqual([f.castles, at(f.guards, 'f2')?.new], ['king side', true]);
  assert.equal(moveFacts(board('e4 e5 Nf3 Nc6'), 'f1c4').castling, 'opens');
  const ep = moveFacts(board('e4 a6 e5 d5'), 'e5d6');
  assert.deepEqual([ep.takes.piece, ep.takes.square], ['pawn', 'd6']);
  assert.equal(moveFacts(boardFromFen('8/P6k/8/8/8/8/8/K7 w - - 0 1'), 'a7a8q').promotes, 'queen');
});

test('the threat, the best move and the natural mistake, in pawns for the side trained', async () => {
  // 1.e4 e5 2.Bc4 Nc6 3.Qh5: mate on f7 next. 3...Nf6 lets it happen
  const line = 'e4 e5 Bc4 Nc6 Qh5';
  const P = fake({ side: 'black', evals: { [line]: [['g6', 30], ['Qe7', 0]], [`${line} Nf6`]: [['Qxf7#', 9000]] } });
  const n = P.walk(toUci('e4 e5 Bc4 Nc6')), y = P.walk(toUci(line));
  const search = P.engine.search;
  P.engine.search = async f => f.startsWith('r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w')
    ? [{ move: 'h5f7', eval_cp: null, mate_in: 1, pv: ['h5f7'] }] : search(f);
  const q = await moveSheet(P, n, 'd1h5', { ply: 5 });
  assert.deepEqual([q.threat.san, q.threat.mate], ['Qxf7#', 1]);
  assert.deepEqual([q.by, q.eval.pawns], ['them', 0.3]);
  await P.choose(y);
  const g6 = await moveSheet(P, y, 'g7g6', { ply: 6, from: { x: n, reply: 'd1h5' }, habit: 'g8f6' });
  assert.deepEqual([g6.by, g6.loses, g6.best.san, g6.others[0].san], ['us', 0, 'g6', 'Qe7']);
  assert.deepEqual([g6.wrong[0].san, g6.wrong[0].habit, g6.wrong[0].refutation], ['Nf6', true, ['Qxf7#']]);
});
