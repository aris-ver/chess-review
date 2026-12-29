// The guided lines (guided-lines.js): legal, complete, ending on a move of yours, every arrow one a piece could draw,
// their positions served by the opening's data, and the route that hands them to the page. Whether the moves are good is
// scripts/check_guided_lines.js's (it needs the engine).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { boardFromFen, colorAt, parseSquare, parseUci, pieceTypeAt, push } from '../core/chess.js';
import { START_KEY } from '../core/opening-tree.js';
import { GUIDED, guidedTree, playSans } from './guided-lines.js';
import { INFO_NAMES, openingInfo } from './opening-info.js';
import { OFFERED_GAMBITS, POPULAR, TREE_OPENINGS, Trainer, treeLine } from './opening-trainer.js';
import { handle } from './routes-trainer.js';

const mineAt = (side, i) => (i % 2 === 0) === (side === 'white');
const lines = GUIDED.flatMap(g => g.lines.map(l => ({ ...l, g })));

/** Whether a piece of `role` could draw from → to on an empty board (a pawn: its captures and pushes). */
function reaches(role, colour, from, to) {
  const df = Math.abs((to & 7) - (from & 7)), r = (to >> 3) - (from >> 3), dr = Math.abs(r);
  if (role === 'pawn') return Math.sign(r) === (colour === 'white' ? 1 : -1) && dr <= 2 && df <= 1;
  if (role === 'knight') return df * dr === 2;
  if (role === 'king') return Math.max(df, dr) === 1;
  const straight = !df !== !dr, diagonal = df === dr && df > 0;
  return role === 'rook' ? straight : role === 'bishop' ? diagonal : straight || diagonal;
}

test('each opening is one the trainer offers, and its data is one that was built', () => {
  const has = (list, uci, side) => list.some(o => o.side === side && o.uci.join(' ') === uci.join(' '));
  for (const g of GUIDED) {
    assert.ok(has(OFFERED_GAMBITS, g.uci, g.side));
    assert.ok(has(TREE_OPENINGS, g.tree, g.side));
  }
});

test('ids are unique, every branch has a line and every line a branch', () => {
  assert.equal(new Set(lines.map(l => l.id)).size, lines.length);
  for (const g of GUIDED) {
    assert.deepEqual(new Set(g.lines.map(l => l.branch)), new Set(g.branches.map(b => b.id)));
    assert.ok(g.branches.some(b => b.taken) && g.branches.some(b => !b.taken));
  }
});

test('every line is legal, explained move by move, and ends on a move of yours after some to find', () => {
  for (const l of lines) {
    assert.deepEqual(playSans(l.moves.map(m => m.san)).uci, l.moves.map(m => m.uci), l.id);
    assert.ok(l.name && l.end && l.gain, l.id);
    assert.ok(mineAt(l.g.side, l.moves.length - 1), `${l.id} ends on their move`);
    assert.ok(l.moves.filter((m, i) => i >= l.show && mineAt(l.g.side, i)).length >= 3, `${l.id}: too little to find`);
    for (const m of l.moves) assert.ok(m.note && !/[—–]/.test(m.note), `${l.id} ${m.san}`);
  }
});

test("every arrow starts on a piece of the mover's (once the move is played, or before it) that could draw it", () => {
  for (const l of lines) {
    const board = boardFromFen(START_KEY + ' 0 1');
    l.moves.forEach((m, i) => {
      const before = board.clone(), colour = i % 2 ? 'black' : 'white';
      push(board, parseUci(board, m.uci));
      for (const a of m.arrows) {
        const from = parseSquare(a.slice(0, 2)), to = parseSquare(a.slice(2, 4));
        const ok = [board, before].some(b => colorAt(b, from) === colour && reaches(pieceTypeAt(b, from), colour, from, to));
        assert.ok(ok, `${l.id} ${m.san}: ${a}`);
      }
    });
  }
});

test("a guided line's positions come from its opening's data", () => {
  for (const l of lines) {
    const uci = l.moves.map(m => m.uci);
    assert.deepEqual(guidedTree(uci, l.g.side), l.g.tree);
    assert.deepEqual(treeLine(uci, l.g.side), l.g.tree);
  }
  assert.equal(guidedTree(['e2e4'], 'white'), null);
  assert.deepEqual(treeLine(['e2e4'], 'white'), ['e2e4']);
});

test("the judge takes a guided line's own moves as right without a search", async () => {
  const engine = { evaluate: () => { throw new Error('searched'); } };
  const t = new Trainer({ moves: () => { throw new Error('asked'); } }, engine);
  for (const l of lines) {
    const uci = l.moves.map(m => m.uci), n = uci.length - 1;
    assert.equal((await t.judge({ line: uci, side: l.g.side, history: uci.slice(0, n), move: uci[n] })).ok, true);
  }
});

test('GET /api/trainer/guided', async () => {
  const r = await handle({ env: {} }, 'GET', new URL('http://x/api/trainer/guided'), null);
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body).guided, JSON.parse(JSON.stringify(GUIDED)));
});

test('every opening offered has a style, a plan, two ratings from 1 to 5 and moves to show, and nothing else does', () => {
  const names = [...POPULAR, ...OFFERED_GAMBITS].map(o => o.name);
  assert.equal(new Set(names).size, names.length);
  assert.deepEqual([...INFO_NAMES].sort(), [...names].sort());
  for (const { name: n, uci } of [...POPULAR, ...OFFERED_GAMBITS]) {
    const i = openingInfo(n);
    assert.deepEqual(i.demo.slice(0, uci.length), uci, `${n}: its tile starts with its own moves`);
    assert.ok(i.demo.length >= 9, n);
    assert.ok(i.style && i.plan && !/[—–]/.test(i.style + i.plan), n);
    for (const k of ['aggressive', 'difficulty']) assert.ok([1, 2, 3, 4, 5].includes(i[k]), `${n} ${k}`);
  }
  assert.equal(openingInfo('toString'), null);
});
