// The opening trainer's guided lines (Learn, for the openings listed here): each line shown with arrows and a reason
// up to `show`, then found by the player, then replayed with no arrows, hints or mistakes. The page runs the lesson
// (index.html, og*); the server only hands out this data and judges wrong moves (Trainer.judge).
//
// The words are written by hand, for these positions: why a move is played and what the opponent's move threatens
// aren't things the engine can say. The moves are checked by scripts/check_guided_lines.js (the engine: no move of
// yours is a mistake, and each one to find is the best or close to it) and guided-lines.test.js (legal, every move
// explained, every arrow possible).
//
// A line:
//   id        kept in the browser once the line is learned: never reuse or rename one
//   branch    the variation it belongs to (BRANCHES)
//   show      moves (plies) played with arrows; your moves from there on are yours to find
//   moves     [san, note, arrows?]: yours, `note` says why it's played and `arrows` what it threatens or prepares;
//             theirs, `note` says what it does and `arrows` what it threatens. An arrow is a from-to pair ('d5f7')
//   gain      what you get out of it, in a few words (beside its name in the list of lessons)
//   end       said when the line is done

import { boardFromFen, legalMoves, push, san, uci as uciOf } from '../core/chess.js';
import { START_KEY } from '../core/opening-tree.js';

const OPEN = [
  ['e4', 'Take the centre, and open the way for your queen and bishop.'],
  ['e5', 'Black takes a share of the centre too.'],
  ['d4', 'Hit the e5 pawn at once. You want open lines, because you plan to get your pieces out first.', ['d4e5']],
  ['exd4', 'Black takes the pawn.'],
  ['c3', 'Offer a second pawn instead of taking back with the queen. If Black says no, you retake on d4 with a pawn.', ['c3d4']],
];
const TAKES = [
  ...OPEN,
  ['dxc3', 'Black accepts the gambit.', ['c3b2']],
  ['Bc4', 'Don\'t take back yet. The bishop aims at f7, which only the king defends, and you offer a third pawn on b2.', ['c4f7']],
];
const THREE = [
  ...TAKES,
  ['cxb2', 'Black takes the third pawn, and now attacks your rook on a1.', ['b2a1']],
  ['Bxb2', 'Both your bishops point at Black\'s king side. You are two pawns down, but Black has no piece out yet.', ['c4f7', 'b2g7']],
];

