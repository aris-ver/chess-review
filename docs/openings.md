# Openings: your own lines

Drafted 2026-11-17. Phases 1 and 2 are built (the book tree, `js/core/opening-tree.js`, the explorer); phases 3 and 4
are still a plan.

## Goal

Learn openings from your own games, not from a course. Two parts, one tab:

- **Explorer**: walk the opening tree on a board. Each position shows its name, the book moves from there, and how
  your own games went from it.
- **Trainer**: find where you leave book and it costs you, then drill the book move until you play it, with
  spaced repetition. "You left book at move 6 of the Caro-Kann in 14 games. Here's the line."

A generic opening course is available everywhere. Built from your own deviations, it's a reason to use Blundr, and
it stays part of the review product.

## Principles

- **Your games first.** Every line in the trainer comes from a position you reached in a real game. The explorer's
  book is the map; your games are what's marked on it.
- **Offline.** The book ships with the app (the lichess chess-openings TSVs, CC0, already in `data/book`). No
  opening-explorer API at runtime: it would leak what the user studies, and it fails offline.
- **No theory prose.** Names, moves, engine evals and your own results only. Written explanations would have to be
  correct and original, and that's a content job, not a code job. Out of scope.
  Exception since 2026-12-29: the trainer's guided lines (below), whose reasons are written by hand.
- **The record is the state**, as with puzzles and drills: what's due and how well a line is known are worked out
  from the attempts, never stored separately.
- **One page for both apps**, in the shared page.

## What the data already gives

- `games.eco`, `games.opening_name`: from the game's own headers (chess.com, lichess).
- `positions`: every position of every game with `fen_key` and `move_played`, analysed or not.
- `moves.in_book`, `moves.wp_loss`, `moves.label`: only for analysed games. Once a move leaves the book the game
  stays out of it (`classify.js`), so the first move with `in_book = false` is where the game left theory.
- `js/core/book.js`: the book as a set of `fen_key`s. It has no names and no next moves yet.
- The evals cache: `best_move` and MultiPV lines for every analysed position, so the deviation position of an
  analysed game already has an engine opinion on every book move.

What the book doesn't have: **how popular a move is**. The TSVs are about 3,800 named lines, not a weighted tree.
Book moves are therefore shown without percentages, ordered by engine eval where the cache has one.

## Book tree

`bookTree` in `js/desktop/book.js` makes `book_tree.json` from the TSVs; `scripts/build_web.js` and
`js/desktop/build.js` write it next to `book_keys.txt` (the web build also puts it on the offline list):

```
{ "names": [["B12", "Caro-Kann Defense: Advance Variation"], ...],
  "pos": { "<fen_key>": [<index into names, or -1>, "c8f5 c6c5 ..."], ... } }
```

- The name is that of the shortest TSV line ending on the position. A position no line ends on takes the name of the
  last named position before it on the shortest line through it, so every book position has one; only the start
  position has none.
- The moves are every legal move into a book position, transpositions included, so they agree exactly with
  `isBook` and `in_book`. The ones more TSV lines play come first (a rough "main line first", since the book has no
  popularity), then the rest in UCI order.
- Measured: 7,855 positions (the 7,854 book keys and the start), 3,329 names, 800 KB raw, 124 KB gzipped. Built in
  about 4 s. The Worker compresses JSON, so it ships as it is.

`js/core/opening-tree.js` (+ test): `loadTree`, `nameOf(key)`, `bookMoves(key)`, `deviation(rows)`,
`deviationCost`, `lines(games)`, `target(key, multipv)`. Not `explore`: that name is taken by the "what if" sandbox
(`js/server/explore.js`).

At runtime the tree comes from `env.openingTree()`, loaded the first time an openings route asks and kept for good
(`js/server/openings.js` `ensureTree`): the desktop reads `book_tree.json` from app.asar (`paths.js` `BUNDLED.tree`),
or builds it from `DATA/book`'s TSVs in a checkout (`main.js` `loadOpeningTree`); the web worker fetches
`book_tree.json` (`site.tree` in `js/web/worker.js`, `env.openingTree` in `js/web/app.js`). Without a tree the routes
answer 503 `{reason: 'no_tree'}` and the page says so. On the web the service worker still downloads the file with
the rest of the offline list at install; the app's worker only reads and parses it when the tab first asks.

Checked on the main profile (448 games): `deviation()` agrees with `moves.in_book` in 445 of 446 analysed games. The
one that differs was reviewed against an older lichess book; the packaged book and `data/book` are the same.
`lines()` takes about 10 ms; reading the positions about 650 ms.

## Explorer

Built in phase 2 as specified below, with these specifics:

