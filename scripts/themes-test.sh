#!/usr/bin/env bash
# Editor light/dark themes and PCB opacity presets end to end (app/test/themes.mjs), Cairo and WebGPU.
#
#   scripts/themes-test.sh [cairo|webgpu ...]    (default: both)
# Output: build/themes-test/<renderer>/ (results-<renderer>.json, screenshots)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

renderers=("$@")
[ ${#renderers[@]} -gt 0 ] || renderers=(cairo webgpu)
DEMOS=$BUILD/src/kicad/demos
[ -d "$DEMOS/pic_programmer" ] || die "missing $DEMOS (scripts/fetch-kicad.sh)"

log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)

status=0
for r in "${renderers[@]}"; do
  log "themes test ($r)"
  in_image playwright node "$ROOT/app/test/themes.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --app "$ROOT/app/dist" \
    --demos "$DEMOS" --out "$BUILD/themes-test/$r" --renderer "$r" || status=1
done
exit $status
