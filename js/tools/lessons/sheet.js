// The fact sheet of a move: what it does on the board, as data, for whoever writes the lesson's words. The board's
// facts (moveFacts) need no engine; moveSheet() adds what players do there and what the engine says.

import { attackers, attacks, colorAt, copy, isCapture, isCheck, isCheckmate, isEnPassant, legalMoves, makeSquare, opposite, parseSquare, parseUci, pieceAt, pieceTypeAt, push, squareFile, squareRank, uci as uciOf } from '../../core/chess.js';
import { VALUE, attackTargets, describeMove, hungPieces, opensCastling, sans, see } from '../../core/facts.js';
import { MIN_GAMES } from '../../server/opening-trainer.js';
import { MISTAKE } from '../../core/config.js';
import { passed } from './ends.js';

const SLIDERS = { bishop: [[1, 1], [1, -1], [-1, 1], [-1, -1]], rook: [[1, 0], [-1, 0], [0, 1], [0, -1]] };
SLIDERS.queen = [...SLIDERS.bishop, ...SLIDERS.rook];
const CENTRE = ['c4', 'd4', 'e4', 'f4', 'c5', 'd5', 'e5', 'f5'].map(parseSquare);
const HOME = { white: ['b1', 'g1', 'c1', 'f1'], black: ['b8', 'g8', 'c8', 'f8'] };
const round1 = x => x == null ? null : Math.round(x * 10) / 10;

const on = (b, sq) => ({ piece: pieceTypeAt(b, sq), square: makeSquare(sq) });

/** The occupied squares a slider on `sq` meets, line by line: [[first, second], ...] (second may be missing). */
function rays(b, sq) {
  return (SLIDERS[pieceTypeAt(b, sq)] ?? []).map(([df, dr]) => {
    const met = [];
    for (let f = squareFile(sq) + df, r = squareRank(sq) + dr; f >= 0 && f < 8 && r >= 0 && r < 8 && met.length < 2; f += df, r += dr) {
      if (pieceAt(b, f + 8 * r)) met.push(f + 8 * r);
    }
    return met;
  }).filter(m => m.length);
}
const sliders = (b, colour) => [...b.board[colour]].filter(sq => SLIDERS[pieceTypeAt(b, sq)]);

/** The pins on the board: {side: who is pinned, piece, square, by, by_square, to, to_square, absolute}. A piece is
 * pinned to the king (absolute), or to a piece behind it that is worth more than it and more than the pinner, or
 * that nothing guards. Pawns are pinned only to the king. */
export function pins(b) {
  const out = [];
  for (const by of ['white', 'black']) {
    const side = opposite(by);
    for (const s of sliders(b, by)) {
      for (const [a, z] of rays(b, s)) {
        if (z === undefined || colorAt(b, a) !== side || colorAt(b, z) !== side || pieceTypeAt(b, a) === 'king') continue;
        const front = pieceTypeAt(b, a), back = pieceTypeAt(b, z), absolute = back === 'king';
        // a front piece worth more than the one behind is a skewer's, not a pin's
        if (!absolute && (front === 'pawn' || back === 'pawn' || VALUE[back] <= VALUE[front]
            || (VALUE[back] <= VALUE[pieceTypeAt(b, s)] && attackers(b, side, z).without(a).nonEmpty()))) continue;
        out.push({ side, ...on(b, a), by: pieceTypeAt(b, s), by_square: makeSquare(s), to: back, to_square: makeSquare(z), absolute });
      }
    }
  }
  return out;
}
const pinKey = p => `${p.by_square}${p.square}${p.to_square}`;

/** Pieces of `side` the other side could win now, whoever is to move. */
const loose = (b, side) => hungPieces(b.turn === side ? passed(b) : b, side).map(h => ({ piece: h.piece, square: h.square, by: h.capture_san, worth: h.see / 100 }));

