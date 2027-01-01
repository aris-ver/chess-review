// The database: SQLite in place of chess_review/db.py's DuckDB views over parquet. One interface, two drivers:
// node:sqlite on the desktop (db-node.js) and SQLite WASM in OPFS in the browser (js/web/db.js). Pure: nothing here
// imports either, so the browser and Node load the same file.
//
// The files, by name relative to the data directory (as the Python ones are):
//
//     evals.sqlite                  the shared engine cache, keyed by position: evals, evals_multipv (was evals.duckdb)
//     progress.sqlite               puzzle progress across profiles: puzzle_attempts, puzzle_solved, puzzle_daily
//                                   (was puzzle_attempts*.jsonl, puzzle_solved.jsonl, puzzle_daily.jsonl)
//     profiles/<id>/games.sqlite    one player's games, positions, moves (was games/positions/moves.parquet), the
//                                   moves' fingerprints (was moves.fp.json) and the own-puzzle review record
//                                   (puzzle_attempts, was profiles/<id>/puzzle_attempts*.jsonl)
//
// A profile's connection has evals.sqlite attached (as `ev`), so `games`, `positions`, `moves`, `evals` and
// `evals_multipv` all answer unqualified, as on the connection db.connect(profile) gives in Python, and its queries
// port as they are. `positions` has fen_key as a stored column, filled on insert.
//
// Values: what SQLite has no type for is encoded on the way in and decoded on the way out by the column's declared
// type: BOOLEAN columns hold 0/1 and come back as true/false, JSON columns (pv, marks) hold JSON text and come back
// parsed. Decoding needs a declared type, so it happens for plain column references (also through a join or a view),
// not for expressions: `SELECT pv` is a list, `SELECT coalesce(pv, '[]')` is text. TIMESTAMP is ISO text.
//
// A driver opens a database by name and gives back a raw connection:
//     { prepare(sql) → { all(params), get(params), run(params) → {changes, lastInsertRowid}, decltypes() },
//       exec(sql), attach(name, schema), close() }
// with rows as plain objects and params as an array of SQLite values. Everything else is here.

import { fenKey } from '../core/fen.js';

export const EVALS = 'evals.sqlite';
export const PROGRESS = 'progress.sqlite';
export const profileDb = id => `profiles/${id}/games.sqlite`;

// 2: puzzle_solved.clean (SOLVED_CLEAN). 3: a profile's own_puzzles (OWN_PUZZLES_SCHEMA). 4: evals_fast, the
// positions of the engine cache searched by a fast review (EVALS_FAST_SCHEMA). 5: progress.sqlite's drill_attempts
// (DRILL_ATTEMPTS_SCHEMA), the endgame drills' record. 6: drill_attempts' clock columns (DRILL_CLOCK_COLUMNS), for
// the timed levels. 7: progress.sqlite's lesson_progress (LESSON_PROGRESS_SCHEMA), the opening lessons'. A database made at an earlier version is brought up to this one as it is opened (UPGRADES), and a new one is made at 1 and brought up the
// same way, so the two have the same schema to the letter (sqlite_master's text of an altered table isn't what a
// CREATE TABLE of it would say).
export const SCHEMA_VERSION = 7;

/** (name, SQL type) in order, as normalise.GAMES_SCHEMA */
export const GAMES_SCHEMA = [
  ['game_id', 'TEXT'],
  ['played_at', 'TIMESTAMP'],
  ['time_control', 'TEXT'],
  ['time_class', 'TEXT'],
  ['my_colour', 'TEXT'],
  ['my_rating', 'INTEGER'],
  ['opponent_rating', 'INTEGER'],
  ['result', 'TEXT'],
  ['termination', 'TEXT'],
  ['eco', 'TEXT'],
  ['opening_name', 'TEXT'],
  ['opponent', 'TEXT'],
  ['my_name', 'TEXT'],
];

/** as normalise.POSITIONS_SCHEMA, plus fen_key (a computed column of Python's positions view) */
export const POSITIONS_SCHEMA = [
  ['game_id', 'TEXT'],
  ['ply', 'INTEGER'],
  ['fen', 'TEXT'],
  ['move_played', 'TEXT'],
  ['side_to_move', 'TEXT'],
  ['clock_remaining', 'INTEGER'],
  ['fen_key', 'TEXT'],
];

