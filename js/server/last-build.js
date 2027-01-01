// What a profile's last build was made from (profiles/<id>/built.json), so that a refresh redoes only the games that
// are new or whose inputs changed (games.js rebuildChanged) rather than checking every one:
//
//   {version, username, files: [raw file names], games: {game_id: [file, evals]}}
//
// file: the raw file the game came from; evals: evalSignatures' text for it.
// The record holds only while it describes the raw files and the database, so it is deleted before a raw file is
// written (games.js ingestCtx) and written once a build has ended: a fetch or a build cut short leaves none, and
// the next build is a full one. So does anything in it that doesn't match.
//
// The code's version is left out on purpose: after an update the games already there keep the reviews they have, so
// that the latest game isn't kept waiting for them. One made by other code is brought up to date as it is opened
// (site.js currentReview). Bump BUILD_VERSION for a change every stored game must be rebuilt for at once.

const BUILD_VERSION = 1;

const path = p => `${p.dir}/built.json`;

/** The record, or null when there is none for this version and player. */
export async function readLastBuild(files, p) {
  let d;
  try {
    d = JSON.parse(await files.readText(path(p)));
  } catch {
    return null;      // cut short while it was written: as if there were none
  }
  if (!d || d.version !== BUILD_VERSION || d.username !== p.username || !Array.isArray(d.files) || !d.games) return null;
  return { files: new Set(d.files), games: new Map(Object.entries(d.games)) };
}

export const dropLastBuild = (files, p) => files.remove(path(p));

/** files: names; origin: game_id → file name; evals: evalSignatures as they were before the build read the evals. */
export function writeLastBuild(files, p, { files: names, origin, evals }) {
  const games = {};
  for (const [id, file] of origin) games[id] = [file, evals.get(id) ?? null];
  return files.writeText(path(p), JSON.stringify({ version: BUILD_VERSION, username: p.username, files: [...names], games }));
}

/** game_id → a text that changes whenever an eval of one of its positions does. An eval is only ever added, or
 * replaced by deleting its row and inserting another (eval-cache.js writeResults): the counts and the rows' ids tell. */
export function evalSignatures(db) {
  return new Map(db.all(`
    SELECT p.game_id, count(*) n, count(e.rowid) evals, total(e.rowid) ids, count(f.rowid) fast,
           sum((SELECT count(*) FROM evals_multipv m WHERE m.fen_key = p.fen_key)) lines
    FROM positions p LEFT JOIN evals e ON e.fen_key = p.fen_key LEFT JOIN evals_fast f ON f.fen_key = p.fen_key
    GROUP BY p.game_id`).map(r => [r.game_id, [r.n, r.evals, r.ids, r.fast, r.lines].join()]));
}
