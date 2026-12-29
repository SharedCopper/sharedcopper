#!/usr/bin/env bash
# Fetch the pinned release of KiCad's official project templates (templates.lock) and bundle it for the
# server (scripts/templates/bundle.mjs): one JSON per template, their pictures, and an index of them.
#   scripts/templates/fetch.sh            -> build/templates/<version>/ (prints the directory)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
. "$ROOT/scripts/inputs/fetch.sh"
. "$ROOT/templates.lock"

dl=$CACHE/downloads/kicad-templates-$TEMPLATES_VERSION.tar.gz
out=$BUILD/templates
mkdir -p "$CACHE/downloads" "$out"
fetch_input "$TEMPLATES_SHA256" "$dl" "$TEMPLATES_URL"

if [ ! -f "$out/$TEMPLATES_VERSION/index.json" ] || [ "$dl" -nt "$out/$TEMPLATES_VERSION/index.json" ]; then
  src=$out/src-$TEMPLATES_VERSION
  rm -rf "$src" && mkdir -p "$src"
  tar -xzf "$dl" -C "$src" --strip-components=1
  log "bundling"
  node "$ROOT/scripts/templates/bundle.mjs" "$src" "$out" "$TEMPLATES_VERSION" >&2
  rm -rf "$src"
fi
echo "$out/$TEMPLATES_VERSION"