/** as classify.MOVES_SCHEMA */
export const MOVES_SCHEMA = [
  ['game_id', 'TEXT'],
  ['ply', 'INTEGER'],
  ['side_to_move', 'TEXT'],
  ['is_mine', 'BOOLEAN'],
  ['move_played', 'TEXT'],
  ['san', 'TEXT'],
  ['best_move', 'TEXT'],
  ['best_san', 'TEXT'],
  ['n_legal', 'INTEGER'],
  ['is_forced', 'BOOLEAN'],
  ['in_book', 'BOOLEAN'],
  ['wp_before', 'REAL'],      // mover POV, 0-100
  ['wp_after', 'REAL'],
  ['wp_loss', 'REAL'],        // max(0, before - after)
  ['accuracy', 'REAL'],       // lichess per-move accuracy, 0-100
  ['label', 'TEXT'],
  ['only_move', 'BOOLEAN'],   // MultiPV says #1 was the only good move (NULL without MultiPV)
  ['clock_remaining', 'INTEGER'],
  ['time_spent', 'INTEGER'],
];

/** as analyse.SCHEMA */
export const EVALS_SCHEMA = [
  ['fen_key', 'TEXT'],
  ['nodes', 'INTEGER'],
  ['eval_cp', 'INTEGER'],
  ['mate_in', 'INTEGER'],
  ['best_move', 'TEXT'],
  ['pv', 'JSON'],
];

export const EVALS_MULTIPV_SCHEMA = [
  ['fen_key', 'TEXT'],
  ['rank', 'INTEGER'],
  ['move', 'TEXT'],
  ['eval_cp', 'INTEGER'],
  ['mate_in', 'INTEGER'],
  ['pv', 'JSON'],
];

/** The keys of the evals (and evals_multipv) rows a fast review searched, at FAST_NODES rather than the full
 * DEFAULT_NODES (eval-cache.js writeResults): a full search of the position replaces them and drops its mark. */
export const EVALS_FAST_SCHEMA = [
  ['fen_key', 'TEXT'],
];

/** One line of puzzle_attempts.jsonl ({id, ts, solved, ms, hinted, rating}; own puzzles have no rating). `archive`
 * is the reset it was moved aside by (`reset-<when>`, as the .reset-<when>.jsonl file was named), NULL while
 * current; seq keeps the file's order. */
export const ATTEMPTS_SCHEMA = [
  ['seq', 'INTEGER'],
  ['archive', 'TEXT'],
  ['id', 'TEXT'],
  ['ts', 'INTEGER'],
  ['solved', 'BOOLEAN'],
  ['ms', 'INTEGER'],
  ['hinted', 'BOOLEAN'],
  ['rating', 'INTEGER'],
];

/** One attempt at an endgame drill (docs/training-grounds.md; server/drills.js): a line of drill_attempts.jsonl, {id,
 * ts, ending, level, fen, dtm, budget, moves_used, result, ms, worst_loss}. `fen` is the start position as shown.
 * dtm and budget are null for the king and pawn endings; worst_loss is the moves the costliest move cost, -1 when no
 * move lost ground, null when a move threw the result. The level an ending is at is worked out from these rows. */
export const DRILL_ATTEMPTS_SCHEMA = [
  ['seq', 'INTEGER'],
  ['id', 'TEXT'],
  ['ts', 'INTEGER'],
  ['ending', 'TEXT'],
  ['level', 'INTEGER'],
  ['fen', 'TEXT'],
  ['dtm', 'INTEGER'],
  ['budget', 'INTEGER'],
  ['moves_used', 'INTEGER'],
  ['result', 'TEXT'],
  ['ms', 'INTEGER'],
  ['worst_loss', 'INTEGER'],
];
/** Since schema 6, a timed attempt's clock (core/drill-clock.js; all NULL for an untimed one, whose line is as it
 * was): clock {tier, base_ms, inc_ms}, move_ms the think time of each of the user's turns, paused how many times the
 * clock was paused. Timed rows sync in drill_timed.jsonl, untimed ones in drill_attempts.jsonl (sync.js). */
export const DRILL_CLOCK_COLUMNS = [['clock', 'JSON'], ['move_ms', 'JSON'], ['paused', 'INTEGER']];
/** the columns a drill_attempts row has now */
export const DRILL_ROW = [...DRILL_ATTEMPTS_SCHEMA, ...DRILL_CLOCK_COLUMNS];

/** What you have learned in the opening trainer (lesson-progress.js), since schema 7: {id, ts, v}, one row per id. */
export const LESSON_PROGRESS_SCHEMA = [['id', 'TEXT'], ['ts', 'INTEGER'], ['v', 'TEXT']];

