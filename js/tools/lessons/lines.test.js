// The line finder's maths on trees small enough to work out by hand: what a set of lines covers, which line comes
// first, where a line stops. The games and the engine are made up (fakes.js).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fenKey } from '../../core/fen.js';
import { fake, toUci } from './fakes.js';
import { Taught, coverage, covered, measure, shadowOf } from './coverage.js';
import { won } from './ends.js';
import { apartAt, dangers, pickLines, playOut, reachable } from './lines.js';
import { findLessons } from './opening.js';
import { numbered, openingText, summaryText } from './report.js';

// 1.e4: e5 50%, Nc6 20%, c5 20%, 10% the files don't name. White answers all with Nf3.
//   e5 Nf3: Nc6 60% (Bc4), d6 40% (d4; Bc4 there is a mistake, and so is d4 against Nc6)
//   Nc6 Nf3: e5 always, the same position as e5 Nf3 Nc6
//   c5 Nf3: 10 games, too few
const TREE = {
  games: {
    e4: { e5: 500, Nc6: 200, c5: 200, total: 1000 },
    'e4 e5': { Nf3: 100 }, 'e4 Nc6': { Nf3: 100 }, 'e4 c5': { Nf3: 100 },
    'e4 e5 Nf3': { Nc6: 300, d6: 200 }, 'e4 Nc6 Nf3': { e5: 200 }, 'e4 c5 Nf3': { d6: 10 },
    'e4 e5 Nf3 Nc6': { Bc4: 100 }, 'e4 e5 Nf3 d6': { d4: 100 },
  },
  evals: {
    'e4 e5 Nf3 d6': [['d4', 50]], 'e4 e5 Nf3 d6 Bc4': [['Nf6', 400]],
    'e4 e5 Nf3 Nc6': [['Bc4', 50]], 'e4 e5 Nf3 Nc6 d4': [['Nf6', 400]],
  },
};
const near = (got, want) => { for (const [k, v] of Object.entries(want)) assert.ok(Math.abs(got[k] - v) < 1e-9, `${k}: ${got[k]}, expected ${v}`); };
const add = c => c.line + c.shadow + c.won + c.miss + c.dry + c.unlisted + c.tail;

/** The steps of a line after `root`, our moves being the ones chosen. */
async function steps(P, root, replies) {
  const out = [];
  let x = root;
  for (const s of replies) {
    const st = await P.stats(x), reply = st.moves.find(m => P.san(x, m.uci) === s).uci, y = P.child(x, reply);
    await P.choose(y, x, reply);
    out.push({ x, reply, y });
    x = P.child(y, y.choice.uci);
  }
  return out;
}

test('coverage: on a line by any move order, the shadow, too little data, replies without a name', async () => {
  const P = fake(TREE), root = P.walk(toUci('e4'));
  const main = await steps(P, root, ['e5', 'Nc6']);
  const [none, one] = await measure(P, root, [new Taught(), new Taught().add(main)], { replies: 2 });
  near(none, { line: 0, shadow: 0, miss: 0.9, unlisted: 0.1, dry: 0 });
  // e5 Nc6 is the line (0.3); e5 d6 answered Bc4 from habit is a mistake (0.2); 1...Nc6 is answered Nf3 like e5, then
  // e5 is the line's own position (0.2, by the shadow); 1...c5 Nf3 is right and then the games run out (0.2)
  near(one, { line: 0.3, shadow: 0.2, won: 0, miss: 0.2, dry: 0.2, unlisted: 0.1 });
  assert.ok(Math.abs(add(one) - 1) < 1e-9);
  assert.deepEqual([...one.missed.values()].map(m => [P.san(P.walk(toUci('e4 e5 Nf3')), 'd7d6'), m.level]), [['d6', 2]]);
});

test('coverage: the shadow carries on, and the same reply is answered as it was taught', async () => {
  // 1.e4 e5 2.Nf3 Nc6 3.Bc4 is taught; 1...a6 2.Nf3 and then 2...Nc6 (never seen after a6) is still answered 3.Bc4
  const P = fake({ games: { e4: { e5: 60, a6: 40 }, 'e4 e5': { Nf3: 50 }, 'e4 e5 Nf3': { d6: 60, Nc6: 40 }, 'e4 a6 Nf3': { Nc6: 40 },
                            'e4 e5 Nf3 Nc6': { Bc4: 50 }, 'e4 e5 Nf3 d6': { d4: 50 } },
                   evals: { 'e4 a6 Nf3 Nc6 d4': [['d5', 500]] } });
  const root = P.walk(toUci('e4')), t = new Taught().add(await steps(P, root, ['e5', 'd6']));
  // only 2...d6 3.d4 taught: after a6 the usual 3.d4 is a mistake against 2...Nc6
  near((await measure(P, root, [t], { replies: 2 }))[0], { line: 0.36, shadow: 0.24, miss: 0.4 });
  t.add(await steps(P, root, ['e5', 'Nc6']));
  near((await measure(P, root, [t], { replies: 2 }))[0], { line: 0.6, shadow: 0.4, miss: 0 });
});

