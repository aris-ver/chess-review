// What the trainer says about each opening it offers (opening-trainer.js POPULAR and OFFERED_GAMBITS), by its name
// there: a style in a few words, the plan in two or three sentences, two ratings from 1 to 5, and the moves
// its tile plays: the opening's own, then a usual continuation (the Danish stops where its lessons start).
// Written by hand, and a judgement, not a measurement:
//   aggressive  how directly it goes for the king
//   difficulty  how much you have to know before it works
// What a gambit costs against good answers is said in its plan, not rated.

import { playSans } from './guided-lines.js';

const INFO = {
  'Italian Game': ['Quick development, eyes on f7',
    'Your bishop goes to c4 and aims at f7. Castle early, then build the centre with c3 and d4.', 3, 2,
    'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d4 exd4 cxd4 Bb4+ Bd2 Bxd2+ Nbxd2 d5 exd5 Nxd5'],
  'Scotch Game': ['Open the centre at once',
    'Trade a pawn in the centre on move three. The position opens early, so pieces matter more than long plans.', 3, 2,
    'e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Nf6 Nc3 Bb4 Nxc6 bxc6 Bd3 d5 exd5 cxd5 O-O O-O'],
  'Ruy Lopez': ['Slow pressure on the centre',
    'Your bishop leans on the knight that guards e5. You castle, support the centre with c3, and play d4 when it is ready.', 2, 4,
    'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O'],
  'Scandinavian Defense: 3.Nc3': ['Win time against the early queen',
    'Black\'s queen comes out on move two and your knight attacks it at once. Use the time you gain to get your pieces out first.', 3, 2,
    'e4 d5 exd5 Qxd5 Nc3 Qa5 d4 Nf6 Nf3 c6 Bc4 Bf5'],
  'Sicilian Defense: 2.Nf3': ['Open play and a race',
    'You prepare d4 to open the centre. You usually get faster development, and Black gets play down the c-file.', 4, 5,
    'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be3 e5 Nb3 Be6 f3'],
  'French Defense: Advance Variation': ['Take space and hold it',
    'Your pawn on e5 cramps Black. Hold d4, which Black will attack with ...c5, and use the extra room on the king side.', 3, 3,
    'e4 e6 d4 d5 e5 c5 c3 Nc6 Nf3 Qb6 a3 Nh6 b4 cxd4 cxd4 Nf5'],
  'Caro-Kann Defense: Advance Variation': ['Take space and hold it',
    'Your pawn on e5 takes space. Black\'s light bishop usually gets out to f5, and you can chase it to win time.', 3, 3,
    'e4 c6 d4 d5 e5 Bf5 Nf3 e6 Be2 Nd7 O-O Ne7 Nbd2 h6 Nb3'],
  'London System': ['The same setup every game',
    'Pawns on d4, e3 and c3, with the bishop outside them on f4. Easy to remember, because it works against almost everything.', 2, 1,
    'd4 d5 Bf4 Nf6 e3 c5 c3 Nc6 Nd2 e6 Ngf3 Bd6 Bg3 O-O Bd3'],
  "Queen's Gambit": ['Fight for the centre from the side',
    'Offer the c-pawn to pull Black\'s d-pawn away from the centre. It is hardly a real gambit: you normally win the pawn back.', 2, 3,
    'd4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 h6 Bh4 b6'],
  'Italian Game: Two Knights Defense': ['Hit back at e4',
    'Your knight attacks e4 instead of copying White. Know what to do after 4.Ng5, when White goes straight for f7.', 4, 3,
    'e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5 Na5 Bb5+ c6 dxc6 bxc6 Be2 h6 Nf3 e4'],
  'Scandinavian Defense': ['Challenge e4 on move one',
    'You attack e4 at once, so White gets few surprises in. Your queen comes out early and has to find a safe square.', 2, 2,
    'e4 d5 exd5 Qxd5 Nc3 Qa5 d4 Nf6 Nf3 c6 Bc4 Bf5'],
  'Sicilian Defense': ['Unbalanced from move one',
    'You fight for d4 with the c-pawn, so the two sides look different from the start. Good winning chances, and a lot to know.', 4, 5,
    'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 g6 Be3 Bg7 f3 O-O'],
  'French Defense': ['Solid, then strike back',
    'Build a firm pawn chain, then attack White\'s centre with ...c5. Your light bishop is the piece to find a job for.', 2, 3,
    'e4 e6 d4 d5 Nc3 Nf6 e5 Nfd7 f4 c5 Nf3 Nc6 Be3 cxd4 Nxd4 Bc5'],
  'Caro-Kann Defense': ['Solid, with few weak points',
    'You support ...d5 with the c-pawn, so your light bishop can often get out before you close the door with ...e6.', 2, 2,
    'e4 c6 d4 d5 Nc3 dxe4 Nxe4 Bf5 Ng3 Bg6 h4 h6 Nf3 Nd7'],
  "Queen's Pawn Game: 1...d5": ['Hold the centre',
    'Meet the d-pawn with your own, get your pieces out and castle. A sound answer to the Queen\'s Gambit and the London.', 1, 2,
    'd4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 h6 Bh4 b6'],
  'Danish Gambit': ['Give up pawns, attack fast',
    'You offer up to three pawns to open lines for both bishops, which aim at Black\'s king side. If Black defends well you are about half a pawn worse, but most players don\'t.', 5, 3,
    'e4 e5 d4 exd4 c3 dxc3 Bc4 cxb2 Bxb2'],
  'Evans Gambit': ['A pawn for the centre',
    'Give the b-pawn to pull the bishop away, then take the centre with c3 and d4 while Black\'s king is still in the middle.', 5, 3,
    'e4 e5 Nf3 Nc6 Bc4 Bc5 b4 Bxb4 c3 Ba5 d4 d6 Qb3 Qd7 dxe5 Bb6'],
  'Scotch Gambit': ['Develop now, take the pawn later',
    'Leave the d4 pawn for now and bring your bishop to c4 instead. You threaten f7 and often win the pawn back.', 4, 3,
    'e4 e5 Nf3 Nc6 d4 exd4 Bc4 Nf6 e5 d5 Bb5 Ne4 Nxd4 Bd7 Bxc6 bxc6 O-O'],
  'Two Knights: Knight Attack (Fried Liver)': ['Straight for f7',
    'Knight and bishop hit f7 together. If Black takes back on d5 with the knight, you can give your knight on f7 and drag the king out.', 5, 3,
    'e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5 Nxd5 Nxf7 Kxf7 Qf3+ Ke6 Nc3'],
  'Smith-Morra Gambit': ['Open lines against the Sicilian',
    'Give a pawn to open the c and d files. Your rooks and bishops come out quickly, before Black\'s king is safe.', 4, 3,
    'e4 c5 d4 cxd4 c3 dxc3 Nxc3 Nc6 Nf3 d6 Bc4 e6 O-O Nf6 Qe2 Be7 Rd1'],
  "King's Gambit": ['Old-school attack down the f-file',
    'Offer the f-pawn to pull Black away from the centre and open the f-file. Your own king gets drafty too.', 5, 4,
    'e4 e5 f4 exf4 Nf3 g5 h4 g4 Ne5 Nf6 Bc4 d5 exd5'],
  'Blackmar-Diemer Gambit': ['Turn 1.d4 into an attack',
    'Give the e-pawn, then play Nc3 and f3 to open lines. You get quick development, and Black has an extra pawn if the attack stops.', 5, 3,
    'd4 d5 e4 dxe4 Nc3 Nf6 f3 exf3 Nxf3 g6 Bc4 Bg7 O-O'],
  'Stafford Gambit': ['Traps for a pawn',
    'You give a pawn for open lines and a set of nasty tricks. A White player who knows the answers is simply better.', 5, 3,
    'e4 e5 Nf3 Nf6 Nxe5 Nc6 Nxc6 dxc6 d3 Bc5 Be2 h5 O-O Ng4'],
};

const demos = new Map();      // name -> its tile's moves (UCI), worked out once
/** {style, plan, aggressive, difficulty, demo} for an offered opening's name, else null. */
export function openingInfo(name) {
  if (!Object.hasOwn(INFO, name)) return null;
  const [style, plan, aggressive, difficulty, moves] = INFO[name];
  if (!demos.has(name)) demos.set(name, playSans(moves.split(' ')).uci);
  return { style, plan, aggressive, difficulty, demo: demos.get(name) };
}
export const INFO_NAMES = Object.keys(INFO);
