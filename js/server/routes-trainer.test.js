// The opening trainer: its logic over a fake Lichess explorer and a fake engine (book moves, replies at a level,
// mistakes to punish, the strong players' move or the engine's, where a drill ends), the explorer client's requests,
// cache and errors, and the routes through the router.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

import { setBook } from '../core/book.js';
import { boardFromFen, fen, legalMoves, parseUci, push, uci as uciOf } from '../core/chess.js';
import { fenKey } from '../core/fen.js';
import { START_KEY } from '../core/opening-tree.js';
import { encodeMove, encodeTree, hash64 } from '../core/tree-file.js';
import { bookTree } from '../desktop/book.js';
import { nodeSqlite } from './db-node.js';
import { Store } from './db.js';
import { NoEvalError } from './explore.js';
import { LichessExplorer, NoToken, ExplorerError, shape } from './lichess-explorer.js';
import { GAMBITS, POPULAR_OK, STRONG, TREE_OPENINGS, TREE_VARIANTS, Trainer, costText, openings, replay, resetNamed } from './opening-trainer.js';
import { DEEP_MISTAKES } from './opening-mistakes.js';
import { OpeningTrees, TreeMissing } from './opening-trees.js';
import { memoryFiles } from './profiles-files.js';
import { Profiles } from './profiles.js';
import { serve } from './router.js';
import { TOKEN_FILE } from './routes-trainer.js';
import { loadSettings } from './settings.js';

const ITALIAN = 'e2e4 e7e5 g1f3 b8c6 f1c4'.split(' ');

function boardAfter(ucis) {
  const b = boardFromFen(START_KEY + ' 0 1');
  for (const u of ucis) push(b, parseUci(b, u));
  return b;
}
const keyAfter = ucis => fenKey(fen(boardAfter(ucis)));

/** Every position level (0 cp) with the first legal move best, except `scores` (key → cp for the side to move) and
 * `bests` (key → uci). No MultiPV lines, so every move's loss is its own search. */
function fakeEngine(scores = {}, bests = {}) {
  return {
    nodes: 1,
    async evaluate(board) {
      const key = fenKey(fen(board));
      const best = bests[key] ?? uciOf(legalMoves(board)[0]);
      return [{ nodes: 1, eval_cp: scores[key] ?? 0, mate_in: null, best_move: best, pv: [best] }, []];
    },
  };
}

/** key|ratings → [[san, uci, games]] */
function fakeLichess(data) {
  const asked = [];
  return {
    asked,
    async moves(f, ratings) {
      asked.push([fenKey(f), ratings.join(',')]);
      const rows = data[`${fenKey(f)}|${ratings.join(',')}`] ?? [];
      const total = rows.reduce((a, r) => a + r[2], 0);
      return { total, opening: null, moves: rows.map(([san, uci, games]) => ({ san, uci, games, share: games / total })) };
    },
  };
}

test('on the line: your move is the book move', async () => {
  const out = await new Trainer(fakeLichess({}), fakeEngine()).position({ line: ITALIAN, side: 'white', band: 1000, history: ITALIAN.slice(0, 2) });
  assert.equal(out.mine, true);
  assert.deepEqual(out.expected, { uci: 'g1f3', san: 'Nf3', source: 'book' });
  assert.deepEqual(out.sans, ['e4', 'e5']);
});

test("their move: the band's replies, the line's move forced unless they may leave it", async () => {
  const hist = ITALIAN.slice(0, 3);
  const data = { [`${keyAfter(hist)}|1000`]: [['Nc6', 'b8c6', 50], ['d6', 'd7d6', 30], ['Qf6', 'd8f6', 20]] };
  const t = new Trainer(fakeLichess(data), fakeEngine());
  const out = await t.position({ line: ITALIAN, side: 'white', band: 1000, history: hist });
  assert.equal(out.mine, false);
  assert.equal(out.forced, 'b8c6');
  assert.deepEqual(out.replies.map(r => [r.san, r.share]), [['Nc6', 0.5], ['d6', 0.3], ['Qf6', 0.2]]);
  assert.equal(out.games, 100);
  assert.deepEqual(out.replies.map(r => !!r.line), [true, false, false]);
  // allowed to leave the line (Test mode): nothing forced, the line's move still among the replies, even when the
  // band rarely plays it
  const off = await t.position({ line: ITALIAN, side: 'white', band: 1000, history: hist, stayInBook: false });
  assert.equal(off.forced, null);
  const rare = new Trainer(fakeLichess({ [`${keyAfter(hist)}|1000`]: [['d6', 'd7d6', 70], ['Qf6', 'd8f6', 30]] }), fakeEngine());
  const r = await rare.position({ line: ITALIAN, side: 'white', band: 1000, history: hist, stayInBook: false });
  assert.deepEqual(r.replies.map(x => [x.san, x.share, !!x.line]), [['d6', 0.7, false], ['Qf6', 0.3, false], ['Nc6', 0, true]]);
});

test('a reply that is a mistake is flagged, and your move is its refutation', async () => {
  const hist = [...ITALIAN, 'd8h4'];
  const t = new Trainer(fakeLichess({}), fakeEngine({ [keyAfter(hist)]: 600 }, { [keyAfter(hist)]: 'f3h4' }));
  const out = await t.position({ line: ITALIAN, side: 'white', band: 1000, history: hist });
  assert.equal(out.last.label, 'blunder');
  assert.equal(out.last.on_line, false);
  assert.deepEqual(out.expected, { uci: 'f3h4', san: 'Nxh4', source: 'punish' });
});

test("after the line: the strong players' move, unless the engine calls it a mistake", async () => {
  const hist = [...ITALIAN, 'f8c5'], k = keyAfter(hist), strong = STRONG.join(',');
  let lichess = fakeLichess({ [`${k}|${strong}`]: [['c3', 'c2c3', 900], ['O-O', 'e1h1', 600]] });
  let out = await new Trainer(lichess, fakeEngine()).position({ line: ITALIAN, side: 'white', band: 1000, history: hist });
  assert.deepEqual([out.expected.san, out.expected.source], ['c3', 'popular']);
  assert.deepEqual(out.expected.strong[0], { san: 'c3', share: 0.6 });
  assert.deepEqual(lichess.asked, [[k, strong]]);
  // castling comes as king-takes-rook
  lichess = fakeLichess({ [`${k}|${strong}`]: [['O-O', 'e1h1', 900]] });
  out = await new Trainer(lichess, fakeEngine()).position({ line: ITALIAN, side: 'white', band: 1000, history: hist });
  assert.equal(out.expected.uci, 'e1g1');
  // c3 loses a lot here (pretend): the engine's move
  lichess = fakeLichess({ [`${k}|${strong}`]: [['c3', 'c2c3', 900]] });
  const eng = fakeEngine({ [keyAfter([...hist, 'c2c3'])]: 800 }, { [k]: 'd2d3' });
  out = await new Trainer(lichess, eng).position({ line: ITALIAN, side: 'white', band: 1000, history: hist });
  assert.deepEqual([out.expected.san, out.expected.source], ['d3', 'engine']);
});

