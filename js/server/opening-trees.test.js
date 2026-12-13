// The opening trainer's built-in data reader over tree files made in the test: the explorer's shape, which file
// answers which ratings, where it answers null (not covered), a file that can't be read, the files kept in memory.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

import { boardFromFen, fen, parseUci, push } from '../core/chess.js';
import { fenKey } from '../core/fen.js';
import { START_KEY } from '../core/opening-tree.js';
import { encodeMove, encodeTree, hash64 } from '../core/tree-file.js';
import { GAMBITS, STRONG, TREE_VARIANTS } from './opening-trainer.js';
import { MAX_FILES, OpeningTrees, TreeMissing } from './opening-trees.js';

const fenAfter = ucis => {
  const b = boardFromFen(START_KEY + ' 0 1');
  for (const u of ucis) push(b, parseUci(b, u));
  return fen(b);
};

/** A file's bytes: positions = [[ucis from the start, [[uci, white, draws, black, avg]], totals?]]. A position with no
 * moves is a stub and takes `totals` [white, draws, black]. */
function file(meta, positions) {
  const list = positions.map(([ucis, moves, totals]) => {
    const [hi, lo] = hash64(fenKey(fenAfter(ucis)));
    const sum = moves.reduce((a, m) => [a[0] + m[1], a[1] + m[2], a[2] + m[3]], [0, 0, 0]);
    const [white, draws, black] = moves.length ? sum : totals;
    return { hi, lo, white, draws, black, moves: moves.map(([u, w, d, b, avg]) => ({ move: encodeMove(u), white: w, draws: d, black: b, avg })) };
  }).sort((a, b) => a.hi - b.hi || a.lo - b.lo);
  return gzipSync(encodeTree(meta, list));
}

const E4 = ['e2e4'], E4E5NF3 = ['e2e4', 'e7e5', 'g1f3'];
const band = file({ id: 'x', file: '1000', side_to_move: 'black', max_ply: 4 }, [
  [E4, [['e7e5', 30, 10, 20, 1010], ['c7c5', 15, 5, 10, 1005], ['g8f6', 5, 2, 3, 0]]],
  [E4E5NF3, [], [3, 1, 3]],                                    // a stub: reached, under the minimum
  [['e2e4', 'e7e5', 'f1c4'], [['b8c6', 4, 0, 1, 990]]],         // never asked below: ply 3 is within 4, kept for the ply test
]);
const strong = file({ id: 'x', file: 'strong', side_to_move: 'white', max_ply: 4 }, [
  [[], [['e2e4', 60, 10, 30, 2100], ['d2d4', 30, 5, 15, 2150]]],
  [['e2e4', 'e7e5', 'g1f3', 'b8c6'], [['f1c4', 5, 0, 1, 2200]]],        // ply 4: past max_ply
]);

const INDEX = { openings: [
  { id: 'x', name: 'X', side: 'white', uci: ['e2e4', 'e7e5'], max_ply: 4, files: { 1000: { file: 'x.1000.bin' }, strong: { file: 'x.strong.bin' } } },
  { id: 'y', name: 'Y', side: 'black', uci: ['d2d4', 'd7d5'], max_ply: 4, files: { 1000: { file: 'y.1000.bin' } } },
] };

function trees(extra = {}) {
  const reads = [], files = { 'x.1000.bin': band, 'x.strong.bin': strong, ...extra };
  const t = new OpeningTrees({ index: async () => INDEX, read: async rel => { reads.push(rel); const f = files[rel]; if (f instanceof Error) throw f; return f ?? null; } });
  return Object.assign(t, { reads, files });
}

test('has() is for exactly this line and side', async () => {
  const t = trees();
  assert.equal(await t.has(['e2e4', 'e7e5'], 'white'), true);
  assert.equal(await t.has(['e2e4', 'e7e5'], 'black'), false);
  assert.equal(await t.has(['e2e4'], 'white'), false);
  assert.equal(await t.for(['e2e4'], 'white'), null);
  assert.equal(await new OpeningTrees({ index: async () => null, read: async () => null }).has(['e2e4', 'e7e5'], 'white'), false);
});

test("a band's file answers [band] in the explorer's shape, most played first, SAN from the board", async () => {
  const m = await (await trees().for(['e2e4', 'e7e5'], 'white')).moves(fenAfter(E4), [1000]);
  assert.equal(m.total, 100);
  assert.deepEqual(m.moves.map(x => [x.uci, x.san, x.games]), [['e7e5', 'e5', 60], ['c7c5', 'c5', 30], ['g8f6', 'Nf6', 10]]);
  assert.deepEqual(m.moves[0], { uci: 'e7e5', san: 'e5', games: 60, share: 0.6, white: 30, draws: 10, black: 20, avg_rating: 1010 });
  assert.equal(m.moves[2].avg_rating, null, 'no average rating is null, as the explorer has it');
  assert.equal(m.opening, null, 'no opening tree loaded here');
});

