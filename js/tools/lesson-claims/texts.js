// What a lesson's text says, against its claims (claims.js). Five rules, each naming what is missing when it isn't met:
//   words    "guards", "threat", "wins"...: a claim of one of the kinds that prove such a word (WORDS); a `not` claim
//            proves only a sentence that says no
//   pieces   one named beside "attacks", "guards", "pins"... is in such a claim ("attacks the queen", "the knight guards")
//   moves    a move it names is one of the line's, or one a claim plays (so it's legal where it's said); one it calls
//            better is one a claim compares
//   side     who it says is ahead or behind is who a claim says is (LEADS)
//   squares  a square it names is where this move goes, is one of a claim's, or is in "the knight on c6" and "the e5 pawn",
//            which are looked up on the board themselves
// A waiver, `waive <word, move or square>: <reason>`, lets one through; every waiver is listed by the check. The words
// are matched, not understood: that a claim is there says that the board does what it says, not that the sentence says the
// same (README.md, "What the check can't see").

import { colorAt, copy, isCheck, opposite, parseSquare, parseUci, pieceTypeAt, push, boardFromFen } from '../../core/chess.js';
import { START_KEY } from '../../core/opening-tree.js';
import { ClaimError, factOf, prove } from './claims.js';

const NO_CHOICE = ['forced', 'every', 'double'];
const ATTACK = ['attacks', 'attacked', 'fork', 'hangs', 'opens', 'discovers', 'threat', 'pins'];
const GUARD = ['guards', 'only', 'undefended', 'guarded', 'hangs', 'safe'];
/** [what in the text, the kinds of claim that prove it, the pieces beside it that must be in such a claim: those named
 * right before and after it ('both') or only 'after']. */
