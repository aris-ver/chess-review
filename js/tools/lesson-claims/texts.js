// What a lesson's text says, against its claims (claims.js). Three rules, each naming what is missing when it isn't met:
//   words    "guards", "threat", "wins"...: a claim of one of the kinds that prove such a word (WORDS)
//   moves    a move it names is one of the line's, or one a claim plays (so it's legal where it's said)
//   squares  a square it names is where this move goes, is one of a claim's, or is in "the knight on c6" and "the e5 pawn",
//            which are looked up on the board themselves
// A waiver, `waive <word, move or square>: <reason>`, lets one through; every waiver is listed by the check. The words
// are matched, not understood: that a claim is there says that the board does what it says, not that the sentence says the
// same (README.md, "What the check can't see").

import { colorAt, copy, isCheck, opposite, parseSquare, parseUci, pieceTypeAt, push, boardFromFen } from '../../core/chess.js';
import { START_KEY } from '../../core/opening-tree.js';
import { ClaimError, kindsOf, prove } from './claims.js';

const GUARD = ['guards', 'only', 'undefended', 'guarded', 'hangs', 'safe'], NO_CHOICE = ['forced', 'every', 'double'];
/** [what in the text, the kinds of claim that prove it]. Where a phrase has a rule of its own, the word's is off. */
const WORDS = [
  [/\bbest\b/i, ['best']],
  [/\b(better|tougher|improves?)\b/i, ['improves', 'alternative', 'better', 'best', 'mistake']],
  [/\b(mistakes?|blunders?)\b/i, ['mistake']],
  [/\b(checkmates?|mates?|mating)\b/i, ['mate']],
  [/\b(checks?)\b/i, ['check', 'stops']],
  [/\b(block(s|ed|ing|ers?)?|in the way|between)\b/i, ['blocks', 'pins']],
  [/\b(pins?|pinned|pinning)\b/i, ['pins']],
  [/\b(forks?|forked|forking)\b/i, ['fork']],
  [/\b(threat(s|en|ens|ened|ening)?)\b/i, ['threat', 'double', 'plan', 'stops']],
  [/\b(attack(s|ed|er|ers|ing)?|hit(s|ting)?|targets?|aim(s|ing|ed)?|points? at|look(s|ing) at|eye(s|ing)|chas(e|es|ing)|pressure|bears? down)\b/i,
    ['attacks', 'attacked', 'fork', 'hangs', 'opens', 'discovers', 'threat', 'plan', 'pins']],
  [/\b(guard(s|ed|ing)?|defend(s|ed|er|ers|ing)?|protect(s|ed|ing)?|cover(s|ed|ing)?|support(s|ed|ing)?)\b/i, GUARD],
  [/\b(hangs?|hanging|loose|undefended|unguarded)\b/i, ['hangs', 'undefended', 'attacks']],
  [/\b(trap(s|ped)?|stuck|no way out)\b/i, ['trapped', 'stuck']],
  [/\b(opens?|opened|uncover(s|ed|ing)?|discover(s|ed|ing)?|frees?|freed|freeing)\b/i, ['opens', 'discovers', 'open', 'hangs', 'undefended', 'cannot']],
  [/\b(wins?|won|winning)\b/i, ['wins', 'they', 'hangs', 'winning', 'threat']],
  [/\b(loses?|lost|losing|drops? (a|the|your))\b/i, ['wins', 'they', 'hangs', 'trapped', 'mistake', 'material']],
  [/\b(equal|(?<!(this|your) )level|even game|balanced)\b/i, ['equal', 'material']],
  [/\b(ahead|(pawns?|pieces?|knight|bishop|rook|queen|exchange) (up|down)|material)\b/i, ['material', 'wins', 'they', 'better', 'winning']],
  [/\b(safe|safely)\b/i, ['safe']],
  [/\bonly\b/i, ['only', 'undefended', 'stops', 'equal', 'every', 'forced', 'double', 'material', 'legal', 'hangs', 'guarded', 'attacked', 'stuck']],
  [/\b(must|ha(s|ve) to|force[sd]?|forcing|whatever)\b/i, [...NO_CHOICE, 'check']],
  [/\b(can ?not|can(no|')t|couldn't)\b/i, ['cannot', 'pins', 'castling', 'not', 'every', 'forced', 'double', 'stuck', 'undefended']],
  [/\bcould only\b/i, NO_CHOICE],
  // a piece made to move or to let go: there must be no other reply, not just a check
  [/\b(king|queen|rook|bishop|knight|pawn) (must|ha(s|ve) to|is forced to)\b/i, NO_CHOICE],
];
/** Words that judge and that no claim proves: the check lists the texts with them for a reader. */
const JUDGED = /\b(solid|natural|strong|stronger|active|passive|comfortable|easy|hard|dangerous|quiet|useful|awkward|initiative|compensation|space|developed|development|tempo|always|never|usually)\b/i;

const MOVE = /(?<![\w.])(?:(\d+)(\.\.\.|\.)|(\.\.\.))?(O-O-O|O-O|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8](?:=[QRBN])?|[a-h][1-8](?:=[QRBN])?)(?!\w|-(?:pawn|knight|bishop|rook|queen))[+#]?/g;
const PIECE_ON = /\b(?:(your|their|black's|white's)\s+)?(?:own\s+|other\s+|last\s+)?(king|queen|rook|bishop|knight|pawn)\s+(?:is\s+)?(?:still\s+)?on\s+([a-h][1-8])\b/gi;
const SQUARE_PAWN = /\b(?:(your|their|black's|white's)\s+)?([a-h][1-8])[- ](pawn|knight|bishop|rook|queen)\b/gi;
const bare = s => s.replace(/[+#!?]+$/, '');

/** A line's boards and moves (guided-lines.js, prepare). */
export function boardsOf(line) {
  const boards = [boardFromFen(START_KEY + ' 0 1')];
  for (const m of line.moves) {
    const b = copy(boards.at(-1));
    push(b, parseUci(b, m.uci));
    boards.push(b);
  }
  return { boards, sans: line.moves.map(m => m.san) };
}

/** One text and its claims. pt: where it is said (claims.js); boards: those "the knight on c6" may be about; more: kinds
 * other texts of the line prove, which its name and what it gains may lean on. {problems, waivers, tasks, judged}. */
function checkText(text, claims, pt, boards, { ply = null, more = [] } = {}) {
  const problems = [], waivers = [], tasks = [], kinds = [...more], squares = new Set(), seen = { moves: new Set(), boards: [] };
  for (const c of claims) {
    const w = /^waive\s+(.+?):\s*(.*)$/.exec(c);
    if (/^waive\b/.test(c)) {
      if (!w || w[2].length < 8) problems.push(`"${c}": write waive <word>: <reason>`);
      else waivers.push({ word: w[1].toLowerCase(), reason: w[2], used: false });
      continue;
    }
    try {
      const res = prove(c, { ...pt, seen });
      if (!res.ok) problems.push(`claim "${c}" is false: ${res.why}`);
      if (res.task) tasks.push({ claim: c, task: res.task });
    } catch (e) {
      if (!(e instanceof ClaimError)) throw e;
      problems.push(`claim "${c}" can't be read: ${e.message}`);
    }
    kinds.push(...kindsOf(c));
    for (const s of c.match(/[a-h][1-8]/g) ?? []) squares.add(s);
  }
  const waived = s => {
    const w = waivers.find(x => x.word === s.toLowerCase());
    if (w) w.used = true;
    return !!w;
  };
  // a move that gives check, or answers one, needs no claim to say so
  if (ply !== null && (isCheck(pt.boards[ply + 1]) || isCheck(pt.boards[ply]))) kinds.push('check');

  for (const [re, ok] of WORDS) {
    for (const [said] of text.matchAll(new RegExp(re, 'gi'))) {
      if (!ok.some(k => kinds.includes(k)) && !waived(said)) problems.push(`says "${said}": needs a claim of the kind ${ok.join(' | ')}`);
    }
  }

  const about = [...boards, ...seen.boards], placed = new Set();
  const place = (whose, role, sq, said) => {
    const side = { 'your': pt.side, 'their': opposite(pt.side), "black's": 'black', "white's": 'white' }[whose?.toLowerCase()];
    const s = parseSquare(sq);
    placed.add(sq);
    if (!about.some(b => pieceTypeAt(b, s) === role.toLowerCase() && (!side || colorAt(b, s) === side)) && !waived(sq)) problems.push(`says "${said}": there isn't one there`);
  };
  for (const [said, whose, role, sq] of text.matchAll(PIECE_ON)) place(whose, role, sq, said);
  for (const [said, whose, sq, role] of text.matchAll(SQUARE_PAWN)) place(whose, role, sq, said);

  const own = ply === null ? '' : pt.boards[ply + 1] && pt.uci[ply];
  const inLine = new Set(pt.sans.map(bare)), played = new Set([...seen.moves].map(m => m.split(' ')[1]));
  for (const [said, n, dots, black, s] of text.matchAll(MOVE)) {
    if (n === undefined && !black && /^[a-h][1-8]$/.test(s)) {
      if (!placed.has(s) && !squares.has(s) && own.slice(2, 4) !== s && own.slice(0, 2) !== s && !waived(s)) problems.push(`names ${s}: no claim is about that square`);
      continue;
    }
    if (n === undefined) {
      if (!inLine.has(bare(s)) && !played.has(bare(s)) && !waived(s)) problems.push(`names ${said}: not a move of the line, and no claim plays it (threat, plan, alternative, if...)`);
      continue;
    }
    const p = 2 * (Number(n) - 1) + (dots === '...' ? 1 : 0);
    if (bare(pt.sans[p] ?? '') !== bare(s) && !seen.moves.has(`${p} ${bare(s)}`) && !waived(s)) problems.push(`names ${said}: the line plays ${pt.sans[p] ?? 'nothing'} there, and no claim plays ${s} at that move`);
  }
  for (const w of waivers) if (!w.used) problems.push(`waives "${w.word}", which nothing asks about`);
  return { problems: [...new Set(problems)], waivers, tasks, judged: text.match(JUDGED)?.[0] ?? null };
}

/** Every text of an opening's lessons (guided-lines.js, prepare) against its claims:
 *   problems   [{where, text, problem}], none when the check passes
 *   waivers    [{where, word, reason}]
 *   tasks      [{where, claim, task}]: the claims the engine has to settle (engine.js)
 *   judged     [{where, text, word}]: what only a reader can judge
 * Moves several lines share are checked once. */
export function checkSet(set) {
  const out = { problems: [], waivers: [], tasks: [], judged: [] }, done = new Set();
  const add = (where, text, r) => {
    for (const problem of r.problems) out.problems.push({ where, text, problem });
    for (const { word, reason } of r.waivers) out.waivers.push({ where, word, reason });
    for (const t of r.tasks) out.tasks.push({ where, ...t });
    if (r.judged) out.judged.push({ where, text, word: r.judged });
  };
  for (const l of set.lines) {
    const { boards, sans } = boardsOf(l), uci = l.moves.map(m => m.uci), base = { boards, sans, uci, side: set.side };
    l.moves.forEach((m, i) => {
      // claims read on to the line's end (wins) hold for this line alone: checked in each
      const key = JSON.stringify([uci.slice(0, i + 1), m.note, m.claims]), far = m.claims.some(c => kindsOf(c).some(k => k === 'wins' || k === 'they'));
      if (done.has(key) && !far) return;
      done.add(key);
      add(`${l.id} ${(i >> 1) + 1}${i % 2 ? '...' : '.'}${m.san}`, m.note, checkText(m.note, m.claims, { ...base, at: i + 1, home: i }, [boards[i], boards[i + 1]], { ply: i }));
    });
    const last = { ...base, at: boards.length - 1, home: 0 }, claims = l.claims ?? {};
    const more = l.moves.flatMap(m => m.claims.filter(c => !/^waive\b/.test(c)).flatMap(kindsOf)).filter(k => !['best', 'equal', 'better', 'winning'].includes(k));
    if (sans.some(s => /[+#]$/.test(s))) more.push('check');
    for (const k of ['name', 'gain', 'end']) add(`${l.id} ${k}`, l[k], checkText(l[k], claims[k] ?? [], last, boards, { more: k === 'end' ? [] : more }));
    for (const k of Object.keys(claims)) if (!['name', 'gain', 'end'].includes(k)) out.problems.push({ where: l.id, text: '', problem: `claims.${k}: only name, gain and end have claims of their own` });
  }
  return out;
}