/** What a move does on the board, without an engine. Squares and pieces are {piece, square}:
 *   piece, from, to, takes {.., trade: what the exchange nets in pawns}, castles, promotes, develops
 *   check {double, by: [..]}, mate
 *   attacks     enemy pieces the moved piece hits, {.., guarded, new: it didn't hit them before}
 *   guards      own pieces it guards now, {.., attacked, new}; unguards: own pieces it no longer guards
 *   controls    empty centre squares it covers
 *   opens       lines cleared by leaving: {.. our slider, onto: enemy piece it now hits}, a discovered attack (`check`
 *               when it hits the king); exposes: the same for their sliders and our pieces
 *   blocks      {.. their slider, from: what it hit through the square before}; shuts: our own slider shut in, `from`
 *               what it hit or guarded
 *   pins        pins this move makes, unpins the ones it ends (pins()); all_pins: every pin on the board after it
 *   fork        the pieces forked: two or more worth more than it or unguarded, when it can't just be taken
 *   loose       {before: {white, black}, after}: pieces that can be won, `by` which capture, whoever is to move
 *   castling    'opens' when it clears the way to castle
 *   idea        core/facts.js describeMove: the one thing the move is about, as the app's coach would say it */
export function moveFacts(board, u, pv = [], prev = null) {
  const m = parseUci(board, u), us = board.turn, them = opposite(us), after = copy(board);
  const role = pieceTypeAt(board, m.from), castles = role === 'king' && Math.abs(squareFile(m.to) - squareFile(m.from)) > 1;
  push(after, m);
  const out = { piece: role, from: makeSquare(m.from), to: makeSquare(m.to) };
  if (castles) out.castles = m.to > m.from ? 'king side' : 'queen side';
  if (isCapture(board, m) && !castles) {
    const ep = isEnPassant(board, m);
    out.takes = { piece: ep ? 'pawn' : pieceTypeAt(board, m.to), square: makeSquare(m.to), trade: ep ? 1 : see(board, m) / 100 };
  }
  if (m.promotion) out.promotes = m.promotion;
  if (HOME[us].includes(out.from) && ['knight', 'bishop'].includes(role)) out.develops = true;
  if (isCheck(after)) {
    const by = [...attackers(after, us, after.board.kingOf(them))];
    out.check = { double: by.length > 1, by: by.map(sq => on(after, sq)) };
    if (isCheckmate(after)) out.mate = true;
  }
  // castling moves the rook too: it is the piece that starts doing something
  const actor = castles ? (m.to > m.from ? m.to - 1 : m.to + 1) : m.to, was = castles ? (m.to > m.from ? m.from + 3 : m.from - 4) : m.from;
  const old = attacks(board, was), now = attacks(after, actor);
  const guarded = (b, sq) => attackers(b, colorAt(b, sq), sq).nonEmpty();
  out.attacks = [...now.intersect(after.board[them])].map(sq => ({ ...on(after, sq), guarded: guarded(after, sq), new: !old.has(sq) }));
  out.guards = [...now.intersect(after.board[us])].filter(sq => pieceTypeAt(after, sq) !== 'king' && sq !== actor)
    .map(sq => ({ ...on(after, sq), attacked: attackers(after, them, sq).nonEmpty(), new: !old.has(sq) }));
  out.unguards = [...old.intersect(after.board[us])].filter(sq => !now.has(sq) && sq !== actor && pieceTypeAt(after, sq) !== 'king' && colorAt(board, sq) === us)
    .map(sq => ({ ...on(after, sq), attacked: attackers(after, them, sq).nonEmpty() }));
  out.controls = CENTRE.filter(sq => now.has(sq) && !pieceAt(after, sq)).map(makeSquare);

  // lines through the square left behind (and an en passant victim's): what each slider hits now and didn't
  const fresh = colour => sliders(after, colour).filter(s => s !== m.to && s !== actor).flatMap(s => {
    const before = attacks(board, s), hits = [...attacks(after, s).intersect(after.board[opposite(colour)])].filter(t => !before.has(t) && t !== m.to && t !== actor);
    return hits.map(t => ({ ...on(after, s), onto: on(after, t), ...(pieceTypeAt(after, t) === 'king' ? { check: true } : {}) }));
  });
  out.opens = fresh(us);
  out.exposes = fresh(them);
  // lines through the square it lands on: what each slider hit there and no longer does
  const cut = colour => pieceAt(board, m.to) ? [] : sliders(after, colour).filter(s => s !== m.to && s !== actor && attacks(board, s).has(m.to)).flatMap(s => {
    const lost = [...attacks(board, s)].filter(t => t !== m.from && pieceAt(after, t) && !attacks(after, s).has(t) && t !== m.to);
    return lost.map(t => ({ ...on(after, s), from: { ...on(after, t), side: colorAt(after, t) } }));
  });
  out.blocks = cut(them).filter(x => x.from.side === us).map(({ from: { side, ...from }, ...s }) => ({ ...s, from }));
  out.shuts = cut(us).filter(x => x.from.piece !== 'king' || x.from.side === them);

  const p0 = pins(board), p1 = pins(after), had = new Set(p0.map(pinKey)), has = new Set(p1.map(pinKey));
  out.pins = p1.filter(p => p.side === them && !had.has(pinKey(p)));
  out.unpins = p0.filter(p => p.side === us && !has.has(pinKey(p)));
  out.all_pins = p1;
  const prongs = castles ? [] : attackTargets(after, m.to).filter(t => pieceTypeAt(after, t) !== 'pawn');
  const taken = legalMoves(after).some(c => c.to === m.to && isCapture(after, c) && see(after, c) >= 100);
  if (prongs.length > 1 && !taken) out.fork = prongs.map(sq => on(after, sq));
  const both = b => ({ white: loose(b, 'white'), black: loose(b, 'black') });
  out.loose = { before: both(board), after: both(after) };
  if (!castles && opensCastling(board, m)) out.castling = 'opens';
  out.idea = describeMove(board, [u, ...pv], { prev });
  return out;
}

