# Decisions

## 2026-12-13: trainer round (user)

- **Danish lines** (first decision, superseded below by one entry): "Danish Gambit: two pawns" (3...dxc3 4.Nxc3) and
  "Danish Gambit: three pawns" (4.Bc4 cxb2 5.Bxb2), moves shown under each in the list, served by the Danish's tree (TREE_VARIANTS, no rebuild, no mask bit).
  The plain Danish leaves the gambits group (a search still finds it). No tree rebuild this round: about 6 plies of
  data after 5.Bxb2, then the engine.
- **A line's own moves are always right** on the line, Learn and Test, never vetoed or judged by the engine (the user
  saw 4.Bc4 judged a mistake on the plain Danish, where it was past the line). Engine judging only once the opponent
  leaves the line or the line has ended.
- **Mistake flow** (replaces T1's "the engine punishes on the board, then back"): the wrong move stays on the board,
  marked, with the refutation arrow; nothing auto-plays ("Show their punishment" steps it); Try again / Take back /
  picking up a piece takes it back. Test: one retry first, the right move named after a second miss or Show answer.
  Learn names it at once.
- **Nothing shown on their turn**: no reply arrows; the Learn replies table folded by default, open/shut remembered.
- **Premoves** on the trainer's board (tap-tap and drag, iPhone included).
- Later the same day: **one "Danish Gambit"**, the line to 5.Bxb2 (prepared for Black taking the third pawn or not);
  the two-pawn entry dropped, told from the book's plain Danish by line. **Learn "Declines it"**: the opponent leaves
  the line once per run at a branch point with a decline players at your level make (uncovered first, per opening,
  side and level), taught like a line, "Declines covered: n of m". **Hint is a hint**: Test's Hint lights the piece to
  move only (assisted, not a miss), a second press shows the answer; Learn keeps its arrow, after a decline too.

## 2026-12-12: opening trainer trees (user's answers)

- **Run the dump build on this PC, in WSL**, in the background, resumable per frame range. Rejected: the other PC
  (round trip of files), a cloud VM (setup).
- **Count games where only the opponent left the line.** Test mode lets opponents leave it from move one; without
  these games every Test deviation falls off the tree. Rejected: line-only games (the brief's first wording).
- **Tree files live in a GitHub release asset** (one archive on a tag like opening-trees-2026-11); web and desktop
  builds download and cache it. Rejected: committing them (permanent weight in history), R2 (another secret).
- **Done means through release**: trees, reader and fallback built and checked, opening-trainer merged to main, then
  the web deploy and a desktop release, each on the user's go. The desktop bundles the trees (works offline).
- Kept from the brief: November 2026 only, one build, no recurring job; MIN_GAMES 20; ply 20; 15 x 9 files, each
  under 25 MiB; web fetches a file when a drill starts and caches it, not on the install-time offline list; Stockfish
  judging unchanged; POPULAR unchanged (report any opening that moved in the 1150-1350 ranking).

## 2026-12-12 night: the user's go for an unattended run (asked before bed)

- Decision B by size: trees inside app.asar if all files total under 30 MB, else resources/opening-trees
  (extraResource) with fetch-and-cache fallback. No wake-up needed.
- Upload the asset tonight: release opening-trees-2026-11, --prerelease --latest=false.
- Ship everything on the checker's VERDICT: OK: squash-merge, push main (deploys blundr.gr), tag a desktop release
  (tag pushed alone; draft release with desktop-only notes first, publish after the zips land).
- Squash the three branch commits into one clean commit (drops the Co-Authored-By trailers). Use the token in
  ~/ot-check-data for the live comparison, then delete that folder.
- Decision A dropped: the live explorer's ratings=2500 already covers 2500+ (checked); BANDS and STRONG unchanged.
- 2026-12-12 late: user added gambits for chess.com 700-1000 (Danish required). Separate GAMBITS list, POPULAR
  unchanged; trees cover both; candidates in trees-spec.md section 15, kept by data (>= 2,000 games and gambit side
  >= 50% at Lichess bands 1000+1200), Danish always.

## 2026-12-12 morning: after the checker's NOT OK (R5-check)

- M1 (35% of no-token drills end early after an engine/punish own move): user chose "equal move, then engine".
  Own turn without token on a tree opening: when the trainer's move leads off the band file, pick the first move
  within ALSO_OK of the best that the file covers; if none, keep the move, and from there Stockfish plays the
  opponent (best reply, marked as an engine reply: no data at this level) to line + extra. Rarely-reached stubs
  continue the same way without a token. With a token: unchanged (live explorer).
- M4 (no way to the trainer from Home): user: endgame drills and the opening trainer are both training; the Home
  tile already carries "Develop your instinct". Coordinator's reading: the one tile becomes "Develop your instinct"
  for both, opening a screen with Endgame drills and the Opening trainer (gambits included). No fifth tile.
- M2, M3 and the LOW items: fix round F1.

## 2026-12-12 afternoon: trainer round T1 (user)

- Test mode judges the player's move: fine-but-not-the-line -> "try again"; inaccuracy or worse -> the engine
  punishes it on the board (refutation + 2-4 plies, cost in plain words), then back for another try. The answer only
  after a second miss or Hint. Mistake labels and punish arrows hidden in Test. Learn unchanged.
- Speed: moves must feel natural; prefetch the likely next positions while the player thinks; measure before/after.
- Setup screen fits one phone screen with Start always visible; a clear Stop during a drill (back to setup).
- Home: undo the merged tile. A "Develop your instinct" section with two tiles, Endgame drills and Opening trainer;
  the #/train screen goes.
