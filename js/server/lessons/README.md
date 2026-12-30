# Writing an opening's lessons

One file per opening, `js/server/lessons/<id>.js`; `w-danish.js` is the model. The id is the opening's in
`data/opening-trees/<tag>/index.json` (`b-french-defense`). Add it to `LESSONS` in `index.js` when it passes; the check
finds a file that isn't listed yet.

    node scripts/check_guided_lines.js --no-engine b-french-defense      the texts and the claims, at once
    JOBS=3 node scripts/check_guided_lines.js --brief b-french-defense   and the engine (answers kept: a rerun is quick)
    npm test                                                             before handing over

`--brief` hides the table of the moves and the engine claims that hold. It still prints every problem, waiver and
`gives`, and every mistake of theirs. With `--no-engine` nothing that waits for the engine is proved, `wins` included.

## The order of work

1. **The lines first.** `node scripts/find_lessons.js <id>` proposes them. A reply met in 2% of games or more gets a lesson,
   unless the move you play against the other replies is good there too. A rarer line needs a reason: a trap, a famous
   defence.
2. **Write**, with the engine check at 500,000 nodes as you go.
3. **`node scripts/plan_lessons.js <id>`**: the common replies still without a lesson, the lessons that add next to nothing,
   and the moments a learner stops at: a piece of yours that looks free (a tip?), a move of theirs that gives something
   (an `open` note, or Show me why).
4. **`check_guided_lines.js --brief --advice <id>`**: moves a text recommends, or names as better for them, that leave the
   learner one good answer and don't say it; and ends that are too long.
5. **One review** by someone who didn't write it. What the review suggests is checked like any other text, by the engine
   and by a reader: at least three corrections suggested for the first five openings were wrong themselves.
6. The deep check, `NODES=5000000`.
7. **Play every new or changed lesson** in the browser, as someone who doesn't know the answer, before it is handed over.

## The file

    const OPEN = [ ['e4', 'White takes the centre.'], ... ];     moves several lines share, written once
    export default {
      uci: 'e2e4 e7e6',                          the opening's line and side, exactly as in opening-trainer.js
      side: 'black',                             (POPULAR, or OFFERED_GAMBITS)
      branches: [{ id: 'adv', group: 'White pushes', name: '3.e5' }],
      lines: [{
        id: 'french-adv-qb6', branch: 'adv', name: 'White pushes: 3.e5', gain: 'Win the d4 pawn', show: 6,
        moves: [ ...OPEN, ['Nf3', 'The words.', ['f3d4'], ['guards Nf3 d4']] ],
        end: 'What you got.',
        claims: { name: [], gain: [], end: ['wins pawn'] },
      }],
    };

- `id`: learned lines are kept in the browser by it. Unique over all openings; never rename or reuse one.
- `branches`: the variations. `group` is the title they are listed under: on all of them, or on none.
- `show`: how many plies are shown with arrows; your moves after that are yours to find (three at least).
- a move: `[san, note, arrows, claims]`. Arrows are from-to pairs: what yours threatens or prepares, what theirs
  threatens. `[]` when there are claims but no arrows.
- `open`: a fifth part of a move of theirs, `[san, note, arrows, claims, 'open']`. In the part of a line that is yours to
  find, a note on their move waits for a Hint, as it may give the answer away. An open one is said at once, in the replay too.
  Any move of theirs that looks strange needs one: giving a rook for a bishop, not taking a piece that looks free. Say what
  the obvious move would have run into, and don't name your answer. Its arrows are drawn at once too, while learning (red from
  their pieces, violet from yours, the next step of a route like the step before it): give it some only when the reason is on
  the board now, such as a line it closes or a check it prepares, and never one that shows your answer.
- a sixth part, **Show me why**: `{ play: 'Kc8 Ne7+', arrows, say, claims }`, when the reason is a move that wasn't played. A
  button takes the board one move back, plays these instead of their move, and ends on `say` and the arrows. The claims are
  read on that last board (`since 8...dxe5` counts from their other move). It must not show your answer. On a move that isn't
  `open` (`''` in the fifth place) the button comes with a tip of yours that names the move: 8.Ne5+ in the Danish.
- `gives: { '4.Bc4': 'the gambit: a third pawn' }` (beside `uci`): a shown move of yours that gives away more than 0.6 on
  purpose, and why. Above 1.5 it's a blunder, whatever the reason. It counts for that move in every line, and is listed. A move to find can't be excused.
  One of the opening's own moves (in `uci`) may cost up to 2.0: the Stafford's 3...Nc6. Say in the text what it costs.
- `gain`: a few words beside the name. `end`: said at the end. A line ends on your move.

## The voice

One or two short sentences a move, plain English, no em dashes. Say why, not what: "Break the pin", not "We play Be2".
"You" is the player learning; the other side is "White" or "Black". Your own words: never copied from a book, a course or
a site. Be honest: say when a line is only equal, say when their move is a mistake (one losing 1.0 or more fails if no text says so), and name the better one, there or in `end`.
Don't say "best", "only", "has to" or "wins" unless it is so.

