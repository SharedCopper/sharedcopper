#!/usr/bin/env bash
# WebGPU renderer checks (app/test/gpu.mjs) in headless Chromium (Playwright image, WebGPU on
# SwiftShader): a WebGPU -> Cairo -> WebGPU switch keeps WebGPU, each layer drawn by WebGPU matches
# Cairo's, close-ups of both for looking at.
#
#   scripts/gpu-test.sh [board.kicad_pcb ...]   (default: the ESP-XB2 head test copy and pic_programmer)
#   env: LAYERS (F.Cu,B.Cu,F.Silkscreen), MAX_MISMATCH (0.02)
# Output: build/gpu/ (results.json, PNGs per board)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

boards=("$@")
[ ${#boards[@]} -gt 0 ] || boards=("$ROOT/.cache/testboards/esp-xb2-head/esp-xb2-head.kicad_pcb"
  "$BUILD/src/kicad/demos/pic_programmer/pic_programmer.kicad_pcb")
for b in "${boards[@]}"; do [ -f "$b" ] || die "missing $b"; done

log "building the app"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
OUT=$BUILD/gpu
rm -rf "$OUT"
log "WebGPU checks"
in_image playwright node "$ROOT/app/test/gpu.mjs" --dist "$ROOT/app/dist" \
  --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --out "$OUT" \
  --layers "${LAYERS:-F.Cu,B.Cu,F.Silkscreen}" --max-mismatch "${MAX_MISMATCH:-0.02}" "${boards[@]}"
