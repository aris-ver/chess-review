// A profile's games from the site to rows in its database: what serve.py's jobs and __main__.py's stages do from
// "fetch" to "rows in the database", as plain async functions for the routes and the job runner to call.
//
//   ingest.fetch     -> fetchProfile    the newest page (or the one before the oldest, or what's new) into raw/
//   normalise.build  -> normaliseProfile raw/ and pgn/ into the games and positions tables
//   rebuild_profile  -> rebuild         normalise -> site -> classify -> aggregates (no engine work)
//                       rebuildChanged  the same for the games a refresh changed only (last-build.js)
//   Runner._ingest / _older / _refresh  -> ingestProfile, refreshProfile (fetch, then rebuild)
//   ingest.count_new -> countNew;  ingest.store_pgn + the pasted game's ids -> addPgn
//
// Everything goes through an env the caller builds once:
//
//   env.store       the db.js Store
//   env.files       the profiles-files.js adapter, rooted at the data directory
//   env.profiles    profiles.js's Profiles over the same files and store
//   env.fetch       the WHATWG fetch;  env.sleep, env.userAgent, env.log as ingest.js's ctx has them (optional)
//   env.site        (db, profile) => Promise: the site build (site.build), until the site module is in; optional
//   env.siteGames   (db, profile, ids, removed) => Promise: site.buildGames; without it every rebuild is a full one
//
// Not here: the job bookkeeping (done/total, the "new games" badge, deleting a profile whose first fetch found no
// such player); those stay with the runner.

import { normalise, parsePgnText } from '../core/normalise.js';
import { build as buildAggregates } from './aggregates.js';
import { build as classify, buildGames as classifyGames } from './classify.js';
import { GAMES_SCHEMA, POSITIONS_SCHEMA, encode, updateGames, withFenKey, writeGames } from './db.js';
import { countNew as ingestCountNew, fetchGames, storePgn } from './ingest.js';
import { dropLastBuild, evalSignatures, readLastBuild, writeLastBuild } from './last-build.js';

/** ingest.js's ctx.files over a profiles-files adapter: list() gives the names of the files in a directory. */
export function ingestFiles(files) {
  return {
    list: async dir => (await files.list(dir)).filter(e => !e.dir).map(e => e.name),
    exists: path => files.exists(path),
    async read(path) {
      const text = await files.readText(path);
      if (text === null) throw new Error(`no such file: ${path}`);
      return text;
    },
    write: (path, text) => files.writeText(path, text),
    append: (path, text) => files.appendText(path, text),
    mkdir: dir => files.mkdir(dir),
  };
}

/** ingest.js's ctx for env and a profile: the files, and older/played into the profile's meta.json. The record of the
 * profile's last build goes before the first raw file is written. written: a Set to fill with the paths written. */
export function ingestCtx(env, profile, { onWait = null, written = new Set() } = {}) {
  const files = ingestFiles(env.files);
  const noting = write => async (path, text) => {
    if (!written.size) await dropLastBuild(env.files, profile);
    written.add(path);
    return write(path, text);
  };
  return {
    fetch: env.fetch,
    files: { ...files, write: noting(files.write), append: noting(files.append) },
    sleep: env.sleep,
    setOlder: (pid, older) => env.profiles.setOlder(pid, older),
    setPlayed: (pid, played) => env.profiles.setPlayed(pid, played),
    setAvatar: (pid, url) => env.profiles.setAvatar(pid, url),
    onWait,
    userAgent: env.userAgent,
    log: env.log,
  };
}

async function texts(files, dir, test, only) {
  const out = [];
  for (const e of await files.list(dir)) {
    if (!e.dir && test(e.name) && (!only || only.has(`${dir}/${e.name}`))) out.push({ name: e.name, text: await files.readText(`${dir}/${e.name}`) });
  }
  return out;
}

/** What normalise reads of a profile: {chesscom: raw/*.json, lichess: raw/*.ndjson, pgn: pgn/*.pgn}, each
 * [{name, text}]. only: a Set of paths, the others left out. */
export async function rawFiles(files, profile, only = null) {
  return {
    chesscom: await texts(files, profile.rawDir, n => n.endsWith('.json'), only),
    lichess: await texts(files, profile.rawDir, n => n.endsWith('.ndjson'), only),
    pgn: await texts(files, profile.pgnDir, n => n.endsWith('.pgn'), only),
  };
}

