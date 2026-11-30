#!/usr/bin/env bash
# M11 c1 end to end (app/test/pcb-drawing.mjs): pcbnew's drawing tools on the board through the document server
# (data dir) and headless Chromium pages in the Playwright image, on KiCad's complex_hierarchy board. Nothing opens
# on any screen.
#
#   scripts/pcb-drawing-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/pcb-drawing-test/<renderer>/ (results-<renderer>.json, screenshots, the data dir)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
renderers=("$@")
[ ${#renderers[@]} -gt 0 ] || renderers=(cairo)
DEMOS=$BUILD/src/kicad/demos
CORE=$BUILD/wasm/kicad/extra/core-harness
[ -d "$DEMOS/complex_hierarchy" ] || die "missing $DEMOS (scripts/fetch-kicad.sh)"
log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
status=0
for r in "${renderers[@]}"; do
  log "Drawing tools test ($r)"
  in_image playwright node "$ROOT/app/test/pcb-drawing.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$CORE" --fonts "$FONTS" --app "$ROOT/app/dist" --demos "$DEMOS" \
    --out "$BUILD/pcb-drawing-test/$r" --renderer "$r" || status=1
done
exit $status