test('a drill ends where the band has few games, or past the line', async () => {
  const hist = [...ITALIAN, 'f8c5', 'c2c3'];
  const t = new Trainer(fakeLichess({ [`${keyAfter(hist)}|1000`]: [['Nf6', 'g8f6', 5]] }), fakeEngine());
  assert.match((await t.position({ line: ITALIAN, side: 'white', band: 1000, history: hist })).end, /rarely reach/);
  assert.match((await t.position({ line: ITALIAN, side: 'white', band: 1000, history: hist, extra: 2 })).end, /End of the line/);
});

test('bad input', async () => {
  const t = new Trainer(fakeLichess({}), fakeEngine());
  await assert.rejects(t.position({ line: ITALIAN, side: 'white', band: 1100, history: [] }), /band/);
  await assert.rejects(t.position({ line: ITALIAN, side: 'red', band: 1000, history: [] }), /side/);
  await assert.rejects(t.position({ line: ITALIAN, side: 'white', band: 1000, history: ['e2e5'] }), /illegal move e2e5/);
});

const TSV = ['eco\tname\tpgn', 'C50\tItalian Game\t1. e4 e5 2. Nf3 Nc6 3. Bc4',
  'C57\tItalian Game: Two Knights Defense, Fried Liver Attack\t1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. Ng5 d5 5. exd5 Nxd5 6. Nxf7',
  'B20\tSicilian Defense\t1. e4 c5', ''].join('\n');

test('the opening list: popular, or a search of the tree', async () => {
  const pop = openings('');
  assert.equal(pop[0].name, 'Italian Game');
  assert.deepEqual(pop[0].uci, ITALIAN);
  assert.deepEqual(pop[0].san, ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4']);
  const { loadTree } = await import('../core/opening-tree.js');
  loadTree(bookTree([TSV])); resetNamed();
  const hits = openings('fried liver');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].uci.length, 11);
  assert.equal(hits[0].side, 'white');
  assert.deepEqual(openings('sicilian').map(o => [o.name, o.side]), [['Sicilian Defense', 'black']]);
  resetNamed();
});

function reply(status, body = {}) {
  return { status, ok: status >= 200 && status < 300, async json() { return body; } };
}

test('the explorer client: token header, shape, cache, errors', async () => {
  const calls = [];
  let answer = reply(200, { white: 60, draws: 10, black: 30, moves: [
    { uci: 'e7e5', san: 'e5', white: 30, draws: 5, black: 15, averageRating: 1100 },
    { uci: 'c7c5', san: 'c5', white: 30, draws: 5, black: 15 }] });
  let token = 'lip_test', now = 1000;
  const ex = new LichessExplorer({ fetch: async (url, init) => { calls.push([url, init]); return answer; }, token: async () => token, now: () => now });
  const f = fen(boardAfter(['e2e4']));
  const out = await ex.moves(f, [1000]);
  assert.equal(out.total, 100);
  assert.equal(out.moves[0].share, 0.5);
  assert.equal(calls[0][1].headers.Authorization, 'Bearer lip_test');
  const u = new URL(calls[0][0]);
  assert.equal(u.searchParams.get('ratings'), '1000');
  assert.equal(u.searchParams.get('speeds'), 'blitz,rapid,classical');
  await ex.moves(f, [1000]);
  assert.equal(calls.length, 1, 'cached');
  assert.deepEqual(shape({}), { total: 0, moves: [], opening: null });
  assert.equal(await ex.hasToken(), true);

  token = null;
  assert.equal(await ex.hasToken(), false);
  await assert.rejects(ex.moves(f, [1200]), NoToken);
  token = 'lip_bad'; answer = reply(401);
  await assert.rejects(ex.moves(f, [1200]), NoToken);
  answer = reply(429);
  await assert.rejects(ex.moves(f, [1200]), /slow down; try again in a minute/);
  await assert.rejects(ex.moves(f, [1200]), /try again in 60 s/);
  now += 61_000; answer = reply(500);
  await assert.rejects(ex.moves(f, [1200]), ExplorerError);
});

async function withRouter(fn, lichess, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'blundr-routes-trainer-'));
  setBook([]);
  const store = new Store(nodeSqlite(dir)), files = memoryFiles();
  const env = { store, files, profiles: new Profiles(files, store), openingTree: async () => bookTree([TSV]), lichessExplorer: lichess, trainerEngine: fakeEngine(), ...extra };
  const pool = { size: 1, name: 'none', async load() {}, async search() { throw new Error('no engine here'); } };
  try {
    const router = await serve({ env, pool, nodes: 1, scan: false });
    const ask = async (method, path, body) => {
      const out = await router.handle(method, path, body === undefined ? '' : JSON.stringify(body), body === undefined ? null : 'application/json');
      return { status: out.status, body: JSON.parse(out.body) };
    };
    await fn(ask, env);
  } finally {
    resetNamed();
    await store.close();      // Windows can't delete a database file that is still open
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the routes', async () => {
  const hist = ITALIAN.slice(0, 1);
  const lichess = { ...fakeLichess({ [`${keyAfter(hist)}|1200`]: [['c5', 'c7c5', 60], ['e5', 'e7e5', 40]] }), checked: [],
    async check(t) { if (t !== 'lip_good_token') throw new NoToken('Lichess refused the API token'); this.checked.push(t); } };
  await withRouter(async (ask, env) => {
    let r = await ask('GET', '/api/trainer/openings');
    assert.equal(r.body.openings[0].name, 'Italian Game');
    r = await ask('GET', '/api/trainer/openings?q=italian');
    assert.deepEqual(r.body.openings.map(o => o.name), ['Italian Game', 'Italian Game: Two Knights Defense, Fried Liver Attack']);

    assert.deepEqual((await ask('GET', '/api/trainer/token')).body, { set: false });
    assert.equal((await ask('POST', '/api/trainer/token', { token: 'no way!' })).status, 400);
    r = await ask('POST', '/api/trainer/token', { token: 'lip_wrong_token' });
    assert.deepEqual([r.status, r.body.error], [400, 'Lichess refused the API token']);
    assert.equal((await ask('POST', '/api/trainer/token', { token: 'lip_good_token' })).status, 200);
    assert.equal(await env.files.readText(TOKEN_FILE), 'lip_good_token');
    assert.deepEqual(await loadSettings(env.files), {}, 'not in settings.json, which the page mirrors into localStorage');
    assert.deepEqual((await ask('GET', '/api/trainer/token')).body, { set: true });

    r = await ask('POST', '/api/trainer/position', { line: ITALIAN, side: 'white', band: 1200, history: hist });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.replies.map(x => x.san), ['c5', 'e5']);
    assert.equal(r.body.forced, 'e7e5');
    r = await ask('POST', '/api/trainer/position', { line: ITALIAN, side: 'white', band: 1200, history: ['e2e5'] });
    assert.equal(r.status, 400);
    r = await ask('POST', '/api/trainer/position', { line: 'e2e4', side: 'white', band: 1200, history: [] });
    assert.equal(r.status, 400);

    await ask('POST', '/api/trainer/token', { token: '' });
    assert.deepEqual((await ask('GET', '/api/trainer/token')).body, { set: false });
    assert.equal((await ask('GET', '/api/trainer/nothing')).status, 404);
  }, lichess);
});

