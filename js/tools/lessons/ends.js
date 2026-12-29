// Where a line may stop: whether the position after one of our moves is quiet, and whether it is already won.

import { copy, givesCheck, isCapture, isCheck, isCheckmate, legalMoves, nullMove, opposite, parseUci, push } from '../../core/chess.js';
import { hungPieces, material, see } from '../../core/facts.js';

// Won: a player at these levels no longer needs opening lessons. +3 pawns is a piece's worth, 75 win % on the Lichess
// scale; the material must be on the board too (2 pawns' worth), since "+3" from an attack still has to be played
// right, which is what a lesson is for.
export const WON_PAWNS = 3;
export const WON_MATERIAL = 200;
const THREAT = 200;                    // a threat worth waiting for wins this much (facts.js THREAT_GAIN)

/** The board with the other side to move: what the side that just moved would like to do next. */
export function passed(board) {
  const b = copy(board);
  push(b, nullMove());
  return b;
}

export const balance = (board, side) => material(board, side) - material(board, opposite(side));

export const matesNow = board => legalMoves(board).some(m => {
  if (!givesCheck(board, m)) return false;
  const b = copy(board);
  push(b, m);
  return isCheckmate(b);
});

/** What is still going on after our move, as a word, or null for a quiet position: 'check', 'capture' (their best
 * reply wins something or takes back), 'their check', 'threat' (we win a piece or mate next). `last`: the move just
 * played. */
export async function pending(P, n, last = null) {
  if (n.over) return null;
  if (isCheck(n.board)) return 'check';
  const [best] = await P.ranks(n);
  if (best) {
    const m = parseUci(n.board, best.uci);
    if (isCapture(n.board, m) && ((last && best.uci.slice(2, 4) === last.slice(2, 4))
        || see(n.board, m) >= 100)) return 'capture';
    if (givesCheck(n.board, m)) return 'their check';
  }
  const b = passed(n.board);
  if (matesNow(b) || hungPieces(b, n.board.turn).some(h => h.see >= THREAT)) return 'threat';
  return null;
}

/** Already won: mate is coming, or WON_PAWNS up with WON_MATERIAL of it on the board and nothing going on. n: their
 * turn. */
export async function won(P, n) {
  if (n.over) return isCheckmate(n.board);
  if (balance(n.board, P.side) < WON_MATERIAL) return false;
  const v = await P.value(n);
  if (v.mate > 0) return true;
  return v.pawns >= WON_PAWNS && !await pending(P, n);
}

/** won() when it is known, else false (and asked for). */
export function wonNow(P, n) {
  if (n.won === undefined) {
    if (!n.over && balance(n.board, P.side) < WON_MATERIAL) n.won = false;
    else P.want(`w ${n.key}`, async () => { n.won = await won(P, n); });
  }
  return n.won ?? false;
}
