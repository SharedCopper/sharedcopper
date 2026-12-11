#!/usr/bin/env bash
# Project thumbnails (plans/project-thumbnails.md; server/test/thumbnails-test.ts and thumbnails-e2e.ts): the unit
# test, then a server of this checkout with a data dir and KiCad's pic_programmer demo uploaded with and without its
# PCB: each kind drawn, the defaults, the project's choice, an uploaded image, a change drawn again.
#
#   scripts/thumbnails-test.sh
# Needs the wasm core in build/wasm/kicad/extra/core-harness (a build, or scripts/core-image.sh); with
# kicad-web-models there too, the 3D views.
# Output: build/thumbnails-test/ (results.json, server.log, the PNGs)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

project=$BUILD/src/kicad/demos/pic_programmer
[ -d "$project" ] || die "missing $project (scripts/fetch-kicad.sh)"
core=$BUILD/wasm/kicad/extra/core-harness
[ -f "$core/kicad-web-core.wasm" ] || die "missing the wasm core in $core"
OUT=$BUILD/thumbnails-test
rm -rf "$OUT"
mkdir -p "$OUT"

(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)

log "Thumbnails: unit test"
in_image playwright node --test "$ROOT/server/test/thumbnails-test.ts"
log "Thumbnails: end to end"
in_image playwright node "$ROOT/server/test/thumbnails-e2e.ts" --core "$core" --fonts "$FONTS" --project "$project" --out "$OUT"
