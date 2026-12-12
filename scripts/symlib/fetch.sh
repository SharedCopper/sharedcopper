#!/usr/bin/env bash
# Fetch the pinned release of KiCad's official symbol libraries (symlib.lock) and bundle it for the
# server (scripts/symlib/bundle.mjs, which reads the archive itself): one JSON per library, a search
# index, KiCad's global symbol library table. The same pipeline as the footprint libraries
# (scripts/fplib/).
#   scripts/symlib/fetch.sh           -> build/symlib/<version>/ (prints the directory)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
. "$ROOT/scripts/inputs/fetch.sh"
. "$ROOT/symlib.lock"

dl=$CACHE/downloads/kicad-symbols-$SYMLIB_VERSION.tar.gz
out=$BUILD/symlib
mkdir -p "$CACHE/downloads" "$out"
fetch_input "$SYMLIB_SHA256" "$dl" "$SYMLIB_URL"

index=$out/$SYMLIB_VERSION/index.json
if [ ! -f "$index" ] || [ "$dl" -nt "$index" ] || [ "$ROOT/scripts/symlib/bundle.mjs" -nt "$index" ]; then
  log "bundling"
  node "$ROOT/scripts/symlib/bundle.mjs" "$dl" "$out" "$SYMLIB_VERSION" >&2
fi
echo "$out/$SYMLIB_VERSION"
