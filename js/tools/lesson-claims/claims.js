// The claims lesson texts make (js/server/lessons/README.md has the grammar with an example each), parsed and proved.
// What the board alone shows is proved here, by pure code: prove() says {ok, why}. What needs the engine comes back as
// a task as well, {ok: true, task}, its moves already known to be legal; engine.js settles it, and until it has the claim
// isn't proved: `wins` is a count here, and a task there, as what is won must still be there some moves later.
//
// A claim is read at a point of the line: a list of boards (boards[p]: after p moves) and `at`, the one looked at. For
// a move's claims that is the board after it. `before:`, `at 9.Qd5:` and `if <moves>:` go to another point.
//
// "Attacks" and "guards" are what a piece could really do: one pinned to its own king attacks and guards along the pin
// only (a check it gives still counts), a king attacks nothing that is guarded, and a pawn attacks what it could take
// en passant. A king guards every square beside it, as players say it.

import {
  attackers, attacks, colorAt, copy, fen, hasCastlingRights, isCapture, isCheck, isCheckmate, isEnPassant, legalMoves,
  makeSquare, nullMove, opposite, parseSquare, pieceTypeAt, push, san, squareFile, uci,
} from '../../core/chess.js';
import { VALUE, see } from '../../core/facts.js';

/** A claim that can't be read, or that names a piece or a move that isn't there: its writer's mistake, never "false",
 * so that `not` can't turn it into a truth. */
export class ClaimError extends Error {}
const fail = s => { throw new ClaimError(s); };