test('the routes: no token, Lichess down', async () => {
  const lichess = { async moves() { throw new NoToken('no Lichess API token set'); } };
  await withRouter(async ask => {
    const r = await ask('POST', '/api/trainer/position', { line: ITALIAN, side: 'black', band: 1000, history: [] });
    assert.deepEqual([r.status, r.body.need_token], [401, true]);
  }, lichess);
  await withRouter(async ask => {
    const r = await ask('POST', '/api/trainer/position', { line: ITALIAN, side: 'black', band: 1000, history: [] });
    assert.equal(r.status, 502);
  }, { async moves() { throw new ExplorerError('the Lichess explorer answered 503'); } });
});

test('off the line, equally good moves are accepted too (MultiPV lines within 2 win %)', async () => {
  const hist = [...ITALIAN, 'f8c5'], k = keyAfter(hist);
  const eng = {
    nodes: 1,
    async evaluate() {
      const rank = (move, cp) => ({ move, eval_cp: cp, mate_in: null, pv: [move, 'g8f6'] });
      return [{ nodes: 1, eval_cp: 30, mate_in: null, best_move: 'c2c3', pv: ['c2c3'] }, [rank('c2c3', 30), rank('e1h1', 25), rank('d2d4', -150)]];
    },
  };
  const out = await new Trainer(fakeLichess({ [`${k}|${STRONG.join(',')}`]: [['c3', 'c2c3', 900]] }), eng)
    .position({ line: ITALIAN, side: 'white', band: 1000, history: hist });
  assert.equal(out.expected.san, 'c3');
  assert.deepEqual(out.expected.also, [{ uci: 'e1g1', san: 'O-O' }], 'castling within 2 %, d4 far worse');
  // on the line there is one answer: the line is what's being learned
  const book = await new Trainer(fakeLichess({}), eng).position({ line: ITALIAN, side: 'white', band: 1000, history: ITALIAN.slice(0, 2) });
  assert.equal(book.expected.also, undefined);
});

// --- the built-in data (opening-trees.js): drills that need no Lichess token ---

const ucisAfter = (...parts) => parts.flat();
const BC5 = [...ITALIAN, 'f8c5'], C3 = [...BC5, 'c2c3'], NF6 = [...C3, 'g8f6'], D3 = [...NF6, 'd2d3'];

/** A tree file of an opening's: positions = [[ucis, [[uci, games]], total?]] (a total with no moves: a stub), white
 * wins them all. */
function treeFile(meta, positions) {
  const list = positions.map(([ucis, moves, stub]) => {
    const [hi, lo] = hash64(fenKey(fen(boardAfter(ucis))));
    const total = stub ?? moves.reduce((a, m) => a + m[1], 0);
    return { hi, lo, white: total, draws: 0, black: 0, moves: moves.map(([u, g]) => ({ move: encodeMove(u), white: g, draws: 0, black: 0, avg: 1200 })) };
  }).sort((a, b) => a.hi - b.hi || a.lo - b.lo);
  return gzipSync(encodeTree(meta, list));
}

/** Italian Game for white: band 1200 (replies, ply under 8) and strong (white's moves off the line). The Danish
 * Gambit is listed but a gambit the build dropped (Evans) is not. `positions` replaces the band file's. */
function italianTrees({ missing = false, positions = null } = {}) {
  const meta = (file, side) => ({ id: 'w-italian-game', file, side_to_move: side, max_ply: 8 });
  const band = treeFile(meta('1200', 'black'), positions ?? [
    [['e2e4'], [['e7e5', 70], ['c7c5', 30]]],
    [ITALIAN.slice(0, 3), [['b8c6', 60], ['d7d6', 25], ['g8f6', 15]]],
    [ITALIAN, [['f8c5', 50], ['g8f6', 50]]],
    [C3, [['g8f6', 80], ['d7d6', 20]]],
  ]);
  const strong = treeFile(meta('strong', 'white'), [[BC5, [['c2c3', 60], ['d2d3', 40]]]]);
  const file = { file: 'x', positions: 1, bytes: 1, sha256: '' };
  const index = { openings: [
    { id: 'w-italian-game', name: 'Italian Game', side: 'white', uci: ITALIAN, max_ply: 8,
      files: { 1200: { ...file, file: 'i.1200.bin' }, strong: { ...file, file: 'i.strong.bin' } } },
    { id: 'w-danish', name: 'Danish Gambit', side: 'white', uci: GAMBITS[0].uci, max_ply: 8, files: { 1200: { ...file, file: 'd.1200.bin' } } },
  ] };
  const files = { 'i.1200.bin': band, 'i.strong.bin': strong };
  return new OpeningTrees({ index: async () => index, read: async rel => { if (missing) throw new Error('offline'); return files[rel] ?? null; } });
}

const post = (ask, history, over = {}) => ask('POST', '/api/trainer/position', { line: ITALIAN, side: 'white', band: 1200, history, ...over });

test('with built-in data and no token, a drill runs on the data alone, and the engine plays on past it', async () => {
  const lichess = { calls: [], async moves(f, r) { this.calls.push(r.join(',')); throw new NoToken('no Lichess API token set'); } };
  await withRouter(async ask => {
    let r = await post(ask, ITALIAN.slice(0, 1));
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.replies.map(x => [x.san, x.share]), [['e5', 0.7], ['c5', 0.3]]);
    r = await post(ask, ITALIAN, { stay_in_book: false });
    assert.deepEqual(r.body.replies.map(x => x.san), ['Bc5', 'Nf6']);
    r = await post(ask, BC5);
    assert.deepEqual([r.status, r.body.expected.san, r.body.expected.source, r.body.expected.covered], [200, 'c3', 'popular', undefined]);
    r = await post(ask, C3);
    assert.deepEqual(r.body.replies.map(x => x.san), ['Nf6', 'd6']);
    assert.equal(r.body.note, undefined);
    assert.deepEqual(lichess.calls, [], 'Lichess was not asked, token or not');
    // ply 9 is past the file's max_ply (8): as far as the data goes
    r = await post(ask, NF6);
    assert.equal(r.body.mine, true);
    assert.equal(r.body.expected.source, 'engine', 'my move past the data is the engine\'s');
    r = await post(ask, D3);
    assert.deepEqual([r.status, r.body.end, r.body.games], [200, null, 0]);
    const best = uciOf(legalMoves(boardAfter(D3))[0]);        // the fake engine's best: the first legal move
    assert.deepEqual(r.body.replies.map(x => [x.uci, x.source, x.games]), [[best, 'engine', 0]], 'one reply, the engine\'s');
    assert.equal(r.body.note, 'No games at this level from here: the engine replies.');
    assert.deepEqual(lichess.calls, [STRONG.join(','), '1200'], 'only the positions past the data asked, and refused for want of a token');
    // and on to line + extra
    r = await post(ask, [...D3, best], { extra: 2 });
    assert.match(r.body.end, /End of the line/);
  }, lichess, { openingTrees: italianTrees() });
});

