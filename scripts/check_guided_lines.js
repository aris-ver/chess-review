// Checks the opening trainer's guided lines (js/server/lessons/, README.md there), three ways:
//   texts    every text's claims against the board, and its words against its claims (js/tools/lesson-claims/)
//   claims   the ones only the engine can settle: best, threat, equal... (engine.js there has the thresholds)
//   moves    every move against the engine's best there, in pawns (moves.js there): none of yours, shown or to find, may
//            give much away unless the file says why (`gives`), and a mistake of theirs has to be one the line speaks of
// It also lists the waivers, and the texts with a word only a reader can judge.
// With --advice, also what a text leaves unanswered (advice.js there): the other side's best replies to a move it
// recommends, or a better move of theirs it names, when only one answer is good and nothing says which; and ends over
// their word limit.
//
//   node scripts/check_guided_lines.js [--no-engine] [--brief] [--advice] [opening or line id ...]
//
// An opening's id finds its file whether lessons/index.js lists it yet or not. --brief: no table of the moves, only those
// that fail, those excused and their mistakes; and no engine claims that hold. NODES per position (default 500,000), JOBS
// engines at once; answers are kept in data/lesson-evals.jsonl, so a second run asks only about what changed.
//
// Exits 1 on a problem with a text, a claim or a move.

import { boardFromFen, fen, parseUci, san } from '../js/core/chess.js';
import { LESSONS, loadLessons } from '../js/server/lessons/index.js';
import { END_WORDS, planFails, planOf, questions, unanswered } from '../js/tools/lesson-claims/advice.js';
import { settle } from '../js/tools/lesson-claims/engine.js';
import { checkMoves } from '../js/tools/lesson-claims/moves.js';
import { boardsOf, checkSet } from '../js/tools/lesson-claims/texts.js';
import { MATE, scorer } from '../js/tools/lesson-scores.js';

const flags = process.argv.slice(2).filter(a => a.startsWith('--')), ids = process.argv.slice(2).filter(a => !a.startsWith('--'));
const opening = ids.filter(id => /^[wb]-/.test(id)), lineIds = ids.filter(id => !/^[wb]-/.test(id)), brief = flags.includes('--brief');
const sets = [];
for (const id of opening.length ? opening : LESSONS) {
  const s = await loadLessons(id);
  sets.push({ ...s, lines: s.lines.filter(l => !lineIds.length || lineIds.includes(l.id)) });
}

let bad = 0;
const checks = sets.map(s => ({ s, ...checkSet(s) }));
for (const { s, problems, waivers, judged, tasks } of checks) {
  console.log(`\n${s.id}: ${s.lines.length} lines, ${problems.length} problems with the texts, ${waivers.length} waivers`);
  for (const p of problems) console.log(`  ${p.where}: ${p.problem}${p.text ? `\n      "${p.text}"` : ''}`);
  for (const w of waivers) console.log(`  waived  ${w.where}: "${w.word}", ${w.reason}`);
  for (const j of judged) console.log(`  read    ${j.where}: "${j.word}" in "${j.text}"`);
  if (flags.includes('--no-engine') && tasks.length) console.log(`  ${tasks.filter(t => !t.again).length} claims wait for the engine: not proved yet`);
  bad += problems.length;
}
if (flags.includes('--no-engine')) process.exit(bad ? 1 : 0);

const { score, asked, quit } = await scorer();
console.log('\nClaims the engine settles');
for (const [where, claim, r] of await Promise.all(checks.flatMap(c => c.tasks).filter(t => !t.again).map(async t => [t.where, t.claim, await settle(t.task, score)]))) {
  if (!r.ok) bad++;
  if (!brief || !r.ok) console.log(`  ${r.ok ? 'ok   ' : 'FALSE'} ${where}: ${claim}  (${r.why})`);
}

let open = 0, failed = 0;
if (flags.includes('--advice')) {
  console.log('\nPlans of the ends, after the other side\'s best replies');
  for (const { s } of checks) {
    const unread = s.lines.filter(l => !planOf(l.end)).map(l => l.id);
    if (unread.length) console.log(`  no move read in the end of ${unread.join(', ')}: check by hand`);
    for (const r of (await Promise.all(s.lines.map(l => planFails(s, l, score)))).flat()) { failed++; console.log(`  FAILS ${r.where}: ${r.said}`); }
  }
  console.log('\nAdvice left unanswered (for a reader: only ends that are too long fail)');
  for (const { s, tasks } of checks) {
    for (const l of s.lines) {
      const n = l.end.trim().split(/\s+/).length;
      if (n > END_WORDS) { open++; console.log(`  ${l.id} end: ${n} words, ${END_WORDS} at most`); }
    }
    for (const r of (await Promise.all(questions(s, tasks).map(q => unanswered(q, score)))).flat()) console.log(`  ${r.where}: ${r.said}`);
  }
}

let wrongs = 0, count = 0;
const pawns = v => (Math.abs(v) >= MATE ? 'mate' : (v > 0 ? '+' : '') + v.toFixed(2));
for (const { s, tasks } of checks) {
  const used = new Set();
  for (const l of s.lines) {
    count++;
    if (!brief) console.log(`\n${l.id}: ${l.name}`);
    const { boards } = boardsOf(l), evals = await Promise.all(l.moves.map(async (m, i) => {
      const f = fen(boards[i]), best = await score(f), own = best.best === m.uci ? best : await score(f, [m.uci]);
      return { fen: f, v: own.v, top: best.v, loss: Math.max(0, best.v - own.v), best: san(boards[i], parseUci(boardFromFen(f), best.best)) };
    }));
    for (const r of checkMoves(s, l, evals, tasks.filter(t => t.line === l.id), used)) {
      if (r.problem) wrongs++;
      if (brief && !r.problem && !r.mistake && !r.given) continue;
      console.log(`  ${brief ? `${l.id} ` : ''}${r.move.padEnd(13)}${r.who.padEnd(8)}${pawns(r.v).padStart(6)}${r.best ? `  -${r.loss.toFixed(2)} (best ${r.best})` : '  best'}`
        + `${r.mistake ? '  their mistake' : ''}${r.given ? `  given: ${r.given}` : ''}${r.problem ? `  <-- ${r.problem}` : ''}`);
    }
  }
  for (const k of lineIds.length ? [] : Object.keys(s.gives).filter(x => !used.has(x))) {
    wrongs++;
    console.log(`  ${s.id} gives "${k}": no shown move of yours of that name gives that much away`);
  }
}
console.log(`\n${count} lines, ${asked.size} searches, ${bad} problems with texts and claims, ${wrongs} with moves${flags.includes('--advice') ? `, ${open} ends too long, ${failed} plans that fail` : ''}`);
quit();
process.exitCode = bad || wrongs || open || failed ? 1 : 0;
