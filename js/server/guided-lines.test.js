// The guided lines (guided-lines.js, lessons/): legal, complete, ending on a move of yours, every arrow one a piece could
// draw, their positions served by the opening's data, and the routes that hand them to the page. What the texts claim is
// js/tools/lesson-claims/'s to test, and whether the moves are good scripts/check_guided_lines.js's (it needs the engine).
// The format tests also run on a small Black opening that isn't offered (js/tools/lesson-claims/fixture.js).
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';

import { boardFromFen, colorAt, parseSquare, parseUci, pieceTypeAt, push } from '../core/chess.js';
import { START_KEY } from '../core/opening-tree.js';
import FIXTURE from '../tools/lesson-claims/fixture.js';
import { openingList } from '../tools/opening-trees/count.js';
import { lessonsOf, playSans, prepare, summary } from './guided-lines.js';
import { LESSONS, allLessons, loadLessons } from './lessons/index.js';
import { INFO_NAMES, openingInfo } from './opening-info.js';
import { OFFERED_GAMBITS, POPULAR, TREE_OPENINGS, Trainer, treeLine } from './opening-trainer.js';
import { handle } from './routes-trainer.js';

const mineAt = (side, i) => (i % 2 === 0) === (side === 'white');
const GUIDED = await Promise.all(LESSONS.map(loadLessons)), ALL = [...GUIDED, prepare('fixture', FIXTURE)];
const lines = ALL.flatMap(g => g.lines.map(l => ({ ...l, g })));

/** Whether a piece of `role` could draw from → to on an empty board (a pawn: its captures and pushes). */
function reaches(role, colour, from, to) {
  const df = Math.abs((to & 7) - (from & 7)), r = (to >> 3) - (from >> 3), dr = Math.abs(r);
  if (role === 'pawn') return Math.sign(r) === (colour === 'white' ? 1 : -1) && dr <= 2 && df <= 1;
  if (role === 'knight') return df * dr === 2;
  if (role === 'king') return Math.max(df, dr) === 1;
  const straight = !df !== !dr, diagonal = df === dr && df > 0;
  return role === 'rook' ? straight : role === 'bishop' ? diagonal : straight || diagonal;
}

test('every file is listed, under its id in the built data, for an opening the trainer offers', () => {
  const files = readdirSync(new URL('./lessons/', import.meta.url)).filter(f => f.endsWith('.js') && f !== 'index.js');
  assert.deepEqual([...LESSONS].sort(), files.map(f => f.slice(0, -3)).sort());
  const same = (o, uci, side) => o.side === side && o.uci.join(' ') === uci.join(' ');
  for (const g of GUIDED) {
    assert.ok([...POPULAR, ...OFFERED_GAMBITS].some(o => same(o, g.uci, g.side)), g.id);
    const data = treeLine(g.uci, g.side);
    assert.equal(openingList().find(o => same(o, data, g.side))?.id, g.id);
    assert.ok(TREE_OPENINGS.some(o => same(o, data, g.side)), g.id);
  }
});

test('ids are unique, every branch has a line and every line a branch', () => {
  assert.equal(new Set(lines.map(l => l.id)).size, lines.length);
  for (const g of ALL) {
    assert.deepEqual(new Set(g.lines.map(l => l.branch)), new Set(g.branches.map(b => b.id)));
    // titles for all of an opening's branches, or for none
    assert.equal(new Set(g.branches.map(b => typeof b.group)).size, 1, g.id);
  }
  assert.throws(() => prepare('x', { ...FIXTURE, branches: [] }), /no branch/);
});

test('the ids learned lines are kept by are still there (a browser has them in localStorage.otGuided)', () => {
  const ids = lines.map(l => l.id);
  for (const id of ['danish-3-bb4', 'danish-3-nf6', 'danish-3-d5', 'danish-2-d6', 'danish-no-nc6', 'danish-no-d5']) assert.ok(ids.includes(id), id);
});

test('every line is legal, explained move by move, and ends on a move of yours after some to find', () => {
  for (const l of lines) {
    assert.deepEqual(playSans(l.moves.map(m => m.san)).uci, l.moves.map(m => m.uci), l.id);
    assert.ok(l.name && l.end && l.gain, l.id);
    assert.ok(!/[—–]/.test(l.name + l.end + l.gain), l.id);
    assert.ok(mineAt(l.g.side, l.moves.length - 1), `${l.id} ends on their move`);
    assert.ok(l.moves.filter((m, i) => i >= l.show && mineAt(l.g.side, i)).length >= 3, `${l.id}: too little to find`);
    for (const m of l.moves) assert.ok(m.note && !/[—–]/.test(m.note), `${l.id} ${m.san}`);
  }
});

