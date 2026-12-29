// Each kind of claim, true and false; the text rule; the engine's thresholds with a made-up score; and the false texts
// the Danish lessons had until 2026-12-29, which the check has to reject.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { boardFromFen, copy, legalMoves, push, san } from '../../core/chess.js';
import { START_KEY } from '../../core/opening-tree.js';
import { prepare } from '../../server/guided-lines.js';
import { loadLessons } from '../../server/lessons/index.js';
import DANISH from '../../server/lessons/w-danish.js';
import { ClaimError, KINDS, prove } from './claims.js';
import { settle } from './engine.js';
import { checkSet } from './texts.js';

const START = START_KEY + ' 0 1';
/** The point after `moves` from a position. */
function point(fen, moves = '', side = 'white') {
  const boards = [boardFromFen(fen)], sans = moves.split(' ').filter(Boolean);
  for (const s of sans) {
    const b = copy(boards.at(-1)), m = legalMoves(b).find(x => san(b, x) === s);
    assert.ok(m, `${s} in ${fen}`);
    push(b, m);
    boards.push(b);
  }
  return { boards, sans, at: sans.length, home: Math.max(0, sans.length - 1), side, seen: { moves: new Set(), boards: [] } };
}
const tried = new Set();
const kind = c => c.split(' ').find(w => KINDS.includes(w));
const holds = (pt, ...cs) => { for (const c of cs) { tried.add(`${kind(c)} true`); const r = prove(c, pt); assert.ok(r.ok, `${c}: ${r.why}`); } };
const fails = (pt, ...cs) => { for (const c of cs) { tried.add(`${kind(c)} false`); assert.equal(prove(c, pt).ok, false, c); } };
const refused = (pt, ...cs) => { for (const c of cs) assert.throws(() => prove(c, pt), ClaimError, c); };

test('attacks and guards: what the piece could really do', () => {
  const p = point(START, 'e4 e5 Nf3 Nc6 Bc4 Nf6');
  holds(p, 'attacks Nf3 e5', 'attacks Bc4 f7', 'attacks f6 e4', 'guards Nc6 e5', 'guards Ke8 f7', 'only Ke8 guards f7', 'only Nc6 guards e5',
    'undefended e4', 'attacked e5 1', 'guarded e5 1', 'attacks Bc4 d5');
  fails(p, 'attacks Bc4 e5', 'attacks Nf3 e4', 'guards Nf3 e4', 'guards Bc4 f7', 'only Ke8 guards e5', 'undefended e5', 'attacked e5 2', 'guarded e5 0');
  refused(p, 'attacks Bf3 e5', 'attacks Nf4 e5', 'attacks f3', 'attacks x y', 'undefended d5', 'only guards e5', 'sees Nf3 e5', 'attacks Nf3 e9');
});

test('a piece pinned to its king guards and attacks along the pin only; its check still counts', () => {
  const p = point('4k3/4r3/8/3p4/8/4N3/8/R3K3 w - - 0 1');
  holds(p, 'pins Re7 e3 e1', 'attacks Re7 e3', 'undefended d5');
  holds(p, 'cannot Ne3 d5');
  fails(p, 'attacks Ne3 d5');
  const q = point('4k3/8/8/8/4r3/8/4R3/4K3 w - - 0 1');
  holds(q, 'attacks Re2 e4', 'attacks Re4 e2');
  fails(q, 'attacks Re2 a2');
  fails(point('4k3/4r3/8/8/2B5/4N3/8/4K3 w - - 0 1'), 'guards Ne3 c4', 'only Ne3 guards c4');
  holds(point('4k3/4r3/8/8/2B5/4N3/8/4K3 w - - 0 1'), 'undefended Bc4');
  // a pinned bishop's check is a check; a king attacks nothing that is guarded
  holds(point('k7/8/8/3b4/8/8/6B1/7K b - - 0 1'), 'attacks Bd5 g2');
  fails(point('4k3/8/8/3p4/4p3/4K3/8/8 w - - 0 1'), 'attacks Ke3 e4');
  holds(point('4k3/8/8/8/4p3/4K3/8/8 w - - 0 1'), 'attacks Ke3 e4', 'hangs e4');
});

