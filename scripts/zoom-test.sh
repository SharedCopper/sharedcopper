#!/usr/bin/env bash
# Zoom stutter regression test (app/test/zoom.mjs): rapid alternating wheel zooms on big boards in
# headless Chromium (Playwright image; nothing opens on any screen), with Cairo and with WebGPU
# (SwiftShader). Every composited frame must show the board at the zoom the user asked for.
#
#   scripts/zoom-test.sh [board.kicad_pcb ...]   (default: the ESP-XB2 head test copy and vme-wren)
#   env: RENDERERS (cairo,webgpu), DURATION (6: seconds of rapid zooming per board and renderer)
# Output: build/zoom/ (results.json, the worst frame of each run as PNG)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

boards=("$@")
[ ${#boards[@]} -gt 0 ] || boards=("$ROOT/.cache/testboards/esp-xb2-head/esp-xb2-head.kicad_pcb"
  "$BUILD/src/kicad/demos/vme-wren/vme-wren.kicad_pcb")
for b in "${boards[@]}"; do [ -f "$b" ] || die "missing $b"; done

log "building the app"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
OUT=$BUILD/zoom
rm -rf "$OUT"
log "zoom test"
in_image playwright node "$ROOT/app/test/zoom.mjs" --dist "$ROOT/app/dist" \
  --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --out "$OUT" \
  --renderers "${RENDERERS:-cairo,webgpu}" --seconds "${DURATION:-6}" "${boards[@]}"
