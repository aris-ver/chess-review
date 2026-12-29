// A small opening for the tests: Black's, not a gambit, with no groups. In a lesson file's format, but not one the app
// offers (js/server/lessons/ has those), and its words are only as good as a test needs.
export default {
  uci: 'e2e4 d7d5',
  side: 'black',
  branches: [{ id: 'takes', name: 'White takes' }, { id: 'push', name: 'White pushes past' }],
  lines: [
    {
      id: 'fixture-takes', branch: 'takes', name: 'White takes and chases your queen', show: 6, gain: 'Get your bishop out before ...e6',
      moves: [
        ['e4', 'White takes the centre.'],
        ['d5', 'Hit the e4 pawn at once.', ['d5e4'], ['attacks d5 e4']],
        ['exd5', 'White takes.'],
        ['Qxd5', 'Take back with the queen.'],
        ['Nc3', 'The knight comes out and attacks your queen.', ['c3d5'], ['attacks Nc3 d5']],
        ['Qa5', 'Step aside, where nothing attacks the queen.', [], ['attacked Qa5 0', 'safe Qa5']],
        ['d4', 'White takes the centre, but now the knight on c3 is pinned to the king.', [], ['pins Qa5 c3 e1']],
        ['Nf6', 'A knight out, and it guards d5.', ['f6d5'], ['guards Nf6 d5']],
        ['Bd2', 'White breaks the pin.', [], ['not pins Qa5 c3 e1']],
        ['c6', 'Give the queen a way back.', [], ['if -- Qc7: safe Qc7']],
        ['Nf3', 'White gets ready to castle.'],
        ['Bf5', 'The bishop comes out before the e-pawn shuts it in.'],
        ['Bc4', 'The bishop aims at f7.', ['c4f7'], ['attacks Bc4 f7']],
        ['e6', 'Now the pawn shuts that bishop out of f7.', [], ['blocks e6 c4 f7']],
      ],
      end: 'Material is level, and all your pieces have a way out.',
      claims: { gain: ['opens Bf8 b4', 'attacks Bf5 c2'], end: ['material even'] },
    },
    {
      id: 'fixture-push', branch: 'push', name: 'White pushes past', show: 4, gain: 'Hit the centre with ...c5',
      moves: [
        ['e4', 'White takes the centre.'],
        ['d5', 'Hit the e4 pawn at once.', ['d5e4'], ['attacks d5 e4']],
        ['e5', 'White pushes past.'],
        ['Bf5', 'The bishop comes out first.'],
        ['d4', 'White supports e5.', ['d4e5'], ['guards d4 e5']],
        ['e6', 'Close the door behind the bishop.'],
        ['Nf3', 'Another guard for d4.', ['f3d4'], ['guarded d4 2']],
        ['c5', 'Hit the pawn that supports e5.', ['c5d4'], ['attacks c5 d4', 'before: guards d4 e5']],
        ['c3', 'White guards d4 again.', ['c3d4'], ['guards c3 d4']],
        ['Nc6', 'A second attacker on d4.', ['c6d4'], ['attacked d4 2']],
        ['Be2', 'White gets ready to castle.'],
        ['Qb6', 'A third one, and the queen hits b2 too.', ['b6d4', 'b6b2'], ['attacked d4 3', 'attacks Qb6 b2']],
      ],
      end: 'Three of your pieces look at d4, and White has to keep guarding it.',
      claims: { gain: ['attacks c5 d4'], end: ['attacked d4 3', 'guarded d4 3', 'waive has to: said of the moves to come'] },
    },
  ],
};
