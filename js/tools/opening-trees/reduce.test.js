import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { after, test } from 'node:test';
import { START_KEY } from '../../core/opening-tree.js';
import { decodeMove, decodeTree, encodeMove } from '../../core/tree-file.js';
import { openingList } from './count.js';
import { dump, pgnGame } from './fixture.js';
import { GROUPS } from './pgn.js';
import { BAND_GROUPS, FILES, OWN_MAX, OWN_SHARE, STRONG_GROUPS, build, drillReach, fileMoves, ownMoves, trainerReplies } from './reduce.js';
import { REPLY_COVER, REPLY_MAX, REPLY_SHARE, Trainer } from '../../server/opening-trainer.js';
import { boardFromFen, fen, parseUci, push } from '../../core/chess.js';
import { fenKey } from '../../core/fen.js';
import { hash64 } from '../../core/tree-file.js';
import { reduce, run } from './run.js';
import { bufferSource } from './source.js';

const OPENINGS = openingList();
const root = mkdtempSync(join(tmpdir(), 'opening-trees-reduce-'));
after(() => rmSync(root, { recursive: true, force: true }));
const quiet = () => {};
const AFTER_E4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -';

test('groups: band 2500 is 2500 + 2800 + 3200, strong is 2000 and up', () => {
  assert.deepEqual(BAND_GROUPS['2500'].map(g => GROUPS[g]), [2500, 2800, 3200]);
  assert.deepEqual(BAND_GROUPS['0'].map(g => GROUPS[g]), [0]);
  assert.deepEqual(BAND_GROUPS['2200'].map(g => GROUPS[g]), [2200]);
  assert.deepEqual(STRONG_GROUPS.map(g => GROUPS[g]), [2000, 2200, 2500, 2800, 3200]);
  assert.deepEqual(FILES, ['0', '1000', '1200', '1400', '1600', '1800', '2000', '2200', '2500', 'strong']);
});

const rec = (uci, games, group = 3, rating = 1500) => ({ move: encodeMove(uci), group, white: games, draws: 0, black: 0, rsum: games * rating });

test('moves: the most played first, at most 8, each with 1% of the games; totals of all moves', () => {
  const counts = [300, 200, 100, 90, 80, 70, 60, 50, 30, 15, 4, 1];
  const ucis = ['e2e4', 'd2d4', 'g1f3', 'c2c4', 'b2b3', 'g2g3', 'f2f4', 'b1c3', 'e2e3', 'd2d3', 'a2a3', 'h2h3'];
  const m = fileMoves(ucis.map((u, i) => rec(u, counts[i])), [3]);
  assert.equal(m.total, 1000);
  assert.equal(m.white, 1000);
  assert.deepEqual(m.moves.map(x => x.white), [300, 200, 100, 90, 80, 70, 60, 50]);
  assert.equal(m.moves[0].avg, 1500);
  const few = fileMoves([rec('e2e4', 990), rec('d2d4', 5), rec('g1f3', 3), rec('c2c4', 2)], [3]);
  assert.deepEqual(few.moves.map(x => x.white), [990]);              // the others under 1%
  assert.equal(few.total, 1000);
});

test('moves: the line\'s move is kept whatever its share; other groups are left out', () => {
  const recs = [rec('e2e4', 990), rec('d2d4', 5), rec('c2c4', 2), rec('e2e4', 500, 4), rec('c2c4', 70, 4, 2000)];
  const m = fileMoves(recs, [3], encodeMove('c2c4'));
  assert.deepEqual(m.moves.map(x => [x.move, x.white]), [[encodeMove('e2e4'), 990], [encodeMove('c2c4'), 2]]);
  const both = fileMoves(recs, [3, 4]);
  assert.equal(both.total, 1567);
  assert.equal(both.moves.find(x => x.move === encodeMove('c2c4')).avg, Math.round((2 * 1500 + 70 * 2000) / 72));
});