`end` has 35 words at most: what you got, and one plan. It is where most wrong advice was found (16 of 22 mistakes,
2026-12-30), nearly always in a "if Black plays this instead". Such a case is a lesson of its own when it is common, a Show
me why when it is the reason for a move, and otherwise it goes. For the plan, look at the other side's best answer first:
the plan must survive it, or the text says when to play something else.

## Claims

What a text says about the board needs a claim that proves it. A piece is its letter and square (`Nf3`, `e5` or `Pe5`),
read on the board after the move; a wrong letter fails.

| Claim | True when |
|---|---|
| `attacks Nd5 e7 c7` | it could take there, or go to the empty square (a pinned piece can't; en passant counts) |
| `guards Bb2 c3`, `only Ke8 Qd8 guards f8` | it could take back; these and no others do |
| `undefended e4`, `hangs e4`, `safe Bd5` | nothing guards it, not even from behind its attacker; taking it wins something, after a check is answered too; taking it wins nothing |
| `attacked d4 2`, `guarded d4 2` | by exactly so many, a piece behind another on the line counted |
| `pins Bg4 f3 d1` | what is behind is the king, or taking it wins something; the pinning piece isn't pinned itself |
| `blocks Nc3 b4 e1` | Nc3 is all that stands between b4 and e1, a piece of the other side's and yours |
| `opens Bf1 c4`, `discovers Re1 e8` | this move opened its line to the square; to an enemy piece |
| `fork Nc7 e8 a8` | it attacks both, both matter, and it can't simply be taken |
| `check`, `check Bb4`, `mate` | on the board now |
| `threat mate Qxf7`, `stops mate Qxf7`, `stops Qxe4` | mate if they pass; it was mate (or won something) and no longer is |
| `double threat Qxa5 Qxh5` | after every legal reply one of them still mates or wins something |
| `trapped Rf8`, `stuck Rf8` | in danger, and every move loses it; no legal move |
| `cannot e5 f6`, `legal Nd5`, `castling white` | it reaches the square (or the pawn is blocked) but may not go; a legal move; can still castle one day |
| `open file e` | no pawn on it |
| `material even`, `material +knight -2 pawns` | you against them now (a knight and a bishop count alike unless you name both) |
| `wins rook for bishop since 9.Qxg7`, `they win pawn` | the count from that move (or this one) to the line's end, all of it named, nothing left to take back; then the engine plays on some 8 plies, and it must still be there |
| `best`, `best 9...Ng5` | engine: its choice, or within 0.1 |
| `threat Qxe4`, `plan Nd5` | engine: if they pass, it gains 1.0 or more and mates or wins material; it is a sound move (`plan` never proves a threat) |
| `alternative 9...Ng5 10.f4` | engine: no move of it gives away more than 0.6. Playable, not better: "better" and "tougher" need `improves` |
| `improves 9...Ng5`, `mistake`, `forced` | engine: 0.3 better than the line's move; gives away 1.0; every other move is 1.0 worse |
| `equal`, `better you 1.5`, `winning black` | engine: within 0.6; ahead by so much (0.7 if not said); by 2.5 |

`you` and `they` stand for the sides, as `white` and `black` do. In front of a claim:

| | |
|---|---|
| `if Kxf7: undefended Qd8` | after these moves (several will do; `--` passes: `if -- Nd5: attacks Nd5 e7`) |
| `if 5...Nc6 6.Nf3: ...` | a number goes back to that point of the line |
| `before: hangs e4`, `at 9.Qd5: attacks Qd5 f7` | before this move; after that move of the line |
| `every reply: undefended Qd8` | after each legal reply (board claims only) |
| `not pins Bg4 f3 d1` | false, though the pieces are there (board claims only) |

`best`, `improves`, `alternative`, `mistake` and `forced` are about the move of the text, or one played instead of it;
after an `if`, and in `end`, give the move its number. `end`, `gain` and `name` are read on the line's last board;
`gain` and `name` may lean on claims the moves make.

## What needs a claim

- **Words**: attack, hit, guard, defend, pin, block, open, threat, check, mate, fork, win, lose, hang, trap, only, best,
  better, equal, ahead, safe, must, has to, can't... The check says which kinds of claim will do.
- **Pieces** named beside attack, guard, pin, fork, trap, win or threat: in a claim of that kind. "Attacks the queen"
  isn't proved by an attack on a knight. `gain` and `name` too: "Trap the queen" needs a trapped queen.
- A `not` claim proves only a sentence that says no: "the pin is gone", never "this is a pin".
- **Moves** named: one of the line's, or one a claim plays. "9...Ng5" must be legal at move 9.
- **Squares** named: in a claim, or where the move goes. "The knight on c6" and "the e5 pawn" are looked up themselves.

"The king has to leave" and "could only stop one" ask for `forced`, `every reply` or `double threat`: check a legal reply
you haven't thought of. When the word means something else, add `waive only: the reason` (the word, move or square as the
text has it). Every waiver is listed. First try to say it more plainly.

## What the check can't see

It proves that the claims are true and that a claim of the right kind is there, not that the sentence says the same. So
read each text against its claims, and look by eye at: who does what to whom in the sentence, numbers in words ("two
threats"), judgements (solid, natural, strong, active: the check lists these as `read`), plans and good squares, "gives
no time", what players usually do, and whether the reason given is the reason that matters.