- **Page routes**: `#/p/<profile>/openings[?m=e2e4,e7e5[&ply=N]][&c=white|black]` is the explorer on that line (UCI,
  from the start), at ply N when not the line's end, with the colour filter when not both. The address follows every
  move and colour change in place (`location.replace`, no history entry; `route()` does nothing when the address
  already matches the explorer on screen), so Back, Settings and back, and a reload land on the same line and move.
  Back at the exact address it was left at also brings back the games list that was open. The Train tile "Openings"
  opens the profile used last (else the first on Home, never the pasted games') where the explorer was last left, for
  that profile. Back from the explorer goes where it was opened from; Back from a game opened from it says
  "Openings" and returns to it. A pasted game's Explore link opens the pasted games' profile, which the profile
  picker then lists.
- **Deep link into a review**: `#/p/<profile>/game/<id>?ply=N` opens the review at ply N. The explorer's games list
  uses it to land on the position after the move clicked. A saved review position (`state.resume`) wins over it.
- **Server routes** (`js/server/routes-openings.js`, the counts in `js/server/openings.js`):
  - `GET /api/openings/position?profile=<id>&moves=<uci,...>[&colour=all|white|black]`:
    `{path, fen, key, turn, in_book, left_at, name, eval, games, score, next}`, `next` being one row per move (book
    moves and every move the profile's games played), with games, W/D/L, accuracy and eval.
  - `GET /api/openings/games?profile=<id>&moves=<uci,...>[&move=<uci>][&colour=...]`: the games that reached the
    position (and played `move` there), newest first, at most 200, each with the ply to open the review at.
  - 400 for a bad profile id, move or colour; 404 for a missing profile; 503 with no tree.
- **Page**: the review board and move list in an `openings` body mode; the coach bubble names the position; `#opbox`
  in the review panel holds the colour filter, the profile picker (with more than one profile) and the move table.
  Each position's numbers are cached for the visit and asked again on the next visit.
- **From a review**: the overview's "left the book with ..." line has an "Explore" link to the position the game
  left the book from (games from the standard start only).

- **Board and move list**, starting from the start position. Play a move or click one in the list.
- **Header**: ECO and name of the current position, or "Out of book" with the last book position's name.
- **Next moves**: a list with one row per move. Every book move is listed, plus every move you or your opponents
  played from here, so you see where your games left the tree. Columns:
  - the move, marked "book" or not
  - your games: how many reached here and played this move, and your score from them (W/D/L)
  - your average accuracy over the next 10 of your moves, when those games are analysed
  - the engine eval after the move, when the cache has it; empty otherwise (no search is started just to fill it)
- **Your colour** toggle: games as white, games as black, or both. Your moves and your opponents' are counted
  separately; the side to move tells which.
- **Clicking a game count** lists those games; each opens its review at that ply.
- **Start from a game**: from a review's opening section, "Open in explorer" jumps to the position the game left
  book.

All counts come from one query over `positions` joined to `games` (and `moves` for accuracy), grouped by `fen_key`
and `move_played`. Fine at a few thousand games; check the time on the web build with the largest profile, and add
an index on `positions(fen_key)` if it's slow.

## Trainer

### Finding lines

For every game, the **deviation** is the first position where the move played isn't a book move from the book tree
(`bookMoves(key)` doesn't contain it), computed from `positions`, so unanalysed games count too. It belongs to you
when you played that move.

- Deviations are grouped by `fen_key`, so transpositions merge.
- A position where the book has no move left isn't a deviation: the book just ends there.
- A group becomes a **line** when you deviated there in at least 2 games, or once with a cost (below).
- **Cost** of a deviation, for analysed games: the deviating move's own `wp_loss`. A line whose average is under 3
  points isn't a problem: you chose a fine sideline. Those lines are kept but listed last and not dealt as drills
  until you choose them. (The first draft summed your next 5 moves. On the main profile that came to about 37 for
  any line, since out-of-book moves lose 7.4 points each on average, so it measured the middlegame, not the
  opening. With the move's own loss, 32 of the 64 lines are minor.)
- **Rank**: games x average cost, with unanalysed games counted at the average cost of the analysed ones in the
  group (or 0 when none is analysed).
- Opponents' deviations (how to punish them) are v2.

### The move to learn

At the deviation position, the **target** is:

- the book move the cache's MultiPV (3 lines) ranks highest;
- when none of its 3 lines is a book move, the engine's first move, and the card says "not a book move". The TSVs
  name dubious lines too (1. e4 e5 2. Nf3 f5, 2. Qh5 Nh6, 1. d4 Nf6 2. d5 Ng8): 13 of the main profile's 64 lines
  are like that, and drilling the book's move there would teach a bad one;
- with no MultiPV at all, the main book move, and the card says "not checked by the engine".

Games where you played the target aren't a problem, even when it's not a book move. Phase 3 leaves them out of the
line's cost and count (the QGA McDonnell line on the main profile: 4. Nf3 in 2 of its 5 games is the engine's move).

### A drill

- The board starts at the start position, from your side. The opponent's moves are played for you, from the line
  your games took to the deviation (the most common one, when the group has several).
- You play your side's moves. A move that isn't the game's line or another book move is wrong; at the deviation
  position, anything but the target is wrong.
- **Wrong**: the board shows the right move, you play it, and the attempt counts as a miss.
- **Speed-up**: once a line has been solved twice, the drill starts 4 plies before the deviation; the earlier moves
  are played out quickly so the position still comes in its order.
- After the target: "Done", the line's name, and the next 3 book plies to show where the line goes. No deeper.

### Schedule

Leitner boxes, from the record: a solve moves the line up one box, a miss sends it back to box 1. Due after
1, 3, 7, 21 and 60 days. Box 5 solved means **known**. The home Train row shows "N lines due".

**Known in real games**: when a newly imported game reaches a line's deviation position and you play the target,
the line moves up a box and the card says "Played it right in a real game". That's the result the whole feature is
for, and it's the number to watch.

### Storage

- `opening_attempts` in the **profile's** `games.sqlite` (lines come from one player's games, so they belong to the
  profile, unlike `drill_attempts`): `{id, ts, fen_key, target, solved, ms, source}`, `source` being `drill` or
  `game` (the game_id of a real-game hit).
- Schema version 6 with an UPGRADES step. Synced as the own-puzzle record is.
- Lines aren't stored: they're computed from the games each time the tab opens. Measure; cache in memory per
  profile if it's slow.

## Trainer against your level (built 2026-12-11)

A second trainer, separate from the one above: pick any opening, then drill it against the replies players at your
level make, and learn to punish the ones that are mistakes. `#/openings/train`, reached from the explorer's
**Train ▸** (with the explorer's line, side and profile) or from its Home tile (under "Develop your instinct", beside
the endgame drills).

- **Exception to "Offline" above**: it asks the Lichess opening explorer (explorer.lichess.ovh) for each position's
  moves by rating band, because the book has no popularity and no ratings. Only this page asks it, and only once you
  start a drill. Lichess needs a personal API token (no scopes); the user pastes one (and can change or forget it),
  it's kept in `lichess_token.txt` in the data folder, not `settings.json`, which the page mirrors into localStorage,
  and it's sent only to Lichess. The explorer answers CORS, so the web worker asks it directly; the web
  build's CSP allows it (`scripts/build_web.js`).
- **Server**: `js/server/lichess-explorer.js` (the client: token, one request at a time, a minute's pause after a
  429, answers kept for the session), `js/server/opening-trainer.js` (the logic), `js/server/routes-trainer.js`
  (`/api/trainer/openings`, `/token`, `/position`, `/judge`, `/prefetch`), tests in `routes-trainer.test.js`. Stateless: the page sends the
  line, side, band and moves so far.
- **Built-in data (no token)**: the popular openings and the gambits (`GAMBITS`, their own group in the list) come
  with one month of Lichess games counted per opening (`js/server/opening-trees.js` reads the files, format in
  `js/core/tree-file.js`, built by `js/tools/opening-trees`): per rating band the opponent's replies, and one
  file of the strong players' moves for the trained side. `Trainer.source()` reads them first. A position the files
  don't hold (deeper than the opening's `max_ply`, or one no drill reaches through the replies it offers) goes to
  the live explorer with a token. Without one the drill still runs to the line's end + `extra` (or the game's end):
  on your turn, when the move chosen leads to a position the band's file doesn't have with `MIN_GAMES` games, the
  first equally good move (`also`, within `ALSO_OK`) that does is played instead (`covered: true`; the first stays
  right); on theirs, where the file has no games or too few, the engine plays for them (one reply,
  `source: 'engine'`, and a `note`; the page says so in the bubble), and your move after it is the
  engine's as below `MIN_GAMES`. With a token none of this applies. Files that can't be read (offline, a failed
  download) with no token: a 502 "Couldn't load this opening's data". `GET /api/trainer/openings` marks each opening
  `tree: true|false` (the exact line and side) and returns the gambits the build kept as `gambits`.
  **Variants** (`TREE_VARIANTS`, 2026-12-13): named lines inside a built opening, offered as openings of their own
  with no build of their own: the files are keyed by position, so `OpeningTrees.entry()` serves a variant from its
  base opening's files (`treeLine()`), and every reader (`has`, `for`, `Trainer.source`, the work ahead) works
  for it unchanged. They take no mask bit (not in `TREE_OPENINGS`, whose order the built files depend on). The
  gambits group (`OFFERED_GAMBITS`) has one "Danish Gambit", the line to 4.Bc4 cxb2 5.Bxb2, in place of the plain
  one (to 3.c3), which a search still finds under the same name: openings are told apart by line and side everywhere
  (the list, the saved setup, the misses, the routes), never by name. A saved setup with the plain Danish or the
  briefly offered two-pawn line (4.Nxc3) restores to it. The Danish's data runs about 6
  plies past 5.Bxb2 (`max_ply` 15), then the engine plays on as past any opening's data. The page starts
  a drill on a `tree` opening without a token (the token box says it is optional) and shows "Loading the opening
  data" while the first position reads its files. A drill that falls back to Lichess mid-line mixes one month's counts
  with all time: shares stay comparable. The desktop reads `index.json` and the files from
  `resources/opening-trees` (a checkout: `data/opening-trees/<tag>/`, `paths.js` `bundled().trees`); the web
  worker fetches them on the first drill, checks each against `index.json`'s sha256 and keeps them in Cache Storage
  (`blundr-trees`, `js/web/trees.js`), deleting another tag's at start.
  An install that was only small-updated (the updater replaces app.asar alone, so `resources/opening-trees` is gone)
  does the same from the desktop side (`js/desktop/trees.js`): with no `index.json` in the bundled folder it fetches
  `https://blundr.gr/trees/<tag>/` (`BLUNDR_TREES_URL` overrides the base), index.json once and each file on first
  use, sha256-checked (a mismatch is refused and not kept), into `DATA/opening-trees/<tag>/`, and reads them from
  there afterwards; other tags' folders there are deleted after start. Offline with nothing kept it is the same as a
  build with no data: no `tree` flags and a token wanted, or the 502 for a file.