const LINES = [
  {
    id: 'danish-3-bb4', branch: 'three', name: 'Black gives check and trades', show: 9,
    gain: 'Win a knight',
    moves: [
      ...THREE,
      ['Bb4+', 'Check. You have to answer it, and moving the king would cost you castling.', ['b4e1']],
      ['Nc3', 'Block the check with a piece you wanted out anyway. Your bishop on b2 guards the knight.', ['b2c3']],
      ['Bxc3+', 'Black trades the bishop for your knight, with check.', ['c3e1']],
      ['Bxc3', 'Take back with the bishop. It keeps its long diagonal, and Black no longer has a dark-squared bishop to block it.', ['c3g7']],
      ['Nf6', 'The knight comes out and attacks your e4 pawn.', ['f6e4']],
      ['e5', 'Don\'t defend the pawn, push it. Now the knight is the one under attack.', ['e5f6']],
      ['Ne4', 'The knight jumps forward and attacks your bishop on c3.', ['e4c3']],
      ['Qd5', 'One queen move, two threats: checkmate on f7, with the bishop behind the queen, and the knight on e4.', ['d5f7', 'd5e4']],
      ['O-O', 'Castling stops the checkmate, but it does nothing for the knight.'],
      ['Qxe4', 'Castling stopped only one of the two threats. You win the knight.'],
    ],
    end: 'You are a knight up for two pawns. Remember the pattern: queen on d5, bishop on c4, both looking at f7. Black does better with 9...Ng5, which saves the knight and guards f7. Then chase it with f4.',
  },
  {
    id: 'danish-3-nf6', branch: 'three', name: 'Black attacks e4 and pins your pawn', show: 9,
    gain: 'Win a rook',
    moves: [
      ...THREE,
      ['Nf6', 'The knight comes out and attacks your e4 pawn.', ['f6e4']],
      ['e5', 'Push past the attack. The pawn now hits the knight.', ['e5f6']],
      ['Qe7', 'A pin: your e5 pawn can\'t take the knight, because that would open the e-file to your king.', ['e7e5']],
      ['Qe2', 'Put your queen between the pawn and your king. The pin is gone, so the pawn really does attack the knight.', ['e5f6']],
      ['Ng8', 'The knight goes home. Black has nothing out but the queen.'],
      ['Nc3', 'Bring out a piece with a target: Nd5 comes next, hitting the queen and c7.', ['c3d5']],
      ['Nc6', 'A natural move, but it doesn\'t stop your knight.'],
      ['Nd5', 'The knight attacks the queen and also c7, where it would fork the king and the rook.', ['d5e7', 'd5c7']],
      ['Qd8', 'The queen steps back and guards c7.', ['d8c7']],
      ['Nf6+', 'Give the knight to open lines. When Black takes it, your e-pawn takes back and uncovers a check from your queen.', ['e5f6', 'e2e8']],
      ['gxf6', 'Black takes the knight.'],
      ['exf6+', 'The pawn moves off the e-file, so your queen gives check. Whatever blocks on e7 can be taken by the pawn.', ['e2e8', 'f6e7']],
      ['Nge7', 'Black blocks the check with a knight.'],
      ['fxe7', 'Take the blocker. The pawn attacks the queen and the bishop, and it has left your bishop\'s diagonal, so the rook on h8 hangs too.', ['e7d8', 'e7f8', 'b2h8']],
      ['Qxe7', 'The queen takes the pawn and offers to trade queens.', ['e7e2']],
      ['Bxh8', 'Take the rook. If Black trades queens on e2, you take back and stay far ahead.'],
    ],
    end: 'You gave a knight and got a knight and a rook. A tougher answer to 6.e5 is 6...d5, hitting your bishop. Then take the knight with 7.exf6.',
  },
  {
    id: 'danish-3-d5', branch: 'three', name: 'Black gives a pawn back: 5...d5', show: 9,
    gain: 'Reach a level endgame',
    moves: [
      ...THREE,
      ['d5', 'A solid defence. Black gives a pawn back to free the pieces, and hits your bishop.', ['d5c4']],
      ['Bxd5', 'Take with the bishop. It is safe there for now and still aims at f7.', ['d5f7']],
      ['Nf6', 'The knight attacks your bishop on d5.', ['f6d5']],
      ['Bxf7+', 'Look at who guards the queen on d8: only the king. Give the bishop with check. If the king takes it, nobody guards the queen.', ['d1d8']],
      ['Kxf7', 'The king takes, and lets go of d8.'],
      ['Qxd8', 'The king has left d8, so the queen is yours to take.'],
      ['Bb4+', 'Black\'s idea. It is check, and with the bishop gone from f8 the rook on h8 now attacks your queen.', ['b4e1', 'h8d8']],
      ['Qd2', 'Your queen is lost either way, so get the most for it. Block the check, and Black has to give the bishop for it.', ['b1d2']],
      ['Bxd2+', 'Black takes the queen, with check.', ['d2e1']],
      ['Nxd2', 'Take back with the knight, which brings it out at the same time.'],
    ],
    end: 'Material is level: each side gave a queen, a bishop and three pawns. You have an equal endgame.',
  },
  {
    id: 'danish-2-d6', branch: 'two', name: 'Black stops at two pawns', show: 11,
    gain: 'Drag the king out and get your pawn back',
    moves: [
      ...TAKES,
      ['d6', 'Black leaves the third pawn alone and opens the way for the bishop on c8.'],
      ['Nxc3', 'Now take the pawn back, with a piece coming out. You are one pawn down with two pieces out against none.'],
      ['Nf6', 'The knight comes out and attacks your e4 pawn, which your knight on c3 guards.', ['f6e4']],
      ['Nf3', 'Bring out the other knight, ready to castle.'],
      ['Bg4', 'The bishop pins your knight: if it moves, your queen on d1 can be taken.', ['g4d1']],
      ['Bxf7+', 'This knight is pinned to your queen, not your king, so it can still move, and a check gives Black no time to take the queen. Give the bishop to drag the king to f7, and Ne5 comes next with check.', ['f3e5']],
      ['Kxf7', 'The king takes the bishop.'],
      ['Ne5+', 'Check, so Black has no time to take your queen. The knight also attacks the bishop on g4.', ['e5f7', 'e5g4']],
      ['Ke8', 'The king steps back. Taking the knight with 8...dxe5 loses the queen to 9.Qxd8.'],
      ['Nxg4', 'You get the bishop back. If Black takes your knight, your queen takes back on g4.', ['d1g4']],
    ],
    end: 'Material is level again, but Black\'s king has moved and can\'t castle. This trick needs the queen\'s knight still on b8: with a knight on c6, 8.Ne5+ is simply taken. Then play Qb3 instead of Bxf7+.',
  },
  {
    id: 'danish-no-nc6', branch: 'nc6', name: 'Black develops with 3...Nc6', show: 7,
    gain: 'Win a rook for a bishop',
    moves: [
      ...OPEN,
      ['Nc6', 'Black says no to the pawn and guards d4.', ['c6d4']],
      ['cxd4', 'Take back with the pawn. You have two pawns side by side in the centre and gave up nothing.'],
      ['Bb4+', 'Check. You have to answer it.', ['b4e1']],
      ['Nc3', 'Block the check with a piece coming out. Your b2 pawn guards the knight.', ['b2c3']],
      ['Bxc3+', 'Black trades the bishop for your knight, with check.', ['c3e1']],
      ['bxc3', 'Take back with the pawn. It supports d4, and your centre is even stronger.', ['c3d4']],
      ['Nf6', 'The knight attacks your e4 pawn.', ['f6e4']],
      ['e5', 'Push the pawn and chase the knight.', ['e5f6']],
      ['Ne4', 'The knight goes forward and attacks your c3 pawn.', ['e4c3']],
      ['Qg4', 'One queen move, two targets: the knight on e4, and the g7 pawn with the rook behind it.', ['g4e4', 'g4g7']],
      ['d5', 'Black guards the knight, and opens the bishop on c8 onto your queen.', ['c8g4']],
      ['Qxg7', 'Your queen leaves the bishop\'s line, takes the pawn you were aiming at, and attacks the rook.', ['g7h8']],
      ['Rf8', 'The rook steps away, guarded by the king.'],
      ['Bh6', 'The rook is stuck, so attack it a second time. Only the king guards it.', ['g7f8', 'h6f8']],
      ['Qe7', 'The queen guards the rook too, but a rook guarded twice still falls to a bishop.'],
      ['Qxf8+', 'Take the rook. Your queen gets traded, and your bishop is there to finish the job.', ['h6f8']],
      ['Qxf8', 'Black takes your queen.'],
      ['Bxf8', 'Take the queen back. Even after Black\'s king takes the bishop, you are ahead.'],
    ],
    end: 'You won a rook for a bishop, and a pawn. It all came from 8.Qg4 hitting two things at once. Black does better with 7...Nd5: 8.Qg4 still hits g7, but there is no loose knight.',
  },
  {
    id: 'danish-no-d5', branch: 'd5', name: 'Black hits back with 3...d5', show: 9,
    gain: 'Win the queen',
    moves: [
      ...OPEN,
      ['d5', 'The most solid way to say no. Black attacks your e4 pawn.', ['d5e4']],
      ['exd5', 'Take, so that Black\'s queen has to come out early to win the pawn back.'],
      ['Qxd5', 'The queen takes back, in the middle of the board.'],
      ['cxd4', 'Take back on d4. Material is level, and Black\'s queen will be a target for your knight.', ['b1c3']],
      ['Nc6', 'A second attacker on your d4 pawn.', ['d5d4', 'c6d4']],
      ['Nf3', 'Guard d4 a second time, with a piece coming out.', ['f3d4']],
      ['Bg4', 'The bishop pins the knight that guards d4.', ['g4f3']],
      ['Be2', 'Break the pin, and get ready to take back on f3 with the bishop.', ['e2f3']],
      ['Bxf3', 'Black removes the knight that guarded d4.'],
      ['Bxf3', 'Take back with the bishop, and it attacks the queen on d5.', ['f3d5']],
      ['Qxd4', 'The d4 pawn looks free, and your own queen is attacked.', ['d4d1']],
      ['Bxc6+', 'Don\'t trade queens yet. Take the knight with check: it was the only piece guarding Black\'s queen.', ['c6e8', 'd1d4']],
      ['bxc6', 'Black has to deal with the check first.'],
      ['Qxd4', 'Nothing guards the queen any more. It is yours.'],
    ],
    end: 'You win the queen. Black should play 8...Qc4 or 8...Bb4+ instead of taking on d4, with about an equal game.',
  },
];

