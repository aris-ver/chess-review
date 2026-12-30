import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fen, boardFromFen, legalMoves, parseUci, push, uci } from '../../core/chess.js';
import { prepare } from '../../server/guided-lines.js';
import { questions, unanswered } from './advice.js';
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
