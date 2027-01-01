// A refresh redoes only the games that changed (games.js rebuildChanged): after each kind of change, the database and
// the site are what a full rebuild of the same raw files and evals makes, and the other games' reviews aren't read.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { webSqlite } from '../web/db.js';
import { setCodeFingerprint } from './classify.js';
import { nodeSqlite } from './db-node.js';
import { Store } from './db.js';
import { writeResults } from './eval-cache.js';
import { ingestProfile, rebuild, refreshProfile } from './games.js';
import { memoryFiles } from './profiles-files.js';
import { Profiles } from './profiles.js';
import { serve } from './router.js';
import { build, buildGames, slug } from './site.js';

const ME = 'testuser';
const LINES = [
  '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d4 exd4 6. cxd4 Bb4+',
  '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5',
  '1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7 5. e3 O-O 6. Nf3 h6',
  '1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Bg5 e6',
];
const url = n => `https://www.chess.com/game/live/${n}`;
const game = (n, line = LINES[n % LINES.length], result = '1-0') => ({
  url: url(n), time_control: '600', time_class: 'rapid', rules: 'chess', rated: true, end_time: 1700000000 + n * 1000,
  pgn: `[Event "Live Chess"]\n[Site "Chess.com"]\n[White "${ME}"]\n[Black "other"]\n[Result "${result}"]\n[ECO "C50"]\n`
    + `[TimeControl "600"]\n\n${line} ${result}\n`,
  white: { username: ME, rating: 1500, result: result === '1-0' ? 'win' : 'resigned' },
  black: { username: 'other', rating: 1490, result: result === '1-0' ? 'resigned' : 'win' },
});

const json = body => new Response(JSON.stringify(body));
const base = `https://api.chess.com/pub/player/${ME}/games/`;
/** chess.com over months {'2026-01': [games]}, read as it is when asked. */
const chesscom = months => async u => {
  if (u.endsWith('/archives')) return json({ archives: Object.keys(months).sort().map(m => base + m.replace('-', '/')) });
  const m = u.split('/').slice(-2).join('-');
  return json(months[m] ? { games: months[m] } : {});
};

const wasmBinary = readFileSync(new URL('../vendor/sqlite-wasm/sqlite3.wasm', import.meta.url));
let roots = 0;
/** What the desktop's SQLite and the website's are opened with: the same tests over both. */
const DRIVERS = { desktop: nodeSqlite, website: () => webSqlite({ memory: true, root: `refresh${++roots}`, wasmBinary }) };
let driver = DRIVERS.desktop;