/** The variations: whether the gambit is taken (the list of lessons is grouped by it), then how. */
const BRANCHES = [
  { id: 'three', taken: true, name: 'Takes three pawns' },
  { id: 'two', taken: true, name: 'Takes two pawns' },
  { id: 'nc6', taken: false, name: '3...Nc6' },
  { id: 'd5', taken: false, name: '3...d5' },
];

/** The board after a SAN line, with its UCI moves; an Error names a move that isn't legal. */
export function playSans(sans) {
  const board = boardFromFen(START_KEY + ' 0 1'), uci = [];
  for (const s of sans) {
    const m = legalMoves(board).find(x => san(board, x) === s);
    if (!m) throw new Error(`${s} isn't legal after ${uci.join(' ')}`);
    uci.push(uciOf(m));
    push(board, m);
  }
  return { board, uci };
}

/** The openings with guided lines: `uci` and `side` are the opening's in the trainer's list (told apart by line and
 * side everywhere), `tree` the built opening whose data has the lines' positions. */
export const GUIDED = [{
  uci: 'e2e4 e7e5 d2d4 e5d4 c2c3 d4c3 f1c4 c3b2 c1b2'.split(' '), side: 'white',
  tree: 'e2e4 e7e5 d2d4 e5d4 c2c3'.split(' '),
  branches: BRANCHES,
  lines: LINES.map(l => {
    const { uci } = playSans(l.moves.map(m => m[0]));
    return { ...l, moves: l.moves.map(([s, note, arrows = []], i) => ({ san: s, uci: uci[i], note, arrows })) };
  }),
}];

/** The opening whose data serves (uci, side) when it's a guided line, else null. */
export function guidedTree(uci, side) {
  const line = uci.join(' ');
  return GUIDED.find(g => g.side === side && g.lines.some(l => l.moves.map(m => m.uci).join(' ') === line))?.tree ?? null;
}
