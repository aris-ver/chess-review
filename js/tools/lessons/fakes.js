// For the line finder's tests: positions with made-up games and a made-up engine, no data files and no Stockfish.

import { boardFromFen, fen, givesCheck, isCapture, legalMoves, parseUci, push, san, uci } from '../../core/chess.js';
import { fenKey } from '../../core/fen.js';
import { START_KEY } from '../../core/opening-tree.js';
import { Positions } from './positions.js';

/** The board after a line of SAN moves ("e4 e5 Nf3"). */
export function board(line) {
  const b = boardFromFen(START_KEY + ' 0 1');
  for (const s of line.split(' ').filter(Boolean)) {
    const m = legalMoves(b).find(x => san(b, x) === s);
    if (!m) throw new Error(`${s} isn't legal in ${line}`);
    push(b, m);
  }
  return b;
}
export const toUci = line => {
  const out = [];
  line.split(' ').forEach((s, i, all) => { const b = board(all.slice(0, i).join(' ')); out.push(uci(legalMoves(b).find(x => san(b, x) === s))); });
  return out;
};

/** games: {line: {san: games, total?}} for both sides' moves; evals: {line: [[san, centipawns for the mover]...]}, the
 * engine's lines there. Elsewhere the engine sees a level game and one quiet move. Each search is counted in
 * `searched`. */
export function fake({ side = 'white', games = {}, evals = {}, ...opts }) {
  const at = o => new Map(Object.entries(o).map(([line, v]) => {
    const b = board(line), u = s => uci(legalMoves(b).find(x => san(b, x) === s));
    return [fenKey(fen(b)), [v, u]];
  }));
  const g = at(games), e = at(evals), searched = [];
  const moves = async f => {
    const [v, u] = g.get(fenKey(f)) ?? [];
    if (!v) return { total: 0, moves: [] };
    const list = Object.entries(v).filter(([s]) => s !== 'total').map(([s, n]) => ({ uci: u(s), games: n }));
    return { total: v.total ?? list.reduce((a, m) => a + m.games, 0), moves: list };
  };
  const search = async f => {
    searched.push(fenKey(f));
    const [v, u] = e.get(fenKey(f)) ?? [], b = boardFromFen(f);
    if (v) return v.map(([s, cp]) => ({ move: u(s), eval_cp: cp, mate_in: null, pv: [u(s)] }));
    const m = legalMoves(b).find(x => !isCapture(b, x) && !givesCheck(b, x)) ?? legalMoves(b)[0];
    return [{ move: uci(m), eval_cp: 0, mate_in: null, pv: [uci(m)] }];
  };
  return Object.assign(new Positions({ data: { theirs: moves, strong: moves }, engine: { search }, side, ...opts }), { searched });
}
