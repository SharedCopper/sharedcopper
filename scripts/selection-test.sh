#!/usr/bin/env bash
# M5 two-browser selection test (app/test/selection.mjs): KiCad's selection tool in the core driven by
# mouse and keyboard in two headless Chromium clients (Playwright image), on the ESP-XB2 head test copy
# and a dense corpus board (KiCad's vme-wren demo). Nothing opens on any screen.
#
#   scripts/selection-test.sh [board.kicad_pcb ...]
#   env: RENDERER=webgpu draws both clients with KiCad's GPU canvas on WebGPU (default cairo)
# Output: build/selection/e2e/<board>/ or build/selection/e2e-<renderer>/<board>/ (results.json, screenshots)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

boards=("$@")
[ ${#boards[@]} -gt 0 ] || boards=("$ROOT/.cache/testboards/esp-xb2-head/esp-xb2-head.kicad_pcb"
  "$BUILD/src/kicad/demos/vme-wren/vme-wren.kicad_pcb")

log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)

status=0
for board in "${boards[@]}"; do
  [ -f "$board" ] || die "missing $board"
  OUT=$BUILD/selection/e2e${RENDERER:+-$RENDERER}/$(basename "$board" .kicad_pcb)
  rm -rf "$OUT"
  mkdir -p "$OUT"
  log "selection test on $(basename "$board")"
  in_image playwright node "$ROOT/app/test/selection.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --app "$ROOT/app/dist" \
    --board "$board" --out "$OUT" --renderer "${RENDERER:-cairo}" || status=1
done
exit "$status"