test('coverage: a won game counts for all that is left of it, on a taught line only', async () => {
  // 1.e4 e5 2.Nf3 Qh4 3.Nxh4: a queen up
  const lost = { 'e4 e5 Nf3 Nc6 Nh4': [['Qxh4', 500]] };      // the same knight move loses it against 2...Nc6
  const queen = { games: { 'e4 e5 Nf3': { Qh4: 50, Nc6: 50 }, 'e4 e5 Nf3 Qh4': { Nxh4: 50 }, 'e4 e5 Nf3 Nc6': { Bc4: 50 } },
                  evals: { ...lost, 'e4 e5 Nf3 Qh4': [['Nxh4', 900]], 'e4 e5 Nf3 Qh4 Nxh4': [['Nc6', -900]] } };
  const P = fake(queen), root = P.walk(toUci('e4 e5 Nf3'));
  const [c] = await measure(P, root, [new Taught().add(await steps(P, root, ['Qh4']))]);
  near(c, { won: 0.5, miss: 0.5, dry: 0 });
  assert.equal(await won(P, P.walk(toUci('e4 e5 Nf3 Qh4 Nxh4'))), true);
  // the same material with the engine not convinced: not won
  const Q = fake({ ...queen, evals: { 'e4 e5 Nf3 Qh4': [['Nxh4', 900]], 'e4 e5 Nf3 Qh4 Nxh4': [['Nc6', -100]] } });
  assert.equal(await won(Q, Q.walk(toUci('e4 e5 Nf3 Qh4 Nxh4'))), false);
});

test('what is not known yet is asked for once, then the answer stands', async () => {
  const P = fake(TREE), root = P.walk(toUci('e4')), t = new Taught().add(await steps(P, root, ['e5', 'Nc6']));
  coverage(P, root, t, { replies: 2 });
  assert.ok(P.wanted.size > 0);
  await measure(P, root, [t], { replies: 2 });
  assert.equal(P.wanted.size, 0);
  const n = P.searched.length;
  await measure(P, root, [t], { replies: 2 });
  assert.equal(P.searched.length, n);
});

test('lines are chosen by what they add, and stop at the target, the gain or the number', async () => {
  const pick = async o => {
    const P = fake(TREE), root = P.walk(toUci('e4')), r = await pickLines(P, root, { replies: 2, main: 1, ...o });
    return { stop: r.stop, lines: r.lines.map(l => [l.steps.map(s => P.san(s.x, s.reply)).join(' '), Math.round(l.gain * 100), !!l.must]) };
  };
  // e5 Nc6 covers 0.5 (0.3, and 0.2 by transposition), e5 d6 adds 0.2; the rest runs out of games
  const both = [['e5 Nc6', 50, false], ['e5 d6', 20, false]];
  assert.deepEqual(await pick({}), { stop: 'gain', lines: both });
  assert.deepEqual(await pick({ target: 0.6 }), { stop: 'target', lines: both });
  // the target is reached by the first, but d6 is a fifth of all games and its usual answer is a mistake: it comes in
  assert.deepEqual(await pick({ target: 0.5 }), { stop: 'target', lines: [both[0], ['e5 d6', 20, true]] });
  assert.deepEqual(await pick({ maxLines: 1 }), { stop: 'max', lines: [['e5 Nc6', 50, true]] });
});

test('the replies met most get their lines first, whatever habit does with them', async () => {
  const P = fake(TREE), r = await pickLines(P, P.walk(toUci('e4')), { replies: 1, main: 0.2, target: 0.3 });
  assert.deepEqual(r.lines.map(l => [P.san(l.steps[0].x, l.steps[0].reply), !!l.must]), [['e5', true], ['Nc6', true], ['c5', true]]);
  // Nf3 is the answer to all three: after the first line the others add nothing
  assert.deepEqual(r.lines.map(l => Math.round(l.coverage * 100)), [90, 90, 90]);
});

test('positions reached by two move orders are counted together', async () => {
  const P = fake(TREE), all = await reachable(P, P.walk(toUci('e4')), { replies: 2 });
  const y = all.find(e => e.node === P.walk(toUci('e4 e5 Nf3 Nc6')));
  assert.ok(Math.abs(y.mass - 0.5) < 1e-9);
  assert.equal(P.san(y.x, y.reply), 'Nc6');
  // the same position whichever order came first, its FEN included
  const by = first => { const Q = fake(TREE); return first.map(l => Q.walk(toUci(l)).fen)[0]; };
  assert.equal(by(['e4 e5 Nf3 Nc6']), by(['e4 Nc6 Nf3 e5']));
});