test('no token: a position the data has too few games for gets the engine\'s reply too, in Learn mode as in Test', async () => {
  const lichess = { async moves() { throw new NoToken('no Lichess API token set'); } };
  const positions = [[ITALIAN, [['f8c5', 50], ['g8f6', 50]]], [C3, [], 12]];
  await withRouter(async ask => {
    for (const stay of [true, false]) {
      const r = await post(ask, C3, { stay_in_book: stay });
      assert.deepEqual([r.body.end, r.body.games, r.body.replies.length, r.body.replies[0].source], [null, 12, 1, 'engine']);
      assert.equal(r.body.note, 'Only 12 games at this level from here: the engine replies.');
    }
    // on the line in Learn mode the line's move is still forced, data or not
    const r = await post(ask, ITALIAN.slice(0, 1));
    assert.deepEqual([r.body.forced, r.body.replies.map(x => [x.uci, x.source])], ['e7e5', [['e7e5', undefined]]]);
  }, lichess, { openingTrees: italianTrees({ positions }) });
});

/** c3 best, O-O within 2 win %, d4 far worse: in every position. */
const multiPv = {
  nodes: 1,
  async evaluate() {
    const rank = (move, cp) => ({ move, eval_cp: cp, mate_in: null, pv: [move, 'g8f6'] });
    return [{ nodes: 1, eval_cp: 30, mate_in: null, best_move: 'c2c3', pv: ['c2c3'] }, [rank('c2c3', 30), rank('e1h1', 25), rank('d2d4', -150)]];
  },
};

test('no token: when my move leads past the data, an equally good move the data covers is played instead', async () => {
  const lichess = { async moves() { throw new NoToken('no Lichess API token set'); } };
  // the band file has the position after O-O, not after c3
  const positions = [[ITALIAN, [['f8c5', 50], ['g8f6', 50]]], [[...BC5, 'e1g1'], [['g8f6', 80], ['d7d6', 20]]], [C3, [], 5]];
  await withRouter(async ask => {
    const r = await post(ask, BC5);
    assert.deepEqual([r.body.expected.uci, r.body.expected.san, r.body.expected.source, r.body.expected.covered], ['e1g1', 'O-O', 'engine', true]);
    assert.deepEqual(r.body.expected.also, [{ uci: 'c2c3', san: 'c3' }], 'the strong players\' c3 is still right');
    assert.deepEqual(r.body.expected.strong.map(x => x.san), ['c3', 'd3']);
  }, lichess, { openingTrees: italianTrees({ positions }), trainerEngine: multiPv });
  // no equally good move leads into the data: the move stays
  await withRouter(async ask => {
    const r = await post(ask, BC5);
    assert.deepEqual([r.body.expected.san, r.body.expected.source, r.body.expected.covered], ['c3', 'popular', undefined]);
    assert.deepEqual(r.body.expected.also, [{ uci: 'e1g1', san: 'O-O' }]);
  }, lichess, { openingTrees: italianTrees({ positions: positions.slice(0, 1) }), trainerEngine: multiPv });
});

test('with a token, a drill goes on past the built-in data with what Lichess says', async () => {
  const lichess = { ...fakeLichess({ [`${keyAfter(D3)}|1200`]: [['d6', 'd7d6', 50], ['O-O', 'e8h8', 50]] }), hasToken: async () => true };
  await withRouter(async ask => {
    const r = await post(ask, D3);
    assert.equal(r.status, 200);
    assert.equal(r.body.end, null);
    assert.deepEqual(r.body.replies.map(x => x.san), ['d6', 'O-O']);
    assert.deepEqual(lichess.asked, [[keyAfter(D3), '1200']]);
    lichess.asked.length = 0;
    await post(ask, C3);                        // inside the data: from the data, not Lichess
    assert.deepEqual(lichess.asked, []);
  }, lichess, { openingTrees: italianTrees() });
  // nothing else changes: no move swapped for one the data covers, a position with too few games ends the line
  const positions = [[ITALIAN, [['f8c5', 50], ['g8f6', 50]]], [[...BC5, 'e1g1'], [['g8f6', 80], ['d7d6', 20]]], [C3, [], 12]];
  await withRouter(async ask => {
    let r = await post(ask, BC5);
    assert.deepEqual([r.body.expected.san, r.body.expected.source, r.body.expected.covered], ['c3', 'popular', undefined]);
    r = await post(ask, C3, { stay_in_book: false });
    assert.match(r.body.end, /rarely reach this position \(12 games\)/);
    assert.equal(r.body.replies, undefined);
  }, lichess, { openingTrees: italianTrees({ positions }), trainerEngine: multiPv });
});

test('an opening with no data still needs a token; unreadable data needs one or says so', async () => {
  const none = { async moves() { throw new NoToken('no Lichess API token set'); } };
  await withRouter(async ask => {
    const r = await post(ask, [], { side: 'black' });       // the Italian for Black: no tree for it
    assert.deepEqual([r.status, r.body.need_token], [401, true]);
  }, none, { openingTrees: italianTrees() });
  await withRouter(async ask => {
    const r = await post(ask, ITALIAN.slice(0, 1));
    assert.equal(r.status, 502);
    assert.match(r.body.error, /Couldn't load this opening's data/);
  }, none, { openingTrees: italianTrees({ missing: true }) });
  const lichess = fakeLichess({ [`${keyAfter(ITALIAN.slice(0, 1))}|1200`]: [['e5', 'e7e5', 100]] });
  await withRouter(async ask => {
    const r = await post(ask, ITALIAN.slice(0, 1));
    assert.deepEqual([r.status, r.body.replies.map(x => x.san)], [200, ['e5']]);
  }, lichess, { openingTrees: italianTrees({ missing: true }) });
  assert.ok(new TreeMissing('x') instanceof Error);
});

