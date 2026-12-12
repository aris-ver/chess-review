#!/usr/bin/env bash
# Publishes the opening trees asset (scripts/opening_trees_asset.js) as its own GitHub release. Run from WSL, where gh
# is logged in, and only on the user's go: it creates a public release.
#
#   bash scripts/upload_opening_trees.sh <report.md> [data/opening-trees-2026-11.tar]
#
# <report.md> is the build's report (node scripts/build_opening_trees.js report), the release notes. The tar is what
# `node scripts/build_opening_trees.js pack` wrote; check that its sha256 is the SHA256 in opening_trees_asset.js first.
#
# --prerelease and --latest=false are required, and the script refuses to run without them in its own command line
# below: the desktop updater reads /releases/latest (js/server/updater.js) and the download links point at the latest
# release, so a trees release marked latest would break both.
set -euo pipefail

cd "$(dirname "$0")/.."
TAG=$(sed -n "s/^export const TAG = '\(.*\)';.*/\1/p" scripts/opening_trees_asset.js)
REPO=aris-ver/chess-review
NOTES=${1:?usage: upload_opening_trees.sh <report.md> [tar]}
TAR=${2:-data/$TAG.tar}
[ -n "$TAG" ] || { echo "no TAG in scripts/opening_trees_asset.js" >&2; exit 1; }
[ -f "$NOTES" ] || { echo "$NOTES: no such file" >&2; exit 1; }
[ -f "$TAR" ] || { echo "$TAR: no such file (node scripts/build_opening_trees.js pack)" >&2; exit 1; }

FLAGS=(--prerelease --latest=false)
case " ${FLAGS[*]} " in *" --prerelease "*) ;; *) echo "refusing: --prerelease is required" >&2; exit 1;; esac
case " ${FLAGS[*]} " in *" --latest=false "*) ;; *) echo "refusing: --prerelease and --latest=false are both required" >&2; exit 1;; esac

SHA=$(sha256sum "$TAR" | cut -d' ' -f1)
grep -q "SHA256 = '$SHA'" scripts/opening_trees_asset.js \
  || { echo "refusing: $TAR has sha256 $SHA, which is not the SHA256 in scripts/opening_trees_asset.js" >&2; exit 1; }

gh release create "$TAG" --repo "$REPO" --target main --title "Opening trees ${TAG#opening-trees-}" \
  --notes-file "$NOTES" "${FLAGS[@]}" "$TAR"
