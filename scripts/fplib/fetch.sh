#!/usr/bin/env bash
# Fetch the pinned release of KiCad's official footprint libraries (fplib.lock) and bundle it for the
# server (scripts/fplib/bundle.mjs): one JSON per library, a search index, KiCad's global library table.
#   scripts/fplib/fetch.sh            -> build/fplib/<version>/ (prints the directory)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
. "$ROOT/fplib.lock"

dl=$CACHE/downloads/kicad-footprints-$FPLIB_VERSION.tar.gz
out=$BUILD/fplib
mkdir -p "$CACHE/downloads" "$out"
if [ ! -f "$dl" ]; then
  log "downloading kicad-footprints $FPLIB_VERSION"
  if command -v curl >/dev/null; then
    curl -fsSL --retry 3 -o "$dl.part" "$FPLIB_URL"
  else # the image's Node stage has no curl
    node "$ROOT/scripts/fplib/download.mjs" "$FPLIB_URL" "$dl.part"
  fi
  mv "$dl.part" "$dl"
fi
sum=$(sha256sum "$dl" | cut -d' ' -f1)
if [ -n "$FPLIB_SHA256" ] && [ "$sum" != "$FPLIB_SHA256" ]; then
  die "kicad-footprints $FPLIB_VERSION: sha256 $sum, expected $FPLIB_SHA256"
fi
[ -n "$FPLIB_SHA256" ] || log "note: pin FPLIB_SHA256=$sum in fplib.lock"

if [ ! -f "$out/$FPLIB_VERSION/index.json" ] || [ "$dl" -nt "$out/$FPLIB_VERSION/index.json" ]; then
  src=$out/src-$FPLIB_VERSION
  rm -rf "$src" && mkdir -p "$src"
  tar -xzf "$dl" -C "$src" --strip-components=1
  log "bundling"
  node "$ROOT/scripts/fplib/bundle.mjs" "$src" "$out" "$FPLIB_VERSION" >&2
  rm -rf "$src"
fi
echo "$out/$FPLIB_VERSION"