test('the strong file answers the strong players; other rating sets are null', async () => {
  const tr = await trees().for(['e2e4', 'e7e5'], 'white');
  const m = await tr.moves(fenAfter([]), STRONG);
  assert.deepEqual(m.moves.map(x => x.san), ['e4', 'd4']);
  assert.equal(m.total, 150);
  assert.equal(await tr.moves(fenAfter([]), [2000]), null, 'a part of the strong set: no merging');
  assert.equal(await tr.moves(fenAfter(E4), [1000, 1200]), null);
  assert.equal(await tr.moves(fenAfter(E4), [1400]), null, 'no file for that band');
});

test('null: the wrong side to move, past max_ply, a position not in the file; a stub has its total and no moves', async () => {
  const tr = await trees().for(['e2e4', 'e7e5'], 'white');
  assert.equal(await tr.moves(fenAfter([]), [1000]), null, 'white to move in a band file');
  assert.equal(await tr.moves(fenAfter(E4), STRONG), null, 'black to move in the strong file');
  assert.equal(await tr.moves(fenAfter(['e2e4', 'e7e5', 'g1f3', 'b8c6']), STRONG), null, 'ply 4 of max 4');
  assert.equal(await tr.moves(fenAfter(['d2d4']), [1000]), null, 'in reach but not in the file: not covered, not zero');
  assert.deepEqual(await tr.moves(fenAfter(E4E5NF3), [1000]), { total: 7, moves: [], opening: null });
});

test("a file that can't be read is TreeMissing, and read again next time", async () => {
  const t = trees({ 'x.1000.bin': null });
  const tr = await t.for(['e2e4', 'e7e5'], 'white');
  await assert.rejects(tr.moves(fenAfter(E4), [1000]), TreeMissing);
  t.files['x.1000.bin'] = new Error('offline');
  await assert.rejects(tr.moves(fenAfter(E4), [1000]), TreeMissing);
  t.files['x.1000.bin'] = band;
  assert.equal((await tr.moves(fenAfter(E4), [1000])).total, 100);
  t.files['x.1000.bin'] = gzipSync(new Uint8Array([1, 2, 3]));
  const u = new OpeningTrees({ index: async () => INDEX, read: async () => gzipSync(new Uint8Array([1, 2, 3])) });
  await assert.rejects((await u.for(['e2e4', 'e7e5'], 'white')).moves(fenAfter(E4), [1000]), TreeMissing, 'not a tree file');
});

test('a file is read once; at most MAX_FILES stay in memory, the least recently used goes', async () => {
  const names = Array.from({ length: MAX_FILES + 1 }, (_, i) => `f${i}.bin`);
  const t = trees(Object.fromEntries(names.map(n => [n, band])));
  for (const n of names) await t.load(n);
  assert.equal(t.reads.length, MAX_FILES + 1);
  await t.load(names[MAX_FILES]);
  await t.load(names[1]);                      // still there
  assert.equal(t.reads.length, MAX_FILES + 1);
  await t.load(names[0]);                      // was the oldest: read again
  assert.equal(t.reads.length, MAX_FILES + 2);
  const dedupe = trees();
  await Promise.all([dedupe.load('x.1000.bin'), dedupe.load('x.1000.bin')]);
  assert.equal(dedupe.reads.length, 1);
});

test("a variant (TREE_VARIANTS) is read from its base opening's files; another line extending the base is not", async () => {
  const DANISH = GAMBITS.find(g => g.name === 'Danish Gambit');
  const BC4 = [...DANISH.uci, 'd4c3', 'f1c4'];
  const danish = file({ id: 'w-danish', file: '1000', side_to_move: 'black', max_ply: 15 }, [[BC4, [['c3b2', 50, 10, 40, 1050], ['d7d6', 10, 2, 8, 1040]]]]);
  const reads = [];
  const t = new OpeningTrees({
    index: async () => ({ openings: [{ id: 'w-danish', name: 'Danish Gambit', side: 'white', uci: DANISH.uci, max_ply: 15, files: { 1000: { file: 'd.1000.bin' } } }] }),
    read: async rel => { reads.push(rel); return rel === 'd.1000.bin' ? danish : null; },
  });
  for (const v of TREE_VARIANTS) {
    assert.equal(await t.has(v.uci, v.side), true, v.name);
    assert.equal(await t.has(v.uci, 'black'), false, `${v.name} for the other side`);
  }
  const m = await (await t.for(TREE_VARIANTS[0].uci, 'white')).moves(fenAfter(BC4), [1000]);
  assert.deepEqual(m.moves.map(x => [x.san, x.games]), [['cxb2', 100], ['d6', 20]]);
  assert.deepEqual(reads, ['d.1000.bin']);
  assert.equal(await t.has([...DANISH.uci, 'd4c3', 'f1c4'], 'white'), false, 'not a variant: exact lines only');
  assert.equal(await t.has(DANISH.uci, 'white'), true, 'the base itself still');
});
