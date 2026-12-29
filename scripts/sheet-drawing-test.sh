#!/usr/bin/env bash
# Drawing on a schematic sheet end to end (app/test/sheet-drawing.mjs): shapes, text boxes, tables, images, points, and the
# right-click menu, through the document server (data dir) and headless Chromium pages in the Playwright image, on KiCad's
# complex_hierarchy demo project.
# Nothing opens on any screen.
#
#   scripts/sheet-drawing-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/sheet-drawing-test/<renderer>/ (results-<renderer>.json, screenshots, the data dir)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
renderers=("$@")
[ ${#renderers[@]} -gt 0 ] || renderers=(cairo)
DEMOS=$BUILD/src/kicad/demos
[ -d "$DEMOS/complex_hierarchy" ] || die "missing $DEMOS (scripts/fetch-kicad.sh)"
log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
status=0
for r in "${renderers[@]}"; do
  log "Sheet drawing test ($r)"
  in_image playwright node "$ROOT/app/test/sheet-drawing.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" \
    --app "$ROOT/app/dist" --demos "$DEMOS" --out "$BUILD/sheet-drawing-test/$r" --renderer "$r" || status=1
done
exit $status
