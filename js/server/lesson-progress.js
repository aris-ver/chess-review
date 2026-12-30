// What you have learned in the opening trainer: progress.sqlite's lesson_progress (db.js), one row per id with its
// value and when it was last set. It syncs with the account as lesson_progress.jsonl (sync.js), one line a row.
//
//     line:<lesson line's id>   'flawless' (played from memory without a mistake) or 'through' (mistakes put right)
//     miss:<position>           how often a position was missed in Practice, less each time it's recalled since
//     last                      the opening you were last in, for "Carry on"

import { BadRequest } from './http.js';

export const LINE = /^line:[A-Za-z0-9_-]{1,100}$/;
const MISS = /^miss:[a-h1-8qrbn]*\|(white|black)\|[a-h1-8qrbn ]*$/;
const LAST = /^(white|black)\|[a-h1-8qrbn ]{0,400}$/;
const MAX_ID = 1000, MAX_SET = 5000;

/** Whether v is a value that id can have. */
export function valid(id, v) {
  if (typeof id !== 'string' || id.length > MAX_ID || typeof v !== 'string') return false;
  if (LINE.test(id)) return v === 'flawless' || v === 'through';
  if (MISS.test(id)) return /^[1-9]\d{0,5}$/.test(v);
  return id === 'last' && LAST.test(v);
}

/** {id: value} for every row. */
export function all(db) {
  return Object.fromEntries(db.all('SELECT id, v FROM lesson_progress ORDER BY id').map(r => [r.id, r.v]));
}

/** Set the values given (null: the row goes). A line that is flawless stays so, and a value set again changes
 * nothing, so there is nothing to sync. Returns whether anything changed. */
export function set(db, values, now = Date.now() / 1000) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new BadRequest('set: {id: value} expected');
  const entries = Object.entries(values);
  if (entries.length > MAX_SET) throw new BadRequest(`set: more than ${MAX_SET} values`);
  for (const [id, v] of entries) if (!valid(id, v ?? (id.startsWith('miss:') ? '1' : v))) throw new BadRequest(`set: bad value for ${id.slice(0, 80)}`);
  return db.tx(() => {
    let changed = false;
    for (const [id, v] of entries) {
      const was = db.value('SELECT v FROM lesson_progress WHERE id = ?', [id]) ?? null;
      if (was === v || (was === 'flawless' && v === 'through')) continue;
      if (v === null) db.run('DELETE FROM lesson_progress WHERE id = ?', [id]);
      else db.run('INSERT OR REPLACE INTO lesson_progress (id, ts, v) VALUES (?, ?, ?)', [id, Math.floor(now), v]);
      changed = true;
    }
    return changed;
  });
}

/** One line per id out of several devices' lines, in the order of the ids: a flawless line beats one finished with
 * mistakes, else the one set last. */
export function bestLessons(lines) {
  const best = new Map();
  for (const ln of lines) {
    const v = JSON.parse(ln), was = best.get(v.id);
    const rank = x => [x.v === 'flawless' ? 1 : 0, Number(x.ts) || 0, String(x.v)];
    const a = rank(v), b = was && rank(was.v), i = b ? a.findIndex((x, k) => x !== b[k]) : 0;
    if (!was || (i >= 0 && a[i] > b[i])) best.set(v.id, { v, ln });
  }
  return [...best.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map(k => best.get(k).ln);
}