const score = v => ({ pawns: v.pawns, mate: v.mate });

/** Our moves a player might well try instead of `u`: the one learned for their usual reply (`habit`), captures that
 * look free or take back, strong players' other choices, then moving a piece that hangs, or with none pieces coming out
 * and castling. UCI, most natural first. */
function natural(n, u, habit, played, back) {
  const b = n.board, list = legalMoves(b).map(m => ({ m, uci: uciOf(m) })).filter(x => x.uci !== u);
  const takes = list.filter(x => isCapture(b, x.m)).map(x => ({ ...x, worth: see(b, x.m) + (x.m.to === back ? 50 : 0) })).sort((a, z) => z.worth - a.worth);
  const quiet = list.filter(({ m }) => {
    const r = pieceTypeAt(b, m.from);
    return (r === 'king' && Math.abs(squareFile(m.to) - squareFile(m.from)) > 1)
      || (HOME[b.turn].includes(makeSquare(m.from)) && ['knight', 'bishop'].includes(r) && CENTRE_WARD.has(makeSquare(m.to)));
  });
  // with a piece of ours about to be taken nobody just develops: they move it away
  const safe = ({ m }) => {
    const after = copy(b);
    push(after, m);
    return !hungPieces(after, b.turn).some(h => h.square === makeSquare(m.to));
  };
  const hangs = hungPieces(passed(b), b.turn).filter(h => h.see >= 200).map(h => h.square);
  const saves = list.filter(x => hangs.includes(makeSquare(x.m.from)) && !isCapture(b, x.m)).filter(safe).slice(0, 2);
  const out = [habit, ...takes.filter(x => x.worth >= 0).map(x => x.uci), ...played, ...(hangs.length ? saves : quiet.filter(safe)).map(x => x.uci)];
  return [...new Set(out)].filter(x => x && list.some(l => l.uci === x));
}
const CENTRE_WARD = new Set(['c3', 'f3', 'c4', 'f4', 'd3', 'e2', 'd2', 'b5', 'g5', 'c6', 'f6', 'c5', 'f5', 'd6', 'e7', 'd7', 'b4', 'g4']);
const STILL_FINE = 2;                  // pawns up after it: a slower win, no lesson in it
const TRIED = 5;                       // natural moves searched for a wrong one, at most

/** One move's sheet. n: the position before it; mine: ours; from: {x, reply} it was reached by; habit: the move the
 * player would make here from habit (the shadow's), or null. Evals are in pawns for the side trained. */
