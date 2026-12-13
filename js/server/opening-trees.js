// The opening trainer's built-in data: the tree files scripts/build_opening_trees.js made from a Lichess database
// month (js/tools/opening-trees/reduce.js says what a file holds, js/core/tree-file.js how it is laid out). Per
// opening one file per rating band and one for the strong players; the trainer reads them before it asks Lichess.
//
// The index (index.json) and the files come from the host: the desktop reads them from disk, the web worker
// from Cache Storage or the site. Neither is read until a drill needs it; a file is read once and at most
// MAX_FILES stay in memory.

import { boardFromFen, parseUci, san } from '../core/chess.js';
import { fenKey } from '../core/fen.js';
import { decodeTree } from '../core/tree-file.js';
import { nameOf } from '../core/opening-tree.js';
import { gunzip } from '../core/endgame-table.js';
import { STRONG, treeLine } from './opening-trainer.js';

/** A file the index lists can't be read (offline, a 404, a damaged file): not the same as "no data for this position". */
export class TreeMissing extends Error {}

export const MAX_FILES = 4;

const sameSet = (a, b) => a.length === b.length && a.every(v => b.includes(v));

export class OpeningTrees {
  /** index: async () → index.json's object, or null when there is none; read: async rel → a file's bytes (gzip), or
   * null when it isn't there. */
  constructor({ index, read }) {
    Object.assign(this, { indexFn: index, readFn: read });
    this.indexP = null;
    this.loaded = new Map();           // rel → Promise of the decoded file; insertion order is the LRU's
  }

  index() {
    if (!this.indexP) {
      this.indexP = Promise.resolve().then(() => this.indexFn()).catch(() => null);
      // a failed or missing index is asked for again next time
      this.indexP.then(v => { if (!v) this.indexP = null; });
    }
    return this.indexP;
  }

  async entry(uci, side) {
    const idx = await this.index();
    if (!idx?.openings) return null;
    // a variant (TREE_VARIANTS) is served by its base opening's files
    const line = treeLine(uci, side).join(' ');
    return idx.openings.find(o => o.side === side && o.uci.join(' ') === line) ?? null;
  }

  /** Whether there is a tree for exactly this line and side (or the variant of a built opening it is). */
  async has(uci, side) {
    return !!(await this.entry(uci, side));
  }

  /** {moves(fen, ratings)} for this line and side, or null when there is none. */
  async for(uci, side) {
    const o = await this.entry(uci, side);
    if (!o) return null;
    const trees = this;
    return {
      /** The position's moves in the explorer's shape ({total, moves, opening}), or null when the file doesn't cover it
       * (ratings other than one band or the strong players, the wrong side to move, past the file's depth, a position no
       * drill reaches). Throws TreeMissing when the file can't be read. */
      async moves(fen, ratings) {
        const file = ratings.length === 1 && o.files[String(ratings[0])] ? String(ratings[0])
          : sameSet(ratings, STRONG) && o.files.strong ? 'strong' : null;
        if (!file) return null;
        const f = o.files[file];
        const parts = fen.split(' '), stm = parts[1] === 'b' ? 'black' : 'white';
        const ply = 2 * ((Number(parts[5]) || 1) - 1) + (stm === 'black' ? 1 : 0);
        const tree = await trees.load(f.file);
        const { meta } = tree;
        if (stm !== meta.side_to_move || ply >= meta.max_ply) return null;
        const key = fenKey(fen), e = tree.lookup(key);
        if (!e) return null;
        const total = e.white + e.draws + e.black;
        const board = e.moves.length ? boardFromFen(fen) : null;
        return {
          total,
          moves: e.moves.map(m => {
            const games = m.white + m.draws + m.black;
            return { uci: m.uci, san: san(board, parseUci(board, m.uci)), games, share: total ? games / total : 0,
                     white: m.white, draws: m.draws, black: m.black, avg_rating: m.avg || null };
          }),
          opening: nameOf(key),
        };
      },
    };
  }

  /** One file decoded, from memory when it is there. */
  load(rel) {
    let p = this.loaded.get(rel);
    if (p) {
      this.loaded.delete(rel);         // most recently used last
      this.loaded.set(rel, p);
      return p;
    }
    p = (async () => {
      let bytes;
      try {
        bytes = await this.readFn(rel);
      } catch (e) {
        throw new TreeMissing(`${rel}: ${e?.message ?? e}`);
      }
      if (!bytes) throw new TreeMissing(`${rel}: not found`);
      try {
        return decodeTree(await gunzip(bytes));
      } catch (e) {
        throw new TreeMissing(`${rel}: ${e?.message ?? e}`);
      }
    })();
    this.loaded.set(rel, p);
    p.catch(() => { if (this.loaded.get(rel) === p) this.loaded.delete(rel); });     // tried again next call
    while (this.loaded.size > MAX_FILES) this.loaded.delete(this.loaded.keys().next().value);
    return p;
  }
}
