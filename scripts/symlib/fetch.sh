#!/usr/bin/env bash
# Fetch the pinned release of KiCad's official symbol libraries (symlib.lock) and bundle it for the
# server (scripts/symlib/bundle.mjs, which reads the archive itself): one JSON per library, a search
# index, KiCad's global symbol library table. The same pipeline as the footprint libraries
# (scripts/fplib/).
#   scripts/symlib/fetch.sh           -> build/symlib/<version>/ (prints the directory)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
. "$ROOT/symlib.lock"

dl=$CACHE/downloads/kicad-symbols-$SYMLIB_VERSION.tar.gz
out=$BUILD/symlib
mkdir -p "$CACHE/downloads" "$out"
if [ ! -f "$dl" ]; then
  log "downloading kicad-symbols $SYMLIB_VERSION"
  if command -v curl >/dev/null; then
    curl -fsSL --retry 3 -o "$dl.part" "$SYMLIB_URL"
  else # the image's Node stage has no curl
    node "$ROOT/scripts/fplib/download.mjs" "$SYMLIB_URL" "$dl.part"
  fi
  mv "$dl.part" "$dl"
fi
sum=$(sha256sum "$dl" | cut -d' ' -f1)
if [ -n "$SYMLIB_SHA256" ] && [ "$sum" != "$SYMLIB_SHA256" ]; then
  die "kicad-symbols $SYMLIB_VERSION: sha256 $sum, expected $SYMLIB_SHA256"
fi
[ -n "$SYMLIB_SHA256" ] || log "note: pin SYMLIB_SHA256=$sum in symlib.lock"

index=$out/$SYMLIB_VERSION/index.json
if [ ! -f "$index" ] || [ "$dl" -nt "$index" ] || [ "$ROOT/scripts/symlib/bundle.mjs" -nt "$index" ]; then
  log "bundling"
  node "$ROOT/scripts/symlib/bundle.mjs" "$dl" "$out" "$SYMLIB_VERSION" >&2
fi
echo "$out/$SYMLIB_VERSION"