- **How the built-in data is made and shipped** (`.coordination/trees-spec.md`, sections 6 to 9): the month's Lichess
  dump is counted and reduced on a workstation (`node scripts/build_opening_trees.js run | reduce | build | report`,
  work folder outside the repo), `build` writes `index.json` and the `.bin` files, and `pack` makes the release asset
  `opening-trees-<month>.tar` (a plain tar of `opening-trees/index.json` and `opening-trees/*.bin`; the files are
  gzip already) and prints its sha256. The tar is a GitHub release of its own, tagged `opening-trees-<month>`
  (`bash scripts/upload_opening_trees.sh <report.md>`, a prerelease and not "latest": the desktop updater reads
  `/releases/latest`, and the download links point at it). `scripts/opening_trees_asset.js` holds the tag, the
  sha256 and `ensureTrees()`: both builds call it, it downloads the tar once into `data/opening-trees/<tag>/`, checks
  the sha256, extracts it with a small JS tar reader and stamps the folder, so a second build fetches nothing. A
  folder with an `index.json` and no stamp is taken as a local build output (a test before the release exists).
  Without the asset (not published yet, no network) a build warns and goes on with no trees: the trainer then needs
  a token as before. CI sets `REQUIRE_TREES=1`, which makes that an error, and caches `data/opening-trees` keyed on
  `opening_trees_asset.js`. A new month: build, `pack`, new tag and sha256 in `opening_trees_asset.js` (and
  `TREES_TAG` in `paths.js`; a test checks they agree), upload, push. The web build copies the files to
  `web-dist/trees/<tag>/` (cached for a year: the tag is in the path); the desktop build puts them flat in
  `resources/opening-trees`, an extraResource beside app.asar, and leaves `js/tools/` out of the app.