test('the list says which openings have built-in data, and offers the gambits that have it as a group', async () => {
  const lichess = { async moves() { throw new NoToken('x'); } };
  await withRouter(async ask => {
    let r = await ask('GET', '/api/trainer/openings');
    const italian = r.body.openings.find(o => o.name === 'Italian Game');
    assert.equal(italian.tree, true);
    assert.equal(r.body.openings.find(o => o.name === 'Ruy Lopez').tree, false);
    // the Danish to 5.Bxb2, served by its tree, stands in for the plain one; a gambit the build dropped (Evans) isn't
    // offered
    assert.deepEqual(r.body.gambits.map(o => [o.name, o.side, o.tree]), [['Danish Gambit', 'white', true]], 'only the gambits in the index');
    assert.deepEqual(r.body.gambits[0].san, ['e4', 'e5', 'd4', 'exd4', 'c3', 'dxc3', 'Bc4', 'cxb2', 'Bxb2']);
    assert.deepEqual(Object.keys(r.body.gambits[0]).sort(), ['info', 'name', 'san', 'side', 'tree', 'uci']);
    assert.equal(r.body.openings.every(o => o.info && o.info.style), true, 'each says what it is');
    r = await ask('GET', '/api/trainer/openings?q=italian');
    assert.deepEqual(r.body.openings.map(o => [o.name, o.tree]), [['Italian Game', true], ['Italian Game: Two Knights Defense, Fried Liver Attack', false]]);
    assert.deepEqual(r.body.gambits, []);
  }, lichess, { openingTrees: italianTrees() });
  await withRouter(async ask => {
    const r = await ask('GET', '/api/trainer/openings');
    assert.deepEqual([r.body.openings.every(o => o.tree === false), r.body.gambits], [true, []], 'a build without data');
  }, lichess);
});

// --- the Danish to 5.Bxb2 (TREE_VARIANTS), served by the Danish Gambit's tree ---

const DANISH = GAMBITS.find(g => g.name === 'Danish Gambit').uci;      // the built (and searchable) line, to 3.c3
const THREE = TREE_VARIANTS.find(v => v.name === 'Danish Gambit').uci;   // the offered one, to 5.Bxb2
const TWO = [...DANISH, 'd4c3', 'b1c3'];
const BC4 = THREE.slice(0, 7);

/** The Danish for white at band 1000 (black to move) and strong (white to move), as the build makes it. */
function danishTrees() {
  const meta = (file, side) => ({ id: 'w-danish-gambit', file, side_to_move: side, max_ply: 15 });
  const band = treeFile(meta('1000', 'black'), [
    [['e2e4'], [['e7e5', 60], ['c7c5', 40]]],
    [DANISH, [['d4c3', 70], ['d7d5', 30], ['g8f6', 3]]],
    [BC4, [['c3b2', 60], ['d7d6', 20], ['g8f6', 20]]],
    [THREE, [['g8f6', 50], ['f8b4', 50]]],
    [TWO, [['b8c6', 70], ['d7d6', 30]]],
  ]);
  const strong = treeFile(meta('strong', 'white'), [[[...DANISH, 'd7d5'], [['e4d5', 80], ['d1d4', 20]]], [[...BC4, 'd7d6'], [['b1c3', 60], ['b2c3', 40]]]]);
  const file = { file: 'x', positions: 1, bytes: 1, sha256: '' };
  const index = { openings: [{ id: 'w-danish-gambit', name: 'Danish Gambit', side: 'white', uci: DANISH, max_ply: 15,
    files: { 1000: { ...file, file: 'd.1000.bin' }, strong: { ...file, file: 'd.strong.bin' } } }] };
  const files = { 'd.1000.bin': band, 'd.strong.bin': strong };
  return new OpeningTrees({ index: async () => index, read: async rel => files[rel] ?? null });
}

test('the Danish variant replays, extends a built opening of the same side, and takes no mask bit', () => {
  for (const v of TREE_VARIANTS) {
    replay(v.uci);
    const base = TREE_OPENINGS.find(o => o.uci.join(' ') === v.base.join(' '));
    assert.ok(base && base.side === v.side, v.name);
    assert.ok(v.uci.length > base.uci.length && base.uci.every((u, i) => v.uci[i] === u), `${v.name} extends ${base.name}`);
    // told apart from the built opening by line (the Danish's shares its name)
    assert.ok(!TREE_OPENINGS.some(o => o.uci.join(' ') === v.uci.join(' ')), `${v.name} is not built`);
  }
  // the mask bits follow this order: a change would misread every built file
  assert.deepEqual(TREE_OPENINGS.map(o => o.name), ['Italian Game', 'Scotch Game', 'Ruy Lopez', 'Scandinavian Defense: 3.Nc3',
    'Sicilian Defense: 2.Nf3', 'French Defense: Advance Variation', 'Caro-Kann Defense: Advance Variation', 'London System',
    "Queen's Gambit", 'Italian Game: Two Knights Defense', 'Scandinavian Defense', 'Sicilian Defense', 'French Defense',
    'Caro-Kann Defense', "Queen's Pawn Game: 1...d5", 'Danish Gambit', 'Evans Gambit', 'Scotch Gambit',
    'Two Knights: Knight Attack (Fried Liver)', 'Smith-Morra Gambit', "King's Gambit", 'Blackmar-Diemer Gambit',
    'Stafford Gambit', 'Englund Gambit', 'Albin Countergambit', 'Budapest Gambit', 'Traxler Counterattack']);
});

test("the Danish to 5.Bxb2 drills on the Danish's data with no token, Learn and Test", async () => {
  const lichess = { calls: [], async moves(f, r) { this.calls.push(r.join(',')); throw new NoToken('no Lichess API token set'); } };
  const at = (ask, line, history, over = {}) => ask('POST', '/api/trainer/position', { line, side: 'white', band: 1000, history, ...over });
  await withRouter(async ask => {
    // Learn, three pawns: 4...cxb2 is forced, then 5.Bxb2 is the book move
    let r = await at(ask, THREE, BC4);
    assert.deepEqual([r.status, r.body.forced, r.body.on_line], [200, 'c3b2', true]);
    assert.deepEqual(r.body.replies.map(x => x.san), ['cxb2', 'd6', 'Nf6']);
    r = await at(ask, THREE, THREE.slice(0, 8));
    assert.deepEqual([r.body.mine, r.body.expected.uci, r.body.expected.source], [true, 'c1b2', 'book']);
    // past the line: the replies after 5.Bxb2 from the same file
    r = await at(ask, THREE, THREE, { stay_in_book: false });
    assert.deepEqual(r.body.replies.map(x => x.san), ['Nf6', 'Bb4+']);
    // Test: they may leave the line, and the strong players' move answers 4...d6
    r = await at(ask, THREE, BC4, { stay_in_book: false });
    assert.equal(r.body.forced, null);
    assert.ok(r.body.replies.some(x => x.san === 'd6'));
    r = await at(ask, THREE, [...BC4, 'd7d6'], { stay_in_book: false });
    assert.deepEqual([r.body.expected.san, r.body.expected.source], ['Nxc3', 'popular']);
    r = await at(ask, THREE, [...DANISH, 'd7d5'], { stay_in_book: false });
    assert.deepEqual([r.body.expected.uci, r.body.expected.source], ['e4d5', 'popular']);
    // the plain Danish (a search's, to 3.c3) is its own opening, on the same data
    r = await at(ask, DANISH, DANISH.slice(0, 4));
    assert.deepEqual([r.body.expected.uci, r.body.expected.source], ['c2c3', 'book']);
    r = await at(ask, DANISH, DANISH, { stay_in_book: false });
    assert.deepEqual(r.body.replies.map(x => x.san), ['dxc3', 'd5']);
    assert.deepEqual(lichess.calls, [], 'Lichess never asked');
  }, lichess, { openingTrees: danishTrees() });
});