/** The names of the files rawFiles reads. */
async function rawNames(files, profile) {
  const names = async (dir, test) => (await files.list(dir)).filter(e => !e.dir && test.test(e.name)).map(e => e.name);
  return [...await names(profile.rawDir, /\.(json|ndjson)$/), ...await names(profile.pgnDir, /\.pgn$/)];
}

/** normalise.build: the profile's games and positions rebuilt from its raw/ and pgn/. Returns normalise's stats.
 * origin: as normalise's. */
export async function normaliseProfile(env, profile, { onSkip = null, origin = null } = {}) {
  const { games, positions, stats } = normalise(await rawFiles(env.files, profile), profile.username, onSkip, origin);
  await env.files.mkdir(profile.dir);
  writeGames(await env.store.profile(profile), games, positions);
  return stats;
}

/** serve.rebuild_profile: normalise -> site -> classify -> aggregates, no engine work. onStep(name) after each, for
 * a job's progress. Returns each step's result. */
export async function rebuild(env, profile, { onStep = null } = {}) {
  const names = await rawNames(env.files, profile);
  const origin = new Map();
  const out = { normalise: await normaliseProfile(env, profile, { origin }) };
  onStep?.('normalise');
  const db = await env.store.profile(profile);
  const evals = evalSignatures(db);     // before they are read: one that comes in meanwhile counts as changed next time
  if (env.site) out.site = await env.site(db, profile);
  onStep?.('site');
  out.classify = classify(db);
  out.aggregates = await buildAggregates(db, env.files, profile);
  onStep?.('aggregates');
  await writeLastBuild(env.files, profile, { files: names, origin, evals });
  return out;
}

const rowText = (schema, row) => JSON.stringify(schema.map(([c]) => encode(row[c])));

/** The ids in `games` the database has otherwise, or not at all. */
function changedGames(db, games, positions) {
  const byGame = new Map(games.map(g => [g.game_id, []]));
  for (const p of positions) byGame.get(p.game_id).push(rowText(POSITIONS_SCHEMA, withFenKey(p)));
  const out = new Set();
  for (const g of games) {
    const had = db.get('SELECT * FROM games WHERE game_id = ?', [g.game_id]);
    const same = had && rowText(GAMES_SCHEMA, had) === rowText(GAMES_SCHEMA, g)
      && db.all('SELECT * FROM positions WHERE game_id = ? ORDER BY ply', [g.game_id]).map(p => rowText(POSITIONS_SCHEMA, p)).join()
        === byGame.get(g.game_id).join();
    if (!same) out.add(g.game_id);
  }
  return out;
}

/** What rebuild does, for the games that changed since the last build only: those of the raw files just written
 * (paths) that are new or differ, and those with new evals. last: readLastBuild's, from before the files were
 * written. Where it can't vouch for the rest (no record, a file or a game it doesn't know), everything is rebuilt. */
export async function rebuildChanged(env, profile, { last, written, onStep = null }) {
  const full = () => rebuild(env, profile, { onStep });
  if (!last || !env.siteGames) return full();
  const names = await rawNames(env.files, profile);
  const fresh = new Set([...written].map(path => path.split('/').at(-1)));
  if (names.some(n => !fresh.has(n) && !last.files.has(n)) || [...last.files].some(n => !names.includes(n))) return full();
  const db = await env.store.profile(profile);
  const inDb = new Set(db.column('SELECT game_id FROM games'));
  if (inDb.size !== last.games.size || [...inDb].some(id => !last.games.has(id))) return full();

  const origin = new Map([...last.games].map(([id, [file]]) => [id, file]));
  const now = new Map();
  const { games, positions, stats } = normalise(await rawFiles(env.files, profile, written), profile.username, null, now);
  // a game in two files: which one it is read from is the full build's to say
  if ([...now].some(([id, file]) => origin.has(id) && origin.get(id) !== file)) return full();
  const removed = [...origin].filter(([id, file]) => fresh.has(file) && !now.has(id)).map(([id]) => id);
  const changed = changedGames(db, games, positions);
  updateGames(db, games.filter(g => changed.has(g.game_id)), positions.filter(p => changed.has(p.game_id)), removed);
  for (const [id, file] of now) origin.set(id, file);
  for (const id of removed) origin.delete(id);
  onStep?.('normalise');

  const evals = evalSignatures(db);     // before the evals are read, as in rebuild
  for (const [id, sig] of evals) if (last.games.get(id)?.[1] !== sig) changed.add(id);
  const classified = new Set(db.column('SELECT game_id FROM move_fingerprints'));
  for (const id of evals.keys()) if (!classified.has(id)) changed.add(id);
  const ids = [...changed].filter(id => evals.has(id));
  const out = { normalise: stats, site: await env.siteGames(db, profile, ids, removed) };
  out.site ??= await env.site(db, profile);      // its files aren't what the record says
  onStep?.('site');
  out.classify = classifyGames(db, ids, removed);
  // the insights are made from every game's moves: only when one changed
  if (changed.size || removed.length || !(await env.files.exists(`${profile.siteDir}/insights.html`))) {
    out.aggregates = await buildAggregates(db, env.files, profile);
  }
  onStep?.('aggregates');
  await writeLastBuild(env.files, profile, { files: names, origin, evals });
  return out;
}