- **Your moves**: the opening's line while on it, always right in both modes whatever the engine thinks of it (a
  gambit's sacrifices are the line: `judge()` returns the line's own move `ok` with no search); after it, the move 2000+ players make most unless the engine says
  it gives away over 5 win %, or, when most of them choose it (50%+, `THEORY_SHARE`), unless it's a blunder (20+ win
  %), else the engine's; after an opponent's mistake (8+ win %), the engine's refutation.
  Off the line, any move the search's MultiPV lines put within 2 win % of the best counts as right too (`also`), so
  an equally good move isn't a miss and the engine's choice drifting between searches doesn't fail a known answer;
  so does a book move (15%+ of the strong players' games, short of a blunder: `judge()` says `book`), whatever the
  engine thinks of it: past the plain Danish's 3.c3, 4.Bc4 (70% of strong players) is right, not an inaccuracy.
  Moves that only a deep search sees through (5M nodes; the trainer's has 200,000) are listed with what they give away
  in `js/server/opening-mistakes.js`: none is ever taught, however many strong players choose it (against the Fried
  Liver's 4...Bc5 the answer is 5.Bxf7+, not 5.Nxf7), and none counts as right for being a book move. The list
  covers our positions on the lines the finder found in the 23 openings, not every position a drill can reach.
- **Guided lines** (2026-12-29, the Danish first): Learn, for an opening with a file in `js/server/lessons/` (listed in
  its `index.js`; either side's openings), is a set of written lines, listed on the opening's page under the file's own
  groups. `GET /api/trainer/guided` gives the tiles a light list (ids, names, gains, groups), `?id=w-danish` one
  opening's lessons, asked for when it's opened; the files are read at the first of these, never at the app's start.
  The Danish has six, under Accepted and Declined: three pawns taken (5...Bb4+, 5...Nf6, 5...d5), two (4...d6),
  declined (3...Nc6, 3...d5). White always plays 4.Bc4, so there is one system to learn.
  - **Learn**: up to the line's `show` plies each move has its arrow (cyan), a reason, what it threatens (violet) and
    what they threaten (red). After that you find the moves. A right one says why, with its arrows, for
    `OG_READ_MS`; then their reply comes by itself and the reason stays under the message through your next turn. A
    mistake (judged as below, with the line's own moves as the line) shows what it costs and their answer; the right move and why
    come when asked for. Hint: what their last move does and the piece to move, then the answer.
  - **Replay**: the same line from memory, no arrows, no Hint, no Play from here. A mistake is taken back
    (**Try again**, or Show me the move) and the line goes on. Past the setup, a move the judge calls good that isn't the line's is not a mistake: try again. A replay
    without a mistake is flawless, a star in the list (`line:<id>` `flawless` in `lesson_progress`, below); one with mistakes put right
    is finished, a tick (`through`), and offers the replay again. Either counts as learned. Then Next line: the same variation, then the same
    group, then any. A move that couldn't be judged (no connection, no engine) is not a mistake either.
  - **Their strange moves** say why at once, without a Hint and in the replay too (a move marked `open` in the file): a
    rook given for a bishop, a loose piece not taken. When the reason is on the board, arrows show it as well while
    learning (`otSided`: red from their pieces, violet from yours). When it is a move they didn't play, **Show me why**
    (`why` in the file, `otPeek`) takes the board one move back, plays that move and what it runs into, and ends on its
    arrows; Back to the lesson puts the line back. The line itself isn't touched: it is a variation on the board. **Tips**: where a natural reply to your move loses a lot, that
    move's text says what it runs into, with one arrow.
  - **The opening's own moves** (`otOpenAt`: your moves within the plies every line shares, `own`; the Danish's 1.e4, 2.d4, 3.c3)
    have their arrows and reasons only in the opening's first lesson. With a line of it learned, later lessons, and going through a
    learned one again, ask for them by name ("Start the Danish Gambit"); the reason comes once the move is played. After them
    the lesson shows its arrows as before.
  - The page runs it (`og*` in `index.html`, state in `ot.g`); no position is asked of the server, only the judge
    (`line`: the lesson's moves; `opening`: whose data says what is book, as two openings may share a lesson's moves).
  - A line learned for the first time gets confetti; with all of an opening's lines, its tile says "✓ All 33", with
    the puzzle packs' crown in its corner once every line is flawless (from memory, without a mistake), and
    its page's main button is Practice.
  - **What the texts say is proved**: each move, and a line's name, gain and end, carries claims (`attacks Nd5 e7`,
    `threat Qxe4`) that `js/tools/lesson-claims/` proves on the board (npm test) or with the engine
    (`scripts/check_guided_lines.js`), and a text with a word like "guards" or "best" and no claim for it fails. So
    does a move of yours that gives too much away without a reason in the file, and a mistake of theirs that no text calls
    one. The claims stay on the server. A lesson file that can't be read leaves its opening with Practice alone. The format, the claims and the voice: `js/server/lessons/README.md`.
    With `--advice` the check also says what a text leaves unanswered (a move it recommends, or a better one of theirs it
    names, after which one answer is good and nothing says which) which ends are over 35 words, and which
    end's plan fails to one of the other side's best replies.
  - **What is missing** (`node scripts/plan_lessons.js <id>`): the replies met in 2% of games or more that no lesson
    answers, and whether the move the lessons play there anyway is good; the lessons hardly any game needs; and the
    moments a learner stops at (a piece that looks free, a move of theirs that gives something).
  - **Finding the lines** (`node scripts/find_lessons.js [opening ...]`, code in `js/tools/lessons`, not in the app):
    from the built data and the engine, the lines worth writing, with a fact sheet per move. It writes
    `data/lessons/<id>.json` (what the writer works from), `<id>.md` (to read) and `summary.md`; the engine's answers
    are kept in `data/lessons/engine.jsonl`, so a stopped run goes on and a rerun gives the same lines.
    - **Our move** is Practice's (`Trainer.myMove` with no token), one per position however it is reached. One
      difference, a move Practice counts as right too: of moves about as good the one that is also right after the
      opponent's other replies is taken (`system`). The listed deep mistakes (`opening-mistakes.js`) are left out
      here too, and the list's best move is taught in their place.
    - **Coverage**: over the opponent's first 4 replies (Lichess 1000-1599), the share of games where the player knows
      a good move every time: the position is on a line, or the move they would play from habit is good there too
      (the `shadow`; checked with 150,000 nodes, all else has 500,000), or the game is already won (+3 with 2 pawns'
      worth of it on the board). What can't be told (too few games, replies under 1%) is reported, never counted as
      covered.
    - **Choosing**: the line that adds most each time, a move known only by habit counting half; until 85%, or a line
      adds under 1%, or 20 lines. Replies met in 15% of games in the first two get their
      lines first; one met in 5% gets a line anyway, unless habit handles it.
    - **Ends**: past the 4th reply a line goes on while something is hanging, to a result or a quiet position, at most
      24 plies. `check` in the JSON lists what to look at before writing (a move giving away a pawn, an end where we
      are worse).
- **The plain Learn and its "Declines it"**: not reachable from the page since 2026-12-29: an
  opening has guided lines, or Practice alone. The code is kept until Practice is rebuilt in stages. "Declines it"
  (Learn only, Test plays real replies anyway): each line the opponent leaves it once, at one of their moves on it, with a reply players
  at your level make there instead (`POST /api/trainer/declines`, `Trainer.declines`: at each of their moves on
  the line but neither side's first, the band's replies other than the line's move with 5%+ of the games, the top 3,
  where the position has `MIN_GAMES`; from the built-in data, or Lichess with a token), plus the engine's best
  answer there when it isn't the line's move, however rarely the band plays it (`engine: true`, said as "the
  engine's best answer": the Danish's 4.Bc4 d5).
  Which one: one not covered yet for this opening, side and level (`localStorage.otDeclines`), weighted by the
  square root of its share (at least 5%, so the engine's rare answer comes up too) so rarer and later ones come up too; any once all are covered. The bubble says "They
  declined: 4...Nf6 (12% at your level). Here you play Nxc3." with the move's arrow (the trainer's move as past the
  line: the strong players', unless the engine vetoes it; a decline that's a mistake is punished), and the line goes
  on about 4 moves past it (`extra`), the same mistake flow. The panel counts "Declines covered: 3 of 7". The Danish
  at 1000-1199: 2...Nc6, 2...d6, 2...f6, 3...Nc6, 4...Nf6, 4...Nc6, 4...d6.
- **Their moves**: the band's replies (3%+ of games, up to 5, covering 92%), each with its share and its win % loss;
  the line's move is always among them. In both modes they play the opening's own moves first (`otOwnPlies`, sent as
  `stay_in_book`; since 2026-12-29 in Test too: the French could start 1.c4), in Test for an opening with guided lines
  only up to where those part (the Danish: 3.c3, so it can still be declined). **Learn** keeps the opponent on the line, then walks the band's replies in
  turn, most common first, so successive lines cover each branch once. **Test**, once those
  moves are played, has them reply as players at that level do (the non-theory moves to punish): one at random,
  weighted by share (the line's move at least 10%, mistakes x1.5, replies into a position you missed x3).
- **Engine**: its own 200k-node budget (`TRAINER_NODES`), reusing any deeper cached eval; on the web Stockfish is
  single-threaded WASM (one lite engine on a phone) and an opponent's turn takes two or three searches. A position
  already being searched is waited for, not searched twice; the replies' searches run side by side on a pool of
  several engines.
- **Work ahead** (`js/server/trainer-ahead.js`, `POST /api/trainer/prefetch`): at each of your turns the page asks the
  server to work out what most likely follows while you think: their turn after the move to play, then your turn
  after their three likeliest replies (the forced one in Learn), then the same for each `also` move, at most 8
  positions, one search at a time. On one engine it waits while one of the drill's own requests runs; it stops (at
  its next search) when you play something else or once their reply is known. It never asks Lichess: only positions
  the built-in data covers are worked out, so a token user's opening without data gets none and can't hit the
  explorer's rate limit. The page asks for your next turn as soon as it picks their
  reply, and plays the reply about 600 ms after your move however soon the answer came.
- **A wrong move, both modes** (`POST /api/trainer/judge`, `Trainer.judge`; since 2026-12-13): judged from the
  turn's own search (the move among its MultiPV lines) or a search of the position after it. Off the line and within
  `ALSO_OK`: right. A fine move that isn't the line's (under `INACCURACY`): straight back ("fine, but this line
  plays Bc4" in Learn, "...something else. Try again." in Test), not a try used up. An inaccuracy or worse **stays on
  the board**, marked as your mistake (the square coloured and the badge, as in a review), with their punishing reply
  as a red arrow, until you take it back: Try again, or picking up one of your pieces (on its square now or
  before the mistake; their pieces can't be picked up); ← to just before it and another move is judged afresh, and a
  press on the board stepped back further takes it back. Nothing plays by itself: › (→, or "Play it out" in the written
  game) plays the engine's line (`punish`, up to 3 plies) a move per press, the arrow showing the next one. The
  message says what it costs ("Ba6 drops a bishop", from `cost`; a cost in win % is left out: "Ba6 is a blunder") and
  their answer. The right move isn't named: **Try again** is the main button, **Show me the move** the quiet one, in
  lessons and Practice alike (Practice counts the miss at once, and no longer names the move after a second one). A
  judgment that fails (the connection, the engine) is never a miss: "couldn't be checked, so it doesn't count". Leaving
  the trainer drops a mistake, a judgment and a premove, except for Settings (below). Try again isn't a
  new position: the tries and the miss stand, so a retried move can't count as right first time. In Test the
  replies' labels stay hidden until you've answered, and the prompt says "Your move" whatever the move to find.
- **A wrong move among the opening's own moves** (`otStray`; lessons, replays, and Practice while the game is still on them): not judged, no
  request, nothing about what it costs. It goes straight back: "a3 leaves the Danish Gambit. Try again." The same
  position missed a second time lights the piece to move, a third time draws the arrow; the count starts again at the next move. No buttons: the board is
  ready. Practice still counts the miss, and a replay with one isn't flawless. Another order of
  the opening's moves is a wrong move too. Once the opponent has left the opening, moves are judged as above. The
  work ahead isn't asked for while your next turn is one of these moves too.
- **Nothing on their turn**: while their move comes the board shows only the last move; no arrows of their replies
  (in either mode). "How players replied" (Practice) is about the last reply you've answered, folded by default, open or
  shut as you last left it (`localStorage.otRepliesOpen`). Where the engine played for them the message says so, with
  the token suggestion once a drill (no token).
- **Premoves** (the trainer's board only): while their move comes, or your turn's answer is on its way, pick up any
  piece of yours (tap-tap or drag) and put it on any square it could reach on an empty board (`premoveDests`, as
  chessground does, so 5.Bxb2 can be set while b2 still has your pawn). As many as you like, in order
  (`ot.premoves`): the board shows them as played (`otShown`), so a piece can be premoved on from its new square, and
  their squares are tinted. Each turn plays the next one if it's legal (a pawn reaching the last rank queens), judged
  like any move. An illegal one, or one that isn't the move, drops the ones after it too. A tap off your pieces (with
  none picked up), a right-click or Esc (before Esc stops the drill) cancels them all, as do Play from here, Restart
  line, Stop and Next line. They can be set while a move is being judged, not while a mistake is on the board.
- **Keep playing**: a line ending `extra` plies past the opening's line (`end_kind: 'extra'`) can go on by another
  10 at a time, the same game and rules, up to `MAX_PLIES` (60, move 30: `end_kind: 'cap'`, said so).
- **Names**: Test mode is called **Practice** on the page since 2026-12-29 (`ot.mode` is still `test`, and these notes say
  Test).
- **Page** (since 2026-12-30): three levels, each with its own address, so Back goes lesson, opening, list, Home. On the
  review screen (`body.openings.otrain`), everything drawn in `#otbox`. The body classes come off in `route()`.
  - **The list** (`#/openings/train`, `body.otlisting`, no board): White | Black; **Carry on where you were**, the opening
    last started (`last` in `lesson_progress`) at its next line to learn, else its next to make flawless; once it is flawless,
    another one started and not flawless yet, or no Carry on at all; a tile per opening: its position, its two
    ratings (Aggressive and Difficulty, 1 to 5; `js/server/opening-info.js`, by hand, all 23 offered openings) and
    "Lines learned" in words, or "Practice only for now". Pointed at or focused (a touch screen: the tile in the upper third), its board plays the opening and a usual continuation
    (`demo`), then goes back to the still; not with reduced motion. "More openings" at the foot holds the search (any
    named opening, as the tab's side) and the Lichess token.
  - **An opening's page** (`?o=<ucis>&c=<side>`, `otPageHtml`; also `otlisting`): what it is, its plan, the two ratings in words, the main
    button (the next line, or Practice), the lines under groups that fold, and Practice with its opponent level. Up to 8
    lines every group is open; with more, only the one with the next line. On a phone the main button sticks to the foot.
    A line with no built-in data and no token gets the token form here.
  - **A lesson or Practice** (`&l=<line id>` or `&l=practice`, `body.otrun`; the explorer's Train ▸ sends `?m=`, a line of your
    own, which starts at once and goes back to the explorer). Next line rewrites the address in place (`otGo`).
- **The player** (`renderOtPlayer`), in one of two layouts, picked in its ⋯ menu or in Settings > Lesson layout
  (`localStorage.otLayout`, `quiet` or `written`; Settings' reset covers it). Both draw the same thing: `otView()`, made
  from `ot` by `otSay(kind, message, head, buttons, {they, why})`, with at most one main and one quiet button. Neither
  keeps anything of its own, so switching changes nothing but the look, and the board stays where it is.
  - **Quiet**: one message, its buttons under it, ‹ › at the foot (only when there is somewhere to go).
  - **Written game**: the moves written down with their reasons, the earlier ones folded, each a button that goes back to
    it. A mistake is crossed out where it was played, and stays crossed out before the right move (`ot.slips`). The entry in question
    is scrolled into view inside the panel, never the page.
  - **Looking back** (‹, ←, or a written move): that move and its reason, **Carry on**, and **Play from here**, which takes the line up
    again from there (not in a replay).
  - **The end** of a lesson: Replay it from memory | See it again; after a flawless replay Next line | All lines, after one with mistakes Replay for flawless | Next line; every line
    learned, Practice | All lines. Of a line in Practice: how it went ("Line done: 2 misses (Nf3, Ba6)"), the stats, Next line | Keep playing.
  - **⋯**: Restart line, All moves (with Play through), Analyse this position, All lines, Flip board, Layout, the opponent level (Practice), Sound, Settings. Going to
    Settings keeps the lesson as it stands (`otKeep`), and Back returns to it. So does Analyse this position, in a lesson
    or Practice: the position on the board opens in the sandbox, the same way up, and Back (Lesson, or Practice) returns.
  - **Hint** (button or h) is two steps: first only the piece to move, its square lit, and in a lesson what their move
    does; in Practice the position is then no longer right first time, but it isn't a miss. Then "Show me the move": drawn and
    named, in Practice a miss. None in a replay.
  - **Keys**: ← → step, Enter presses the main button, h Hint, f flips, p plays the moves through, Esc shuts the menu, else drops a premove, else goes up a level.
    What's said is read out from one `role=status` line (`#otlive`).
  - A phone upright shows a strip (✕, the line, ⋯) in place of the app's bar, and one screen that doesn't scroll: the
    message scrolls inside it. The board is up to 312 px shorter than the screen, whichever the layout.

  A miss is kept in the
  trainer's record (`miss:<position>` in progress.sqlite's `lesson_progress`, with the lines learned and the last opening:
  `js/server/lesson-progress.js`, `GET`/`POST /api/trainer/progress`; it syncs with the account), not in a profile: a stand-in until the Leitner record above exists. Only a
  Test-mode answer right first time without a Hint ("Right first time") takes it off: following Learn's arrow
  isn't remembering.
- **Red** (`ARROW.punish`, `RED_A`): threats and punishing replies are #e8001c at 65%, whatever the arrow's weight, here
  and in the review, puzzles and your own marks.
- **Animation speed**: ×0.5 to ×3 (`localStorage.animSpeed`, `animMs`), in Settings > Animation speed, for the whole app. It
  scales the slide, their replies, the arrows'
  pause, the tiles, puzzle replies, shown lines and a review's autoplay; not the endgame defender's replies or a live
  preview.
- **Levels**: Lichess bands with a rough chess.com equivalent; the default comes from a profile's rapid (else blitz)
  rating, a lichess rating taken as it is. Levels are shown on the chess.com scale by default (chess.com is the more
  common rating); Settings > Rating scale switches them to Lichess's (`localStorage.ratingScale`, `chesscom` or
  `lichess`). It changes only the text: the band the page sends, and the data, are Lichess's either way, and the
  server's messages say "players at this level" without a number.

## Files

| File | What |
|------|------|
| `js/desktop/book.js`, `scripts/build_web.js`, `js/desktop/build.js` | `book_tree.json` |
| `js/core/opening-tree.js` (+ test) | names, book moves, deviations, cost, target; the Leitner schedule (phase 3) |
| `js/server/lessons/`, `js/server/guided-lines.js` (+ test) | the trainer's guided lines: a file per opening, and the code they share |
| `js/tools/lesson-claims/` (+ tests), `scripts/check_guided_lines.js` | what their texts claim, proved; the engine check; advice left unanswered |
| `scripts/plan_lessons.js`, `js/tools/lessons/plan.js` (+ test), `js/tools/lesson-scores.js` | what an opening's lessons still need; the engine both scripts ask |
| `js/server/opening-info.js` | the trainer's openings: a style, the plan, two ratings and the moves its tile plays |
| `js/server/openings.js`, `routes-openings.js` (+ tests) | explorer counts, lines, record, due; modelled on drills.js |
| `js/server/db.js`, `sync.js` | `opening_attempts`, schema 6 |
| `chess_review/static/index.html` | "Openings" card in Train, explorer, trainer, "Open in explorer" in the review |
| packaging and web deploy | ship `book_tree.json` |

No Python version, so no parity tests.

## Phases (one session each, committed at the end of each)

1. Done 2026-11-17. Book tree and `opening-tree.js`: the build, names, next moves, the deviation finder, cost,
   target, tests.
2. Done 2026-11-18. Explorer: routes, the counts query, the page, the review's "Explore" link, the `?ply=` deep
   link. Web and desktop, phone layout.
3. Trainer storage and logic: schema 6, sync, lines, target, schedule, real-game hits, routes.
4. Trainer page: the line list, the drill board, the "done" screen, the Train row's due count. Phone layout.
5. v2, if phase 4 gets used: opponents' deviations, a repertoire you choose by hand.

## Open decisions

- Drill from move 1 every time, or always from near the deviation? The plan starts at move 1 and shortens after two
  solves; check by playing whether the early moves get boring.
- When your games took several move orders to one deviation, drill the most common or each in turn? The plan says
  the most common.

## Risks

- **The book's depth is uneven.** Some lines run 20 moves, others stop at 4. A shallow line makes a fine move look
  like a deviation; the cost filter covers most of that. Check the top 20 lines of the main profile by hand before
  phase 4.
- **Cost depends on the review's node count.** Fast-mode reviews give noisier `wp_loss`. Acceptable for ranking.
- **Look**: lichess and chess.com both have explorers and opening trainers. The ideas are fine; use our own layout
  and wording, copy neither, and keep clear of chess.com's look.