test('pins, blocks and lines that open', () => {
  const p = point(START, 'd4 Nf6 c4 e6 Nc3 Bb4');
  holds(p, 'pins Bb4 c3 e1', 'attacks Bb4 c3', 'if e3 O-O Bd2: not pins Bb4 c3 e1');
  fails(p, 'pins Bb4 c3 b2', 'not pins Bb4 c3 e1');
  const q = point(START, 'e4 e5 Nf3 d6 d4 Bg4');
  holds(q, 'pins Bg4 f3 d1', 'attacks Bg4 f3');
  fails(q, 'opens Bg4 f3', 'cannot Nf3 e5');
  const r = point(START, 'd4 e6 c4 Bb4+ Bd2');
  holds(r, 'blocks Bd2 b4 e1', 'attacks Bb4 d2');
  fails(r, 'blocks Bd2 b4 c3', 'blocks d4 b4 e1');
  const s = point(START, 'e4');
  holds(s, 'opens Bf1 c4', 'opens Qd1 h5');
  fails(s, 'opens Bf1 g2', 'opens Bc1 d2', 'opens Bf1 h5');
  refused(s, 'opens Nb1 c3', 'pins Ng1 f3 e5');
  // what is behind must be worth more, or hang
  fails(point('4k3/4r1p1/5r2/8/8/8/1B6/4K3 w - - 0 1'), 'pins Bb2 f6 g7');
  holds(point('4k3/8/4p3/3n4/8/8/8/3QK3 b - - 0 1'), 'attacks Qd1 d5');
});

test('discovered attacks and checks', () => {
  const p = point('4k3/8/8/8/4N3/8/8/K3R3 w - - 0 1', 'Nc3+');
  holds(p, 'discovers Re1 e8', 'opens Re1 e5', 'check Re1', 'check');
  fails(p, 'check Nc3', 'mate');
  fails(point('4k3/8/8/8/4N3/8/8/K3R3 w - - 0 1', 'Nf6+'), 'opens Re1 a1');
  const q = point('3qk3/8/8/3N4/8/8/8/3RK3 w - - 0 1', 'Nb4');
  holds(q, 'discovers Rd1 d8');
  fails(q, 'discovers Rd1 d8 e1');
});

test('forks, and a forker that can simply be taken', () => {
  const p = point('r3k3/8/8/1N6/8/8/8/4K3 w - - 0 1', 'Nc7+');
  holds(p, 'fork Nc7 e8 a8', 'check Nc7');
  fails(point('r2qk3/8/8/1N6/8/8/8/4K3 w - - 0 1', 'Nc7+'), 'fork Nc7 e8 a8');
  // two pawns that are guarded are no fork
  fails(point('4k3/2p5/1p3p2/3N4/8/8/8/4K3 b - - 0 1'), 'fork Nd5 c7 b6');
});

test('check, mate, and what stops one', () => {
  const p = point(START, 'e4 e5 Bc4 Nc6 Qh5');
  holds(p, 'threat mate Qxf7', 'not check', 'if -- Qxf7: mate', 'attacked f7 2', 'attacks Qh5 e5');
  const q = point(START, 'e4 e5 Bc4 Nc6 Qh5 g6');
  holds(q, 'stops mate Qxf7', 'stops Qxf7', 'attacks g6 h5');
  fails(point(START, 'e4 e5 Bc4 Nc6 Qh5 Nf6'), 'stops mate Qxf7', 'mate');
  fails(point(START, 'e4 e5 Bc4 Nc6 Qh5 a6'), 'stops Qxf7');
  fails(point(START, 'e4 e5 Bc4 Nc6 Qh5 Qe7'), 'stops Qxe5+');
  fails(p, 'threat mate Qxe5');
  holds(point(START, 'f3 e5 g4 Qh4#', 'black'), 'mate', 'check Qh4');
  // in check nobody can pass
  refused(point(START, 'e4 e5 Qh5 Nc6 Qxf7+'), 'threat Qxe8', 'threat mate Qxe8', 'plan Qxe8');
});

test('hangs, safe, trapped, stuck', () => {
  const p = point(START, 'e4 e5 Nf3 d5');
  holds(p, 'hangs e5', 'hangs e4', 'safe Nf3', 'stuck Ra8');
  fails(p, 'hangs Nf3', 'safe e5', 'stuck Bf8', 'trapped Nf3');
  // guarded, and worth no more than what takes it: nothing hangs
  holds(point('4k3/8/4p3/3n4/8/4N3/8/4K3 w - - 0 1'), 'safe Nd5');
  // a queen in the corner: b8 is guarded, and the bishop's diagonal is shut
  holds(point('1n2k3/Q7/1p6/2b5/8/8/8/4K3 b - - 0 1'), 'safe Qa7');
  holds(point('r3k3/Q7/1p6/8/8/8/8/4K3 b - - 0 1'), 'hangs Qa7');
  // a bishop shut in by b6, attacked by the king, against one with a way out
  holds(point('8/B1k5/1pp5/8/8/8/8/4K3 w - - 0 1'), 'safe Ba7');
  holds(point('8/Bk6/1pp5/8/8/8/8/4K3 w - - 0 1'), 'trapped Ba7');
  fails(point('8/Bk6/2p5/8/8/8/8/4K3 w - - 0 1'), 'trapped Ba7');
});

