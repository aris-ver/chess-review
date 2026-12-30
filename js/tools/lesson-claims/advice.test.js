import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fen, boardFromFen, legalMoves, parseUci, push, uci } from '../../core/chess.js';
import { prepare } from '../../server/guided-lines.js';
import { planFails, planOf, questions, unanswered } from './advice.js';
import { checkSet } from './texts.js';

const set = (end, claims) => prepare('w-test', {
  uci: 'e2e4 e7e5', side: 'white', branches: [{ id: 'a', name: 'a' }],
  lines: [{ id: 't', branch: 'a', name: 'n', gain: 'g', show: 1, end, claims: { end: claims },
    moves: [['e4', 'x'], ['e5', 'x'], ['Nf3', 'x'], ['Nc6', 'x'], ['Bc4', 'x']] }],
});
/** An engine that knows a few positions by their moves from the start: [best, its value, every other move's]. */
function engine(book) {
  const known = new Map(Object.entries(book).map(([line, r]) => {
    const b = boardFromFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
    for (const u of line.split(' ')) push(b, parseUci(b, u));
    return [fen(b), r];
  }));
  return async (f, only) => {
    const [best, v, rest] = known.get(f) ?? [uci(legalMoves(boardFromFen(f))[0]), 0, 0];
    return !only || only.includes(best) ? { v, best } : { v: rest, best: only[0] };
  };
}
const run = async (end, claims, book) => {
  const s = set(end, claims);
  return (await Promise.all(questions(s, checkSet(s).tasks).map(q => unanswered(q, engine(book))))).flat().map(r => r.said);
};

test('a better move of theirs with one good answer has to be answered', async () => {
  const b = { 'e2e4 e7e5 g1f3 g8f6': ['f3e5', 1, -1] };
  assert.deepEqual(await run('Black does better with 2...Nf6.', ['improves 2...Nf6'], b), ['after Nf6, only Nxe5 is good (+1.0, the next -1.0)']);
  assert.deepEqual(await run('After the better 2...Nf6 take: 3.Nxe5.', ['improves 2...Nf6', 'alternative 2...Nf6 3.Nxe5'], b), []);
  assert.deepEqual(await run('Black does better with 2...Nf6.', ['improves 2...Nf6'], { 'e2e4 e7e5 g1f3 g8f6': ['f3e5', 1, 0.5] }), []);
});

test('a move of yours is played on through their best reply', async () => {
  const b = { 'e2e4 e7e5 g1f3 g8f6 b1c3': ['f8b4', 0, -2], 'e2e4 e7e5 g1f3 g8f6 b1c3 f8b4': ['f3e5', 2, -1] };
  const said = await run('After 2...Nf6 play 3.Nc3.', ['alternative 2...Nf6 3.Nc3'], b);
  assert.deepEqual(said, ['after Nc3 Bb4, only Nxe5 is good (+2.0, the next -1.0)']);
});

test('the plan of an end is read from its words, and only from advice', () => {
  const reads = (text, san) => { const p = planOf(text); return p ? p.test(san) : null; };
  assert.equal(reads('You are better. Bring out the knight to d2, then castle.', 'Nbd2'), true);
  assert.equal(reads('Castle next, then put a rook on e1.', 'O-O'), true);
  assert.equal(reads('Castle long next.', 'O-O'), false);
  assert.equal(reads('Push d5 next.', 'd5'), true);
  assert.equal(reads('Take on f7 next.', 'Bxf7'), true);
  assert.equal(reads("Black can't castle, and the knight on e4 hangs.", 'O-O'), null);
  assert.equal(reads('If the knight goes, castle.', 'O-O'), null);
});

test('the plan has to survive the best reply, or the end speaks of it', async () => {
  const start = 'e2e4 e7e5 g1f3 b8c6 f1c4';
  const run2 = async (end, book) => { const s = set(end, []); return (await planFails(s, s.lines[0], engine(book))).map(r => r.said); };
  const quiet = { [start]: ['a7a6', 0, -3], [`${start} a7a6`]: ['d2d4', 1, -4] };
  assert.deepEqual(await run2('Castle next.', quiet), ['"Castle" fails to a6: -4.0, and d4 is +1.0']);
  assert.deepEqual(await run2('Castle next, but answer 3...a6 with d4.', quiet), []);
  // a pawn attacks the bishop: anyone sees that it has to be answered first
  assert.deepEqual(await run2('Castle next.', { [start]: ['d7d5', 0, -3], [`${start} d7d5`]: ['e4d5', 1, -4] }), []);
});