test('our move: the strong players\' unless it gives too much away, theory only when most play it, a mistake punished', async () => {
  const at = async (games, evals, from = null, reply = null) => {
    const P = fake({ games: { 'e4 e5': games }, evals }), n = P.walk(toUci('e4 e5')), c = await P.choose(n, from && P.walk(toUci(from)), reply);
    return { ...c, uci: P.san(n, c.uci), also: c.also.map(u => P.san(n, u)) };
  };
  const lines = [['Nf3', 60], ['Bc4', 50], ['f4', -30]];
  assert.deepEqual(await at({ Nf3: 50, Bc4: 30 }, { 'e4 e5': lines }), { uci: 'Nf3', source: 'popular', strong: 80, also: ['Bc4'] });
  // the King's Gambit costs about 8 win %: theory only when it is most of the games
  assert.deepEqual(await at({ f4: 60, Nf3: 40 }, { 'e4 e5': lines }), { uci: 'f4', source: 'popular', theory: true, strong: 100, also: ['Nf3', 'Bc4'] });
  assert.deepEqual(await at({ f4: 40, Nf3: 35, Bc4: 25 }, { 'e4 e5': lines }), { uci: 'Nf3', source: 'engine', strong: 100, also: ['Bc4'] });
  assert.equal((await at({ Bc4: 10 }, { 'e4 e5': lines })).source, 'engine');
  // their move lost 2 pawns: the engine's answer, whatever strong players do
  assert.equal((await at({ Bc4: 50 }, { e4: [['c5', 0]], 'e4 e5': [['Nf3', 250], ['Bc4', 100]] }, 'e4', 'e7e5')).source, 'punish');
});

test('a listed deep mistake is never taught or good, whatever strong players and the finder\'s search say', async () => {
  const lines = [['Nf3', 60], ['Bc4', 50], ['d4', 40]], line = 'e4 e5', key = fenKey(fake({}).walk(toUci(line)).fen);
  const [, , nf3] = toUci('e4 e5 Nf3'), [, , bc4] = toUci('e4 e5 Bc4'), [, , nc3] = toUci('e4 e5 Nc3');
  const at = async best => {
    const P = fake({ games: { [line]: { Nf3: 90, Bc4: 10 } }, evals: { [line]: lines, 'e4 e5 Nc3': [['Nf6', -70]] }, mistakes: { [key]: { best, loses: { [nf3]: 10 } } } });
    const n = P.walk(toUci(line)), c = await P.choose(n);
    return { P, n, c, ranks: (await P.ranks(n)).map(r => [r.uci, r.eval_cp]) };
  };
  const { P, n, c, ranks } = await at(bc4);
  assert.deepEqual([c.uci, c.source, c.also.includes(nf3)], [bc4, 'engine', false]);
  assert.deepEqual([await P.good(n, nf3), await P.loss(n, nf3), await P.loss(n, bc4)], [false, 10, 0]);
  assert.deepEqual(ranks.map(r => r[1]), [50, 40]);
  // the best move isn't among the search's lines: searched by itself, first all the same
  const other = await at(nc3);
  assert.equal(other.c.uci, nc3);
  assert.deepEqual(other.ranks[0], [nc3, 70]);
});

test('the finder teaches what Practice does in the Fried Liver: 5.Bxf7+ against 4...Bc5', async () => {
  const at = 'e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 Bc5', P = fake({ games: { [at]: { Nxf7: 60, 'Bxf7+': 40 } }, evals: { [at]: [['Nxf7', 90], ['Bxf7+', 80]] } });
  const n = P.walk(toUci(at));
  assert.equal(P.san(n, (await P.choose(n)).uci), 'Bxf7+');
});

test('of moves about as good, the one that is right after the other replies too', async () => {
  const games = { e4: { e5: 60, d6: 40 }, 'e4 e5': { Nf3: 60 }, 'e4 d6': { d4: 40, Nf3: 30 } };
  const of = async evals => {
    const P = fake({ games, evals });
    await reachable(P, P.walk(toUci('e4')), { replies: 1 });
    return P.walk(toUci('e4 d6')).choice;
  };
  const d4Bad = { 'e4 e5 d4': [['Nc6', 500]] };        // d4 isn't good against e5, Nf3 is good against both
  const c = await of(d4Bad);
  assert.deepEqual([c.uci, c.system], ['g1f3', { instead_of: 'd2d4', also_after: ['e5'] }]);
  assert.ok(c.also.includes('d2d4'));
  assert.equal((await of({ ...d4Bad, 'e4 d6 Nf3': [['Nf6', 200]] })).uci, 'd2d4');
});

