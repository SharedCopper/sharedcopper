#!/usr/bin/env bash
# Repeat Layout, end to end (app/test/repeat-layout.mjs): a layout previewed, copied, and kept linked, with
# two people through the document server (data dir) and headless Chromium pages in the Playwright image. Nothing opens on
# any screen.
#
#   scripts/repeat-layout-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/repeat-layout-test/<renderer>/ (results-<renderer>.json, screenshots, the data dir)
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
  log "Repeat Layout test ($r)"
  in_image playwright node "$ROOT/app/test/repeat-layout.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$CORE" --fonts "$FONTS" --app "$ROOT/app/dist" --demos "$BUILD/src/kicad/demos" \
    --out "$BUILD/repeat-layout-test/$r" --renderer "$r" || status=1
done
exit $status
