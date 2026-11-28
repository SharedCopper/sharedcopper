#!/usr/bin/env bash
# M11 g end to end (app/test/pcb-exports.mjs): pcbnew's Fabrication Outputs as the server's kicad-cli jobs, through
# the document server (data dir) and headless Chromium pages in the Playwright image, on KiCad's pic_programmer demo
# board. Nothing opens on any screen.
#
#   scripts/pcb-exports-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/pcb-exports-test/<renderer>/ (results-<renderer>.json, the data dir)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
renderers=("$@")
[ ${#renderers[@]} -gt 0 ] || renderers=(cairo)
DEMOS=$BUILD/src/kicad/demos
CORE=$BUILD/wasm/kicad/extra/core-harness
[ -d "$DEMOS/pic_programmer" ] || die "missing $DEMOS (scripts/fetch-kicad.sh)"
log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
status=0
for r in "${renderers[@]}"; do
  log "Fabrication Outputs test ($r)"
  in_image playwright node "$ROOT/app/test/pcb-exports.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$CORE" --fonts "$FONTS" --app "$ROOT/app/dist" --demos "$DEMOS" \
    --out "$BUILD/pcb-exports-test/$r" --renderer "$r" || status=1
done
exit $status