/** puzzle_solved.jsonl: {id, ts}, as the Python app wrote it and schema 1 made it; and since schema 2 {id, ts,
 * clean: true} for a puzzle solved without a mistake or a hint on a later go (SOLVED_CLEAN, NULL otherwise). */
export const SOLVED_SCHEMA = [
  ['seq', 'INTEGER'],
  ['id', 'TEXT'],
  ['ts', 'INTEGER'],
];
export const SOLVED_CLEAN = ['clean', 'BOOLEAN'];
/** the columns a puzzle_solved row has now */
export const SOLVED_ROW = [...SOLVED_SCHEMA, SOLVED_CLEAN];

/** puzzle_daily.jsonl: {date, n, id, solved, clean, ms, marks} */
export const DAILY_SCHEMA = [
  ['seq', 'INTEGER'],
  ['date', 'TEXT'],
  ['n', 'INTEGER'],
  ['id', 'TEXT'],
  ['solved', 'BOOLEAN'],
  ['clean', 'BOOLEAN'],
  ['ms', 'INTEGER'],
  ['marks', 'JSON'],
];

/** A profile's own puzzles as they sync (own-puzzles.js ownLine): the ones made from its games here, and the ones
 * another device made, which need no games or analysis to be played. One line per puzzle id. */
export const OWN_PUZZLES_SCHEMA = [
  ['id', 'TEXT'],
  ['line', 'TEXT'],
];

const SEQ = 'seq INTEGER PRIMARY KEY AUTOINCREMENT';

function table(name, schema, extra = []) {
  const cols = schema.map(([n, t]) => (n === 'seq' ? SEQ : `"${n}" ${t}`));
  return `CREATE TABLE IF NOT EXISTS ${name} (\n  ${[...cols, ...extra].join(',\n  ')}\n);`;
}

export const EVALS_DDL = [
  table('evals', EVALS_SCHEMA, ['PRIMARY KEY (fen_key)']),
  table('evals_multipv', EVALS_MULTIPV_SCHEMA, ['PRIMARY KEY (fen_key, rank)']),
  table('evals_fast', EVALS_FAST_SCHEMA, ['PRIMARY KEY (fen_key)']),
].join('\n');

export const PROGRESS_DDL = [
  table('puzzle_attempts', ATTEMPTS_SCHEMA),
  'CREATE INDEX IF NOT EXISTS puzzle_attempts_id ON puzzle_attempts (id);',
  table('puzzle_solved', SOLVED_SCHEMA),
  table('puzzle_daily', DAILY_SCHEMA),
].join('\n');

export const PROFILE_DDL = [
  table('games', GAMES_SCHEMA, ['PRIMARY KEY (game_id)']),
  table('positions', POSITIONS_SCHEMA, ['PRIMARY KEY (game_id, ply)']),
  'CREATE INDEX IF NOT EXISTS positions_fen_key ON positions (fen_key);',
  table('moves', MOVES_SCHEMA, ['PRIMARY KEY (game_id, ply)']),
  table('move_fingerprints', [['game_id', 'TEXT'], ['fp', 'TEXT']], ['PRIMARY KEY (game_id)']),
  table('puzzle_attempts', ATTEMPTS_SCHEMA),
  'CREATE INDEX IF NOT EXISTS puzzle_attempts_id ON puzzle_attempts (id);',
].join('\n');

const hasTable = (db, t) => !!db.value("SELECT count(*) FROM main.sqlite_master WHERE type = 'table' AND name = ?", [t]);
const hasColumn = (db, t, c) => !!db.value(`SELECT count(*) FROM pragma_table_info('${t}', 'main') WHERE name = ?`, [c]);

/** [version, step]: what brings a database at the version before up to this one. Each step looks for what it
 * changes, so it does nothing to a database that hasn't that table (an evals or profile database). */
