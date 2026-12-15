#!/usr/bin/env bash
# M11 a5 end to end (app/test/generator-edit.mjs): dragging generators' handles through the document server (data
# dir) and headless Chromium pages in the Playwright image, on KiCad's kit-dev-coldfire-xilinx_5213 board.
# Nothing opens on any screen.
#
#   scripts/generator-edit-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/generator-edit-test/<renderer>/ (results-<renderer>.json, screenshots, the data dir)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
renderers=("$@")
[ ${#renderers[@]} -gt 0 ] || renderers=(cairo)
DEMOS=$BUILD/src/kicad/demos
CORE=$BUILD/wasm/kicad/extra/core-harness
[ -d "$DEMOS/kit-dev-coldfire-xilinx_5213" ] || die "missing $DEMOS (scripts/fetch-kicad.sh)"
log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
status=0
for r in "${renderers[@]}"; do
  log "Generator handles test ($r)"
  in_image playwright node "$ROOT/app/test/generator-edit.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$CORE" --fonts "$FONTS" --app "$ROOT/app/dist" --demos "$DEMOS" \
    --out "$BUILD/generator-edit-test/$r" --renderer "$r" || status=1
done
exit $status
