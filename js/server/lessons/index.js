// The openings with lessons, one file each: <id>.js, by its id in the built data's index (data/opening-trees/<tag>/index.json;
// how to write one: README.md). They are read when the trainer first asks, not when the app starts: 22 openings are
// some 600 kB of text (190 gzipped), which the web app's worker would otherwise fetch before it answers anything. So the
// import below is made from the id: scripts/build_web.js fetches every import it can read with the worker's own code.
import { prepare } from '../guided-lines.js';

export const LESSONS = ['w-danish', 'w-evans', 'w-fried-liver', 'w-italian-game', 'w-scotch-gambit', 'w-scotch-game',
  'w-sicilian-defense-2-nf3', 'w-smith-morra', 'w-french-defense-advance-variation', 'w-caro-kann-defense-advance-variation', 'w-scandinavian-defense-3-nc3',
  'w-kings-gambit', 'w-bdg', 'w-london-system', 'w-queens-gambit', 'w-ruy-lopez',
  'b-italian-game-two-knights-defense', 'b-scandinavian-defense', 'b-stafford', 'b-sicilian-defense', 'b-caro-kann-defense',
  'b-french-defense', 'b-queens-pawn-game-1-d5'];

const loaded = new Map(), failed = new Map();

/** One opening's lessons (guided-lines.js, prepare). A file that didn't load is asked for again next time, under
 * another address, as a browser may remember the failure. */
export function loadLessons(id) {
  if (!loaded.has(id)) {
    const n = failed.get(id) ?? 0;
    loaded.set(id, import(`./${id}.js${n ? `?retry=${n}` : ''}`).then(m => prepare(id, m.default)).catch(e => {
      loaded.delete(id);
      failed.set(id, n + 1);
      throw e;
    }));
  }
  return loaded.get(id);
}

/** Every opening's lessons, without one whose file can't be read (it has Practice alone meanwhile): `failed` hears of it. */
export async function allLessons(ids = LESSONS, failed = () => {}) {
  const all = await Promise.allSettled(ids.map(loadLessons));
  all.forEach((r, i) => { if (r.status === 'rejected') failed(ids[i], r.reason); });
  return all.filter(r => r.status === 'fulfilled').map(r => r.value);
}
