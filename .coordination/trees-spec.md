# Opening trees from the Lichess November 2026 dump: build spec

Task trees-spec, written 2026-12-12. Branch `opening-trainer` (worktree `.claude/worktrees/opening-trainer`).
Read with docs/openings.md "Trainer against your level" and .coordination/DECISIONS.md (2026-12-12).

## 1. Goal and non-goals

Goal: the 15 POPULAR openings drill with no Lichess token. One counting run over
`lichess_db_standard_rated_2026-11.pgn.zst` produces, per opening, one file per rating band plus one "strong" file.
The trainer reads them first and asks the live explorer only past their reach and only with a token.

Non-goals: other months, a recurring job, trees for searched (non-POPULAR) openings, changing POPULAR, changing the
Stockfish judging, R2 or any new secret.

## 2. Binding decisions (DECISIONS.md 2026-12-12)

- D1. The full run happens on this PC in WSL, in the background, resumable per frame range.
- D2. A game feeds an opening when every trained-side move made while the game was still on the line equals the
  line's move (only the opponent may leave it). One game feeds several openings.
- D3. The files ship as one GitHub release asset on a tag like `opening-trees-2026-11`; web and desktop builds
  download and cache it (CI cache, as data/endgames); local builds too.
- D4. Done = trees, reader, fallback built and checked, branch merged, web deploy and desktop release on the user's
  go. The desktop bundles the trees.

## 3. Measured (2026-12-12)

Dump: 30,885,485,643 bytes, `Accept-Ranges: bytes` (206 on Range), ETag `"6b105475-730eb1c4b"`, Last-Modified
2026-12-02. Probe: first 52 MB plus four mid-file ranges, deleted afterwards.

- Layout: every frame is a 12-byte skippable frame (magic `0x184D2A50`, size field 4, payload = the compressed size
  of the next frame) followed by a standard zstd frame (magic `0xFD2FB528`) of 4.666 to 4.691 MB. About 6,600
  frames. The payload makes the next frame's end known without searching. Each frame decompresses alone with
  `zlib.zstdDecompressSync`. Frames do NOT end on game boundaries: games straddle frames (seen mid-movetext).
- Ratio 7.17 (one frame is about 33.5 MB of PGN; the month is about 221 GB of PGN).
- Decompress: 38 MB/s of compressed input per core (273 MB/s output).
- Parse (header tags, first 20 plies of SAN with chessops `parseSan`, a `fenKey` per ply, a Map update): 2.56 MB/s
  compressed per core. Decompress plus parse: about 2.4 MB/s compressed per core.
- 3,075 games per compressed MB; 1,908 kept per MB (blitz/rapid/classical, finished, both rated, no BOT).
  Month: about 95M games, about 59M kept. Speeds in the sample: blitz 45%, bullet 36%, rapid 17%, classical 0.5%.
  The sample is the first hours of 1 November, so treat shares as rough.
- Download: one stream alone 1.5 MB/s; parallel streams 0.7 to 7 MB/s each; five at once 1.3 to 2.3 MB/s each,
  about 6 MB/s together. A sixth concurrent connection got HTTP 429 (twice). The brief's 5 MB/s per stream does not
  hold, and more streams do not help: the run is network-bound.
- Live explorer without a token: HTTP 401. It does need one. (Coordinator: the user's token in ~/ot-check-data
  still worked on 2026-12-12 and is the one to use for the live comparison; the user revokes it 2026-12-13.)

Wall time of the full run: 4 workers can parse about 9.6 MB/s, above what the server gives. At 5 to 6 MB/s the
download takes 1.4 to 1.7 h; at 3 MB/s, 2.9 h. Reduce and file build add 20 to 30 min. Expect 2 to 2.5 h, worst
about 3.5 h.

## 4. How the Lichess explorer counts (source: lichess-org/lila-openingexplorer @56becb1, 2026-12-08)

