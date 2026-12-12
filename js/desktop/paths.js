// Where the desktop app finds its files: the same places the Python app (chess_review/config.py) used, so the
// Electron build takes over its data folder.

import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The repo checkout (or, packaged, the root of app.asar): js/desktop/../.. */
export const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

/** config.DATA: $CHESS_REVIEW_DATA, else the per-user data folder for a packaged app, else data/ in the checkout. */
export function dataDir({ packaged, env = process.env, platform = process.platform, home = homedir() }) {
  if (env.CHESS_REVIEW_DATA) return env.CHESS_REVIEW_DATA;
  if (!packaged) return join(ROOT, 'data');
  if (platform === 'win32') return join(env.LOCALAPPDATA || home, 'chess-review');
  return join(env.XDG_DATA_HOME || join(home, '.local', 'share'), 'chess-review');
}

/** config.STOCKFISH: $STOCKFISH, else bin/stockfish(.exe): beside app.asar in a packaged app (resources/bin, an
 * extraResource: an executable can't run from inside the asar), else in the checkout. */
export function stockfishPath({ packaged, resources = process.resourcesPath, env = process.env, platform = process.platform }) {
  if (env.STOCKFISH) return env.STOCKFISH;
  const name = platform === 'win32' ? 'stockfish.exe' : 'stockfish';
  return join(packaged ? resources : ROOT, 'bin', name);
}

/** The page: chess_review/static (index.html, account.js, themes/), inside app.asar when packaged. */
export const STATIC_DIR = join(ROOT, 'chess_review', 'static');

/** The opening trainer's built-in data: the release asset of this tag (scripts/build_opening_trees.js's month). */
export const TREES_TAG = 'opening-trees-2026-11';

/** What app.asar carries beside the code (build.js): the puzzle pack, the packs, the opening book's keys and tree,
 * and the endgame drills' tables (a folder of kqk.bin ...). From a checkout: both from chess_review/puzzle_packs, no
 * book keys or tree (main.js makes them from DATA/book's TSVs instead), the tables from data/endgames
 * (scripts/build_endgame_tables.js). The opening trainer's trees (index.json and the .bin files) are not in the
 * asar but beside it (resources/opening-trees, an extraResource: about 100 MiB that would only slow the asar down);
 * from a checkout, data/opening-trees/<TREES_TAG>/. */
export function bundled({ packaged, resources = process.resourcesPath }) {
  if (packaged) {
    return { puzzles: join(ROOT, 'puzzle_packs', 'puzzles.json'), packs: join(ROOT, 'puzzle_packs', 'packs.json'),
             book: join(ROOT, 'book_keys.txt'), tree: join(ROOT, 'book_tree.json'), endgames: join(ROOT, 'endgames'),
             trees: join(resources, 'opening-trees') };
  }
  return { puzzles: join(ROOT, 'chess_review', 'puzzle_packs', 'puzzles.json'),
           packs: join(ROOT, 'chess_review', 'puzzle_packs', 'packs.json'), book: null, tree: null,
           endgames: join(ROOT, 'data', 'endgames'), trees: join(ROOT, 'data', 'opening-trees', TREES_TAG) };
}
