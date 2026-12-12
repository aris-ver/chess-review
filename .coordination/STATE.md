# State

Objective: finish the opening trainer ("Trainer against your level", docs/openings.md on branch opening-trainer) so it
works as intended, starting with precomputed rating-band trees from the November 2026 Lichess dump so the 15 POPULAR
openings need no Lichess token.

Branch: opening-trainer (origin), built on main c4622fe. Three commits so far, made on the user's other PC:
c19e48c (trainer), 666fbbd (review round 1: Test mode leaves the line, Learn walks replies), 9556142 (POPULAR from
Lichess 1150-1350). Not merged, not deployed. All three carry a Co-Authored-By Claude trailer: squash-merge.

Pipeline: Opus plans and checks, Sonnet or Opus builds in a worktree (Windows git), checker ends "VERDICT: OK".
Check get_usage before each agent. No push without the user's go (a push to main deploys blundr.gr).

## Progress

- 2026-12-12: endgame drills (phases 1-6) finished and archived in archive/instinct/. Old branches and worktrees
  removed; the three pre-recreate branches are in ~/chess-review-backup-2026-11-04/all-refs.bundle.
- 2026-12-12: read the branch; user answered the open questions (DECISIONS.md).
- 2026-12-12: worktree .claude/worktrees/opening-trainer (Windows git; data/book, data/endgames and bin/ symlinked
  from main; Electron binary installed). npm test on 9556142: 411 tests, 393 pass, 0 fail, 18 skipped.
- 2026-12-12: live drill through the API in Electron (temp data ~/ot-check-data with the user's token, which the user
  revokes 2026-12-13; delete the folder after the live comparison): Italian Test 1200 and Caro-Kann Learn 1000 ran
  to "End of the line" at line + 10 plies, every source and reply label as documented; 0.5-1.9 s a turn, mostly the
  explorer. Explorer counts are all-time, the trees one month: compare shares or use since/until.
- 2026-12-12: trees-spec.md by Opus. Probe: 30.9 GB, ~6,600 frames, 2.4 MB/s per core, network-bound at ~6 MB/s on
  4 streams (a 6th got 429); full run 2-2.5 h, ~16 GB temp disk (892 GB free). Coordinator review: decision A
  dropped (the live explorer has no separate 2800/3200 data; ratings=2500 is already 2500+).

- 2026-12-12 night: R1 done (64f5801, local): counter, tests 447/438 pass/0 fail/9 skip; pilot 0-11 (3.22 GB,
  5.3-5.5 MB/s, 6.25M games kept), kill -9 + restart byte-identical. Unpruned trees project to 600-950 MiB: coordinator
  chose drill-reach pruning in `build` (replies() rule for the opponent, strong moves >= 10% x 3 for own side, stubs
  for rare positions; target < 200 MiB, < 8 MiB a file); R1b on it with a copy in ~/opening-trees-pilotwork.
  Full run started by the coordinator in ~/opening-trees-work (background, resumes up to 3 times). Pilot gambits:
  Englund 49.0%, Albin, Budapest, Traxler < 50% (full run decides). 1150-1350: 2.c4 after 1.d4 d5 at 26.9% (flag).

- 2026-12-12 night: R1b bff7849 (drill-reach walk in build: pilot 589.9 -> 91.7 MiB; full month ~95-105 MiB,
  largest file ~3.3 MiB) => decision B: resources/opening-trees. R3 6a9c202 (reader, trainer source()/beyond, routes
  gambits group, desktop/web runtime, page) + R3b cdde689 (phone layout: otbox flex rule only wide). R4 c1f404d
  (pack, opening_trees_asset.js with SHA256 placeholder, build_web/build.js/workflows, upload script refusing
  without --prerelease --latest=false and a matching SHA). npm test 475/466/0/9. Pending: full count (60/116 at
  03:05 local), reduce/build/report, SHA + upload, Opus checker after the 05:30 limit reset, fix round (hide the long
  optional-token paragraph during a drill), squash-merge, push, desktop release.

- 2026-12-12 04:05: full count done (116/116 ranges, 0 failed, 27.7 GB at 4.4 MB/s, 1.86 h; 95.1M games, 60.0M
  kept, 0 SAN errors). Final trees in ~/opening-trees-final and the worktree's data/opening-trees/: 230 files,
  115.7 MiB, largest 3.33 MiB. Gambits kept: Danish 54.7%, Evans, Scotch Gambit, Fried Liver, Smith-Morra, King's,
  BDG, Stafford; dropped (gambit side < 50% at 1000-1399): Englund 48.4%, Albin, Budapest, Traxler. Archive
  data/opening-trees-2026-11.tar sha256 e895e01a..., committed as 82ed869. Report: ~/opening-trees-work/report.md
  (ranking flags: 2.c4 26.8% of 1.d4 d5; the 1.5x rule flags ~20 prefixes, noise). Live comparison script
  (scripts/check_opening_trees.js) not written yet: the checker does it. Waiting for the 05:30 limit reset.

- 2026-12-12 09:12: the laptop restarted overnight (the wait for the limit reset died with it; nothing else lost:
  commits, trees, tar, count data, token folder all intact). Opus checker (R5-check) started 09:15.

- 2026-12-12: shipped. main pushed (ca3f18e squashed trainer, 41f41fe Windows test fix, bfdc4dd desktop download
  fallback: small-updated installs fetch the trees from blundr.gr/trees/<TAG>/ into DATA/opening-trees, sha-checked);
  blundr.gr deployed (trees served, year cache). Desktop v1.7.0 published as latest (tag moved twice while unpublished:
  the Windows test failure, then the fallback). Release opening-trees-2026-11 stays a prerelease. origin's
  opening-trainer branch deleted; local branches and worktree removed; token folder deleted.

## Done

The opening trainer is complete. Left on disk: ~/opening-trees-work (22 GB count data; only needed to rebuild the
November trees) and ~/opening-trees-final (117 MB). Open LOWs: "Looking up what players..." shows while an engine
reply loads; Take back blocked until Retry after a failed lookup; a desktop that was offline at first use keeps no
index until restart.

- 2026-12-12 afternoon: round T1 shipped (main 2a2b1ce, blundr.gr deployed, desktop v1.8.0 published as latest).
  Test mode judges a wrong move and the engine punishes it on the board (answer after a second miss or Hint; no
  mistake named before you answer); work ahead while you think (desktop move to reply ~0.6-0.7 s); setup fits one
  phone screen; Stop; Keep playing to move 30; Home has Endgame drills and Opening trainer under "Develop your
  instinct". Checked OK by C1. Open: iPhone Safari's one-time home-screen banner covers Start until closed.