test('en passant: the pawn can be taken, and the count sees it', () => {
  const p = point('4k3/3p4/8/4P3/8/8/8/4K3 b - - 0 1', 'd5');
  holds(p, 'attacks e5 d5', 'hangs d5', 'if exd6: wins pawn', 'if exd6: material +1 pawn');
  fails(point('4k3/8/3p4/4P3/8/8/8/4K3 b - - 0 1', 'd5'), 'attacks e5 d5', 'hangs d5');
});

test('promotion, castling and the open file', () => {
  const p = point('4k3/P7/8/8/8/8/8/4K2R w K - 0 1', 'a8=Q+');
  holds(p, 'wins queen for pawn', 'material +queen +rook', 'check Qa8', 'castling white', 'open file a');
  fails(p, 'wins queen', 'castling black', 'material even', 'material +queen');
  const q = point('4k3/8/8/8/8/8/8/4K2R w K - 0 1', 'O-O');
  holds(q, 'not castling white', 'attacks Rf1 f8', 'legal Kd7');
  fails(q, 'castling white', 'legal Kf8', 'legal O-O');
  fails(point(START), 'open file e');
  refused(q, 'legal Ke9', 'castling red', 'open e');
  holds(point('4k2r/8/8/8/8/8/8/4KB2 b k - 0 1', 'O-O', 'black'), 'attacks Rf8 f1', 'safe Kg8');
});

test('material and what is won, to the line\'s end, with nothing left to take back', () => {
  const p = point(START, 'e4 d5 exd5 Qxd5 Nc3 Qa5');
  holds(p, 'material even', 'legal d4');
  fails(p, 'wins pawn since 2.exd5', 'material +pawn', 'wins knight', 'they win pawn');
  const open = point(START, 'e4 d5 exd5');
  fails(open, 'wins pawn');                                                // Qxd5 takes it back
  assert.match(prove('wins pawn', open).why, /Qxd5 takes some back/);
  // a knight up is a knight up with the bishops uneven, but the piece named must have been taken
  const q = point('4k3/8/8/3n4/8/8/6B1/4K3 w - - 0 1', 'Bxd5');
  holds(q, 'wins knight', 'material +bishop', 'material +knight');
  fails(q, 'wins bishop');
  holds(point('4k3/8/8/8/3p4/4P3/8/4K3 b - - 0 1', 'dxe3'), 'they win pawn');
  refused(q, 'wins horse', 'wins', 'wins knight since 4.Nf3');
});

test('moves: numbered from the line, unnumbered from here; before, at, if and every reply', () => {
  const p = point(START, 'e4 e5 Nf3 Nc6 Bb5');
  holds(p, 'attacks Bb5 c6', 'before: guards Nc6 e5', 'at 2.Nf3: undefended e5', 'if a6 Bxc6 dxc6 Nxe5: attacks Ne5 f7',
    'if 2...d6 3.d4: attacks d4 e5', 'before: legal Bb5', 'not legal Nxe5');
  assert.ok(p.seen.moves.has('3 d6') && p.seen.moves.has('5 a6') && !p.seen.moves.has('3 a6'));
  fails(p, 'every reply: attacks Bb5 d7');
  refused(p, 'if 2...d6 4.d4: attacks d4 e5', 'at Nf3: undefended e5', 'at 2.Bc4: undefended e5', 'if Bb4 Nc3 Ke7 O-O a9: check', 'if 9.Nf3: check',
    'not attacks Nf4 e5', 'every reply: plan O-O', 'not best');
  holds(point('7k/4Q3/8/8/8/8/8/K7 b - - 0 1'), 'every reply: not check');
});