test('a line goes on past the replies while something is hanging, and stops where the game is won', async () => {
  const games = {}, line = 'e4 e5 Nf3 d6 d4 exd4 Nxd4 Nf6 Nc3 Be7 Be2 O-O O-O'.split(' ');
  line.forEach((s, i) => { if (i > 2) games[line.slice(0, i).join(' ')] = { [s]: 50 }; });
  const P = fake({ games });
  const root = P.walk(toUci('e4 e5 Nf3')), [s] = await steps(P, root, ['d6']);
  const l = await playOut(P, [s], 0, { opening: 3, replies: 1 });
  assert.equal(l.end.why, 'quiet');
  assert.equal(l.steps.length, 4);                    // nothing won: four moves of ours
  assert.equal((await playOut(P, [s], 0, { opening: 3, replies: 1, maxPlies: 9 })).steps.length, 3);
  assert.equal(apartAt([{ steps: l.steps.slice(0, 2) }, { steps: l.steps }], 1), 2);
});

test('a rare reply is flagged when the usual answer loses to it', async () => {
  // after 2...Nc6 White plays 3.Bc4; against the rare 2...Nf6 the same move is a disaster
  const P = fake({ games: { 'e4 e5 Nf3': { Nc6: 992, Nf6: 8 }, 'e4 e5 Nf3 Nc6': { Bc4: 50 } },
                   evals: { 'e4 e5 Nf3 Nf6': [['Nxe5', 60]], 'e4 e5 Nf3 Nf6 Bc4': [['Nxe4', 500]], 'e4 e5 Nf3 Nc6 Nxe5': [['Nxe5', 300]], 'e4 e5 Nf3': [['Nc6', 0]] } });
  const root = P.walk(toUci('e4 e5 Nf3')), r = await pickLines(P, root, { replies: 1 });
  assert.equal(r.lines.length, 1);
  const [d] = await dangers(P, r.taught, r.lines, r.all, (x, u, y) => shadowOf(P, r.taught, x, u, y));
  assert.deepEqual([d.reply, d.why, d.natural, d.answer, d.share], ['Nf6', 'trap', 'Bc4', 'Nxe5', 0.008]);
});

test('an opening for Black, from data to text', async () => {
  const P = fake({ side: 'black', games: {
    'e4 d5': { exd5: 80, Nc3: 20 }, 'e4 d5 exd5': { Qxd5: 90 }, 'e4 d5 Nc3': { dxe4: 90 },
    'e4 d5 exd5 Qxd5': { Nc3: 80 }, 'e4 d5 exd5 Qxd5 Nc3': { Qa5: 60, Qd6: 30 },
    'e4 d5 Nc3 dxe4': { Nxe4: 60 }, 'e4 d5 Nc3 dxe4 Nxe4': { Nf6: 50 },
  }, evals: { 'e4 d5 exd5': [['Qxd5', -20]], 'e4 d5 Nc3': [['dxe4', 30]], 'e4 d5 exd5 Qxd5 Nc3': [['Qa5', -30]] } });
  const r = await findLessons(P, { id: 'b-test', name: 'Test', side: 'black', uci: toUci('e4 d5') }, { replies: 2 });
  assert.equal(r.lines.length, 2);
  assert.deepEqual(r.lines[0].san.slice(0, 6), ['e4', 'd5', 'exd5', 'Qxd5', 'Nc3', 'Qa5']);
  assert.deepEqual([r.lines[0].show, r.lines[0].apart.reply, r.lines[0].met], [2, 'exd5', 0.8]);
  assert.ok(r.lines.every(l => l.san.length % 2 === 0));                     // each ends on a move of Black's
  const take = r.lines[0].moves[3], theirs = r.lines[0].moves[2];
  assert.equal(take.by, 'us');
  assert.deepEqual(take.eval_before, { pawns: -0.2, mate: null });            // Black's point of view
  assert.deepEqual([theirs.by, theirs.level.share, theirs.level.others], ['them', 0.8, [{ san: 'Nc3', share: 0.2 }]]);
  assert.equal(r.coverage.covered, 1);
  const md = openingText(r);
  assert.match(md, /1\.e4 d5 \*\*2\.exd5 Qxd5 3\.Nc3 Qa5/);
  assert.match(summaryText([r]), /\| Test \(B\) \| 2 \|/);
});

test('move numbers', () => {
  assert.equal(numbered(['e4', 'e5', 'Nf3']), '1.e4 e5 2.Nf3');
  assert.equal(numbered(['e5', 'Nf3'], 1), '1...e5 2.Nf3');
  assert.ok(covered({ line: 0.1, shadow: 0.2, won: 0.3 }) > 0.59);
});