test("a line's own moves are right on the line, in Learn and Test, however the engine rates them (the Danish's sacrifices)", async () => {
  const D3 = [...DANISH, 'd4c3'];
  // the engine thinks every gambit move loses (and 3...d5 4.Bc4): Black (to move) +6 after each
  const losing = Object.fromEntries([THREE.slice(0, 7), THREE, DANISH, TWO, [...DANISH, 'd7d5', 'f1c4']].map(h => [keyAfter(h), 600]));
  const eng = fakeEngine(losing), lichess = fakeLichess({});
  const t = new Trainer(lichess, eng, danishTrees());
  // the offered Danish's 4.Bc4 and 5.Bxb2, the plain Danish's 3.c3, a line of one's own to 4.Nxc3 (from the explorer)
  for (const [line, history, move] of [[THREE, D3, 'f1c4'], [THREE, THREE.slice(0, 8), 'c1b2'], [DANISH, DANISH.slice(0, 4), 'c2c3'], [TWO, D3, 'b1c3']]) {
    for (const stayInBook of [true, false]) {
      const p = await t.position({ line, side: 'white', band: 1000, history, stayInBook });
      assert.deepEqual([p.expected.uci, p.expected.source], [move, 'book'], `${move} is the line's move`);
    }
    const j = await t.judge({ line, side: 'white', history, move });
    assert.deepEqual([j.ok, j.label, j.punish], [true, 'good', null], `${move} judged right`);
  }
  // off the line (Black left it with 3...d5) the engine judges again
  const off = await t.judge({ line: THREE, side: 'white', history: [...DANISH, 'd7d5'], move: 'f1c4' });
  assert.equal(off.ok, false);
  // Test: after 4.Bc4 Black's replies come from the data, cxb2 (the line's) the most played
  const r = await t.position({ line: THREE, side: 'white', band: 1000, history: THREE.slice(0, 7), stayInBook: false });
  assert.equal(r.forced, null);
  assert.deepEqual(r.replies.map(x => [x.san, x.share, !!x.line]), [['cxb2', 0.6, true], ['d6', 0.2, false], ['Nf6', 0.2, false]]);
});

test("past the line, a book move (strong players' choice) is taught and judged right however the engine rates it, short of a blunder", async () => {
  // the plain Danish (to 3.c3), past its line after 3...dxc3: strong players play Bc4 70%, the engine prefers Nxc3
  const D3 = [...DANISH, 'd4c3'], k = keyAfter(D3), strong = STRONG.join(',');
  const lichess = fakeLichess({ [`${k}|${strong}`]: [['Bc4', 'f1c4', 700], ['Nxc3', 'b1c3', 270], ['Nf3', 'g1f3', 30]] });
  // Black (to move) +1.5 after Bc4 and after Nf3: a mistake by the engine's count, under a blunder
  const eng = fakeEngine({ [keyAfter([...D3, 'f1c4'])]: 150, [keyAfter([...D3, 'g1f3'])]: 150 }, { [k]: 'b1c3' });
  const t = new Trainer(lichess, eng);
  const p = await t.position({ line: DANISH, side: 'white', band: 1000, history: D3, stayInBook: false });
  assert.deepEqual([p.expected.san, p.expected.source], ['Bc4', 'popular']);
  const j = await t.judge({ line: DANISH, side: 'white', history: D3, move: 'f1c4' });
  assert.deepEqual([j.ok, j.label, j.book, j.punish], [true, 'good', true, null]);
  // as bad by the engine but rare among strong players (3%): judged
  const rare = await t.judge({ line: DANISH, side: 'white', history: D3, move: 'g1f3' });
  assert.deepEqual([rare.ok, rare.book], [false, undefined]);
  assert.ok(rare.punish.length);
  // a book move that's a blunder by the engine's count is still judged
  const worse = new Trainer(lichess, fakeEngine({ [keyAfter([...D3, 'f1c4'])]: 900 }, { [k]: 'b1c3' }));
  assert.equal((await worse.judge({ line: DANISH, side: 'white', history: D3, move: 'f1c4' })).ok, false);
  // on a line that plays 4.Bc4, the book 4.Nxc3 the engine dislikes is no mistake either: fine, but not the line's
  const onLine = await new Trainer(lichess, fakeEngine({ [keyAfter([...D3, 'b1c3'])]: 150 })).judge({ line: THREE, side: 'white', history: D3, move: 'b1c3' });
  assert.deepEqual([onLine.ok, onLine.line_move_ok, onLine.label, onLine.book, onLine.punish], [false, true, 'good', true, null]);
});

test('a move the engine dislikes is taught only when most strong players choose it', async () => {
  const D3 = [...DANISH, 'd4c3'], k = keyAfter(D3), strong = STRONG.join(',');
  const eng = fakeEngine({ [keyAfter([...D3, 'f1c4'])]: 150 }, { [k]: 'b1c3' });
  const at = async share => {
    const t = new Trainer(fakeLichess({ [`${k}|${strong}`]: [['Bc4', 'f1c4', share], ['Nxc3', 'b1c3', 100 - share]] }), eng);
    return [await t.position({ line: DANISH, side: 'white', band: 1000, history: D3, stayInBook: false }), await t.judge({ line: DANISH, side: 'white', history: D3, move: 'f1c4' })];
  };
  const [p, j] = await at(48);
  assert.deepEqual([p.expected.san, p.expected.source], ['Nxc3', 'engine']);
  assert.deepEqual([j.ok, j.book], [true, true]);          // still a book move: no mistake to play it
  assert.equal((await at(50))[0].expected.san, 'Bc4');
});

test('a move only a deep search sees through is neither taught nor judged right (Fried Liver, 4...Bc5 5.Nxf7: 9.c3)', async () => {
  const FRIED = 'e2e4 e7e5 g1f3 b8c6 f1c4 g8f6 f3g5'.split(' ');
  const hist = [...FRIED, ...'f8c5 g5f7 c5f2 e1f1 d8e7 f7h8 d7d5 e4d5 c6d4'.split(' ')], k = keyAfter(hist);
  // the games there, and the trainer's own search: 9.d6 +1.34, 9.c3 +0.41. With 5M nodes 9.c3 is -4.8
  const lichess = fakeLichess({ [`${k}|${STRONG.join(',')}`]: [['c3', 'c2c3', 51], ['d6', 'd5d6', 17], ['h3', 'h2h3', 38]] });
  const live = best => new Trainer(lichess, fakeEngine({ [k]: 134, [keyAfter(hist.slice(0, -1))]: -134, [keyAfter([...hist, 'c2c3'])]: -41, [keyAfter([...hist, 'd5d6'])]: -134 }, { [k]: best }));
  // whichever of them a search happens to put first
  for (const best of ['d5d6', 'c2c3']) {
    const p = await live(best).position({ line: FRIED, side: 'white', band: 1200, history: hist, stayInBook: false });
    assert.deepEqual([p.expected.san, p.expected.source, (p.expected.also ?? []).map(x => x.san)], ['d6', 'engine', []]);
  }
  const j = await live('d5d6').judge({ line: FRIED, side: 'white', history: hist, move: 'c2c3' });
  assert.deepEqual([j.ok, j.label, j.book], [false, 'blunder', undefined]);
  assert.equal((await live('c2c3').judge({ line: FRIED, side: 'white', history: hist, move: 'd5d6' })).ok, true);
});