test('double threat: whatever they reply, one of them works; or the reply that stops both is named', () => {
  holds(point('7k/8/8/n6b/8/8/8/3Q2K1 w - - 0 1', 'Qd5'), 'attacks Qd5 a5 h5', 'double threat Qxa5 Qxh5');
  const p = point(START, 'e4 e5 d4 exd4 c3 dxc3 Bc4 cxb2 Bxb2 Bb4+ Nc3 Bxc3+ Bxc3 Nf6 e5 Ne4 Qd5');
  fails(p, 'double threat Qxf7 Qxe4');
  assert.match(prove('double threat Qxf7 Qxe4', p).why, /by .*9\.\.\.Ng5/);
  refused(p, 'double threat Qxf7');
});

test('what the engine settles comes back as a task, its moves legal; a mate or an only move needs no engine', () => {
  const p = point(START, 'e4 e5 Nf3 Nc6 Bc4');
  for (const c of ['best', 'best 3.Bb5', 'mistake', 'alternative 3.Bb5 a6', 'alternative Bb5', 'improves Bb5', 'plan O-O', 'threat Bxf7+', 'forced', 'equal', 'better you', 'better black 0.5', 'winning they']) {
    assert.ok(prove(c, p).task, c);
    tried.add(`${kind(c)} true`).add(`${kind(c)} false`);
  }
  refused(p, 'best Bb6', 'alternative 3.Bb5 b4', 'plan', 'threat', 'better blue', 'better you x', 'improves', 'best Bb5 a6');
  assert.deepEqual(prove('forced', point('k7/8/8/8/8/8/1r6/7K w - - 0 1', 'Kg1')).ok, true);
});

test('the thresholds', async () => {
  // before e4: e4 0.30, d4 0.25, a3 -0.4, g4 -1.2
  const own = { e2e4: 0.3, d2d4: 0.25, a2a3: -0.4, g2g4: -1.2 };
  const score = async (f, only) => {
    if (!f.startsWith('rnbqkbnr/pppppppp/8/8/8/8/')) return { v: -0.8, best: 'e7e5' };
    return only ? { v: Math.max(...only.map(u => own[u] ?? -2)), best: only[0] } : { v: 0.3, best: 'e2e4' };
  };
  const ok = async (claim, move = 'e4') => (await settle(prove(claim, point(START, move)).task, score)).ok;
  assert.deepEqual([await ok('best'), await ok('best', 'd4'), await ok('best', 'a3')], [true, true, false]);
  assert.deepEqual([await ok('alternative d4'), await ok('alternative a3'), await ok('mistake g4'), await ok('mistake a3')], [true, false, true, false]);
  assert.deepEqual([await ok('improves e4', 'a3'), await ok('improves d4'), await ok('forced')], [true, false, false]);
  assert.deepEqual([await ok('better you'), await ok('better black'), await ok('winning you'), await ok('equal'), await ok('before: equal')], [true, false, false, false, true]);
});

test('every kind of claim was tried both ways', () => {
  const missing = KINDS.flatMap(k => ['true', 'false'].filter(x => !tried.has(`${k} ${x}`)).map(x => `${k} ${x}`));
  assert.deepEqual(missing, []);
});

// --- the text rule --------------------------------------------------------------------------------------------------

/** 1.e4 e5 2.Nf3 Nc6 3.Bb5, with a text and claims for its last move. */
const check = (note, claims = [], extra = {}) => checkSet(prepare('t', {
  uci: 'e2e4', side: 'white', branches: [{ id: 'a' }],
  lines: [{ id: 't', branch: 'a', name: 'A line', gain: 'Room', end: 'Done.', show: 0, moves: [['e4', 'x'], ['e5', 'x'], ['Nf3', 'x'], ['Nc6', 'x'], ['Bb5', note, [], claims]], ...extra }],
}));
const said = (...a) => check(...a).problems.map(p => p.problem).join('\n');