// A piece of either side (their threat may be what is shown), before the move or after it; a route goes on from the end of
// another arrow of the same text with the same piece; the king's two squares are castling
test('every arrow is one its piece could draw, or the next step of a route', () => {
  const castles = a => ['e1g1', 'e1c1', 'e8g8', 'e8c8'].includes(a);
  for (const l of lines) {
    const board = boardFromFen(START_KEY + ' 0 1');
    l.moves.forEach(m => {
      const before = board.clone();
      const draws = (a, start) => [board, before].some(b => {
        const from = parseSquare(start), type = pieceTypeAt(b, from);
        return type && (reaches(type, colorAt(b, from), parseSquare(a.slice(0, 2)), parseSquare(a.slice(2, 4))) || (type === 'king' && start === a.slice(0, 2) && castles(a)));
      });
      // where the piece now at the start of a route of arrows ending on `sq` stands
      const starts = (sq, seen = []) => [sq, ...m.arrows.filter(x => x.slice(2, 4) === sq && !seen.includes(x)).flatMap(x => starts(x.slice(0, 2), [...seen, x]))];
      push(board, parseUci(board, m.uci));
      for (const a of m.arrows) {
        assert.ok(starts(a.slice(0, 2)).some(start => draws(a, start)), `${l.id} ${m.san}: ${a}`);
      }
    });
  }
});

test('Show me why: on a move of theirs, with moves that are legal, end on yours and are not the line\'s, its arrows drawn on its last board', () => {
  let seen = 0;
  for (const l of lines) l.moves.forEach((m, i) => {
    if (!m.why) return;
    seen++;
    const at = `${l.id} ${m.san}`, before = l.moves.slice(0, i).map(x => x.san), { board, uci } = playSans([...before, ...m.why.san]);
    assert.ok(!mineAt(l.g.side, i) && mineAt(l.g.side, i + m.why.san.length - 1), at);
    assert.deepEqual(uci.slice(i), m.why.uci, at);
    assert.notEqual(m.why.uci[0], m.uci, at);
    assert.ok(m.why.say && !/[—–]/.test(m.why.say), at);
    for (const a of m.why.arrows) {
      const from = parseSquare(a.slice(0, 2)), type = pieceTypeAt(board, from);
      assert.ok(type && reaches(type, colorAt(board, from), from, parseSquare(a.slice(2, 4))), `${at}: ${a}`);
    }
    const sent = lessonsOf(l.g).lines.find(x => x.id === l.id).moves[i].why;
    assert.deepEqual(Object.keys(sent).sort(), ['arrows', 'san', 'say', 'uci'], at);
  });
  assert.ok(seen >= 6);
});

test("a lesson's positions come from the data of the opening named, also when two openings share its moves", async () => {
  const engine = { evaluate: async b => [{ eval_cp: b.turn === 'white' ? 0 : 150, mate_in: null, nodes: 1, pv: [], best_move: null }, []] };
  const line = 'e2e4 e7e5 d2d4 e5d4 c2c3'.split(' '), asked = [];
  const trees = { for: async uci => { asked.push(uci.join(' ')); return { moves: async () => ({ total: 100, moves: [] }) }; } };
  const t = new Trainer({ moves: () => { throw new Error('asked'); } }, engine, trees);
  for (const opening of ['e2e4 e7e5', 'e2e4 e7e5 d2d4']) {
    await t.judge({ line, opening: opening.split(' '), side: 'white', history: line.slice(0, 2), move: 'a2a3' });
    assert.deepEqual([...new Set(asked.splice(0))], [opening]);
  }
  await t.judge({ line, side: 'white', history: line.slice(0, 2), move: 'a2a3' });
  assert.deepEqual([...new Set(asked)], [line.join(' ')]);
});

test("the judge takes a guided line's own moves as right without a search", async () => {
  const engine = { evaluate: () => { throw new Error('searched'); } };
  const t = new Trainer({ moves: () => { throw new Error('asked'); } }, engine);
  for (const l of lines) {
    const uci = l.moves.map(m => m.uci), n = uci.length - 1;
    assert.equal((await t.judge({ line: uci, side: l.g.side, history: uci.slice(0, n), move: uci[n] })).ok, true);
  }
});

test('GET /api/trainer/guided: a light list, then one opening in full; the claims stay on the server', async () => {
  const get = async q => { const r = await handle({ env: {} }, 'GET', new URL('http://x/api/trainer/guided' + q), null); return { status: r.status, body: JSON.parse(r.body) }; };
  const list = await get('');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.guided, GUIDED.map(summary));
  assert.ok(!/"(moves|end|claims)"/.test(JSON.stringify(list.body)));
  for (const g of GUIDED) {
    const full = await get(`?id=${g.id}`);
    assert.deepEqual(full.body, lessonsOf(g));
    assert.ok(!('claims' in full.body.lines[0]) && !('claims' in full.body.lines[0].moves[0]));
    assert.deepEqual(full.body.lines[0].moves.map(m => m.san), g.lines[0].moves.map(m => m.san));
  }
  for (const id of ['', 'index', '../guided-lines', 'fixture']) assert.equal((await get(`?id=${encodeURIComponent(id)}`)).status, 404);
});

test('the list says how far all the lines of an opening go together', async () => {
  assert.equal(summary(await loadLessons('w-danish')).own, 5);                    // to 3.c3: Black may take or not
  const s = summary(ALL.at(-1));
  assert.deepEqual([s.own, s.side, s.lines[0].group], [2, 'black', null]);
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

test('an opening whose lessons can\'t be read is left out of the list, and the others stay', async () => {
  const missed = [], all = await allLessons(['b-no-such-file', 'w-danish'], (id, e) => missed.push([id, e instanceof Error]));
  assert.deepEqual(all.map(g => g.id), ['w-danish']);
  assert.deepEqual(missed, [['b-no-such-file', true]]);
});
