# Handoff

Feature: opening trainer against your level, with built-in trees. Spec: trees-spec.md (sections 8.1 R1b bullets and
15 override older text). Decisions: DECISIONS.md. Progress: STATE.md.

## Where things are
- Worktree .claude/worktrees/opening-trainer, branch opening-trainer (local commits 64f5801 R1, bff7849 R1b, 6a9c202 R3,
  cdde689 R3b, c1f404d R4, 82ed869 SHA). Not pushed. The three original commits carry Co-Authored-By trailers:
  squash-merge into main with a clean message (user OK'd).
- Final trees: ~/opening-trees-final/opening-trees-2026-11 and the worktree's data/opening-trees/opening-trees-2026-11
  (gitignored). Archive: worktree data/opening-trees-2026-11.tar (sha256 in scripts/opening_trees_asset.js).
- Count work dir ~/opening-trees-work (21 GB; ranges + reduced + report.md); delete after shipping.
- User's Lichess token: ~/ot-check-data/lichess_token.txt (user revokes it 2026-12-13); delete the folder after the
  live comparison.

## Next (user's go given for all of it, DECISIONS.md "night")
1. Opus checker: review all branch commits vs the spec, write and run scripts/check_opening_trees.js (live
   comparison, spec 11), verify in Electron and the web build. Must end "VERDICT: OK".
2. Fix round(s) (known: hide the long optional-token paragraph during a drill on the phone).
3. Upload: bash scripts/upload_opening_trees.sh ~/opening-trees-work/report.md (prerelease, not latest).
4. Squash-merge to main (WSL git), push main alone (deploys blundr.gr; CI needs the asset), watch the deploy.
5. Desktop release: draft release with desktop-only notes, tag pushed alone (memory: release-tag-push,
   release-notes-draft), publish after the zips land.