const UPGRADES = [
  [2, db => {
    if (hasTable(db, 'puzzle_solved') && !hasColumn(db, 'puzzle_solved', 'clean')) db.exec(`ALTER TABLE puzzle_solved ADD COLUMN "clean" BOOLEAN`);
  }],
  [3, db => {
    if (hasTable(db, 'moves')) db.exec(table('own_puzzles', OWN_PUZZLES_SCHEMA, ['PRIMARY KEY (id)']));
  }],
  [4, db => {
    if (hasTable(db, 'evals')) db.exec(table('evals_fast', EVALS_FAST_SCHEMA, ['PRIMARY KEY (fen_key)']));
  }],
  [5, db => {
    if (hasTable(db, 'puzzle_solved')) {
      db.exec(table('drill_attempts', DRILL_ATTEMPTS_SCHEMA));
      db.exec('CREATE INDEX IF NOT EXISTS drill_attempts_ending ON drill_attempts (ending);');
      db.exec('CREATE INDEX IF NOT EXISTS drill_attempts_id ON drill_attempts (id);');
    }
  }],
  [6, db => {
    if (!hasTable(db, 'drill_attempts')) return;
    for (const [c, t] of DRILL_CLOCK_COLUMNS) if (!hasColumn(db, 'drill_attempts', c)) db.exec(`ALTER TABLE drill_attempts ADD COLUMN "${c}" ${t}`);
  }],
  [7, db => {
    if (hasTable(db, 'puzzle_solved')) db.exec(table('lesson_progress', LESSON_PROGRESS_SCHEMA, ['PRIMARY KEY (id)']));
  }],
];

/** A JS value as SQLite stores it. */
export function encode(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object' && !ArrayBuffer.isView(v)) return JSON.stringify(v);
  return v;
}

const DECODE = {
  BOOLEAN: v => (v === null ? null : !!v),
  JSON: v => (v === null || typeof v !== 'string' ? v : JSON.parse(v)),
};

/** One connection. Every method is synchronous: both drivers are (node:sqlite, and SQLite WASM in a worker). */
export class Db {
  /** @param raw a driver's connection; @param name the database's name (EVALS, PROGRESS, profileDb(id)) */
  constructor(raw, name) {
    this.raw = raw;
    this.name = name;
    this.statements = new Map();
    this.depth = 0;
  }

  statement(sql) {
    let s = this.statements.get(sql);
    if (!s) {
      const stmt = this.raw.prepare(sql);
      const types = stmt.decltypes();
      const decoders = Object.entries(types).filter(([, t]) => t && DECODE[t.toUpperCase()])
        .map(([col, t]) => [col, DECODE[t.toUpperCase()]]);
      s = { stmt, decoders };
      if (this.statements.size > 500) this.statements.clear();
      this.statements.set(sql, s);
    }
    return s;
  }

  decode(row, decoders) {
    for (const [col, f] of decoders) row[col] = f(row[col]);
    return row;
  }

  /** Every row, as objects column name → value. */
  all(sql, params = []) {
    const { stmt, decoders } = this.statement(sql);
    const rows = stmt.all(params.map(encode));
    if (decoders.length) for (const r of rows) this.decode(r, decoders);
    return rows;
  }

  /** The first row, or undefined. */
  get(sql, params = []) {
    const { stmt, decoders } = this.statement(sql);
    const row = stmt.get(params.map(encode));
    return row === undefined ? undefined : this.decode(row, decoders);
  }

  /** The first column of every row. */
  column(sql, params = []) {
    return this.all(sql, params).map(r => r[Object.keys(r)[0]]);
  }

  /** The first column of the first row (undefined without one). */
  value(sql, params = []) {
    const r = this.get(sql, params);
    return r === undefined ? undefined : r[Object.keys(r)[0]];
  }

  /** A statement that returns no rows: { changes, lastInsertRowid }. */
  run(sql, params = []) {
    return this.statement(sql).stmt.run(params.map(encode));
  }

  /** Statements without parameters, any number of them. */
  exec(sql) {
    this.raw.exec(sql);
  }

  /** fn() in one transaction: committed when it returns, rolled back when it throws. Nested calls join the outer
   * one. fn must not await: the connection is shared, and a transaction open across an await would take in
   * whatever else ran meanwhile. */
  tx(fn) {
    if (this.depth) return fn();
    this.raw.exec('BEGIN IMMEDIATE');
    this.depth = 1;
    try {
      const out = fn();
      this.raw.exec('COMMIT');
      return out;
    } catch (e) {
      this.raw.exec('ROLLBACK');
      throw e;
    } finally {
      this.depth = 0;
    }
  }

  /** rows (objects) into table, schema's columns in order: a key a row lacks is NULL, one the schema lacks is dropped,
   * as db.write_parquet does. or: 'IGNORE' | 'REPLACE' | ''. Returns the number of rows inserted. */
  insert(table, schema, rows, or = '') {
    const cols = schema.map(c => (Array.isArray(c) ? c[0] : c)).filter(c => c !== 'seq');
    const sql = `INSERT ${or ? `OR ${or} ` : ''}INTO ${table} (${cols.map(c => `"${c}"`).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`;
    const { stmt } = this.statement(sql);
    let n = 0;
    this.tx(() => {
      for (const r of rows) n += stmt.run(cols.map(c => encode(r[c]))).changes;
    });
    return n;
  }

