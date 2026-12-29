#!/usr/bin/env bash
# How a board is shown, end to end (app/test/saved-views.mjs): All, Front, Back, and Flip View, the project's layer
# presets and viewports, outlines instead of filled shapes, and tools in a flipped view, through the document server
# (data dir) and headless Chromium pages in the Playwright image. Nothing opens on any screen.
#
#   scripts/saved-views-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/saved-views-test/<renderer>/ (results-<renderer>.json, screenshots, the data dir)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
renderers=("$@")
[ ${#renderers[@]} -gt 0 ] || renderers=(cairo)
CORE=$BUILD/wasm/kicad/extra/core-harness
log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
status=0
for r in "${renderers[@]}"; do
  log "Saved views test ($r)"
  in_image playwright node "$ROOT/app/test/saved-views.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$CORE" --fonts "$FONTS" --app "$ROOT/app/dist" \
    --out "$BUILD/saved-views-test/$r" --renderer "$r" || status=1
done
exit $status