async function treesOf(name, list, { minGames = 20, maxBytes, gambitGames } = {}) {
  const work = join(root, name), out = join(work, 'out');
  const buf = dump(list.join(''), []);
  await run({ work, source: bufferSource(buf), rangeBytes: buf.length, log: quiet });
  await reduce({ work, inProcess: true, minGames, log: quiet });
  const { gambits } = build({ work, out, openings: OPENINGS, minGames, maxBytes, gambitGames });
  const read = f => decodeTree(gunzipSync(readFileSync(join(out, f))));
  return { work, out, read, gambits };
}

const italian = 'e4 e5 Nf3 Nc6 Bc4 Bc5'.split(' ');
const many = (n, rating) => Array.from({ length: n }, () => pgnGame(italian, { white: rating, black: rating }));

test('build: MIN_GAMES per file, strong summed before pruning, band 2500 summed, side to move split', async () => {
  const { out, read } = await treesOf('a', [...many(10, 2000), ...many(10, 2200), ...many(10, 2600), ...many(10, 2900), ...many(19, 1200)]);
  const strong = read('w-italian-game.strong.bin'), b2000 = read('w-italian-game.2000.bin');
  const b2500 = read('w-italian-game.2500.bin'), b1200 = read('w-italian-game.1200.bin');
  assert.equal(strong.meta.side_to_move, 'white');
  assert.equal(b2500.meta.side_to_move, 'black');
  assert.deepEqual(b2500.meta.groups, [2500, 2800, 3200]);
  assert.equal(strong.lookup(START_KEY).white, 40);             // 10 + 10 + 10 + 10: none of the bands alone has 20... but 2500's
  assert.equal(strong.lookup(AFTER_E4), null);                  // Black to move: not in a White opening's strong file
  // 10 games: under MIN_GAMES, so the line's band positions are stubs (totals, no moves); the walk goes on along the line
  assert.equal(b2000.size, 3);
  assert.deepEqual(b2000.lookup(AFTER_E4), { white: 10, draws: 0, black: 0, moves: [] });
  assert.equal(b2500.lookup(AFTER_E4).white, 20);               // 2600s and 2900s together
  assert.equal(b2500.lookup(START_KEY), null);                  // White to move: not in a band file of a White opening
  assert.equal(b1200.lookup(AFTER_E4).white, 19);               // 19 games: a stub
  assert.deepEqual(b1200.lookup(AFTER_E4).moves, []);
  assert.equal(b2500.lookup(AFTER_E4).moves[0].uci, 'e7e5');
  assert.equal(b2500.lookup(AFTER_E4).moves[0].avg, 2750);
  const index = JSON.parse(readFileSync(join(out, 'index.json'), 'utf8'));
  assert.equal(index.openings.length, 16);                      // POPULAR and the Danish
  assert.deepEqual(index.strong, [2000, 2200, 2500, 2800, 3200]);
  assert.equal(index.openings[0].files['2500'].positions, b2500.size);
  assert.equal(index.openings[0].max_ply, 15);
  // the strong file only has positions with 20 games across 2000+: the 1200s don't make up for any
  const both = await treesOf('b', [...many(10, 2000), ...many(9, 2200), ...many(30, 1200)]);
  assert.deepEqual(both.read('w-italian-game.strong.bin').lookup(START_KEY), { white: 19, draws: 0, black: 0, moves: [] });
  assert.equal(both.read('w-italian-game.1200.bin').lookup(AFTER_E4).moves[0].uci, 'e7e5');
});