  close() {
    this.statements.clear();
    this.raw.close();
  }
}

/** Opens the databases by name through a driver and keeps one connection to each. The driver:
 *     { open(name) → Promise<raw connection>, remove(name) → Promise, exists(name) → Promise<bool> }
 * (db-node.js's nodeSqlite(dataDir), js/web/db.js's webSqlite()). */
export class Store {
  constructor(driver) {
    this.driver = driver;
    this.open = new Map();     // name → Promise<Db>
  }

  async connect(name, ddl, attach = []) {
    if (!this.open.has(name)) {
      const p = (async () => {
        const raw = await this.driver.open(name);
        const db = new Db(raw, name);
        try {
          for (const [other, as] of attach) await this.ensure(other);
          for (const [other, as] of attach) raw.attach(other, as);
          const v = db.value('PRAGMA user_version');
          if (v < SCHEMA_VERSION) {
            db.tx(() => {
              if (v === 0) db.exec(ddl);
              for (const [to, step] of UPGRADES) if (v < to) step(db);
              db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
            });
          }
        } catch (e) {
          raw.close();
          throw e;
        }
        return db;
      })();
      this.open.set(name, p);
      p.catch(() => this.open.delete(name));
    }
    return this.open.get(name);
  }

  /** The schema of a database another one attaches exists before it is attached. */
  async ensure(name) {
    if (name === EVALS) await this.evals();
    else if (name === PROGRESS) await this.progress();
  }

  /** The engine cache on its own (evals, evals_multipv, evals_fast). */
  evals() {
    return this.connect(EVALS, EVALS_DDL);
  }

  /** Puzzle progress across profiles (puzzle_attempts, puzzle_solved, puzzle_daily) and the endgame drills' record
   * (drill_attempts), and the opening lessons' (lesson_progress). */
  progress() {
    return this.connect(PROGRESS, PROGRESS_DDL);
  }

  /** A profile's games, positions and moves with the engine cache attached: db.connect(profile).
   * @param profile a profiles.js profile, or its id */
  profile(profile) {
    const id = typeof profile === 'string' ? profile : profile.id;
    return this.connect(profileDb(id), PROFILE_DDL, [[EVALS, 'ev']]);
  }

  /** Close one database (by name) or all of them. */
  async close(name = null) {
    for (const [n, p] of [...this.open]) {
      if (name !== null && n !== name) continue;
      this.open.delete(n);
      try {
        (await p).close();
      } catch {
        // it never opened
      }
    }
  }

  /** Close and delete a profile's database (profiles.remove does this before deleting the profile's files). */
  async drop(profile) {
    const name = profileDb(typeof profile === 'string' ? profile : profile.id);
    await this.close(name);
    await this.driver.remove(name);
  }
}

/** A position row as the positions table holds it: normalise's row with its fen_key. */
export const withFenKey = r => (r.fen_key ? r : { ...r, fen_key: fenKey(r.fen) });

/** Replace a profile's games and positions with normalise's output, as normalise.build rewrites games.parquet and
 * positions.parquet: games and positions are normalise's row objects (GAMES_SCHEMA, POSITIONS_SCHEMA without
 * fen_key). The moves stay as they are until classify.build rewrites them, as moves.parquet does. */
export function writeGames(db, games, positions) {
  db.tx(() => {
    db.exec('DELETE FROM games; DELETE FROM positions;');
    db.insert('games', GAMES_SCHEMA, games);
    db.insert('positions', POSITIONS_SCHEMA, positions.map(withFenKey));
  });
}

/** writeGames for some of the games: those in `removed` (ids) out, `games` and their positions put in place of what
 * the profile has under the same ids. */
export function updateGames(db, games, positions, removed = []) {
  db.tx(() => {
    for (const id of [...removed, ...games.map(g => g.game_id)]) {
      db.run('DELETE FROM games WHERE game_id = ?', [id]);
      db.run('DELETE FROM positions WHERE game_id = ?', [id]);
    }
    db.insert('games', GAMES_SCHEMA, games);
    db.insert('positions', POSITIONS_SCHEMA, positions.map(withFenKey));
  });
}
