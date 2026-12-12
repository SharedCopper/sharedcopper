#!/usr/bin/env bash
# Fetch the pinned release of KiCad's official footprint libraries (fplib.lock) and bundle it for the
# server (scripts/fplib/bundle.mjs): one JSON per library, a search index, KiCad's global library table.
#   scripts/fplib/fetch.sh            -> build/fplib/<version>/ (prints the directory)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
. "$ROOT/scripts/inputs/fetch.sh"
. "$ROOT/fplib.lock"

dl=$CACHE/downloads/kicad-footprints-$FPLIB_VERSION.tar.gz
out=$BUILD/fplib
mkdir -p "$CACHE/downloads" "$out"
fetch_input "$FPLIB_SHA256" "$dl" "$FPLIB_URL"

if [ ! -f "$out/$FPLIB_VERSION/index.json" ] || [ "$dl" -nt "$out/$FPLIB_VERSION/index.json" ]; then
  src=$out/src-$FPLIB_VERSION
  rm -rf "$src" && mkdir -p "$src"
  tar -xzf "$dl" -C "$src" --strip-components=1
  log "bundling"
  node "$ROOT/scripts/fplib/bundle.mjs" "$src" "$out" "$FPLIB_VERSION" >&2
  rm -rf "$src"
fi
echo "$out/$FPLIB_VERSION"
