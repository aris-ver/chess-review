# Handoff

Opening trainer with built-in trees: shipped 2026-12-12 (blundr.gr and desktop v1.7.0). Nothing in flight.
Spec trees-spec.md, decisions DECISIONS.md, history STATE.md.

A new month: rerun scripts/build_opening_trees.js (run, reduce, build, report, pack) on a new dump, new TAG and SHA256
in scripts/opening_trees_asset.js and TREES_TAG in js/desktop/paths.js, upload with scripts/upload_opening_trees.sh
(prerelease, not latest), then push. The desktop and web delete other months' copies on start.