- Band of a game: `RatingGroup::select_game` = `i32::midpoint(WhiteElo, BlackElo)` (rounds toward zero, so floor for
  ratings), then groups <1000, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500, 2800, 3200 (`src/packed/rating.rs`,
  used by `src/packed/game.rs rating_group()` and `src/parquet_to_positions/replay.rs`). Every position of a game is
  in the same band.
- Speed: TimeControl `s+i`, total = s + 40 i: <30 ultrabullet, <180 bullet, <480 blitz, <1500 rapid, <21600
  classical (`src/packed/game.rs`).
- Games skipped: fewer than 2 plies, unknown result (`*`), a BOT title on either side, a missing rating
  (`src/pgn_to_parquet/mod.rs`).
- Per game, each position is recorded once, with the move played from it last; counted by position (zobrist, en
  passant only when legal), so transpositions merge. A move's `averageRating` is the mover's rating
  (`replay.rs entries()`).
- `since`/`until` take months (`src/server/query.rs`), so `since=2026-11&until=2026-11` works.

Our `fenKey` (js/core/fen.js over chess.js `fen()`, en passant only when a legal capture exists) matches that key.

2800 and 3200 groups exist in the source, but the deployed explorer has no separate data for them: checked by the
coordinator on 2026-12-12, `ratings=2500`, `2800`, `3200`, `2500,2800`, `2500,2800,3200` and even `9999` all give
the identical answer (rapid, start position: 189,260 / 55,833 / 170,450, e4 averageRating 2557). So live
`ratings=2500` already means 2500+, and the branch's `BANDS`, `bandLabel` and `STRONG` are right as they are. The
trees match it: band 2500 = groups 2500 + 2800 + 3200; STRONG = groups 2000 and up. No change to BANDS or STRONG.

## 5. Two corrections to the brief

1. **Count by position, not move order.** Decision D2 decides which positions an opening's files hold (its reach).
   The counts at those positions are summed over every kept game in the band that reaches the position, as the
   explorer does. The same single pass does it (section 6.4), so the transposition gap the brief worried about goes
   away and the files should match the explorer for November almost exactly.
2. **Split by side to move.** The trainer asks a band only where the opponent is to move (`position()`, not
   `mine`) and STRONG only where the trained side is to move (`myMove`). Band files hold opponent-to-move positions
   only; one strong file per opening holds trained-side-to-move positions. That roughly halves the data. 15 x 10
   files.

## 6. The counter

Entry: `scripts/build_opening_trees.js` (CLI). Logic in `js/tools/opening-trees/` (not shipped to the web, filtered
out of the desktop stage, tests run by `npm test`): `frames.js`, `pgn.js`, `count.js`, `reduce.js`, `ranking.js`.
Shared format and hash: `js/core/tree-file.js` (the reader uses it too).

```
node scripts/build_opening_trees.js run    [--work ~/opening-trees-work] [--streams 4] [--range-mib 256] [--ranges a-b]
node scripts/build_opening_trees.js reduce [--work ...] [--jobs 6]
node scripts/build_opening_trees.js build  [--work ...] [--out data/opening-trees/<TAG>]
node scripts/build_opening_trees.js report [--work ...]
node scripts/build_opening_trees.js pack   [--out ...]          # the .tar and its sha256
```

Work dir on the WSL disk (`~/opening-trees-work`), never under /mnt/c. Run in the background with
`nohup ... > run.log 2>&1 &`; progress lines with ranges done, MB/s and ETA.

### 6.1 Ranges and frames

- `meta.json` at start: URL, Content-Length, ETag. A later start with another ETag or length stops with an error
  (Lichess re-published the file).
- Range i covers bytes [i x 256 MiB, (i+1) x 256 MiB): about 116 ranges. A range owns every zstd frame whose
  skippable header starts inside it. To find the first one from an arbitrary offset: scan for bytes
  `50 2A 4D 18 04 00 00 00` with `28 B5 2F FD` at +12; then walk header to header by the payload sizes.