test('a listed deep mistake is not taught however many strong players choose it (Fried Liver, 4...Bc5: 5.Bxf7+, not 5.Nxf7)', async () => {
  const FRIED = 'e2e4 e7e5 g1f3 b8c6 f1c4 g8f6 f3g5'.split(' '), hist = [...FRIED, 'f8c5'], k = keyAfter(hist);
  const lichess = fakeLichess({ [`${k}|${STRONG.join(',')}`]: [['Nxf7', 'g5f7', 70], ['Bxf7+', 'c4f7', 30]] });
  // the trainer's own search likes 5.Nxf7 best; 4...Bc5 a mistake or not, the answer is the same
  for (const before of [0, -90]) {
    const t = () => new Trainer(lichess, fakeEngine({ [k]: 90, [keyAfter(FRIED)]: before, [keyAfter([...hist, 'g5f7'])]: -90, [keyAfter([...hist, 'c4f7'])]: -80 }, { [k]: 'g5f7' }));
    const p = await t().position({ line: FRIED, side: 'white', band: 1200, history: hist, stayInBook: false });
    assert.equal(p.expected.san, 'Bxf7+');
    assert.ok(!(p.expected.also ?? []).some(x => x.uci === 'g5f7'));
    const right = await t().judge({ line: FRIED, side: 'white', history: hist, move: 'c4f7' });
    assert.deepEqual([right.ok, right.loss, right.label], [true, 0, 'good']);
    const wrong = await t().judge({ line: FRIED, side: 'white', history: hist, move: 'g5f7' });       // a book move, and refuted
    assert.deepEqual([wrong.ok, wrong.book], [false, undefined]);
    assert.notEqual(wrong.label, 'good');
  }
});

test('the list of deep mistakes: legal moves, each with a better one, and small', () => {
  for (const [key, { best, loses }] of Object.entries(DEEP_MISTAKES)) {
    const ucis = legalMoves(boardFromFen(key + ' 0 1')).map(uciOf);
    assert.equal(fenKey(fen(boardFromFen(key + ' 0 1'))), key);
    for (const u of [best, ...Object.keys(loses)]) assert.ok(ucis.includes(u), `${u} in ${key}`);
    assert.ok(!loses[best] && Object.values(loses).every(l => l >= POPULAR_OK && l <= 100), key);
  }
  assert.ok(JSON.stringify(DEEP_MISTAKES).length < 50_000);
});

test("Learn's declines: the band's replies off the line at each of their moves on it, from the data with no token", async () => {
  const lichess = { calls: [], async moves(f, r) { this.calls.push(r.join(',')); throw new NoToken('no Lichess API token set'); } };
  // the engine agrees with the line's moves, except after 4.Bc4, where it answers 4...d5 (not in the data)
  const eng = () => fakeEngine({}, { [keyAfter(THREE.slice(0, 3))]: 'e5d4', [keyAfter(DANISH)]: 'd4c3', [keyAfter(BC4)]: 'd7d5' });
  const t = new Trainer(lichess, eng(), danishTrees());
  // 3...d5 (30 of 103), 4...d6 and 4...Nf6; not the line's moves, not 3...Nf6 (under 5%), nothing where the data has none,
  // nothing at their first move (another opening, not a decline); and the engine's 4...d5, however rare
  const d = await t.declines({ line: THREE, side: 'white', band: 1000 });
  assert.deepEqual(d.map(x => [x.ply, x.uci, x.san, x.share, !!x.engine]),
    [[5, 'd7d5', 'd5', 0.291, false], [7, 'd7d6', 'd6', 0.2, false], [7, 'g8f6', 'Nf6', 0.2, false], [7, 'd7d5', 'd5', 0, true]]);
  // the engine's answer the band plays too: listed once, from the data
  const once = await new Trainer(lichess, fakeEngine({}, { [keyAfter(THREE.slice(0, 3))]: 'e5d4', [keyAfter(DANISH)]: 'd7d5', [keyAfter(BC4)]: 'c3b2' }), danishTrees())
    .declines({ line: THREE, side: 'white', band: 1000 });
  assert.deepEqual(once.map(x => [x.ply, x.san, !!x.engine]), [[5, 'd5', false], [7, 'd6', false], [7, 'Nf6', false]]);
  assert.deepEqual((await t.declines({ line: THREE, side: 'white', band: 1200 })).map(x => [x.ply, x.san, x.engine]), [[7, 'd5', true]],
    'no file for the band, no token: only the engine\'s answer');
  await assert.rejects(t.declines({ line: THREE, side: 'white', band: 1234 }), /band/);
  // the engine crashing on a position loses that one answer, not the band's declines
  const crashy = fakeEngine();
  crashy.evaluate = async () => { throw new NoEvalError('crash'); };
  assert.deepEqual((await new Trainer(lichess, crashy, danishTrees()).declines({ line: THREE, side: 'white', band: 1000 })).map(x => x.san), ['d5', 'd6', 'Nf6']);
  // no data and no token: not an error, the engine's answers only
  assert.ok((await new Trainer(lichess, fakeEngine()).declines({ line: ITALIAN, side: 'white', band: 1000 })).every(x => x.engine && x.share === 0));
  await withRouter(async ask => {
    let r = await ask('POST', '/api/trainer/declines', { line: THREE, side: 'white', band: 1000 });
    assert.deepEqual([r.status, r.body.declines.filter(x => !x.engine).length], [200, 3]);
    r = await ask('POST', '/api/trainer/declines', { line: 'x', side: 'white', band: 1000 });
    assert.equal(r.status, 400);
  }, lichess, { openingTrees: danishTrees() });
});

// --- Test mode's judge, Keep playing, the work ahead ---

/** key → {cp (side to move), pv}: every other position level, its first legal move best. MultiPV lines: `ranks`
 * (key → [[uci, cp]]), none elsewhere. */
function lineEngine(pos = {}, ranks = {}) {
  const asked = [];
  return {
    asked,
    async evaluate(board) {
      const key = fenKey(fen(board)), p = pos[key] ?? {};
      asked.push(key);
      const best = p.pv?.[0] ?? uciOf(legalMoves(board)[0]);
      return [{ nodes: 1, eval_cp: p.cp ?? 0, mate_in: p.mate ?? null, best_move: best, pv: p.pv ?? [best] },
              (ranks[key] ?? []).map(([move, cp], i) => ({ rank: i + 1, move, eval_cp: cp, mate_in: null, pv: [move] }))];
    },
  };
}

