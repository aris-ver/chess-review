// What you have learned in the opening trainer: its values, its routes, and how two devices' records become one.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { nodeSqlite } from './db-node.js';
import { Store } from './db.js';
import * as P from './lesson-progress.js';
import { memoryFiles } from './profiles-files.js';
import { Profiles } from './profiles.js';
import { serve } from './router.js';
import { LESSONS, Sync } from './sync.js';

const MISS = 'miss:e2e4e7e5|white|e2e4 e7e5';

function device() {
  const dir = mkdtempSync(join(tmpdir(), 'blundr-lessons-'));
  const store = new Store(nodeSqlite(dir)), files = memoryFiles(), sync = new Sync({ files, store });
  return { store, files, sync, set: async (v, ts) => P.set(await store.progress(), v, ts), all: async () => P.all(await store.progress()),
    done: async () => { await store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

// the account as the Worker keeps it: a set of lines per file, the added in, the removed out
function account() {
  const files = {};
  return {
    files,
    apply({ add, remove }) {
      for (const [f, ls] of Object.entries(add)) files[f] = [...new Set([...(files[f] ?? []), ...ls])];
      for (const [f, ls] of Object.entries(remove)) { files[f] = (files[f] ?? []).filter(l => !ls.includes(l)); if (!files[f].length) delete files[f]; }
      return structuredClone(files);
    },
    // account.js syncOnce
    async sync(d, user = 'u1') {
      for (let i = 0; i < 3; i++) if (!(await d.sync.commit(user, this.apply(await d.sync.delta(user)))).pending) return;
      assert.fail('still pending after three rounds');
    },
  };
}

test('values: a flawless line stays flawless, the same value again changes nothing, only a miss goes', async () => {
  const d = device();
  try {
    assert.equal(await d.set({ 'line:danish-3-bb4': 'through', last: 'white|e2e4 e7e5', [MISS]: '2' }, 5), true);
    assert.equal(await d.set({ 'line:danish-3-bb4': 'through' }, 9), false);
    assert.equal((await d.store.progress()).value("SELECT ts FROM lesson_progress WHERE id = 'line:danish-3-bb4'"), 5);
    assert.equal(await d.set({ 'line:danish-3-bb4': 'flawless', [MISS]: null }, 10), true);
    assert.equal(await d.set({ 'line:danish-3-bb4': 'through' }, 11), false);
    assert.deepEqual(await d.all(), { last: 'white|e2e4 e7e5', 'line:danish-3-bb4': 'flawless' });
    for (const bad of [null, [], { x: '1' }, { 'line:a b': 'through' }, { 'line:a': 'done' }, { 'line:a': null }, { last: null }, { last: '<b>' },
      { [MISS]: '0' }, { [MISS]: 2 }, { ['miss:|white|' + 'e2e4 '.repeat(300)]: '1' }]) await assert.rejects(() => d.set(bad), /set: /, JSON.stringify(bad)?.slice(0, 60));
  } finally { await d.done(); }
});

test('routes: set and read back; a bad value is a 400 and changes nothing', async () => {
  const d = device();
  try {
    const router = await serve({ env: { files: d.files, store: d.store, profiles: new Profiles(d.files, d.store) }, pool: null, nodes: 1, scan: false });
    const post = async body => { const r = await router.handle('POST', '/api/trainer/progress', JSON.stringify(body)); return [r.status, JSON.parse(String(r.body))]; };
    assert.deepEqual(await post({ set: { 'line:a': 'through' } }), [200, { progress: { 'line:a': 'through' } }]);
    assert.equal((await post({ set: { 'line:a': 'flawless', 'line:b': 'x' } }))[0], 400);
    const r = await router.handle('GET', '/api/trainer/progress');
    assert.deepEqual([r.status, JSON.parse(String(r.body))], [200, { progress: { 'line:a': 'through' } }]);
  } finally { await d.done(); }
});

test('sync: lessons done on two devices before and after they share an account end up on both', async () => {
  const A = device(), B = device(), acc = account();
  try {
    await A.set({ 'line:a': 'through', 'line:b': 'flawless', last: 'white|e2e4' }, 10);
    await B.set({ 'line:b': 'through', 'line:c': 'through', last: 'black|e2e4 e7e5' }, 20);
    await acc.sync(A); await acc.sync(B); await acc.sync(A);
    const want = { last: 'black|e2e4 e7e5', 'line:a': 'through', 'line:b': 'flawless', 'line:c': 'through' };
    assert.deepEqual([await A.all(), await B.all()], [want, want]);
    assert.equal(acc.files[LESSONS].length, 4, 'one line per id in the account');
    // both change at once: the same line flawless here and a miss there; a miss recalled is gone everywhere
    await A.set({ 'line:c': 'flawless', [MISS]: '1' }, 30); await acc.sync(A); await acc.sync(B);
    assert.equal((await B.all())[MISS], '1');
    await B.set({ [MISS]: null, 'line:d': 'through' }, 40); await A.set({ 'line:d': 'flawless' }, 35);
    await acc.sync(A); await acc.sync(B); await acc.sync(A);
    assert.deepEqual(await A.all(), { ...want, 'line:c': 'flawless', 'line:d': 'flawless' });
    assert.deepEqual(await B.all(), await A.all());
    // nothing left to say
    assert.deepEqual([await A.sync.delta('u1'), await B.sync.delta('u1')], [{ add: {}, remove: {} }, { add: {}, remove: {} }]);
  } finally { await A.done(); await B.done(); }
});

test('sync: each account has its own lessons in a shared browser, and a guest\'s come back', async () => {
  const d = device(), one = account(), two = account();
  try {
    await d.set({ 'line:guest': 'through' }, 1);
    assert.deepEqual(await d.sync.guestData(), { puzzle_records: 0, profiles: 0, lessons: 1 });
    await d.sync.switch('u1'); await one.sync(d);
    assert.deepEqual(await d.all(), {});
    await d.set({ 'line:one': 'flawless' }, 2); await one.sync(d);
    await d.sync.switch('u2'); await two.sync(d, 'u2');
    assert.deepEqual([await d.all(), two.files], [{}, {}]);
    await d.sync.switch('u1');
    assert.deepEqual(await d.all(), { 'line:one': 'flawless' });
    await d.sync.switch(null);
    assert.deepEqual(await d.all(), { 'line:guest': 'through' });
  } finally { await d.done(); }
});