- A game belongs to the frame in which its `[Event "` line starts. A worker drops the text before the first
  `\n\n[Event "` of its first frame (unless the range starts at byte 0) and, after its last frame, keeps reading
  (the next frame is fetched past the range end) until its last game's movetext is complete.
- One worker per range, `--streams 4` workers at once (a fifth works, a sixth gets 429). A worker streams its HTTP
  Range request, cuts the body into frames as they arrive, decompresses each frame, parses, counts. One
  stream plus its parse fits one core (the stream is slower than the parse).
- Dropped connection or timeout: ask again from the next unprocessed frame's offset, keeping the counts so far
  (retry 5 times with backoff, then fail the range; it is retried on the next start). 429: wait 60 s, retry.
  User-Agent: a generic name, no personal details.

### 6.2 Per game (`pgn.js`)

Tags read: TimeControl, WhiteElo, BlackElo, Result, WhiteTitle, BlackTitle. Skip as the explorer does (section 4),
plus speeds other than blitz, rapid, classical. Group by floor((WhiteElo + BlackElo) / 2), all 11 groups.
Movetext: strip `{...}` comments, move numbers, NAGs and `!?` suffixes; stop at the result token or at the walk
limit. A SAN that does not parse ends the game's walk (count what came before, log a sample). Castling compared and
stored as the king's two-square step (e1g1), as `chess.js` does.

Walk limit: plies 0 to 15, positions from which a move is asked. Reach of opening O: positions at ply < min(20,
len(O) + 10) (len 6 at most, so 16). `REACH_EXTRA = 10`, `MAX_PLY = 20` as constants.

### 6.3 Sets and reach mask (`count.js`)

Per game, a 15-bit mask, all set at ply 0. At ply p, for each opening O still set: if the game is on O's line so far
and p < len(O) and the mover is O's side and the move is not `line[p]`, clear O's bit. Once the game is off O's
line (either side left it), O's bit stays as it is. The bit for O applies to position p only while p < reach(O).
A game's position at ply p carries the mask of openings whose set contains the game and whose reach includes p.
Records with mask 0 still count (they are other games reaching the same positions).

### 6.4 Records, spill, resume

- Per game, positions are deduplicated as the explorer does (a repeated position keeps its first ply and its last
  move). Each (game, position) gives: hash64(fenKey) (hi, lo), move (u16, see 7), group (u8), result, mover's
  rating, mask, ply.
- Per range, aggregate in memory by (hi, lo, move, group): white, draws, black, rating sum (f64), mask OR, min ply.
  Partition by `hi >>> 24` (256 partitions). When the map passes 3M entries, flush every partition to
  `ranges/r0042.tmp/p-<nn>.bin` (append; 32-byte records). At the end of the range, flush, write `stats.json`
  (games seen, kept, skipped by reason, bytes, seconds) and the ranking counts (6.6), then rename
  `r0042.tmp` to `r0042`. That rename is the resume record: a start skips ranges whose directory exists and deletes
  every `*.tmp`. A reboot loses at most the ranges in flight (4 x 256 MiB).
- Expected spill: under 60M kept games x 16 plies before aggregation; about 10 to 16 GB on disk. The work dir can be
  deleted after `build`.

### 6.5 Reduce and build (`reduce.js`)