test('a text that says something about the board needs the claim for it', () => {
  assert.equal(said('A bishop out, ready to castle.'), '');
  assert.match(said('It attacks the knight.'), /says "attacks": needs a claim of the kind attacks/);
  assert.equal(said('It attacks the knight.', ['attacks Bb5 c6']), '');
  assert.match(said('It attacks the knight.', ['attacks Bb5 d7']), /claim "attacks Bb5 d7" is false/);
  assert.match(said('It pins the knight.', ['attacks Bb5 c6']), /says "pins"/);
  assert.match(said('The best move.', ['attacks Bb5 c6']), /says "best"/);
  assert.match(said('Look at d4.'), /names d4/);
  assert.equal(said('The knight on c6 is alone, and so is the e5 pawn.'), '');
  assert.match(said('The knight on d6 is alone.'), /there isn't one there/);
  assert.match(said('Your knight on c6 is alone.'), /there isn't one there/);
  assert.match(said('Not 3.Bc4.'), /names 3\.Bc4/);
  assert.equal(said('Not 3.Bc4.', ['alternative 3.Bc4']), '');
  assert.match(said('Then ...a6 comes.'), /names \.\.\.a6/);
  assert.equal(said('Then ...a6 comes.', ['alternative 3...a6']), '');
  assert.match(said('Then a move.', ['guards Bb5']), /can't be read/);
});

test('a waiver needs a reason and something to waive, and is listed', () => {
  const r = check('It attacks the centre.', ['waive attacks: meant in general']);
  assert.deepEqual([r.problems, r.waivers], [[], [{ where: 't 3.Bb5', word: 'attacks', reason: 'meant in general' }]]);
  assert.match(said('It attacks.', ['waive attacks: no']), /write waive/);
  assert.match(said('Out it comes.', ['waive attacks: meant in general']), /nothing asks about/);
});

test('the end, the name and the gain have claims of their own', () => {
  const of = (extra) => check('x', [], extra).problems.map(p => `${p.where}: ${p.problem}`).join('\n');
  assert.match(of({ end: 'Material is level.' }), /^t end: says "Material"/m);
  assert.equal(of({ end: 'Material is level.', claims: { end: ['material even'] } }), '');
  assert.match(of({ gain: 'Win a pawn' }), /^t gain: says "Win"/);
  assert.match(of({ name: 'The best defence', claims: { nmae: [] } }), /t name: says "best"[^]*claims\.nmae/);
});

/** The Danish with one text (and its claims) as given. */
const danish = (id, change) => {
  const raw = structuredClone(DANISH);
  change(raw.lines.find(l => l.id === id));
  return checkSet(prepare('w-danish', raw));
};
const problems = (id, change) => danish(id, change).problems.map(p => p.problem).join('\n');
const setMove = (n, note, claims) => l => { l.moves[n] = [l.moves[n][0], note, [], claims ?? l.moves[n][3] ?? []]; };

test('it rejects "Black could only stop one of the two threats": 9...Ng5 stops both', () => {
  const text = 'Black could only stop one of the two threats. You win the knight.';
  assert.match(problems('danish-3-bb4', setMove(18, text)), /says "could only": needs a claim of the kind forced \| every \| double/);
  assert.match(problems('danish-3-bb4', setMove(18, text, ['wins knight', 'at 9.Qd5: double threat Qxf7 Qxe4'])), /is false: stopped, all of them, by .*9\.\.\.Ng5/);
});

test('it rejects "the king has to leave it" after 7.Bxf7+: 7...Ke7 is legal', () => {
  const text = 'Look at who guards the queen on d8: only the king. Give the bishop with check, and the king has to leave it.', own = ['only Ke8 guards d8'];
  assert.match(problems('danish-3-d5', setMove(12, text, own)), /says "king has to": needs a claim of the kind forced \| every \| double/);
  assert.match(problems('danish-3-d5', setMove(12, text, [...own, 'every reply: undefended Qd8'])), /not after 7\.\.\.Ke7: the king on e7 guards Qd8/);
});

test('it rejects "Black\'s best defence" for 5...d5, once the engine is asked', async () => {
  const name = l => { l.name = 'Black\'s best defence: 5...d5'; };
  assert.match(problems('danish-3-d5', name), /says "best": needs a claim of the kind best/);
  assert.match(problems('danish-3-d5', setMove(9, 'The best defence. Black gives a pawn back to free the pieces, and hits your bishop.')), /says "best"/);
  const { problems: none, tasks } = danish('danish-3-d5', l => { name(l); l.claims.name = ['best 5...d5']; });
  assert.deepEqual(none, []);
  const { task } = tasks.find(t => t.claim === 'best 5...d5');
  // the engine's numbers there, 500,000 nodes: 5...Nf6 +0.57, 5...d5 +0.12
  const r = await settle(task, async (f, only) => (only ? { v: 0.12, best: 'd7d5' } : { v: 0.57, best: 'g8f6' }));
  assert.equal(r.ok, false);
});

test('the claims never reach the page', async () => {
  const { lessonsOf, summary } = await import('../../server/guided-lines.js'), set = await loadLessons('w-danish');
  assert.ok(!/claims|waive/.test(JSON.stringify([lessonsOf(set), summary(set)])));
});