const WORDS = [
  [/\b(best|most (accurate|precise))\b/i, ['best']],
  // one move against another; "you are better" is the engine's number
  [/\b(do(es)? better|better (move|answer|reply|defence|try|was|is|with)|stronger (move|answer|reply|defence|try)|tougher|improves?)\b/i, ['improves', 'best']],
  [/\bbetter\b/i, ['improves', 'best', 'better', 'winning']],
  [/\bshould (play|have)\b/i, ['improves', 'best', 'mistake']],
  [/\b(mistakes?|blunders?)\b/i, ['mistake']],
  [/\b(checkmates?|mates?|mating)\b/i, ['mate']],
  [/\b(checks?)\b/i, ['check', 'stops']],
  [/\b(block(s|ed|ing|ers?)?|in the way|between)\b/i, ['blocks', 'pins']],
  [/\b(pins?|pinned|pinning)\b/i, ['pins'], 'both'],
  [/\b(forks?|forked|forking)\b/i, ['fork'], 'after'],
  [/\b(threat(s|en|ens|ened|ening)?)\b/i, ['threat', 'double', 'stops'], 'after'],
  [/\b(attack(s|ed|er|ers|ing)?|hit(s|ting)?|targets?|aim(s|ing|ed)?|points? at|look(s|ing) at|eye(s|ing)|chas(e|es|ing)|pressure on|bears? down|controls? (?=[a-h][1-8]))\b/i, ATTACK, 'both'],
  [/\b(guard(s|ed|ing)?|defend(s|ed|er|ers|ing)?|protect(s|ed|ing)?|cover(s|ed|ing)?|support(s|ed|ing)?)\b/i, GUARD, 'both'],
  [/\b(no (defenders?|guards?|protection)|(nobody|nothing|no one) (guards|defends|protects))\b/i, ['undefended']],
  [/\b((two|three|four) (pieces|attackers) (hit|attack|aim|look)|attack\w* (it )?(twice|a second time)|second attacker)\b/i, ['attacked']],
  [/\b((two|three|four) (pieces|defenders|guards) (guard|defend)|(guard|defend)\w* (it )?(twice|a second time)|second (guard|defender))\b/i, ['guarded']],
  [/\b(hangs?|hanging|loose|undefended|unguarded)\b/i, ['hangs', 'undefended', 'safe']],
  [/\b(trap(s|ped)?|stuck|no way out)\b/i, ['trapped', 'stuck'], 'after'],
  [/(?<!\bbreak )\b(opens?(?! (the|up the) (centre|game|position))|opened|uncover(s|ed|ing)?|discover(s|ed|ing)?|free[sd]?(?! (to|square|hand)\b)|freeing)\b/i, ['opens', 'discovers', 'open', 'hangs', 'undefended', 'cannot']],
  [/\b(wins?|won|winning)\b/i, ['wins', 'they', 'hangs', 'winning', 'threat'], 'after'],
  [/(?<!\bnothing is )\b(loses?|lost|losing|drops? (?=a |the |your ))\b/i, ['wins', 'they', 'hangs', 'trapped', 'mistake', 'winning'], 'after'],
  [/\b(falls|will fall|(is|are) (yours|theirs))\b/i, ['hangs', 'wins', 'they', 'trapped']],
  [/\bgives? up (a|the|your|two|three) /i, ['material', 'they', 'wins', 'hangs']],
  [/\b(busted|crush(es|ed|ing)|resign(s|ed)?|hopeless|(black|white|you|game|endgame|position) (is|are) (lost|winning|won))\b/i, ['winning', 'mate']],
  [/\bnothing (can )?(saves?|stops?|helps?)\b/i, ['trapped', 'winning', 'mate', ...NO_CHOICE]],
  [/\b(takes?|captures?|wins?) the king\b(?! ?side)/i, []],
  [/\b(equal|(?<!(this|your) )level|even game|balanced)\b/i, ['equal', 'material']],
  [/\b(ahead|(pawns?|pieces?|knight|bishop|rook|queen|exchange) (up|down)|material)\b/i, ['material', 'wins', 'they', 'better', 'winning']],
  [/\b(safe|safely)\b/i, ['safe']],
  [/\bonly\b/i, ['only', 'undefended', 'stops', 'equal', 'every', 'forced', 'double', 'material', 'legal', 'hangs', 'guarded', 'attacked', 'stuck']],
  [/\b((must|ha(s|ve) to)(?! (decide|choose|know|think|find)\b)|force[sd]?|forcing|whatever)\b/i, [...NO_CHOICE, 'check']],
  [/\b(can ?not|can(no|')t|couldn't)\b/i, ['cannot', 'pins', 'stuck', 'not legal', 'not castling', ...NO_CHOICE]],
  // a piece pinned to a queen can move; pinned to the king, `cannot` or `stuck` says so
  [/\b(can ?not|can't) move\b/i, ['cannot', 'stuck', 'not legal', ...NO_CHOICE]],
  [/\b((can ?not|can't|never|no longer) castle|cost\w* \w+ castling)\b/i, ['not castling']],
  [/\bcould only\b/i, NO_CHOICE],
  // a piece made to move or to let go: there must be no other reply, not just a check
  [/\b(king|queen|rook|bishop|knight|pawn) (must|ha(s|ve) to|is forced to)\b/i, NO_CHOICE],
];
/** A sentence that says no, or that something is over: what a `not` claim may prove. */
const SAYS_NO = /\b(no|not|never|nobody|nothing|none|without|gone|over|break(s|ing)?|broke|stop(s|ped)?|end(s|ed)?|cost(s|ing)?|cannot)\b|n't\b/i;

/** Words that judge and that no claim proves: the check lists the texts with them for a reader. */
const JUDGED = /\b(solid|natural|strong|stronger|active|passive|comfortable|easy|hard|dangerous|quiet|useful|awkward|initiative|compensation|space|developed|development|tempo|always|never|usually)\b/i;

const MOVE = /(?<![\w.])(?:(\d+)(\.\.\.|\.)|(\.\.\.))?(O-O-O|O-O|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8](?:=[QRBN])?|[a-h][1-8](?:=[QRBN])?)(?!\w|-(?:pawn|knight|bishop|rook|queen))[+#]?/g;
const PIECE_ON = /\b(?:(your|their|black's|white's)\s+)?(?:own\s+|other\s+|last\s+)?(king|queen|rook|bishop|knight|pawn)\s+(?:is\s+)?(?:still\s+)?on\s+([a-h][1-8])\b/gi;
const SQUARE_PAWN = /\b(?:(your|their|black's|white's)\s+)?([a-h][1-8])[- ](pawn|knight|bishop|rook|queen)\b/gi;
const bare = s => s.replace(/[+#!?]+$/, '');
const PIECE = /\b(?:(your|their|black's|white's)\s+)?(?:(?:own|other|last|light|dark|extra|queen's|king's|[a-h][1-8]|[a-h])[\s-]+)?(king|queen|rook|bishop|knight|pawn)s?\b(?!'s|[- ]?side)/gi;
const STOP = /[.,;:!?]|\b(but|so|because|if|when|which|that|while|where|with|before|after|as|then|until|unless|and (it|then|you|black|white))\b/i;
const BEFORE = /((?:(?:your|their|black's|white's)\s+)?(?:(?:[a-h][1-8]|[a-h])[\s-]+)?(?:king|queen|rook|bishop|knight|pawn))(?:\s+on\s+[a-h][1-8])?(?:\s+(?:now|also|still|really|does|is|are|was|twice|doubly))*\s*$/i;
/** The pieces named right beside text[from, to): [{said, role, color}]. */
function beside(text, from, to, which, side) {
  const rest = text.slice(to), stop = STOP.exec(rest), out = [];
  const parts = [(stop ? rest.slice(0, stop.index) : rest).split(/\s+/).slice(0, 11).join(' ')];
  if (which === 'both') parts.push(BEFORE.exec(text.slice(0, from))?.[1] ?? '');
  for (const p of parts) for (const [said, whose, role] of p.matchAll(PIECE)) out.push({ said, role: role.toLowerCase(), color: WHOSE(whose, side) });
  return out;
}
const WHOSE = (whose, side) => ({ your: side, their: opposite(side), "black's": 'black', "white's": 'white' })[whose?.toLowerCase()] ?? null;
/** "You are a pawn up", "White is winning": who, by which piece if one is named, and which way. */
const LEADS = /\b(you|white|black)(?:'re| are| is)\s+(?:(?:still|now|clearly|far|well|already|also|only|just|about|slightly|a little|much)\s+)*(?:(?:a|an|one|two|three|half a|the)\s+)?(?:(pawn|knight|bishop|rook|queen)s?\s+|(?:piece|exchange)s?\s+)?(ahead|up|better|winning|down|behind|worse|losing)\b/gi;
const VALUE = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9 };
/** Whom a claim puts ahead, for the player: above 0 you, below 0 them, 0 nobody; null when it doesn't say. With `role`,
 * who has more of that piece, when the claim counts it. */
function leadOf(claim, side, role = null) {
  const c = claim.replace(/^.*:\s*/, '');
  const who = /^(?:better|winning)\s+(you|they|white|black)\b/.exec(c)?.[1];
  if (who) return who === 'you' || who === side ? 1 : -1;
  if (/^wins\b/.test(c)) return 1;
  if (/^they win\b/.test(c)) return -1;
  if (!/^material\b/.test(c)) return null;
  const counts = [...c.matchAll(/([+-])\s*(\d+)?\s*(pawn|knight|bishop|rook|queen)/g)].map(([, s, n, r]) => [r, (s === '+' ? 1 : -1) * Number(n ?? 1)]);
  const one = role && counts.find(([r]) => r === role);
  return one ? one[1] : counts.reduce((t, [r, n]) => t + n * VALUE[r], 0);
}

/** The sentence around a place in the text (a full stop inside "9...Ng5" or "8.Qg4" ends none). */
function sentence(text, i) {
  let start = 0;
  for (const m of text.matchAll(/[.!?](?=\s|$)/g)) {
    if (m.index >= i) return text.slice(start, m.index);
    start = m.index + 1;
  }
  return text.slice(start);
}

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

const KIND = (f, ks) => f.kinds.some(k => ks.includes(k));
/** Whether a claim proves a word of a sentence: one of the kinds `ks`, and a `not` claim only where the sentence says no. */
const proves = (f, ks, no) => (f.not ? f.kinds.some(k => ks.includes(`not ${k}`)) || (no && KIND(f, ks)) : KIND(f, ks));

/** One text and its claims. pt: where it is said (claims.js); boards: those "the knight on c6" may be about; more: what
 * the line's moves prove (factOf), which its name and what it gains may lean on. {problems, waivers, tasks, judged}. */
function checkText(text, claims, pt, boards, { ply = null, more = null } = {}) {
  const problems = [], waivers = [], tasks = [], facts = [], squares = new Set(), seen = { moves: new Set(), boards: [] };
  for (const c of claims) {
    const w = /^waive\s+(.+?):\s*(.*)$/.exec(c);
    if (/^waive\b/.test(c)) {
      if (!w || w[2].length < 8) problems.push(`"${c}": write waive <word>: <reason>`);
      else waivers.push({ word: w[1].toLowerCase(), reason: w[2], used: false });
      continue;
    }
    try {
      const res = prove(c, { ...pt, seen });
      if (res.ok) facts.push({ ...factOf(c, pt), claim: c });
      else problems.push(`claim "${c}" is false: ${res.why}`);
      if (res.task) tasks.push({ claim: c, task: res.task });
    } catch (e) {
      if (!(e instanceof ClaimError)) throw e;
      problems.push(`claim "${c}" can't be read: ${e.message}`);
    }
    for (const s of c.match(/[a-h][1-8]/g) ?? []) squares.add(s);
  }
  const waived = s => {
    const w = waivers.find(x => x.word === s.trim().toLowerCase());
    if (w) w.used = true;
    return !!w;
  };
  // a move that gives check, or answers one, needs no claim to say so
  if (ply !== null && (isCheck(pt.boards[ply + 1]) || isCheck(pt.boards[ply]))) facts.push({ kinds: ['check'], not: false, cast: [], moves: [] });

  const all = [...facts, ...(more ?? [])];
  for (const [re, ok, near] of WORDS) {
    // what a line wins is said by a count to its end, not by something that hung on the way
    const ks = more ? ok.filter(k => k !== 'hangs' || !ok.includes('wins')) : ok;
    for (const m of text.matchAll(new RegExp(re, 'gi'))) {
      const said = m[0].trim(), sent = sentence(text, m.index), fit = all.filter(f => proves(f, ks, SAYS_NO.test(sent)));
      if (!fit.length) {
        if (!waived(said)) problems.push(`says "${said}": ${ks.length ? `needs a claim of the kind ${ks.join(' | ')}` : 'that never happens'}`);
        continue;
      }
      if (!near) continue;
      const cast = fit.flatMap(f => f.cast);
      for (const p of beside(text, m.index, m.index + m[0].length, near, pt.side)) {
        if (!cast.some(c => c.role === p.role && (!p.color || !c.color || c.color === p.color)) && !waived(said) && !waived(p.role)) {
          problems.push(`says "${said}" beside "${p.said}": no claim of that kind (${ks.join(' | ')}) has ${p.color ? `a ${p.color}` : 'a'} ${p.role} in it`);
        }
      }
    }
  }

  for (const [said, who, role, way] of text.matchAll(LEADS)) {
    const mine = who.toLowerCase() === 'you' || who.toLowerCase() === pt.side, up = /ahead|up|better|winning/i.test(way);
    const leads = all.filter(f => f.claim && !f.not).map(f => leadOf(f.claim, pt.side, role?.toLowerCase())).filter(x => x !== null);
    if (leads.length && !leads.some(x => Math.sign(x) === (mine === up ? 1 : -1)) && !waived(way)) problems.push(`says "${said}": its claims don't put ${mine === up ? 'you' : 'them'} ahead`);
  }

  const about = [...boards, ...seen.boards], placed = new Set();
  const place = (whose, role, sq, said) => {
    const side = WHOSE(whose, pt.side), s = parseSquare(sq);
    placed.add(sq);
    if (!about.some(b => pieceTypeAt(b, s) === role.toLowerCase() && (!side || colorAt(b, s) === side)) && !waived(sq)) problems.push(`says "${said}": there isn't one there`);
  };
  for (const [said, whose, role, sq] of text.matchAll(PIECE_ON)) place(whose, role, sq, said);
  for (const [said, whose, sq, role] of text.matchAll(SQUARE_PAWN)) place(whose, role, sq, said);

  const own = ply === null ? '' : pt.uci[ply];
  const inLine = new Set(pt.sans.map(bare)), played = new Set([...seen.moves].map(m => m.split(' ')[1]));
  const compared = new Set(facts.filter(f => KIND(f, ['improves', 'best'])).flatMap(f => f.moves)), others = [];
  for (const { 0: said, 1: n, 2: dots, 3: black, 4: s, index } of text.matchAll(MOVE)) {
    if (n === undefined && !black && /^[a-h][1-8]$/.test(s)) {
      if (!placed.has(s) && !squares.has(s) && own.slice(2, 4) !== s && own.slice(0, 2) !== s && !waived(s)) problems.push(`names ${s}: no claim is about that square`);
      continue;
    }
    const p = 2 * (Number(n) - 1) + (dots === '...' ? 1 : 0), lines = n === undefined ? inLine.has(bare(s)) : bare(pt.sans[p] ?? '') === bare(s);
    if (lines) continue;
    others.push([index, bare(s), said]);
    if (n === undefined) {
      if (!played.has(bare(s)) && !waived(s)) problems.push(`names ${said}: not a move of the line, and no claim plays it (threat, plan, alternative, if...)`);
    } else if (!seen.moves.has(`${p} ${bare(s)}`) && !waived(s)) problems.push(`names ${said}: the line plays ${pt.sans[p] ?? 'nothing'} there, and no claim plays ${s} at that move`);
  }
  // "Black does better with 9...Ng5": that move, not another, is the one compared
  for (const m of text.matchAll(new RegExp(WORDS[1][0], 'gi'))) {
    const sent = sentence(text, m.index), i = text.indexOf(sent), there = others.filter(([x]) => x >= i && x < i + sent.length);
    if (there.length && !there.some(([, s]) => compared.has(s)) && !waived(m[0])) problems.push(`says "${m[0]}" of ${there[0][2]}: needs improves ${there[0][2]} (or best)`);
  }
  for (const w of waivers) if (!w.used) problems.push(`waives "${w.word}", which nothing asks about`);
  return { problems: [...new Set(problems)], waivers, tasks, facts, judged: text.match(JUDGED)?.[0] ?? null };
}

/** Every text of an opening's lessons (guided-lines.js, prepare) against its claims:
 *   problems   [{where, text, problem}], none when the board's side of the check passes
 *   waivers    [{where, word, reason}]
 *   tasks      [{where, line, text, claim, task, again}]: the claims the engine has to settle (engine.js), which aren't
 *              proved until it has; again: the same one, of a move an earlier line has too
 *   judged     [{where, text, word}]: what only a reader can judge
 * Moves several lines share are checked in each, as a text may lean on how its line goes on, and said once. */
export function checkSet(set) {
  const out = { problems: [], waivers: [], tasks: [], judged: [] }, said = new Set();
  const add = (line, at, text, r, key) => {
    const where = `${line} ${at}`, once = (...k) => { const s = JSON.stringify([key, text, ...k]); return !said.has(s) && !!said.add(s); };
    for (const problem of r.problems) if (once('p', problem)) out.problems.push({ where, text, problem });
    for (const { word, reason } of r.waivers) if (once('w', word)) out.waivers.push({ where, word, reason });
    for (const t of r.tasks) out.tasks.push({ where, line, text, ...t, again: !once('t', t) });
    if (r.judged && once('j')) out.judged.push({ where, text, word: r.judged });
  };
  for (const l of set.lines) {
    const { boards, sans } = boardsOf(l), uci = l.moves.map(m => m.uci), base = { boards, sans, uci, side: set.side }, more = [];
    l.moves.forEach((m, i) => {
      const r = checkText(m.note, m.claims, { ...base, at: i + 1, home: i }, [boards[i], boards[i + 1]], { ply: i });
      add(l.id, `${(i >> 1) + 1}${i % 2 ? '...' : '.'}${m.san}`, m.note, r, uci.slice(0, i + 1).join(' '));
      if (m.why) {      // Show me why: read on its own last board, its moves in the place of the line's
        const w = [...l.moves.slice(0, i), ...m.why.san.map((san, k) => ({ san, uci: m.why.uci[k] }))], b = boardsOf({ moves: w }), at = w.length;
        const pt = { boards: b.boards, sans: b.sans, uci: w.map(x => x.uci), side: set.side, at, home: at - 1 };
        add(l.id, `${(i >> 1) + 1}${i % 2 ? '...' : '.'}${m.san}, why`, m.why.say, checkText(m.why.say, m.why.claims, pt, b.boards.slice(i), { ply: at - 1 }), pt.uci.join(' '));
      }
      more.push(...r.facts.filter(f => !KIND(f, ['best', 'equal', 'better', 'winning'])));
    });
    const last = { ...base, at: boards.length - 1, home: 0, result: true }, claims = l.claims ?? {};
    for (const k of ['name', 'gain', 'end']) add(l.id, k, l[k], checkText(l[k], claims[k] ?? [], last, boards, { more: k === 'end' ? null : more }), l.id);
    for (const k of Object.keys(claims)) if (!['name', 'gain', 'end'].includes(k)) out.problems.push({ where: l.id, text: '', problem: `claims.${k}: only name, gain and end have claims of their own` });
  }
  return out;
}