const LETTER = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight', P: 'pawn' };
const ROLES = ['queen', 'rook', 'bishop', 'knight', 'pawn'];
const POINTS = { queen: 9, rook: 5, bishop: 3, knight: 3, pawn: 1 };
const SAN = /^(O-O(-O)?|([KQRBN][a-h]?[1-8]?x?|[a-h]x)?[a-h][1-8](=[QRBN])?)[+#]?$/;
const SLIDERS = ['bishop', 'rook', 'queen'];
const bare = s => s.replace(/[+#!?]+$/, '');
const yes = { ok: true };
const answer = (ok, why) => (ok ? yes : { ok: false, why });
const words = s => s.split(/[\s,]+/).filter(Boolean);
const on = (b, sq) => `the ${pieceTypeAt(b, sq)} on ${makeSquare(sq)}`;
const names = (b, list) => (list.length ? list.map(s => on(b, s)).join(' and ') : 'nothing');

// --- the board ---------------------------------------------------------------------------------------------------

/** The board with `colour` to move: as it is, or after the other side passes. */
function turned(b, colour) {
  if (b.turn === colour) return b;
  const c = copy(b);
  push(c, nullMove());
  return c;
}

/** Whether the piece on `from`, once on `to`, leaves its own king to a line it stood on (or, a king, walks into one). */
function exposes(b, from, to) {
  const piece = b.board.get(from), king = b.board.kingOf(piece.color), foe = opposite(piece.color);
  if (king === undefined) return false;
  const c = copy(b);
  c.board.take(from);
  c.board.set(to, piece);
  if (piece.role === 'king') return attackers(c, foe, to).nonEmpty();
  return attackers(c, foe, king).diff(attackers(b, foe, king)).nonEmpty();
}

/** Whether the piece on `from` attacks (an enemy piece, an empty square) or guards (a piece of its own) `to`. */
function hits(b, from, to) {
  const piece = b.board.get(from), other = b.board.get(to);
  if (piece.role === 'pawn' && other?.role === 'pawn' && other.color !== piece.color && b.turn === piece.color && b.epSquare !== undefined
      && b.epSquare === to + (piece.color === 'white' ? 8 : -8)) {
    if (legalMoves(b).some(m => m.from === from && m.to === b.epSquare)) return true;
  }
  if (!attacks(b, from).has(to)) return false;
  if (other?.role === 'king' && other.color !== piece.color) return true;
  if (piece.role === 'king' && other?.color === piece.color) return true;
  return !exposes(b, from, to);
}
const hitters = (b, colour, to) => [...b.board[colour]].filter(s => s !== to && hits(b, s, to));
/** What guards the piece on `sq`: what could take back there now, and what could once an attacker on its line has taken. */
function guardsOf(b, sq) {
  const own = colorAt(b, sq), all = new Set(hitters(b, own, sq));
  for (const a of hitters(b, opposite(own), sq)) {
    const c = copy(b), piece = c.board.take(a);
    c.board.set(sq, piece);
    for (const g of hitters(c, own, sq)) if (g !== a) all.add(g);
  }
  return [...all];
}
/** Everything of `colour` bearing on `to`, in turn: a bishop behind the queen on its diagonal counts once she has gone. */
function bearing(b, colour, to) {
  const now = hitters(b, colour, to), rest = copy(b), all = [...now];
  for (let next = now; next.length; all.push(...next)) {
    for (const s of next) if (pieceTypeAt(b, s) !== 'king') rest.board.take(s);
    next = hitters(rest, colour, to).filter(s => !all.includes(s));
  }
  return all;
}

/** The square a capture empties: not where it lands, en passant. */
const taken = (b, m) => (isEnPassant(b, m) ? m.to + (b.turn === 'white' ? -8 : 8) : m.to);
/** What the best capture of the piece on `sq` wins, in centipawns (static exchange), were it the other side's move. */
function loot(b, sq) {
  const t = turned(b, opposite(colorAt(b, sq)));
  return Math.max(0, ...legalMoves(t).filter(m => isCapture(t, m) && taken(t, m) === sq).map(m => (isEnPassant(t, m) ? enPassant(t, m) : see(t, m))));
}
/** see() counts nothing for the pawn taken en passant. */
function enPassant(b, m) {
  const c = copy(b);
  push(c, m);
  return 100 - Math.max(0, ...legalMoves(c).filter(x => x.to === m.to).map(x => see(c, x)));
}
/** Whether taking the piece on `sq` wins something. A side in check answers it first: what it could take then counts. */
function hangs(b, sq) {
  if (pieceTypeAt(b, sq) === 'king') return false;
  if (loot(b, sq) >= 100) return true;
  if (b.turn === colorAt(b, sq) || !isCheck(b)) return false;
  // a piece that bears on it already, not one that comes to with its reply (a king stepping up to a knight)
  const by = hitters(b, b.turn, sq);
  return legalMoves(b).some(r => {
    const c = copy(b);
    push(c, r);
    const t = turned(c, b.turn);
    return taken(b, r) !== sq && legalMoves(t).some(m => m.to === sq && m.from !== r.to && by.includes(m.from) && see(t, m) >= 100);
  });
}

/** Pieces left, `side`'s less the other's, by role. */
export const count = (b, side) => Object.fromEntries(ROLES.map(r => [r, b.board.pieces(side, r).size() - b.board.pieces(opposite(side), r).size()]));
export const points = v => ROLES.reduce((n, r) => n + v[r] * POINTS[r], 0);
/** Knights and bishops counted as one ("a knight up" with three bishops against two), unless the claim names both. */
const level = (v, keep) => (keep ? v : { ...v, knight: v.knight + v.bishop, bishop: 0 });
const spell = v => ROLES.filter(r => v[r]).map(r => `${v[r] > 0 ? '+' : '-'}${Math.abs(v[r])} ${r}`).join(' ') || 'nothing';
const same = (a, b) => ROLES.every(r => a[r] === b[r]);

const NUMBER = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4 };
/** 'knight for 2 pawns', '+knight -2 pawns' → counts by role, `sign` for the words with none. */
function tally(text, sign = 1) {
  const v = Object.fromEntries(ROLES.map(r => [r, 0]));
  let n = null, s = sign;
  for (const w of words(text.replace(/([+-])\s*/g, ' $1'))) {
    const m = /^([+-])?(\d+)?([a-z]*)$/.exec(w);
    if (!m) fail(`"${w}" isn't a piece`);
    if (m[1]) s = m[1] === '-' ? -1 : 1;
    if (m[2]) n = Number(m[2]);
    if (!m[3] || m[3] === 'and') continue;
    if (m[3] in NUMBER) { n = NUMBER[m[3]]; continue; }
    const r = m[3].replace(/s$/, '');
    if (!ROLES.includes(r)) fail(`"${w}" isn't a piece`);
    v[r] += s * (n ?? 1);
    n = null;
  }
  return v;
}

// --- the point of the line a claim is read at -----------------------------------------------------------------------

/** pt: {boards, sans, at, home, side, seen}: sans[p] is the move from boards[p]; home is where `wins` counts from when
 * the claim doesn't say; loose: a prefix went to another point, so `wins` counts to there and not to the line's end; seen gathers the moves ('16 Qg4': ply and
 * SAN) and the boards the claims reach, which is what a text may then name (texts.js). */
const boardOf = pt => pt.boards[pt.at];
const moveNo = p => `${(p >> 1) + 1}${p % 2 ? '...' : '.'}`;

function find(b, s) {
  const m = legalMoves(b).find(x => bare(san(b, x)) === bare(s));
  if (!m) fail(`${s} isn't legal in ${fen(b)}`);
  return m;
}
/** '9...Ng5' → [17, 'Ng5'] (the ply it starts from), 'Ng5' → [null, 'Ng5'] */
function numbered(w) {
  const m = /^(\d+)(\.\.\.|\.)(.*)$/.exec(w);
  return m ? [2 * (Number(m[1]) - 1) + (m[2] === '...' ? 1 : 0), m[3]] : [null, w];
}
/** The moves of `text` played from where its number says, or from `from`; '--' passes. The point they lead to. */
function play(pt, text, from) {
  const list = words(text.replace(/(\d\.+)\s+/g, '$1'));
  if (!list.length) fail('no moves given');
  const start = numbered(list[0])[0] ?? from;
  if (start < 0 || start >= pt.boards.length) fail(`${list[0]} isn't a point of this line`);
  const boards = pt.boards.slice(0, start + 1), sans = pt.sans.slice(0, start), moves = [];
  for (const w of list) {
    const [n, s] = numbered(w), b = copy(boards.at(-1)), p = boards.length - 1;
    if (n !== null && n !== p) fail(`${w} should be ${moveNo(p)}${s}`);
    if (s === '--') {
      if (isCheck(b)) fail(`${b.turn} is in check and can't pass: say what they answer, with "if"`);
      push(b, nullMove());
    } else {
      const m = find(b, s);
      moves.push({ board: boards.at(-1), uci: uci(m), san: san(b, m) });
      pt.seen?.moves.add(`${p} ${bare(san(b, m))}`);
      push(b, m);
    }
    boards.push(b);
    sans.push(s);
    pt.seen?.boards.push(b);
  }
  return { ...pt, boards, sans, at: boards.length - 1, home: Math.min(pt.home, start), loose: true, played: moves };
}
/** The point after `9.Qd5` of the line. */
function goTo(pt, w) {
  const [p, s] = numbered(w);
  if (p === null) fail(`"at" needs the move's number: 9.Qd5`);
  if (!pt.sans[p] || bare(pt.sans[p]) !== bare(s)) fail(`the line's ${moveNo(p)} is ${pt.sans[p] ?? 'past its end'}, not ${s}`);
  pt.seen?.boards.push(pt.boards[p + 1]);
  return { ...pt, at: p + 1, loose: true };
}

/** 'Nf3' or 'f3' → the square, with that piece on it; empty: a square with nothing on it will do. */
function ref(b, w, empty = false) {
  const m = /^([KQRBNP]?)([a-h][1-8])$/.exec(w ?? '');
  if (!m) fail(w ? `"${w}" isn't a piece and its square (Nf3) or a square (f3)` : 'a square is missing');
  const sq = parseSquare(m[2]), role = pieceTypeAt(b, sq);
  if (m[1] && role !== LETTER[m[1]]) fail(`there is no ${LETTER[m[1]]} on ${m[2]} (${role ?? 'nothing'} is)`);
  if (!role && !empty) fail(`there is nothing on ${m[2]}`);
  return sq;
}
const slider = (b, sq) => SLIDERS.includes(pieceTypeAt(b, sq)) || fail(`${on(b, sq)} doesn't move along lines`);
const need = (list, n, what) => (list.length < n ? fail(`give ${what}`) : list);
const without = (b, sq) => { const c = copy(b); c.board.take(sq); return c; };
const colour = (w, side) => ({ white: 'white', black: 'black', you: side, they: opposite(side), them: opposite(side) })[w] ?? fail(`"${w}": white, black, you or they`);
const prevOf = pt => (pt.at ? pt.boards[pt.at - 1] : fail('no move has been played yet'));
/** The side to move passes: what the other side threatens is what it could play then. */
const passed = pt => play(pt, '--', pt.at);
const givesMate = (b, m) => { const c = copy(b); push(c, m); return isCheckmate(c); };
const wins = (b, m) => givesMate(b, m) || (isCapture(b, m) && (isEnPassant(b, m) ? enPassant(b, m) : see(b, m)) >= 100);
const legalSan = (b, s) => legalMoves(b).find(x => bare(san(b, x)) === bare(s)) ?? null;

/** The move a claim about "this move" means: the text's own, or another one (unnumbered: played instead of it). */
const instead = (pt, text) => (text ? play(pt, text, pt.at - 1) : play(pt, pt.sans[pt.at - 1] ?? fail('no move here'), pt.at - 1));
const only1 = p => (p.played.length === 1 ? p.played[0] : fail('one move only'));

const PROOFS = {
  attacks(pt, a) {
    const b = boardOf(pt), [x, ...ys] = need(a, 2, 'the attacker and what it attacks');
    const from = ref(b, x);
    for (const y of ys) {
      const to = ref(b, y, true);
      if (colorAt(b, to) === colorAt(b, from)) return answer(false, `${on(b, to)} is its own side's: use guards`);
      if (!hits(b, from, to)) return answer(false, `${on(b, from)} doesn't attack ${makeSquare(to)}`);
    }
    return yes;
  },
  guards(pt, a) {
    const b = boardOf(pt), [x, ...ys] = need(a, 2, 'the guard and what it guards');
    const from = ref(b, x);
    for (const y of ys) {
      const to = ref(b, y, true), c = colorAt(b, to);
      if (c && c !== colorAt(b, from)) return answer(false, `${on(b, to)} is the other side's: use attacks`);
      if (!hits(b, from, to) && !(c && guardsOf(b, to).includes(from))) return answer(false, `${on(b, from)} doesn't guard ${makeSquare(to)}`);
    }
    return yes;
  },
  only(pt, a) {
    const b = boardOf(pt), i = a.indexOf('guards');
    if (i < 1 || a.length !== i + 2) fail('write: only X guards Y');
    const y = ref(b, a[i + 1]), xs = a.slice(0, i).map(w => ref(b, w)), are = guardsOf(b, y);
    return answer(are.length === xs.length && xs.every(x => are.includes(x)), `${makeSquare(y)} is guarded by ${names(b, are)}`);
  },
  undefended(pt, a) {
    const b = boardOf(pt);
    for (const w of need(a, 1, 'a piece')) {
      const g = guardsOf(b, ref(b, w));
      if (g.length) return answer(false, `${names(b, g)} guards ${w}`);
    }
    return yes;
  },
  attacked(pt, a) {
    const b = boardOf(pt), y = ref(b, a[0]), n = bearing(b, opposite(colorAt(b, y)), y);
    return answer(n.length === Number(a[1]), `${a[0]} is attacked by ${n.length}: ${names(b, n)}`);
  },
  guarded(pt, a) {
    const b = boardOf(pt), y = ref(b, a[0]), n = bearing(b, colorAt(b, y), y);
    return answer(n.length === Number(a[1]), `${a[0]} is guarded by ${n.length}: ${names(b, n)}`);
  },
  pins(pt, a) {
    const b = boardOf(pt), [x, y, z] = need(a, 3, 'the pinning piece, the pinned one and what is behind it').map(w => ref(b, w));
    slider(b, x);
    if (colorAt(b, y) === colorAt(b, x) || colorAt(b, z) !== colorAt(b, y)) return answer(false, 'the pinned piece and the one behind it must both be the other side\'s');
    if (!attacks(b, x).has(y) || attacks(b, x).has(z) || !attacks(without(b, y), x).has(z)) return answer(false, `${on(b, y)} isn't all that stands between ${on(b, x)} and ${makeSquare(z)}`);
    if (pieceTypeAt(b, z) === 'king') return yes;
    // moving it must cost something: the pinning piece may really go there, and it's more than an even trade
    const c = turned(without(b, y), colorAt(b, x));
    if (exposes(c, x, z)) return answer(false, `${on(b, x)} is pinned itself, and can't take ${on(b, z)}`);
    return answer(see(c, { from: x, to: z }) >= 100, `taking ${on(b, z)} behind it would win nothing`);
  },
  blocks(pt, a) {
    const b = boardOf(pt), [x, y, z] = need(a, 3, 'the blocker, the piece it stops and the square behind');
    const at = ref(b, x), from = ref(b, y), to = ref(b, z, true);
    slider(b, from);
    if (colorAt(b, at) === colorAt(b, from)) return answer(false, `${on(b, at)} is on the same side as ${on(b, from)}`);
    return answer(attacks(b, from).has(at) && !attacks(b, from).has(to) && attacks(without(b, at), from).has(to), `${on(b, at)} isn't what stands between ${on(b, from)} and ${z}`);
  },
  opens(pt, a, { discovered = false } = {}) {
    const b = boardOf(pt), was = prevOf(pt), [x, ...ys] = need(a, 2, 'the piece whose line opens and a square on it');
    const from = ref(b, x);
    slider(b, from);
    const old = was.board.get(from), now = b.board.get(from);
    if (!old || old.role !== now.role || old.color !== now.color) return answer(false, `${on(b, from)} is the piece that moved: use attacks`);
    for (const y of ys) {
      const to = ref(b, y, !discovered);
      if (!attacks(b, from).has(to)) return answer(false, `${on(b, from)} doesn't reach ${y}`);
      if (attacks(was, from).has(to)) return answer(false, `${on(b, from)} reached ${y} before this move too`);
      if (discovered && (colorAt(b, to) === now.color || was.turn !== now.color)) return answer(false, `${on(b, from)} doesn't attack ${y} by its own side's move`);
    }
    return yes;
  },
  discovers: (pt, a) => PROOFS.opens(pt, a, { discovered: true }),
  fork(pt, a) {
    const b = boardOf(pt), [x, ...ys] = need(a, 3, 'the forking piece and two targets').map(w => ref(b, w));
    for (const y of ys) {
      if (colorAt(b, y) === colorAt(b, x) || !hits(b, x, y)) return answer(false, `${on(b, x)} doesn't attack ${on(b, y)}`);
      if (pieceTypeAt(b, y) !== 'king' && VALUE[pieceTypeAt(b, y)] <= VALUE[pieceTypeAt(b, x)] && guardsOf(b, y).length) return answer(false, `${on(b, y)} is guarded and worth no more than ${on(b, x)}`);
    }
    return answer(!hangs(b, x), `${on(b, x)} can simply be taken`);
  },
  check(pt, a) {
    const b = boardOf(pt);
    if (!isCheck(b)) return answer(false, 'nobody is in check');
    const king = b.board.kingOf(b.turn);
    for (const w of a) if (!attackers(b, opposite(b.turn), king).has(ref(b, w))) return answer(false, `${w} isn't giving the check`);
    return yes;
  },
  mate: pt => answer(isCheckmate(boardOf(pt)), "it isn't mate"),
  hangs(pt, a) {
    const b = boardOf(pt);
    for (const w of need(a, 1, 'a piece')) {
      const sq = ref(b, w);
      if (!hangs(b, sq)) return answer(false, `taking ${on(b, sq)} wins nothing (attacked by ${names(b, hitters(b, opposite(colorAt(b, sq)), sq))}, guarded by ${names(b, guardsOf(b, sq))})`);
    }
    return yes;
  },
  safe(pt, a) {
    const b = boardOf(pt);
    for (const w of need(a, 1, 'a piece')) {
      const sq = ref(b, w);
      if (pieceTypeAt(b, sq) === 'king' && attackers(b, opposite(colorAt(b, sq)), sq).nonEmpty()) return answer(false, `${w} is in check`);
      if (hangs(b, sq)) return answer(false, `${w} can be won`);
    }
    return yes;
  },
  trapped(pt, a) {
    const b = boardOf(pt), sq = ref(b, a[0]), t = turned(b, colorAt(b, sq));
    if (!hangs(b, sq)) return answer(false, `${on(b, sq)} isn't in danger where it is`);
    for (const m of legalMoves(t).filter(x => x.from === sq)) {
      const c = copy(t), got = isCapture(t, m) ? VALUE[pieceTypeAt(t, taken(t, m))] : 0;
      push(c, m);
      if (loot(c, m.to) - got < 100) return answer(false, `it gets away with ${san(t, m)}`);
    }
    return yes;
  },
  stuck(pt, a) {
    const b = boardOf(pt), sq = ref(b, a[0]), t = turned(b, colorAt(b, sq)), m = legalMoves(t).find(x => x.from === sq);
    return answer(!m, m && `it can play ${san(t, m)}`);
  },
  cannot(pt, a) {
    const b = boardOf(pt), [x, y] = need(a, 2, 'a piece and a square'), from = ref(b, x), to = ref(b, y, true), t = turned(b, colorAt(b, from));
    // a pawn's way is straight ahead too, blocked or not
    const up = (to - from) / (colorAt(b, from) === 'white' ? 8 : -8);
    const pushes = pieceTypeAt(b, from) === 'pawn' && (up === 1 || (up === 2 && (from >> 3) === (colorAt(b, from) === 'white' ? 1 : 6)));
    if (!pushes && (!attacks(b, from).has(to) || colorAt(b, to) === colorAt(b, from))) return answer(false, `${on(b, from)} doesn't reach ${y} anyway`);
    return answer(!legalMoves(t).some(m => m.from === from && m.to === to), `${on(b, from)} can go to ${y}`);
  },
  legal(pt, a) {
    if (a.length === 1 && SAN.test(a[0]) && !legalSan(boardOf(pt), a[0])) return answer(false, `${a[0]} isn't legal`);
    play(pt, a.join(' '), pt.at);
    return yes;
  },
  castling(pt, a) {
    return answer(hasCastlingRights(boardOf(pt), colour(a[0], pt.side)), `${a[0]} can't castle any more`);
  },
  open(pt, a) {
    const f = 'abcdefgh'.indexOf(a[1]);
    if (a[0] !== 'file' || f < 0 || a.length !== 2) fail('write: open file e');
    return answer(![...boardOf(pt).board.pawn].some(s => squareFile(s) === f), `there is a pawn on the ${a[1]}-file`);
  },
  material(pt, a) {
    const text = a.join(' '), now = count(boardOf(pt), pt.side);
    if (text === 'even') return answer(points(now) === 0, `you have ${spell(now)}`);
    const v = tally(text), keep = !!(v.knight && v.bishop);
    if (!same(level(now, keep), level(v, keep))) return answer(false, `you have ${spell(now)}`);
    // what a line is said to have won has to last
    return pt.result && points(now) > 0 ? { ok: true, task: { type: 'holds', fen: fen(boardOf(pt)), side: pt.side, want: points(now) } } : yes;
  },
  wins(pt, a, side = pt.side) {
    const m = /^(.*?)(?: for (.*?))?(?: since (\S+))?$/.exec(a.join(' '));
    const to = pt.loose ? boardOf(pt) : pt.boards.at(-1);
    let from = pt.home;
    if (m[3]) {
      const [p, s] = numbered(m[3]);
      if (p === null || bare(pt.sans[p] ?? '') !== bare(s)) fail(`"since" needs a move of the line with its number: ${m[3]}`);
      from = p;
    }
    const x = count(pt.boards[from], side), y = count(to, side), d = Object.fromEntries(ROLES.map(r => [r, y[r] - x[r]]));
    const got = tally(m[1]), paid = m[2] ? tally(m[2], -1) : tally(''), v = Object.fromEntries(ROLES.map(r => [r, got[r] + paid[r]]));
    if (!points(got)) fail('wins what?');
    const keep = !!(v.knight && v.bishop), left = (b, r) => b.board.pieces(opposite(side), r).size();
    if (!same(level(d, keep), level(v, keep))) return answer(false, `from ${pt.sans[from] ? moveNo(from) + pt.sans[from] : 'there'} on, ${side} gets ${spell(d)}`);
    for (const r of ['knight', 'bishop']) if (left(pt.boards[from], r) - left(to, r) < got[r]) return answer(false, `no ${r} is taken`);
    if (points(d) <= 0) return answer(false, `${side} gives as much as it gets`);
    if (to.turn !== side) {
      const h = [...to.board[side]].find(s => hangs(to, s));
      if (h !== undefined) {
        const by = legalMoves(to).filter(m => taken(to, m) === h).sort((p, q) => see(to, q) - see(to, p))[0];
        return answer(false, `it isn't over: ${by && see(to, by) >= 100 ? `${san(to, by)} takes some back` : `${on(to, h)} falls once the check is answered`} (play it on with "if")`);
      }
    }
    return { ok: true, task: { type: 'holds', fen: fen(to), side, want: points(x) + points(d) } };
  },
  they(pt, a) {
    if (a[0] !== 'win') fail('write: they win <pieces>');
    return PROOFS.wins(pt, a.slice(1), opposite(pt.side));
  },
  stops(pt, a) {
    const mate = a[0] === 'mate', s = need(mate ? a.slice(1) : a, 1, 'the move it stops')[0], was = passed({ ...pt, at: pt.at - 1, seen: null }), b1 = boardOf(was), m1 = find(b1, s);
    pt.seen?.moves.add(`${pt.at} ${bare(s)}`);
    if (mate && !givesMate(b1, m1)) return answer(false, `${s} wasn't mate`);
    if (!wins(b1, m1)) return answer(false, `${s} was no threat: neither mate nor a capture that wins something`);
    const b = boardOf(pt), m = legalSan(b, s);
    return answer(!m || !wins(b, m), `${s} still works`);
  },
  double(pt, a) {
    if (a[0] !== 'threat' || a.length < 3) fail('write: double threat Qxf7 Qxe4');
    const p = passed(pt), b0 = boardOf(p), list = a.slice(1);
    for (const s of list) {
      if (!wins(b0, find(b0, s))) return answer(false, `${s} threatens neither mate nor to win something`);
      pt.seen?.moves.add(`${pt.at + 1} ${bare(s)}`);
    }
    const b = boardOf(pt), stop = legalMoves(b).filter(r => {
      const c = copy(b);
      push(c, r);
      return !list.some(s => { const m = legalSan(c, s); return m && wins(c, m); });
    });
    return answer(!stop.length, `stopped, all of them, by ${stop.map(r => moveNo(pt.at) + san(b, r)).join(', ')}`);
  },
  threat(pt, a) {
    if (a[0] === 'mate') {
      const p = passed(pt), s = need(a.slice(1), 1, 'the mating move')[0], b = boardOf(p);
      const q = play(p, s, p.at);
      return answer(isCheckmate(boardOf(q)), `${s} isn't mate in ${fen(b)}`);
    }
    const p = passed(pt), m = only1(play(p, need(a, 1, 'the threatened move').join(' '), p.at));
    if (isCheckmate(boardOf(play(p, m.san, p.at)))) return yes;
    return { ok: true, task: { type: 'threat', now: fen(boardOf(pt)), move: at(m), side: m.board.turn, wins: wins(m.board, find(m.board, m.san)) } };
  },
  plan(pt, a) {
    const p = passed(pt);
    return { ok: true, task: { type: 'sound', moves: [at(only1(play(p, a.join(' '), p.at)))] } };
  },
  best: (pt, a) => ({ ok: true, task: { type: 'best', move: at(only1(instead(pt, a.join(' ')))) } }),
  mistake: (pt, a) => ({ ok: true, task: { type: 'mistake', move: at(only1(instead(pt, a.join(' ')))) } }),
  alternative: (pt, a) => ({ ok: true, task: { type: 'sound', moves: instead(pt, need(a, 1, 'the moves').join(' ')).played.map(at) } }),
  improves(pt, a) {
    const q = instead(pt, need(a, 1, 'the better move').join(' ')), m = only1(q), p = q.boards.length - 2;
    const b = q.boards[p], own = pt.sans[p] ?? fail('the line has no move there');
    return { ok: true, task: { type: 'improves', move: at(m), than: at({ board: b, uci: uci(find(b, own)), san: own }) } };
  },
  forced(pt, a) {
    const m = only1(instead(pt, a.join(' '))), others = legalMoves(m.board).map(uci).filter(u => u !== m.uci);
    return others.length ? { ok: true, task: { type: 'forced', move: at(m), others } } : yes;
  },
  equal: pt => ({ ok: true, task: { type: 'eval', fen: fen(boardOf(pt)), side: pt.side, turn: boardOf(pt).turn, within: true } }),
  better: (pt, a) => evalTask(pt, a, 0.7),
  winning: (pt, a) => evalTask(pt, a, 2.5),
};
const at = m => ({ fen: fen(m.board), uci: m.uci, san: m.san });
function evalTask(pt, a, least) {
  const b = boardOf(pt), n = a[1] === undefined ? least : Number(a[1]);
  if (!(n > 0)) fail(`"${a[1]}" isn't a number of pawns`);
  return { ok: true, task: { type: 'eval', fen: fen(b), side: colour(a[0] ?? 'you', pt.side), turn: b.turn, least: n } };
}

export const KINDS = Object.keys(PROOFS);
const PREFIX = /^(before|every reply|at \S+|if [^:]+):\s*(.+)$/;

/** One claim, proved at a point of the line: {ok, why?, task?}. A ClaimError when it can't be read. */
export function prove(claim, pt) {
  const m = PREFIX.exec(claim);
  if (m) {
    const [, p, rest] = m;
    if (p === 'before') return prove(rest, { ...pt, at: pt.at ? pt.at - 1 : fail('no move before this one'), loose: true });
    if (p.startsWith('at ')) return prove(rest, goTo(pt, p.slice(3)));
    if (p.startsWith('if ')) return prove(rest, play(pt, p.slice(3), pt.at));
    const b = boardOf(pt), all = legalMoves(b);
    if (!all.length) fail('there is no reply');
    for (const r of all) {
      const q = play({ ...pt, seen: null }, san(b, r), pt.at), res = prove(rest, q);
      if (res.task) fail('"every reply" takes claims the board can prove only');
      if (!res.ok) return answer(false, `not after ${moveNo(pt.at)}${san(b, r)}: ${res.why}`);
    }
    return yes;
  }
  const [head, ...args] = words(claim);
  if (head === 'not') {
    const res = prove(args.join(' '), pt);
    if (res.task) fail('"not" takes claims the board can prove only');
    return answer(!res.ok, `${args.join(' ')} is true`);
  }
  if (!Object.hasOwn(PROOFS, head)) fail(`"${head}" isn't a kind of claim (${KINDS.join(', ')})`);
  return PROOFS[head](pt, args);
}

/** What a claim that holds is about, for the text rule (texts.js):
 *   kinds   its kind, 'mate' beside it for a threat or a stop of one, 'every' for the prefix
 *   not     it says that something isn't so
 *   cast    the pieces in it, [{role, color}] (color null: `wins knight`)
 *   moves   the moves it is about, as SAN without marks */
export function factOf(claim, pt) {
  pt = { ...pt, seen: null };
  const m = PREFIX.exec(claim);
  if (m) {
    const [, p, rest] = m;
    if (p === 'before') return factOf(rest, { ...pt, at: pt.at - 1 });
    if (p.startsWith('at ')) return factOf(rest, goTo(pt, p.slice(3)));
    if (p.startsWith('if ')) return factOf(rest, play(pt, p.slice(3), pt.at));
    const f = factOf(rest, play(pt, san(boardOf(pt), legalMoves(boardOf(pt))[0]), pt.at));
    return { ...f, kinds: [...f.kinds, 'every'] };
  }
  const [head, ...args] = words(claim);
  if (head === 'not') return { ...factOf(args.join(' '), pt), not: true };
  const b = boardOf(pt), cast = [], add = (c, sq) => { const x = c.board.get(sq); if (x) cast.push({ role: x.role, color: x.color }); };
  const pass = c => { const d = copy(c); push(d, nullMove()); return d; };
  // where an unnumbered move of this claim may be played: here, instead of the last move, or after a pass
  const from = [b, ...(pt.at ? [pt.boards[pt.at - 1]] : [])], places = [...from, ...from.map(pass)], moves = [];
  for (const w of args) {
    const r = /^[KQRBNP]?([a-h][1-8])$/.exec(w), [p, s] = numbered(w);
    if (r && !['threat', 'plan', 'stops', 'double', 'best', 'mistake', 'alternative', 'improves', 'forced', 'legal', 'wins', 'they'].includes(head)) { add(b, parseSquare(r[1])); continue; }
    if (SAN.test(s)) {
      moves.push(bare(s));
      const c = (p === null ? places : [pt.boards[p]].filter(Boolean)).find(x => legalSan(x, s)), mv = c && legalSan(c, s);
      if (mv) { add(c, mv.from); add(c, taken(c, mv)); }
    } else if (ROLES.includes(w.replace(/^[+-]?\d*/, '').replace(/s$/, ''))) cast.push({ role: w.replace(/^[+-]?\d*/, '').replace(/s$/, ''), color: null });
  }
  if (['attacked', 'guarded', 'hangs', 'safe', 'undefended'].includes(head)) {
    for (const w of args.filter(x => /[a-h][1-8]$/.test(x))) for (const c of ['white', 'black']) for (const s of bearing(b, c, ref(b, w))) add(b, s);
  }
  if (['check', 'mate', 'castling'].includes(head) || args[0] === 'mate') cast.push({ role: 'king', color: null });
  if (head === 'check') for (const s of attackers(b, opposite(b.turn), b.board.kingOf(b.turn))) add(b, s);
  if (['forced', 'best', 'mistake'].includes(head) && !args.length && pt.at) moves.push(bare(pt.sans[pt.at - 1]));
  return { kinds: args[0] === 'mate' ? [head, 'mate'] : [head], not: false, cast, moves };
}
