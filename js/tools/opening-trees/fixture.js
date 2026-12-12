// Test fixtures: Lichess-style PGN games and a dump made of them (frames with their skippable headers).

import { zstdCompressSync } from 'node:zlib';
import { frameHeader } from './frames.js';

let serial = 0;

/** One game's PGN text as the dump has it (tags, blank line, movetext with clock comments, blank line). */
export function pgnGame(sans, { white = 1500, black = 1500, result = '1-0', tc = '300+0', whiteTitle = null,
  blackTitle = null, extraTags = '' } = {}) {
  const tags = [`[Event "Rated game"]`, `[Site "https://lichess.org/g${++serial}"]`, `[White "w${serial}"]`, `[Black "b${serial}"]`,
    `[Result "${result}"]`];
  if (white !== null) tags.push(`[WhiteElo "${white}"]`);
  if (black !== null) tags.push(`[BlackElo "${black}"]`);
  if (whiteTitle) tags.push(`[WhiteTitle "${whiteTitle}"]`);
  if (blackTitle) tags.push(`[BlackTitle "${blackTitle}"]`);
  tags.push(`[TimeControl "${tc}"]`, '[Termination "Normal"]');
  if (extraTags) tags.push(extraTags);
  const moves = sans.map((s, i) => (i % 2 === 0 ? `${i / 2 + 1}. ` : `${(i - 1) / 2 + 1}... `) + `${s} { [%clk 0:05:00] }`);
  return `${tags.join('\n')}\n\n${moves.join(' ')} ${result}\n\n`;
}

const LINES = [
  'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d3 d6 O-O O-O Re1 a6 a4 Ba7 h3 h6',
  'e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5 Na5 Bb5+ c6 dxc6 bxc6 Be2 h6 Nf3 e4',
  'e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Nf6 Nxc6 bxc6 e5 Qe7 Qe2 Nd5 c4 Ba6 b3 g6',
  'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O h3 Nb8',
  'e4 d5 exd5 Qxd5 Nc3 Qa5 d4 Nf6 Nf3 c6 Bc4 Bf5 Bd2 e6 Qe2 Bb4 O-O-O Nbd7',
  'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be3 e5 Nb3 Be6 f3 Be7 Qd2 O-O',
  'e4 e6 d4 d5 e5 c5 c3 Nc6 Nf3 Qb6 a3 c4 Nbd2 Na5 Be2 Bd7 O-O Ne7',
  'e4 c6 d4 d5 e5 Bf5 Nf3 e6 Be2 c5 Be3 Nd7 O-O Ne7 c4 dxc4 Na3 Nd5',
  'd4 d5 Bf4 Nf6 e3 c5 c3 Nc6 Nd2 e6 Ngf3 Bd6 Bg3 O-O Bd3 b6 Ne5 Bb7',
  'd4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 h6 Bh4 b6 cxd5 Nxd5 Bxe7 Qxe7',
  'e4 e5 Nf3 Nc6 Bc4 Nf6 d3 Be7 O-O O-O Re1 d6 c3 Na5 Bb5 a6 Ba4 b5',
  'e4 e6 Nf3 d5 Nc3 Nf6 e5 Nfd7 d4 c5 dxc5 Nc6 Bf4 Bxc5 Bd3 f6 exf6 Nxf6',
  'e4 c6 Nf3 d5 Nc3 Bg4 h3 Bxf3 Qxf3 e6 d4 Nf6 Bd3 dxe4 Nxe4 Nbd7 c3 Nxe4',
  'Nf3 d5 d4 Nf6 c4 e6 Nc3 Be7 Bf4 O-O e3 c5 dxc5 Bxc5 a3 Nc6 Qc2 Qa5',
  'e4 e5 Nf3 Nf6 Nxe5 d6 Nf3 Nxe4 d4 d5 Bd3 Nc6 O-O Be7 c4 Nb4 Be2 O-O',
  'e4 e5 Bc4 Nf6 d3 c6 Nf3 d5 Bb3 Bd6 Nc3 dxe4 Ng5 O-O Ncxe4 Nxe4 Nxe4 Bf5',
];

/** `count` games cycling through LINES, cut to various lengths, results and ratings. */
export function games(count = 30) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const line = LINES[i % LINES.length].split(' ');
    const len = 8 + (i * 7) % 11;
    const rating = [950, 1250, 1300, 1650, 2050, 2250, 2600, 1100][i % 8];
    out.push(pgnGame(line.slice(0, len), { white: rating + (i % 3) * 10, black: rating - (i % 2) * 10,
      result: ['1-0', '0-1', '1/2-1/2'][i % 3], tc: ['180+0', '600+0', '1800+20'][i % 3] }));
  }
  return out;
}

/** The games' text cut at `cuts` (character offsets), each piece zstd-compressed behind its 12-byte header. */
export function dump(text, cuts) {
  const pieces = [], points = [0, ...cuts, text.length];
  for (let i = 0; i + 1 < points.length; i++) {
    const z = zstdCompressSync(Buffer.from(text.slice(points[i], points[i + 1]), 'latin1'));
    pieces.push(frameHeader(z.length), z);
  }
  return Buffer.concat(pieces);
}

/** Offsets in `text` inside the movetext of games, near each fraction of the text. */
export function movetextCuts(text, fractions) {
  return fractions.map(f => {
    const i = text.indexOf('\n\n1. ', Math.floor(text.length * f));
    return i + 12;            // a few characters into the moves
  });
}
