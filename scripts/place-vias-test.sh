#!/usr/bin/env bash
# M11 a3 end to end (app/test/place-vias.mjs): Place Vias through the document server (data dir) and headless
# Chromium pages in the Playwright image, on KiCad's video board.
# Nothing opens on any screen.
#
#   scripts/place-vias-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/place-vias-test/<renderer>/ (results-<renderer>.json, screenshots, the data dir)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
renderers=("$@")
[ ${#renderers[@]} -gt 0 ] || renderers=(cairo)
DEMOS=$BUILD/src/kicad/demos
CORE=$BUILD/wasm/kicad/extra/core-harness
[ -d "$DEMOS/video" ] || die "missing $DEMOS (scripts/fetch-kicad.sh)"
log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
status=0
for r in "${renderers[@]}"; do
  log "Place Vias test ($r)"
  in_image playwright node "$ROOT/app/test/place-vias.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$CORE" --fonts "$FONTS" --app "$ROOT/app/dist" --demos "$DEMOS" \
    --out "$BUILD/place-vias-test/$r" --renderer "$r" || status=1
done
exit $status