async function open(fetch) {
  const dir = mkdtempSync(join(tmpdir(), 'blundr-refresh-'));
  const store = new Store(await driver(dir));
  const files = memoryFiles();
  const reads = [];
  const readText = files.readText;
  files.readText = path => { reads.push(path); return readText.call(files, path); };
  const env = { store, files, profiles: new Profiles(files, store), fetch, sleep: async () => {},
    site: (db, p) => build(db, files, p), siteGames: (db, p, ids, removed) => buildGames(db, files, p, ids, removed) };
  const p = await env.profiles.create('chesscom', ME);
  const db = await store.profile(p);
  return { env, p, db, files, reads, close: async () => { await store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

const TABLES = { games: 'game_id', positions: 'game_id, ply', moves: 'game_id, ply', move_fingerprints: 'game_id' };

/** The profile as a full rebuild from its raw files and evals makes it, in a store of its own. */
async function sameAsFull(t, label) {
  const fresh = await open(null);
  try {
    for (const e of await t.files.list(t.p.rawDir)) {
      await fresh.files.writeText(`${t.p.rawDir}/${e.name}`, await t.files.readText(`${t.p.rawDir}/${e.name}`));
    }
    for (const table of ['evals', 'evals_multipv', 'evals_fast']) {
      const cols = t.db.all(`SELECT name FROM pragma_table_info('${table}', 'ev')`).map(r => r.name);
      const raw = cols.map(c => `quote(${c})`).join(" || ', ' || ");
      for (const v of t.db.column(`SELECT ${raw} v FROM ${table}`)) fresh.db.exec(`INSERT INTO ${table} VALUES (${v})`);
    }
    await rebuild(fresh.env, fresh.p);
    for (const [table, order] of Object.entries(TABLES)) {
      const sql = `SELECT * FROM ${table} ORDER BY ${order}`;
      assert.deepEqual(t.db.all(sql), fresh.db.all(sql), `${label}: ${table}`);
    }
    const index = JSON.parse(await fresh.files.readText(`${fresh.p.siteDir}/games.json`));
    for (const f of ['games.json', 'insights.html', ...index.games.map(g => `games/${g.id}.json`)]) {
      assert.equal(await t.files.readText(`${t.p.siteDir}/${f}`), await fresh.files.readText(`${fresh.p.siteDir}/${f}`), `${label}: ${f}`);
    }
  } finally {
    await fresh.close();
  }
}

/** An eval for each of the game's positions (of plies from..to), cp made from the key so that it is repeatable. */
function analyse(db, id, { from = 0, to = 99, fast = false, shift = 0 } = {}) {
  const keys = db.column('SELECT DISTINCT fen_key FROM positions WHERE game_id = ? AND ply BETWEEN ? AND ?', [id, from, to]);
  writeResults(db, keys.map(k => {
    const cp = ([...k].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 801, 7) - 400) + shift;
    const move = k.includes(' w ') ? 'a2a3' : 'a7a6';
    return [k, { nodes: fast ? 1 : 2, eval_cp: cp, mate_in: null, best_move: move, pv: [move] },
      [{ rank: 1, move, eval_cp: cp, mate_in: null, pv: [move] }]];
  }), { fast });
}

const reviewsRead = t => t.reads.filter(f => /\/site\/games\/[^/]+\.json$/.test(f)).map(f => f.split('/').at(-1).replace('.json', '')).sort();
/** A refresh, and the reviews it looked at. */
async function refresh(t) {
  t.reads.length = 0;
  const out = await refreshProfile(t.env, t.p);
  return { out, read: reviewsRead(t) };
}

async function started() {
  const months = { '2026-01': [1, 2, 3].map(n => game(n)), '2026-02': [4, 5].map(n => game(n)) };
  for (let n = 10; n < 30; n++) months['2026-01'].push(game(n));
  const t = await open(chesscom(months));
  await ingestProfile(t.env, t.p);
  await ingestProfile(t.env, t.p, { older: true });
  assert.equal(t.db.value('SELECT count(*) FROM games'), 25);
  for (const n of [1, 2, 4]) analyse(t.db, url(n));
  await refresh(t);
  return { ...t, months };
}

for (const name of Object.keys(DRIVERS)) {
  test(`${name}: refresh: only the games that changed are redone, to what a full rebuild makes`, async () => {
    driver = DRIVERS[name];
    const t = await started();
    const { months, db } = t;
    try {
      await sameAsFull(t, 'start');

      let r = await refresh(t);
      assert.deepEqual(r.read, [], 'nothing new: no review looked at');
      assert.deepEqual(r.out.added, []);
      assert.equal(r.out.aggregates, undefined, 'nor the insights made again');
      await sameAsFull(t, 'nothing new');

      months['2026-02'].push(game(6));
      r = await refresh(t);
      assert.deepEqual([r.read, r.out.added], [['6'], [url(6)]], 'a new game in the latest month');
      await sameAsFull(t, 'a new game');

      months['2026-03'] = [game(7), game(8)];
      r = await refresh(t);
      assert.deepEqual(r.read, ['7', '8'], 'a new month');
      await sameAsFull(t, 'a new month');

      months['2026-03'] = [game(8, LINES[0], '0-1'), game(9)];     // 7 taken down, 8 corrected, 9 new
      r = await refresh(t);
      assert.deepEqual(r.read, ['8', '9'], 'a month that changed');
      assert.equal(db.value('SELECT count(*) FROM games WHERE game_id = ?', [url(7)]), 0);
      await sameAsFull(t, 'a month that changed');
    } finally {
      await t.close();
    }
  });

  test(`${name}: refresh: a game whose evals changed is redone, also through a position it shares with another`, async () => {
    driver = DRIVERS[name];
    const t = await started();
    try {
      analyse(t.db, url(3), { from: 6, fast: true });
      const shares = id => t.db.column(`SELECT DISTINCT game_id FROM positions WHERE fen_key IN
        (SELECT fen_key FROM positions WHERE game_id = ? AND ply >= 6)`, [id]).map(slug).sort();
      const line = shares(url(3));
      assert.ok(line.length > 1, 'other games have the same line');
      assert.deepEqual((await refresh(t)).read, line, 'a fast analysis');
      await sameAsFull(t, 'a fast analysis');

      analyse(t.db, url(3), { from: 6, shift: 50 });
      assert.deepEqual((await refresh(t)).read, line, 'searched again in full: as many evals, others');
      await sameAsFull(t, 'a full analysis over a fast one');

      assert.deepEqual((await refresh(t)).read, [], 'then left');
    } finally {
      await t.close();
    }
  });

  test(`${name}: refresh: everything is rebuilt when the last build can't vouch for it`, async () => {
    driver = DRIVERS[name];
    const t = await started();
    try {
      const all = 25;
      await t.files.remove(`${t.p.siteDir}/games/11.json`);
      await refresh(t);
      await sameAsFull(t, 'a review gone');

      await t.files.remove(`${t.p.siteDir}/games.json`);
      await refresh(t);
      await sameAsFull(t, 'the index gone');

      // a fetch that writes one month and fails on the next: the record is gone, so the month written isn't missed
      t.months['2026-02'].push(game(6));
      t.months['2026-03'] = [game(7)];
      const fetch = t.env.fetch;
      t.env.fetch = async u => { if (u.endsWith('2026/03')) throw new Error('offline'); return fetch(u); };
      await assert.rejects(refreshProfile(t.env, t.p), /offline/);
      assert.equal(await t.files.exists(`${t.p.dir}/built.json`), false);
      t.env.fetch = fetch;
      assert.equal((await refresh(t)).read.length, all + 2);
      await sameAsFull(t, 'after a fetch cut short');

      // one that fails before it writes anything costs nothing
      t.env.fetch = async () => { throw new Error('offline'); };
      await assert.rejects(refreshProfile(t.env, t.p), /offline/);
      t.env.fetch = fetch;
      assert.deepEqual((await refresh(t)).read, []);

      await t.files.writeText(`${t.p.dir}/built.json`, '{"cut');
      assert.equal((await refresh(t)).read.length, all + 2, 'a record cut short');
    } finally {
      setCodeFingerprint('');
      await t.close();
    }
  });

  test(`${name}: refresh: an update of Blundr leaves the old games alone, and one is brought up to date as it is opened`, async () => {
    driver = DRIVERS[name];
    const t = await started();
    try {
      const router = await serve({ env: t.env, pool: { size: 1, load: async () => {} }, nodes: 1, scan: false });
      const file = n => t.files.readText(`${t.p.siteDir}/games/${n}.json`);
      const opened = async n => {
        const out = await router.handle('GET', `/p/${t.p.id}/games/${n}.json`, '');
        assert.equal(out.status, 200);
        return typeof out.body === 'string' ? out.body : new TextDecoder().decode(out.body);
      };
      const before = await file(1);
      assert.equal(await opened(1), before, 'the same code: the file');

      setCodeFingerprint('another build');
      t.months['2026-02'].push(game(6));
      assert.deepEqual((await refresh(t)).read, ['6'], 'only the new game');
      assert.equal(await file(1), before);

      const now = JSON.parse(await opened(1)), old = JSON.parse(before);
      assert.notEqual(now.fp, old.fp, 'made again');
      assert.deepEqual({ ...now, fp: 0 }, { ...old, fp: 0 }, 'the same rules: the same review');
      assert.equal(await file(1), before, 'nothing written');

      await rebuild(t.env, t.p);
      await sameAsFull(t, 'a full rebuild redoes them all');
    } finally {
      setCodeFingerprint('');
      await t.close();
    }
  });
}