- `reduce`: per partition (6 jobs, about 2M keys each, well under WSL's 7 GB), read that partition from every
  range, sum by (hi, lo, move, group), OR the masks by position. Keep a position when its mask is non-zero and some
  file would keep it (below). Write `reduced/p-<nn>.bin`. Exact counts: no lossy pruning is needed, because the
  aggregation is partitioned on disk rather than held in memory (lossy counting would need an error under 1 game in
  about 2e8 events per band, which is no pruning at all).
- `build`: for each opening O and each file F of O:
  - band files (9): groups of the band; band 2500 = 2500 + 2800 + 3200 (section 4). Positions: mask has O,
    opponent of O's side to move, band total >= MIN_GAMES (20).
  - strong file: groups of STRONG summed (pruned on the sum, so no data is lost to per-band pruning). Positions:
    mask has O, O's side to move, total >= 20.
  - moves per position: most-played first, at most 8, each with >= 1% of the position's games; plus the line's move
    at a line position whatever its share. The position's own totals are exact (all moves). Why 8, not the client's
    12: the trainer uses up to 5 replies (3%+) and shows the top 4 strong moves.
  - fail the build if a file is over 24 MiB; warn over 8 MiB (phone memory).
- `index.json` (see 7) and `report.md` (see 11).

### 6.6 The 1150-1350 ranking counts (`ranking.js`)

Per range: games kept as above with both WhiteElo and BlackElo in [1150, 1350] (inclusive; the filter 9556142 names).
Count move-order prefixes of the first 1 to 6 plies (UCI, space-joined) in `ranking.json`. `report` sums them.

## 7. Tree files

Names: `<id>.<band>.bin` with band in `0 1000 ... 2500 strong`; `id` = `w-` or `b-` plus a slug of the name, e.g.
`w-italian-game.1200.bin`, `b-caro-kann-defense.strong.bin`. Every name checked against build_web.js
`BLOCKED_NAME` (ad blockers) at build time.

Content: gzip (level 9) of:

```
"OTR1"                         magic and version
u32 L, L bytes of JSON         {id, file, side_to_move, max_ply, month, min_games, groups, positions}
pad to 4 bytes
u32 N
u32[N] hi, u32[N] lo           hash64 of each fenKey, sorted by (hi, lo)
u32[N+1] offsets into blob
blob, per position:            varint white, draws, black (position totals); u8 n;
                               n x (u16 move, varint white, draws, black, u16 avg mover rating, 0 = none)
```

Move u16: from (6 bits) | to << 6 | promotion << 12 (0 none, 1 n, 2 b, 3 r, 4 q). `hash64`: cyrb53's two 32-bit
lanes in full (two `Math.imul` mixes), fixed test vectors; JS only, no BigInt. A 64-bit collision among ~5e8 keys
in the reduce has well under 1% chance and would merge two rare deep positions; a false hit on lookup is about
1e-13. Accepted.

Why binary and not gzip JSON: a JSON tree of a few hundred thousand FEN-keyed positions is a large string to parse
in a phone's worker (iOS kills tabs over memory, see worker.js); this format is a few typed arrays and a binary
search, 1 to 2 lookups a turn.

`index.json` (plain JSON): `{format: 1, tag, month: "2026-11", source: {url, etag}, built, min_games, max_moves: 8,
speeds, groups: {band: [groups]}, strong: [groups], openings: [{id, name, side, uci, max_ply, files: {band:
{file, positions, bytes, sha256}}}]}`.

Size: unknown until the pilot (round 1). Estimate per position about 40 bytes gzipped (8 hash, 4 offset, about 4
moves). The total decides decision B.

## 8. Reader and trainer

### 8.1 Reader: `js/server/opening-trees.js`

```js
export class TreeMissing extends Error {}       // a file listed but not readable (offline, 404): not "rare"
export class OpeningTrees {
  constructor({ index, read })                  // index: () => Promise<object|null>; read: rel => Promise<Uint8Array|null>
  async has(uci, side)                          // a tree for exactly this line and side
  async for(uci, side)                          // {moves(fen, ratings)} or null
}
```

`moves(fen, ratings)` returns `shape()`'s form `{total, moves: [{uci, san, games, share, white, draws, black,
avg_rating}], opening}`, or null when not covered:
- ratings `[band]` uses the band file, ratings equal to STRONG uses the strong file; any other set: null (no
  merging of pruned band files: a merged answer from per-band-pruned files would undercount, which is why strong is
  its own file).
- ply from the FEN's counters: 2 (fullmove - 1) + (black to move). ply >= max_ply or the wrong side to move: null.
- (R1b) A file holds only the positions the drill-reach walk reaches (build, reduce.js). Inside the reach and not in
  the file: null (not covered), so the trainer asks the live explorer with a token, or without one answers `beyond`.
  A position in the file with no moves is a stub (under MIN_GAMES): `{total, moves: [], opening}`, which the trainer
  treats as "rarely reach" with that total (exact when counted; a lower bound in a band file, 0 in a strong file,
  when not).
- (R1b) Decision B: the full month projects to about 95-105 MiB, so the desktop keeps the trees under
  `resources/opening-trees` (extraResource), with the web's fetch-and-cache path as fallback.
- SAN made from the board (`san(board, parseUci(...))`), shares from the stored totals, `opening` from
  `nameOf(fenKey)` when the opening tree is loaded, else null.
- Files read once (gunzip with endgame-table.js `gunzip`), at most 4 kept (LRU). A read that fails throws
  TreeMissing and is tried again next call.

### 8.2 Trainer: `opening-trainer.js`, `routes-trainer.js`

- `new Trainer(lichess, engine, trees = null)`. In `position()`, `const src = await this.source(line, side)`: the
  tree's `moves` first; on null, `lichess.moves`; when that throws NoToken and a tree exists, return
  `{total: 0, moves: [], opening: null, beyond: true}`. On TreeMissing: the live explorer when a token is set,
  else ExplorerError("Couldn't load this opening's data. Check the connection and Retry.") (502).
- `position()` for the opponent: `stats.beyond` and nothing forced ends the drill with "This is as far as
  Blundr's built-in data goes. A Lichess token lets the drill go further." `myMove`: `beyond` counts as total 0, so
  the engine's move, as today below MIN_GAMES.
- Openings without a tree: unchanged (401 need_token without a token).
- `GET /api/trainer/openings`: each item gets `tree: true|false` (exact line and side, so a searched opening equal to
  a POPULAR one has it).
- Page (index.html, both apps): Start enabled when the opening has a tree or a token is saved; the token box says
  "optional" for tree openings ("lets drills go past the built-in data and train any opening"), required otherwise.
  A tree drill's first position shows "Loading the opening data" while its two files load.
- When a drill falls back to live mid-line, counts mix one month with all time: shares stay comparable. Note in
  docs.

### 8.3 Wiring

- Desktop (`main.js`, `paths.js`): `bundled().trees`: packaged, the bundled folder (decision B); checkout,
  `data/opening-trees/<TAG>/`. `env.openingTrees = new OpeningTrees({index, read})` over `readFile`, ENOENT as null.
- Web (`worker.js`, `app.js`): `CR_CONFIG.trees = 'trees/<TAG>/'` or absent. `read(rel)`: Cache Storage
  `blundr-trees` first, else `fetch(site(...))`, check sha256 from index.json, put, return. At start (after ready),
  delete `blundr-trees` entries not under the current tag. `index.json` is fetched from the site (it is on the
  offline list, so the list says `tree: true` offline too).
- `routes-trainer.js trainerOf`: passes `env.openingTrees`.

## 9. Build and release plumbing

`scripts/opening_trees_asset.js`: `TAG = 'opening-trees-2026-11'`, `ASSET = 'opening-trees-2026-11.tar'`, `SHA256`,
the download URL `https://github.com/aris-ver/chess-review/releases/download/<TAG>/<ASSET>` (public, no token
needed; `GH_TOKEN` sent if set), and `ensureTrees({dir = data/opening-trees, require = env REQUIRE_TREES})`:
present and stamped with the same SHA: nothing; else download, check SHA256, extract with a small JS ustar reader
(no platform tar: Git Bash's tar breaks on C:\ paths, build.js notes it), stamp. Missing asset or no network:
warning and `null` (the apps then run with no trees: the trainer falls back as today); with `REQUIRE_TREES=1`,
an error.

Archive: plain tar (the .bin are already gzip) of `opening-trees/index.json` and `opening-trees/*.bin`. Written by
`build_opening_trees.js pack`; `scripts/upload_opening_trees.sh` (run from WSL, where gh is logged in, on the
user's go):

```
gh release create opening-trees-2026-11 --repo aris-ver/chess-review --target main \
  --title "Opening trees 2026-11" --notes-file notes.md --prerelease --latest=false data/opening-trees-2026-11.tar
```

`--prerelease --latest=false` is required: the desktop updater reads `/releases/latest` (updater.js) and the
download links point at the latest release; a trees release marked latest would break both.

- `scripts/build_web.js`: `ensureTrees()`; copy to `web-dist/trees/<TAG>/`; `index.json` on the offline list, the
  `.bin` not; `_headers` `/trees/*` with `CODE_CACHE` (the tag is in the path, so immutable is safe); `config.trees`.
  CSP needs nothing (same origin). Check that `serve()`'s TYPES covers `.bin`.
- `js/desktop/build.js`: `ensureTrees()`; copy into the stage per decision B; drop `js/tools/` from the stage.
- `deploy-web.yml`: an `actions/cache` step for `data/opening-trees` keyed
  `opening-trees-${{ hashFiles('scripts/opening_trees_asset.js') }}`, `REQUIRE_TREES: 1` on Build, and
  `scripts/opening_trees_asset.js` in the push paths.
- `windows-release.yml`: the same cache step and `REQUIRE_TREES: 1`.
- Fix both `git describe` calls (windows-release.yml release notes, build.js `version()`) to `--match 'v*'`: the
  trees tag is on main and would otherwise become the "previous release" of the next desktop release.

## 10. Tests (`npm test`)

- `frames.test.js`: a fixture `.pgn.zst` made in the test: about 30 games cut into 3 chunks at byte points inside
  movetext, each chunk `zstdCompressSync`'d and headed by a 12-byte skippable frame. Frame scan from 0 and from mid
  offsets (inside a skippable header too); for several range cuts, the union of ranges' games is every game exactly
  once.
- `pgn.test.js`: speed boundaries (179/180, 479/480, 1499/1500 totals), group midpoint floor (1199 + 1200 in 1000),
  BOT, `*`, missing Elo and 1-ply games skipped, comments/NAGs/`?!` stripped, castling as e1g1, promotion, en
  passant key only when legal.
- `count.test.js`: D2 masks (Black leaves the Italian at ply 1: in the Italian set; White leaves at ply 2: out, still
  in the Black openings' sets), reach by ply, a repeated position counted once with its last move, a transposition
  counted at the shared position.
- Resume: the fixture as 3 ranges run one at a time, one of them killed (a `.tmp` left) and rerun, equals a run in
  one go, byte for byte after build.
- `reduce.test.js`: MIN_GAMES, top 8 and 1%, line move kept, strong summed before pruning, band 2500 groups, side to
  move split, the 24 MiB guard.
- `tree-file.test.js`: round trip, hash vectors, lookup hit and miss.
- `opening-trees.test.js`: `shape()` form and order, `[band]` and STRONG, other sets null, ply and side null,
  in-reach miss is total 0, TreeMissing, LRU.
- `routes-trainer.test.js` additions: a POPULAR drill with trees and no token runs to its end without asking
  Lichess; past the reach without a token ends with the built-in-data message; with a token asks Lichess there; a
  non-POPULAR line without a token is 401 as before; TreeMissing without a token is 502; `/openings` has `tree`.
- `opening-trees-asset.test.js`: `ensureTrees` with a fake fetch serving a tar: extracts and stamps, second call
  fetches nothing, wrong SHA fails, 404 warns (throws with `require`), ustar round trip.
- build_web: the offline list has `trees/<TAG>/index.json` and no `trees/**/*.bin`.

## 11. Verification and report

Live comparison (`scripts/check_opening_trees.js --token-file <path>`, needs a token the user creates for it, deleted
after): for each opening, its line positions on the opponent's turn and the two most common off-line positions, at
bands 1000, 1400, 1800 and STRONG (own-turn positions); explorer with `since=2026-11&until=2026-11`,
`speeds=blitz,rapid,classical`, the band's groups, `moves=12`, one request at a time, 1 s apart, 60 s after a 429.
Pass: position total within 2% (or 5 games), each of the top 5 moves' games within 2%. Expected: near exact, as
both count by position with the same filters. Mismatches listed in the report, not hidden.

`report.md` (in the work dir and copied into the release notes):
- Run: bytes, ranges, games seen, kept, skipped by reason, wall time, MB/s.
- Per opening and file: positions, deepest ply, file size, games at the root position.
- The live comparison table.
- Ranking for Lichess 1150-1350, both players, November 2026. 9556142's method is not recorded beyond its message,
  so reproduce its claims from the prefix counts: first-move shares (1.e4 was 66%); 1...d5/c5/e6/c6 as a share of
  1.e4 games (34%); 2.Nf3 versus 2.d4 after 1.e4 e6 and 1.e4 c6 ("nearly as common"); 2.c4 after 1.d4 d5 (under a
  quarter); King's Indian reach (0.2%), Vienna and QGD reach; each POPULAR line's reach (games whose first moves
  are the line, as a share of all); the 25 most reached prefixes at each depth 1 to 6, named from the opening tree.
  Flag an opening as moved when: 1.e4 falls under 55% or is not the top first move; one of 1...d5/c5/e6/c6 falls
  under 3% of 1.e4 games; 2.Nf3/2.d4 falls under 0.6; 2.c4 reaches 25% of 1.d4 d5; King's Indian reaches 0.5%; or a
  non-listed prefix of a named opening has 1.5x the reach of the least-reached POPULAR line of the same side. No
  per-opening numbers of November 2025 were kept, so this checks the claims, not a full ranking diff. POPULAR is not
  changed.

## 12. Build rounds (one builder, in order)

R1. Counter and pilot. `js/core/tree-file.js`, `js/tools/opening-trees/*`, the CLI (run, reduce, build, report),
tests of section 10 for these. Pilot: `run --ranges 0-11` (about 3 GB, 10%), then reduce and build with MIN_GAMES
scaled to 2 to project sizes. Accept: tests pass; the resume test passes, and on the pilot a `kill -9` mid-run and
restart ends with the same output; throughput, projected per-file and total sizes, memory peak reported. Gate: the
coordinator takes the numbers and decision B to the user before R2.

R2. Full run, reduce, build, report (background, about 2.5 h; the pilot's ranges are kept). Accept: every range
done, every file under 24 MiB, `index.json`, `report.md` with the ranking and flags. The live comparison when the
user has given a token (else marked pending; it is needed before R5).

R3. Reader and trainer. Section 8 (BANDS and STRONG unchanged, section 4), the page, the tests. Accept:
`npm test`; in Electron (memory: electron-check-wsl) with no token, an Italian Test drill at 1200 and a Caro-Kann
Learn drill at 1000 run to "End of the line" on trees alone; with a token, a drill continues past the reach.

R4. Plumbing. Section 9, docs (openings.md: the trees, how they were built, the month; web.md "Offline": trees
cached on first drill, not at install). Upload the asset on the user's go. Accept: `build_web.js` and `build.js`
fetch and cache the asset (a second build fetches nothing), the web build served locally runs a tree drill with no
token and runs it again offline; CI cache steps in place; `--match 'v*'` in both describes.

R5. Checker review, then merge and ship on the user's go. The three branch commits carry a Co-Authored-By Claude
trailer: merge as one squashed commit with a clean message (needs the user's OK, it drops the branch history).
Web deploy, then a desktop release tag (pushed alone).

## 13. Decisions for the user

- B. Where the desktop keeps the trees. Inside app.asar is simplest, but every small update (the asar) then carries
  them. Recommend: inside app.asar if the pilot's total is under 30 MB; else under `resources/opening-trees`
  (extraResource, like bin/) with the web's fetch-and-cache path as fallback for installs that only took small
  updates.
- C. A Lichess token for the live comparison in R2 (no scopes, deleted after).
- D. Running the counter needs nothing installed (Node 22 in WSL is there); it uses about 16 GB of disk in
  `~/opening-trees-work` for a few hours, and 4 connections to database.lichess.org.

## 14. Risks

- Lichess's server: 429 above 5 connections, speeds vary 10x. Stay at 4, back off on 429. A re-published dump
  (new ETag) stops the run rather than mixing two files.
- File sizes unknown until R1; over budget means a smaller reach (REACH_EXTRA) or fewer moves per position, both
  visible to the user. Phone memory for files above about 8 MiB.
- Release mistakes: a trees release marked latest breaks the desktop updater and the download links; the trees tag
  picked by `git describe` breaks release notes and version naming. Both covered in section 9.
- WSL memory 7 GB: reduce jobs sized for it; lower `--jobs` if it swaps.
- Month-only counts next to all-time live counts in a drill that falls back mid-line.
- Data licence: the Lichess database is CC0. The live explorer's terms are unchanged by this work.

## 15. Addendum 2026-12-12 (user, before bed): gambits for chess.com 700-1000

The user wants the trainer to offer the cheekiest gambits for chess.com 700-1000 (about Lichess 1000-1400, bands 1000
and 1200): lines where defenders at that level often go wrong and get punished hard. The Danish Gambit is a must (the
user is learning it). POPULAR stays as it is; the gambits are a second list, `GAMBITS`, in opening-trainer.js, same
shape `{name, uci, side}`. The trees cover POPULAR + GAMBITS (27 openings): openings come from one exported list
(`TREE_OPENINGS = [...POPULAR, ...GAMBITS]`), so the mask is 32 bits, never a fixed 15.

Candidates (UCI from the start; the builder checks each is legal and that the book tree names it as expected):

| id | name | side | line |
|---|---|---|---|
| w-danish | Danish Gambit | white | e2e4 e7e5 d2d4 e5d4 c2c3 |
| w-evans | Evans Gambit | white | e2e4 e7e5 g1f3 b8c6 f1c4 f8c5 b2b4 |
| w-scotch-gambit | Scotch Gambit | white | e2e4 e7e5 g1f3 b8c6 d2d4 e5d4 f1c4 |
| w-fried-liver | Two Knights: Knight Attack (Fried Liver) | white | e2e4 e7e5 g1f3 b8c6 f1c4 g8f6 f3g5 |
| w-smith-morra | Smith-Morra Gambit | white | e2e4 c7c5 d2d4 c5d4 c2c3 |
| w-kings-gambit | King's Gambit | white | e2e4 e7e5 f2f4 |
| w-bdg | Blackmar-Diemer Gambit | white | d2d4 d7d5 e2e4 |
| b-stafford | Stafford Gambit | black | e2e4 e7e5 g1f3 g8f6 f3e5 b8c6 |
| b-englund | Englund Gambit | black | d2d4 e7e5 |
| b-albin | Albin Countergambit | black | d2d4 d7d5 c2c4 e7e5 |
| b-budapest | Budapest Gambit | black | d2d4 g8f6 c2c4 e7e5 |
| b-traxler | Traxler Counterattack | black | e2e4 e7e5 g1f3 b8c6 f1c4 g8f6 f3g5 f8c5 |

Selection by data (the user asked for ones that actually punish at that level), in `report`: for each candidate at
bands 1000 and 1200 combined, at the position after its line: games and the gambit side's score (W + D/2). How
often defenders blunder would need the engine: out of scope here (the drill's punish logic covers it). Ship rule: keep a candidate when it has at least 2,000 games there and the gambit side
scores at least 50%; the Danish ships regardless. Dropped ones lose their files and leave GAMBITS (say which and why
in the report). The page shows Gambits as its own group under the popular list (R3); the band stays free to choose.
