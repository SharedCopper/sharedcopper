#!/usr/bin/env bash
# Regenerate patches/kicad/*.patch from a KiCad checkout whose branch holds our series on top of the
# commit pinned in kicad.lock. Use this after committing patch edits there.
#   scripts/export-kicad-patches.sh [kicad-checkout] [branch]   (default: upstream/kicad, web)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
. "$ROOT/kicad.lock"

SRC=${1:-$ROOT/upstream/kicad}
BRANCH=${2:-web}
git -C "$SRC" merge-base --is-ancestor "$KICAD_COMMIT" "$BRANCH" ||
  die "branch $BRANCH in $SRC is not based on ${KICAD_COMMIT:0:12}"
rm -f "$ROOT"/patches/kicad/*.patch
git -C "$SRC" format-patch -q --zero-commit --no-signature -N --full-index \
  -o "$ROOT/patches/kicad" "$KICAD_COMMIT..$BRANCH"
ls -1 "$ROOT/patches/kicad"