test('gambits: games and the gambit side\'s score at 1000-1399 after the line; the ship rule', async () => {
  const line = sans => sans.split(' ');
  const danish = line('e4 e5 d4 exd4 c3 d5'), kings = line('e4 e5 f4 exf4 Nf3'), englund = line('d4 e5 dxe5 Nc6');
  const g = (sans, n, opts) => Array.from({ length: n }, () => pgnGame(sans, opts));
  const { gambits, read, out } = await treesOf('g', [
    ...g(danish, 5, { white: 1100, black: 1100, result: '0-1' }), ...g(danish, 2, { white: 1900, black: 1900 }),
    ...g(kings, 30, { white: 1300, black: 1300, result: '1-0' }), ...g(kings, 30, { white: 1300, black: 1300, result: '1/2-1/2' }),
    ...g(englund, 30, { white: 1250, black: 1250, result: '1-0' }),
  ], { minGames: 2, gambitGames: 50 });
  const by = id => gambits.find(x => x.id === id);
  assert.deepEqual([by('w-danish').games, by('w-danish').score, by('w-danish').kept], [5, 0, true]);
  assert.deepEqual([by('w-kings-gambit').games, by('w-kings-gambit').score, by('w-kings-gambit').kept], [60, 0.75, true]);
  assert.deepEqual([by('b-englund').games, by('b-englund').score, by('b-englund').kept], [30, 0, false]);
  assert.equal(by('b-englund').why, 'under 50 games');
  assert.equal(by('w-evans').kept, false);
  assert.ok(read('w-kings-gambit.1200.bin').size > 0);
  assert.ok(!existsSync(join(out, 'b-englund.1200.bin')));
  const ids = JSON.parse(readFileSync(join(out, 'index.json'), 'utf8')).openings.map(o => o.id);
  assert.ok(ids.includes('w-danish') && ids.includes('w-kings-gambit') && !ids.includes('b-englund'));
});

test('build: a file over the size limit fails the build, after writing the files; no index.json', async () => {
  await assert.rejects(treesOf('c', many(25, 1500), { maxBytes: 100 }), /over 24 MiB/);
  assert.ok(existsSync(join(root, 'c', 'out', 'w-italian-game.1400.bin')));
  assert.ok(!existsSync(join(root, 'c', 'out', 'index.json')));
});

/** A position's records from {uci: games} at group `g`. */
const position = (moves, g = 3) => Object.entries(moves).map(([u, n]) => rec(u, n, g));
const keyOf = ucis => { const b = boardFromFen(START_KEY + ' 0 1'); for (const u of ucis) push(b, parseUci(b, u)); return fenKey(fen(b)); };

test('walk: the replies are exactly the trainer\'s replies()', async () => {
  const board = boardFromFen(START_KEY + ' 0 1'), legal = ['e2e4', 'd2d4', 'g1f3', 'c2c4', 'g2g3', 'b2b3', 'f2f4', 'b1c3'];
  const fake = { reply: async (b, u) => ({ uci: u }) };
  const cases = [[50, 20, 10, 6, 5, 4, 3, 2], [60, 33, 5, 2], [40, 40, 9, 5, 2, 2, 1, 1], [90, 2.9, 2, 2, 1.1, 1, 1], [30, 25, 20, 15, 5, 5]];
  for (const shares of cases) {
    for (const lineMove of [null, 'f2f4', 'e2e4']) {
      const moves = shares.map((sh, i) => ({ move: encodeMove(legal[i]), white: sh * 10, draws: 0, black: 0 }));
      const total = shares.reduce((x, y) => x + y) * 10;
      const stats = { total, moves: shares.map((sh, i) => ({ uci: legal[i], san: legal[i], games: sh * 10, share: sh * 10 / total })) };
      const want = (await Trainer.prototype.replies.call(fake, board, stats, lineMove)).map(r => r.uci);
      const got = trainerReplies(moves, total, lineMove === null ? null : encodeMove(lineMove)).map(m => decodeMove(m));
      assert.deepEqual(got, want, `${shares} ${lineMove}`);
    }
  }
  assert.ok(REPLY_SHARE > 0 && REPLY_MAX > 0 && REPLY_COVER > 0);
});

