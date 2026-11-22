#!/usr/bin/env bash
# Build the web app and run its browser test: each board opened in the real UI in headless
# Chromium (Playwright image), compared layer by layer with kicad-cli's PNG plots
# (scripts/compare/plot-refs.sh first), net highlight through a real click, frame timings.
#
#   scripts/app-test.sh [board-stem ...]     (default: the M0 corpus)
#   env: DPI (200), TIMING (boards to time, default vme-wren), BROWSER (chromium)
# Output: build/viewer/browser/ (results.json, *-ui.png, *-highlight.png, *-<layer>-{ours,diff}.png)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

boards=("$@")
[ ${#boards[@]} -gt 0 ] || boards=(pic_programmer complex_hierarchy StickHub CM5_MINIMA_3 video tinytapeout-demo
  api_kitchen_sink intersectingzones issue23339_zone_layer_rules vme-wren)

log "building the app"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)

FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
OUT=$BUILD/viewer/browser
rm -rf "$OUT"
log "browser test"
in_image playwright node "$ROOT/app/test/run.mjs" --dist "$ROOT/app/dist" \
  --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --boards "$BUILD/compare/runs" \
  --refs "$BUILD/viewer/refs" --out "$OUT" --dpi "${DPI:-200}" --browser "${BROWSER:-chromium}" \
  --timing "${TIMING:-vme-wren}" "${boards[@]}"
