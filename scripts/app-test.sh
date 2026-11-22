#!/usr/bin/env bash
# Build the web app and run its browser test: each board opened in the real UI in headless
# Chromium (Playwright image), compared layer by layer with kicad-cli's PNG plots
# (scripts/compare/plot-refs.sh first), net highlight through a real click, frame timings.
#
#   scripts/app-test.sh [board-stem ...]     (default: the M0 corpus)
#   env: DPI (200), TIMING (boards to time, default vme-wren), BROWSER (chromium),
#        RENDERER (cairo | webgpu: KiCad's GPU canvas on WebGPU, headless Chromium's SwiftShader),
#        VS (another run's output dir: also compare each layer with that run's render, e.g. the
#        Cairo run when RENDERER=webgpu), ALLOW_FALLBACK=1 (a board that fell back to Cairo passes;
#        for the fallback check, with BROWSER=firefox or DOCKER_EXTRA_ARGS="-e WEBGPU_FLAGS=0")
# Output: build/viewer/browser/ (Cairo) or build/viewer/browser-webgpu${OUT_SUFFIX}/ (results.json,
#         console.log, *-ui.png, *-highlight.png, *-<layer>-{ours,diff,vs-diff}.png)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

boards=("$@")
[ ${#boards[@]} -gt 0 ] || boards=(pic_programmer complex_hierarchy StickHub CM5_MINIMA_3 video tinytapeout-demo
  api_kitchen_sink intersectingzones issue23339_zone_layer_rules vme-wren)

log "building the app"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)

FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
RENDERER=${RENDERER:-cairo}
OUT=$BUILD/viewer/browser
[ "$RENDERER" = cairo ] || OUT=$BUILD/viewer/browser-$RENDERER${OUT_SUFFIX:-}
rm -rf "$OUT"
log "browser test ($RENDERER)"
in_image playwright node "$ROOT/app/test/run.mjs" --dist "$ROOT/app/dist" \
  --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --boards "$BUILD/compare/runs" \
  --refs "$BUILD/viewer/refs" --out "$OUT" --dpi "${DPI:-200}" --browser "${BROWSER:-chromium}" \
  --timing "${TIMING:-vme-wren}" --renderer "$RENDERER" ${VS:+--vs "$VS"} ${ALLOW_FALLBACK:+--allow-fallback} \
  "${boards[@]}"