test('walk: own moves: the line\'s move on the line, else strong moves with OWN_SHARE, at most OWN_MAX', () => {
  const mv = (u, n) => ({ move: encodeMove(u), white: n, draws: 0, black: 0 });
  const moves = [mv('e2e4', 40), mv('d2d4', 30), mv('g1f3', 15), mv('c2c4', 11), mv('g2g3', 4)];
  assert.deepEqual(ownMoves(moves, 100, encodeMove('b2b3')), [encodeMove('b2b3')]);
  assert.deepEqual(ownMoves(moves, 100).map(decodeMove), ['e2e4', 'd2d4', 'g1f3'].slice(0, OWN_MAX));
  assert.equal(OWN_SHARE, 0.10);
  assert.deepEqual(ownMoves(moves.slice(0, 2), 100).map(decodeMove), ['e2e4', 'd2d4']);
  assert.deepEqual(ownMoves([mv('e2e4', 5)], 5, null, 20), []);              // under MIN_GAMES: the engine's move
});

test('walk: band walks follow their own replies, strong is their union, stubs where few games, nothing else', () => {
  const italian = OPENINGS.find(o => o.id === 'w-italian-game');
  const data = new Map();
  const put = (ucis, recs) => { const [h, l] = hash64(keyOf(ucis)); data.set(`${h},${l}`, recs); };
  const strong = 6;                                                          // group 2000
  put([], position({ e2e4: 100, d2d4: 80 }, strong));
  put(['e2e4'], [...position({ e7e5: 50, c7c5: 40, a7a6: 10 }, 1), ...position({ e7e5: 50, e7e6: 40, a7a6: 10 }, 2)]);
  put(['e2e4', 'c7c5'], position({ g1f3: 60, b1c3: 30, d2d4: 10 }, strong));
  put(['e2e4', 'e7e6'], position({ d2d4: 90, d2d3: 5 }, strong));
  put(['e2e4', 'c7c5', 'g1f3'], position({ d7d6: 15 }, 1));                  // 15 games in 1000: a stub
  const files = drillReach(italian, (h, l) => data.get(`${h},${l}`) ?? null, { minGames: 20 });
  const keys = f => new Set([...files.get(f).values()].map(e => `${e.hi},${e.lo}`));
  const has = (f, ucis) => keys(f).has(hash64(keyOf(ucis)).join(','));
  // 1000 walk: e4, then e5 (the line) and c5 (40%); a6 (10%) too: replies() keeps it (3%+, cover under 92%)
  assert.ok(has('1000', ['e2e4']) && has('strong', ['e2e4', 'c7c5']) && has('strong', ['e2e4', 'a7a6']));
  assert.ok(has('strong', ['e2e4', 'e7e6']), 'the 1200 walk\'s own positions are in strong too');
  assert.ok(!has('1000', ['d2d4']), 'the root\'s other strong move: on the line only the line\'s move');
  // after 1.e4 c5: Nf3 (60%) and Nc3 (30%) followed, d4 (10%: OWN_SHARE) too, under OWN_MAX
  assert.ok(has('1000', ['e2e4', 'c7c5', 'g1f3']) && has('1000', ['e2e4', 'c7c5', 'b1c3']) && has('1000', ['e2e4', 'c7c5', 'd2d4']));
  const stub = files.get('1000').get(hash64(keyOf(['e2e4', 'c7c5', 'g1f3'])).join(','));
  assert.deepEqual([stub.white, stub.moves.length], [15, 0]);
  // not in the data at all: a stub with the games of the move that led there
  const nc3 = files.get('1000').get(hash64(keyOf(['e2e4', 'c7c5', 'b1c3'])).join(','));
  assert.deepEqual([nc3.white + nc3.draws + nc3.black, nc3.moves.length], [0, 0]);
  assert.ok(!has('1000', ['e2e4', 'c7c5', 'g1f3', 'd7d6']), 'nothing past a stub off the line');
  assert.ok(!has('1200', ['e2e4', 'c7c5']), 'band files hold the opponent\'s turns only');
  // the line goes on below MIN_GAMES: the 1400 band has no games after 1.e4, still a stub, and the line's move followed
  assert.ok(has('1400', ['e2e4']) && has('1400', ['e2e4', 'e7e5', 'g1f3']));
  for (const [, map] of files) for (const e of map.values()) assert.ok(e.ply < italian.reach);
});
