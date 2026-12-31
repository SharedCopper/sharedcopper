#!/usr/bin/env bash
# Landing 4, f4d end to end (app/test/track-skew.mjs): Track Skew through the
# document server (data dir) and headless Chromium pages in the Playwright image, on a board made for it.
# Nothing opens on any screen.
#
#   scripts/track-skew-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/track-skew-test/<renderer>/ (results-<renderer>.json, screenshots, the data dir)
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
  log "Track Skew test ($r)"
  in_image playwright node "$ROOT/app/test/track-skew.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$CORE" --fonts "$FONTS" --app "$ROOT/app/dist" \
    --out "$BUILD/track-skew-test/$r" --renderer "$r" || status=1
done
exit $status
