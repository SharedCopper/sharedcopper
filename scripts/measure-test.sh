#!/usr/bin/env bash
# M11 f4 end to end (app/test/measure.mjs): the Measure tool through the
# document server (data dir) and headless Chromium pages in the Playwright image, on KiCad's complex_hierarchy board.
# Nothing opens on any screen.
#
#   scripts/measure-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/measure-test/<renderer>/ (results-<renderer>.json, screenshots, the data dir)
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
  log "Measure tool test ($r)"
  in_image playwright node "$ROOT/app/test/measure.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$CORE" --fonts "$FONTS" --app "$ROOT/app/dist" --demos "$DEMOS" \
    --out "$BUILD/measure-test/$r" --renderer "$r" || status=1
done
exit $status
