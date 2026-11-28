#!/usr/bin/env bash
# M11 e1 end to end (app/test/board-setup.mjs): pcbnew's Board Setup (Net Classes, Text Variables) through the
# document server (data dir) and headless Chromium pages in the Playwright image, on KiCad's complex_hierarchy demo
# project and its pic_programmer board alone. Nothing opens on any screen.
#
#   scripts/board-setup-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/board-setup-test/<renderer>/ (results-<renderer>.json, the data dir)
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
SYMLIB=$(bash "$ROOT/scripts/symlib/fetch.sh" | tail -1)
FPLIB=$(bash "$ROOT/scripts/fplib/fetch.sh" | tail -1)
status=0
for r in "${renderers[@]}"; do
  log "Board Setup test ($r)"
  in_image playwright node "$ROOT/app/test/board-setup.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$CORE" --fonts "$FONTS" --symlib "$SYMLIB" --fplib "$FPLIB" \
    --app "$ROOT/app/dist" --demos "$DEMOS" --out "$BUILD/board-setup-test/$r" --renderer "$r" || status=1
done
exit $status
