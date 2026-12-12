import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dump, games, movetextCuts } from './fixture.js';
import { FrameCutter, GameCutter, HEADER, findHeader, frameText, gameStart } from './frames.js';
import { bufferSource } from './source.js';

const all = games(30), text = all.join(''), cuts = movetextCuts(text, [0.33, 0.66]);
const buf = dump(text, cuts);

/** Frame header offsets of the fixture. */
function headers() {
  const out = [];
  for (let i = findHeader(buf); i >= 0; i = findHeader(buf, i + 1)) out.push(i);
  return out;
}

/** The games range [start, end) reads, as range.js reads them, in chunks of `chunk` bytes. */
async function rangeGames(start, end, chunk) {
  const cutter = new FrameCutter(start, { seek: true }), gc = new GameCutter(start === 0), out = [];
  for await (const c of bufferSource(buf, { chunk }).open(start)) {
    for (const f of cutter.push(c)) {
      const t = frameText(f.zstd);
      out.push(...(f.offset < end ? gc.owned(t) : gc.after(t)));
      if (gc.done) return out;
    }
  }
  assert.equal(cutter.pending, 0);
  out.push(...gc.finish());
  return out;
}

test('fixture: three frames, cut inside movetext', () => {
  assert.deepEqual(headers().length, 3);
  for (const c of cuts) assert.match(text.slice(c - 12, c + 3), /\n\n1\. /);
  const f = new FrameCutter(0).push(buf);
  assert.equal(f.length, 3);
  assert.equal(f.map(x => frameText(x.zstd)).join(''), text);
});

test('findHeader: from 0, from the middle of a frame and from inside a header', () => {
  const [a, b, c] = headers();
  assert.equal(a, 0);
  assert.equal(findHeader(buf, 1), b);
  assert.equal(findHeader(buf, b - 1), b);
  assert.equal(findHeader(buf, b + 3), c);
  assert.equal(findHeader(buf, b + HEADER - 1), c);
  assert.equal(findHeader(buf, c + 1), -1);
});

test('FrameCutter: seeking from any offset finds the next whole frame, in tiny chunks too', async () => {
  const [, b, c] = headers();
  for (const [from, first] of [[0, 0], [1, b], [b + 5, c], [b, b]]) {
    const cutter = new FrameCutter(from, { seek: true }), offsets = [];
    for await (const ch of bufferSource(buf, { chunk: 7 }).open(from)) offsets.push(...cutter.push(ch).map(f => f.offset));
    assert.equal(offsets[0], first);
    assert.equal(cutter.pending, 0);
  }
});

test('gameStart: [Event " at the start or after a newline only', () => {
  assert.equal(gameStart('[Event "x"]'), 0);
  assert.equal(gameStart('Event "x"]\n[Event "y"]'), 11);
  assert.equal(gameStart('1-0\n\n[Event "y"]', 1), 5);
  assert.equal(gameStart('{ [Event "y"] }'), -1);
});

test('ranges: for several cuts, every game exactly once', async () => {
  const [, b, c] = headers();
  const plans = [
    [0, buf.length],
    [0, b, buf.length],
    [0, b + 3, buf.length],                    // a range edge inside a header
    [0, 5, b + 1, c, c + 1, buf.length],       // ranges owning no frame
    [0, Math.floor(buf.length / 3), Math.floor(2 * buf.length / 3), buf.length],
    [0, 1000, 2000, 3000, buf.length],
  ];
  for (const plan of plans) {
    for (const chunk of [5, 4096]) {
      const got = [];
      for (let i = 0; i + 1 < plan.length; i++) got.push(...await rangeGames(plan[i], plan[i + 1], chunk));
      assert.deepEqual(got, all, `plan ${plan} chunk ${chunk}`);
    }
  }
});

test('GameCutter: a start split between two frames belongs to the frame of its [', () => {
  const g1 = '[Event "a"]\n\n1. e4 1-0\n\n', g2 = '[Event "b"]\n\n1. d4 0-1\n\n';
  const t = g1 + g2, cut = g1.length + 1;          // frame 1 ends with g2's "["
  const first = new GameCutter(true);
  assert.deepEqual(first.owned(t.slice(0, cut)), []);   // g1 isn't known complete yet
  assert.deepEqual(first.after(t.slice(cut)), [g1]);    // g2 is first's too, not complete yet
  assert.equal(first.done, false);
  assert.deepEqual(first.finish(), [g2]);
  const second = new GameCutter(false);
  assert.deepEqual(second.owned(t.slice(cut)), []);
  assert.deepEqual(second.finish(), []);
});
