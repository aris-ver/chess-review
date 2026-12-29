// Moves in the openings that look fine to the trainer's quick search (or are played often by strong players) and lose a
// pawn or more to a deep one: 5M nodes, a pawn and 8 win % or more given away. The trainer's live search stays small
// (the web app runs one slow engine), so what it can't see is kept here.
//
// By position (fenKey): the best move there, and the win % each of these moves gives away.
export const DEEP_MISTAKES = {
  'r1bqkb1r/pppp1ppp/2n2n2/4p1N1/2B1P3/8/PPPP1PPP/RNBQK2R b KQkq -': { best: 'd7d5', loses: { f8c5: 10, f6e4: 23 } },
  '2kr1bnr/ppp1pppp/2n5/3q4/6b1/2N2N2/PPPPBPPP/R1BQ1RK1 b - -': { best: 'd5f5', loses: { d5h5: 13 } },
  'rnb1kbnr/ppp1pppp/8/qN6/2B5/8/P1PP1PPP/R1BQK1NR b KQkq -': { best: 'g8f6', loses: { c7c6: 27 } },
  'r3kbnr/ppp1pppp/2n5/3q4/6b1/2N2N2/PPPPBPPP/R1BQK2R b KQkq -': { best: 'd5d7', loses: { d5h5: 9 } },
  'r1b1k2r/ppp2pp1/2p2n2/2b4p/3qP3/3P3P/PPP1BPP1/RNBQ1RK1 b kq -': { best: 'd4d6', loses: { f6g4: 10 } },
  'r1b1k2r/ppp2ppp/2p2n2/2b5/3qP3/2N5/PPPPBPPP/R1BQ1RK1 b kq -': { best: 'f6e4', loses: { h7h5: 9 } },
  'rnbqk2r/pppp1ppp/5n2/8/1bB1P3/2N5/PB3PPP/R2QK1NR w KQkq -': { best: 'd1b3', loses: { c4f7: 15 } },
  'rnbqkb1r/pppp1ppp/5n2/8/2B1P3/2p5/PP3PPP/RNBQK1NR w KQkq -': { best: 'b1c3', loses: { e4e5: 10 } },
  'r1b1k2r/ppppqppp/2n2n2/b7/2BpP3/1QP2N2/P4PPP/RNB2RK1 w kq -': { best: 'c3d4', loses: { e4e5: 15 } },
  'r4b1r/ppp2kpp/2n1bq2/3Bp3/8/5Q2/PPPP1PPP/RNB1K2R w KQ -': { best: 'd5c6', loses: { d5e6: 14 } },
  'r1bqk2r/pppp1ppp/2n2n2/2b1p1N1/2B1P3/8/PPPP1PPP/RNBQK2R w KQkq -': { best: 'c4f7', loses: { g5f7: 10 } },
  'r1b1k2N/ppp1q1pp/5n2/3Pp3/2Bn4/8/PPPP1bPP/RNBQ1K1R w q -': { best: 'd5d6', loses: { c2c3: 36 } },
  'r3k2N/pppn2pp/3q4/4p3/Q1Bn2b1/2P5/PP1P1bPP/RNB2K1R w q -': { best: 'f1f2', loses: { c4f7: 41 } },
  'r1bqkb1r/pppp1ppp/2n5/4p1N1/2B1n3/8/PPPP1PPP/RNBQK2R w KQkq -': { best: 'c4f7', loses: { g5f7: 30 } },
  'r1bq1b1r/ppppkBpp/2n5/4p1N1/4n3/8/PPPP1PPP/RNBQK2R w KQ -': { best: 'd2d4', loses: { g5e4: 24, d2d3: 12 } },
  'r1bqk2r/1ppp1pp1/p1n2n1p/2b1p3/2B1P3/2PP1N2/PP3PPP/RNBQ1RK1 w kq -': { best: 'd3d4', loses: { a2a4: 21 } },
  'r1bqkbnr/ppp2ppp/2n5/3p4/3PPp2/5N2/PPP3PP/RNBQKB1R w KQkq -': { best: 'e4d5', loses: { e4e5: 25 } },
  'r1bqkb1r/pppp1ppp/2n5/3nP3/3P1p2/5N2/PPP3PP/RNBQKB1R w KQkq -': { best: 'd1e2', loses: { c2c4: 18 } },
  'r1bqk2r/ppp2ppp/1bnp1n2/8/3PPP2/2N2N2/PP4PP/R1BQKB1R w KQkq -': { best: 'e4e5', loses: { c1e3: 14 } },
};