test('judge: a fine move off the line\'s, a punished blunder, an equally good move off the line', async () => {
  const two = ITALIAN.slice(0, 2), four = ITALIAN.slice(0, 4);
  // Nxe5?? Nxe5: a knight for a pawn, the engine's line goes on d4 Nc6 (no capture after it)
  const eng = lineEngine({ [keyAfter([...four, 'f3e5'])]: { cp: 250, pv: ['c6e5', 'd2d4', 'e5c6', 'f1d3'] } });
  const t = new Trainer(fakeLichess({}), eng);
  let j = await t.judge({ line: ITALIAN, side: 'white', history: two, move: 'b1c3' });
  assert.deepEqual([j.label, j.line_move_ok, j.ok, j.punish], ['good', true, false, null]);
  j = await t.judge({ line: ITALIAN, side: 'white', history: four, move: 'f3e5' });
  assert.deepEqual([j.san, j.label, j.line_move_ok, j.ok], ['Nxe5', 'blunder', false, false]);
  assert.deepEqual(j.punish.map(p => p.san), ['Nxe5', 'd4', 'Nc6']);
  assert.equal(j.cost, 'drops a knight for a pawn');
  // another line, still nothing taken back after it
  const eng2 = lineEngine({ [keyAfter([...four, 'f3e5'])]: { cp: 250, pv: ['c6e5', 'd2d4', 'e5c6', 'd4d5'] } });
  assert.match((await new Trainer(fakeLichess({}), eng2).judge({ line: ITALIAN, side: 'white', history: four, move: 'f3e5' })).cost, /^drops a knight for a pawn$/);
  // the line's next move takes back: no material claim, the win % instead
  const eng3 = lineEngine({ [keyAfter([...four, 'f3e5'])]: { cp: 250, pv: ['c6e5', 'd2d4', 'e5f3', 'd1f3'] } });
  assert.match((await new Trainer(fakeLichess({}), eng3).judge({ line: ITALIAN, side: 'white', history: four, move: 'f3e5' })).cost, /^gives away \d+% of your winning chances$/);
  // mate
  const eng4 = lineEngine({ [keyAfter([...four, 'f3e5'])]: { mate: 3, pv: ['c6e5', 'd2d4', 'e5c6'] } });
  assert.equal((await new Trainer(fakeLichess({}), eng4).judge({ line: ITALIAN, side: 'white', history: four, move: 'f3e5' })).cost, 'allows mate in 3');
  // off the line, a move the search's lines put within ALSO_OK: right; read off the lines, no search of its own
  const off = [...ITALIAN, 'f8c5'], eng5 = lineEngine({}, { [keyAfter(off)]: [['c2c3', 30], ['d2d3', 25]] });
  j = await new Trainer(fakeLichess({}), eng5).judge({ line: ITALIAN, side: 'white', history: off, move: 'd2d3' });
  assert.deepEqual([j.ok, j.line_move_ok, j.label], [true, false, 'good']);
  assert.deepEqual(eng5.asked, [keyAfter(off)]);
  // bad input
  await assert.rejects(t.judge({ line: ITALIAN, side: 'black', history: two, move: 'b1c3' }), /isn't your move/);
  await assert.rejects(t.judge({ line: ITALIAN, side: 'white', history: two, move: 'e2e5' }), /illegal move/);
});

test('Keep playing: extra goes up to the cap, which ends the drill for good', async () => {
  const shuffle = Array.from({ length: 15 }, () => ['g1f3', 'g8f6', 'f3g1', 'f6g8']).flat();
  const t = new Trainer(fakeLichess({}), fakeEngine());
  let p = await t.position({ line: ITALIAN, side: 'white', band: 1000, history: shuffle.slice(0, 20), extra: 10 });
  assert.equal(p.end_kind, 'extra');
  p = await t.position({ line: ITALIAN, side: 'white', band: 1000, history: shuffle, extra: 60 });
  assert.deepEqual([p.end_kind, /move 30/.test(p.end)], ['cap', true]);
  await withRouter(async ask => {
    // the route lets extra go past 30 now
    const r = await ask('POST', '/api/trainer/position', { line: ITALIAN, side: 'white', band: 1000, history: shuffle.slice(0, 40), extra: 40 });
    assert.equal(r.status, 200);
    assert.equal(r.body.end_kind, undefined);
  }, fakeLichess({}));
});

test('the judge and prefetch routes', async () => {
  const four = ITALIAN.slice(0, 4);
  await withRouter(async ask => {
    let r = await ask('POST', '/api/trainer/judge', { line: ITALIAN, side: 'white', band: 1000, history: four, move: 'b1c3' });
    assert.deepEqual([r.status, r.body.line_move_ok], [200, true]);
    r = await ask('POST', '/api/trainer/judge', { line: ITALIAN, side: 'white', band: 1000, history: four, move: 'b1b3' });
    assert.equal(r.status, 400);
    r = await ask('POST', '/api/trainer/prefetch', { line: ITALIAN, side: 'white', band: 1000, history: four, stay_in_book: false });
    assert.deepEqual([r.status, r.body], [200, { ok: true }]);
    r = await ask('POST', '/api/trainer/prefetch', { line: ITALIAN, side: 'white', band: 1000, history: ['e2e5'] });
    assert.equal(r.status, 400);
  }, fakeLichess({}));
});

test('prefetch: works out what the built-in data covers, and never asks Lichess (a token user, with or without data)', async () => {
  const calls = [];
  const lichess = { async moves(f, r) { calls.push(r.join(',')); return { total: 0, moves: [] }; }, hasToken: async () => true };
  const settle = () => new Promise(r => setTimeout(r, 50));
  // no built-in data for this opening: the work ahead stops where Lichess would be asked
  await withRouter(async ask => {
    const r = await ask('POST', '/api/trainer/prefetch', { line: ITALIAN, side: 'white', band: 1200, history: [], stay_in_book: false });
    assert.equal(r.status, 200);
    await settle();
    assert.deepEqual(calls, []);
  }, lichess);
  // built-in data: their turn after 1.e4 and your turns after their replies come from it, still no Lichess
  await withRouter(async ask => {
    await ask('POST', '/api/trainer/prefetch', { line: ITALIAN, side: 'white', band: 1200, history: [], stay_in_book: false });
    await settle();
    assert.deepEqual(calls, []);
  }, lichess, { openingTrees: italianTrees() });
});

test('the cost: like-for-like trades net out', () => {
  // the Scotch, 5.a3?: Nxd4 Qxd4 Nxe4, a knight each way and a pawn gone
  const before = boardFromFen('r1bqkb1r/pppp1ppp/2n2n2/8/3NP3/8/PPP2PPP/RNBQKB1R w KQkq - 0 1'), after = before.clone();
  push(after, parseUci(after, 'a2a3'));
  const shown = ['c6d4', 'd1d4', 'f6e4'].map(uci => ({ uci }));
  assert.equal(costText(before, after, { pv: ['c6d4', 'd1d4', 'f6e4', 'h2h3'] }, shown, 12), 'drops a pawn');
});