export async function moveSheet(P, n, u, { ply, book = false, from = null, habit = null } = {}) {
  const next = P.child(n, u), [ranks, v0, v1, stats] = await Promise.all([P.ranks(n), P.value(n), P.value(next), P.stats(n)]);
  const replyPv = next.over ? [] : (await P.ranks(next))[0]?.pv ?? [];
  const prev = from ? { move: parseUci(from.x.board, from.reply), board: from.x.board } : null;
  const loss = await P.loss(n, u), sign = n.ours ? 1 : -1;
  const own = ranks.find(r => r.uci === u), pawnsOf = r => ({ pawns: r.eval_cp == null ? null : sign * r.eval_cp / 100 || 0, mate: r.mate_in == null ? null : sign * r.mate_in });
  const here = stats.moves.find(m => m.uci === u), byGames = stats.total >= MIN_GAMES;
  const out = { ply, san: P.san(n, u), uci: u, by: n.ours ? 'us' : 'them', fen: n.fen,
                ...(book ? { opening: true } : {}),
                eval_before: score(v0), eval: score(v1), loses: round1(loss),
                loses_pawns: ranks[0]?.eval_cp != null && v1.pawns != null ? round1(Math.max(0, sign * (v0.pawns - (own ? pawnsOf(own).pawns : v1.pawns)))) : null,
                best: ranks[0] ? { san: P.san(n, ranks[0].uci), uci: ranks[0].uci, ...pawnsOf(ranks[0]), line: sans(n.board, ranks[0].pv, 6) } : null,
                others: ranks.filter(r => r.uci !== u).slice(0, 2).map(r => ({ san: P.san(n, r.uci), uci: r.uci, ...pawnsOf(r) })),
                goes_on: sans(next.board, replyPv, 5) };
  const played = { games: here?.games ?? 0, share: here ? Math.round(here.share * 1000) / 1000 : 0, of: stats.total,
                   others: byGames ? stats.moves.filter(m => m.uci !== u).slice(0, 4).map(m => ({ san: P.san(n, m.uci), share: Math.round(m.share * 1000) / 1000 })) : [] };
  if (n.ours) {
    out.strong = played;
    const c = n.choice;
    if (!book && c) out.choice = { source: c.source, ...(c.theory ? { theory: true } : {}), ...(c.covered ? { covered: true } : {}), ...(c.practice ? { practice: P.san(n, c.practice) } : {}),
                                   also: c.also.map(x => P.san(n, x)), ...(c.system ? { system: { ...c.system, instead_of: P.san(n, c.system.instead_of) } } : {}) };
  } else out.level = played;
  out.facts = moveFacts(n.board, u, replyPv, prev);
  out.threat = await threat(P, next, v1);
  if (n.ours && !book) out.wrong = await wrongMoves(P, n, u, habit, stats, from);
  return out;
}

/** What the mover would do next if the other side passed, when it gains a pawn or more over the position as it is:
 * {san, uci, line, gains} (pawns, or mate). null after a check, where passing isn't possible. */
async function threat(P, n, v) {
  if (n.over || isCheck(n.board)) return null;
  const b = passed(n.board), t = P.at(b);
  if (t.over) return null;
  const w = await P.value(t), [best] = await P.ranks(t);
  if (!best) return null;
  const sign = t.ours ? 1 : -1, mate = w.mate != null && sign * w.mate > 0 ? Math.abs(w.mate) : null;
  if (mate && v.mate != null && sign * v.mate > 0) return null;            // mating anyway: not this move's threat
  const gains = mate || v.pawns == null || w.pawns == null ? null : round1(sign * (w.pawns - v.pawns));
  if (!mate && !(gains >= 1)) return null;
  return { san: P.san(t, best.uci), uci: best.uci, line: sans(b, best.pv, 5), gains, mate };
}

/** What goes wrong with the one or two most natural other moves (mistakes only): [{san, uci, habit?, loses, loses_pawns,
 * refutation: [san...], eval}]. */
async function wrongMoves(P, n, u, habit, stats, from) {
  const back = from && isCapture(from.x.board, parseUci(from.x.board, from.reply)) ? parseUci(from.x.board, from.reply).to : null;
  const played = stats.total >= MIN_GAMES ? stats.moves.slice(0, 3).map(m => m.uci) : [];
  const tries = natural(n, u, habit, played, back).filter(x => !n.choice?.also.includes(x)).slice(0, TRIED);
  const got = await Promise.all(tries.map(async x => ({ x, loss: await P.loss(n, x) })));
  const v0 = await P.value(n), out = [];
  for (const { x, loss } of got) {
    if (out.length === 2 || loss < MISTAKE) continue;
    const c = P.child(n, x);
    if (c.over) continue;
    const v = await P.value(c);
    if (v.mate > 0 || v.pawns >= STILL_FINE) continue;
    const pv = (await P.ranks(c))[0]?.pv ?? [];
    out.push({ san: P.san(n, x), uci: x, ...(x === habit ? { habit: true } : {}), loses: round1(loss),
               loses_pawns: v0.pawns != null && v.pawns != null ? round1(v0.pawns - v.pawns) : null, eval: score(v), refutation: sans(c.board, pv, 5) });
  }
  return out;
}
