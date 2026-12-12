import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fen } from '../../core/chess.js';
import { fenKey } from '../../core/fen.js';
import { decodeMove, hash64 } from '../../core/tree-file.js';
import { Chess, san as sanIO } from '../../vendor/chessops.js';
import { walk } from './count.js';
import { pgnGame } from './fixture.js';
import { GROUPS, groupOf, parseGame, sanTokens, speedOf } from './pgn.js';

test('speed: the explorer\'s boundaries on s + 40 i', () => {
  assert.equal(speedOf('179+0'), 'bullet');
  assert.equal(speedOf('180+0'), 'blitz');
  assert.equal(speedOf('479+0'), 'blitz');
  assert.equal(speedOf('480+0'), 'rapid');
  assert.equal(speedOf('1499+0'), 'rapid');
  assert.equal(speedOf('1500+0'), 'classical');
});

test('speed: increments count 40 times', () => {
  assert.equal(speedOf('60+3'), 'blitz');
  assert.equal(speedOf('0+1'), 'bullet');
  assert.equal(speedOf('15+0'), 'ultraBullet');
  assert.equal(speedOf('-'), null);
  assert.equal(speedOf('21600+0'), 'correspondence');
});

test('group: midpoint rounded down; 1199 + 1200 is in 1000', () => {
  assert.equal(GROUPS[groupOf(1199, 1200)], 1000);
  assert.equal(GROUPS[groupOf(1200, 1200)], 1200);
  assert.equal(GROUPS[groupOf(999, 1000)], 0);
  assert.equal(GROUPS[groupOf(2500, 2499)], 2200);
  assert.equal(GROUPS[groupOf(3300, 3300)], 3200);
  assert.equal(GROUPS[groupOf(2900, 2800)], 2800);
});

test('skips: bullet, *, BOT, a missing Elo, one ply', () => {
  const moves = ['e4', 'e5', 'Nf3'];
  assert.deepEqual(parseGame(pgnGame(moves, { tc: '60+0' })), { skip: 'speed' });
  assert.deepEqual(parseGame(pgnGame(moves, { tc: '-' })), { skip: 'speed' });
  assert.deepEqual(parseGame(pgnGame(moves, { result: '*' })), { skip: 'result' });
  assert.deepEqual(parseGame(pgnGame(moves, { blackTitle: 'BOT' })), { skip: 'bot' });
  assert.deepEqual(parseGame(pgnGame(moves, { white: null })), { skip: 'rating' });
  assert.deepEqual(parseGame(pgnGame(moves, { extraTags: '' }).replace('[BlackElo "1500"]', '[BlackElo "?"]')), { skip: 'rating' });
  assert.deepEqual(parseGame(pgnGame(['e4'])), { skip: 'short' });
  const g = parseGame(pgnGame(moves, { whiteTitle: 'GM', white: 2700, black: 2601, result: '1/2-1/2', tc: '600+5' }));
  assert.deepEqual({ ...g, sans: g.sans }, { result: 1, white: 2700, black: 2601, group: GROUPS.indexOf(2500), speed: 'rapid', sans: moves });
});

test('movetext: comments, move numbers, NAGs, !? marks, check signs and variations dropped', () => {
  const t = '\n\n1. e4!? { [%eval 0.2] [%clk 0:05:00] } 1... e5?! $6 2.Nf3 (2. f4 exf4) Nc6 3. Bb5+ { a { } a6 4. Ba4 Nf6 1-0\n\n';
  assert.deepEqual(sanTokens(t, 0, 16), ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6']);
  assert.deepEqual(sanTokens(t, 0, 3), ['e4', 'e5', 'Nf3']);
  assert.deepEqual(sanTokens('\n\n1. e4 e5 0-1\n\n', 0, 16), ['e4', 'e5']);
});

test('walk: castling as e1g1, promotion, a bad SAN ends the walk', () => {
  const castle = walk(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'O-O', 'Be7']);
  assert.equal(decodeMove(castle.moves[6]), 'e1g1');
  const long = walk(['d4', 'd5', 'Nc3', 'Nc6', 'Bf4', 'Bf5', 'Qd2', 'Qd7', 'O-O-O', 'O-O-O']);
  assert.equal(decodeMove(long.moves[8]), 'e1c1');
  assert.equal(decodeMove(long.moves[9]), 'e8c8');
  const promo = walk(['e4', 'd5', 'exd5', 'c6', 'dxc6', 'Nf6', 'cxb7', 'Nbd7', 'bxa8=Q']);
  assert.equal(decodeMove(promo.moves[8]), 'b7a8q');
  const bad = walk(['e4', 'e5', 'Ke3', 'Nc6']);
  assert.equal(bad.error, 'Ke3');
  assert.equal(bad.moves.length, 2);
});

test('positions: the en passant square in the key only when a capture is legal', () => {
  const key = sans => {
    const pos = Chess.default();
    for (const s of sans) pos.play(sanIO.parseSan(pos, s));
    return fenKey(fen(pos));
  };
  assert.equal(key(['e4']), 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -');
  assert.equal(key(['e4', 'd5', 'e5', 'f5']), 'rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6');
  // the walk hashes the same keys
  const w = walk(['e4', 'd5', 'e5', 'f5', 'Nf3']);
  assert.deepEqual([w.hi[4], w.lo[4]], hash64(key(['e4', 'd5', 'e5', 'f5'])));
});