/** ingest.fetch: the profile's games from its site into raw/, a page at a time: the newest page for a new profile,
 * the page before the oldest on disk with `older`, what's new since the newest with `refresh`.
 * written: a Set to fill with the raw files it wrote. */
export function fetchProfile(env, profile, { refresh = false, older = false, onProgress = null, onWait = null, written } = {}) {
  return fetchGames(ingestCtx(env, profile, { onWait, written }), profile, { refresh, older, onProgress });
}

/** Runner._ingest (and _older with `older`): a page of games, then the profile rebuilt. Returns {fetch, ...rebuild}. */
export async function ingestProfile(env, profile, { older = false, onProgress = null, onWait = null, onStep = null } = {}) {
  const fetched = await fetchProfile(env, profile, { older, onProgress, onWait });
  return { fetch: fetched, ...(await rebuild(env, profile, { onStep })) };
}

/** The ids of the profile's games in its database. */
export async function gameIds(env, profile) {
  return new Set((await env.store.profile(profile)).column('SELECT game_id FROM games'));
}

/** A refresh's two halves: what's new on the site (then onFetched(stats)), and the games it changed rebuilt. Returns
 * {fetch, ...rebuild's}. */
export async function fetchChanged(env, profile, { onWait = null, onStep = null, onFetched = null } = {}) {
  const last = await readLastBuild(env.files, profile);
  const written = new Set();
  const fetched = await fetchProfile(env, profile, { refresh: true, onWait, written });
  onFetched?.(fetched);
  return { fetch: fetched, ...(await rebuildChanged(env, profile, { last, written, onStep })) };
}

/** Runner._refresh: what's new on the site, the profile rebuilt, and the games it brought flagged "new" until
 * opened. Python takes the before/after ids from site/games.json; they're the database's here (the same games,
 * without waiting for the site). Returns {fetch, ...rebuild, added: [ids]}. */
export async function refreshProfile(env, profile, { onWait = null, onStep = null } = {}) {
  const had = await gameIds(env, profile);
  const out = await fetchChanged(env, profile, { onWait, onStep });
  out.added = [...(await gameIds(env, profile))].filter(id => !had.has(id)).sort();
  await env.profiles.addUnseen(profile.id, out.added);
  return out;
}

/** ingest.count_new: games the site has that aren't on disk yet (the home screen's badge). Read-only. */
export function countNew(env, profile) {
  return ingestCountNew(ingestCtx(env, profile), profile);
}

/** POST /api/pgn's first half: the PGN filed under its digest in the profile's pgn/, and the ids of the standard
 * games normalise finds in it (none: the caller says "no standard game found"). The rebuild is the caller's. */
export async function addPgn(env, profile, text, reviewAs = null) {
  const digest = await storePgn(ingestCtx(env, profile), profile, text, reviewAs);
  const stored = await env.files.readText(`${profile.pgnDir}/${digest}.pgn`);
  return { digest, gameIds: [...parsePgnText(stored, profile.username, digest)].map(([row]) => row.game_id) };
}
