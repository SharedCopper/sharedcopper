#!/usr/bin/env bash
# M8: the schematic viewer against kicad-cli, per sheet, Cairo and WebGPU. Builds the app, makes the
# references when missing (scripts/compare/sch-plot-refs.sh: kicad-cli's PNG plots and the Node check
# of the viewer API), then draws every sheet of the corpus in headless Chromium with the Cairo canvas
# and with KiCad's GPU canvas on WebGPU (SwiftShader), and compares each with kicad-cli's plot and
# WebGPU with Cairo (app/test/sch-compare.mjs).
#
#   scripts/sch-view-test.sh [stem ...]    env: DPI (150), REFS=1 (make the references again)
# Output: build/viewer/sch-browser/ (Cairo), build/viewer/sch-browser-webgpu/ (results.json, PNGs),
#         build/viewer/sch-summary.md
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

DPI=${DPI:-150}
log "building the app"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
if [ -n "${REFS:-}" ] || [ ! -d "$BUILD/viewer/sch" ]; then
  log "references (kicad-cli plots, Node viewer check)"
  DPI=$DPI bash "$ROOT/scripts/compare/sch-plot-refs.sh"
fi

FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
K=$BUILD/wasm/kicad/extra/core-harness
status=0
for r in cairo webgpu; do
  out=$BUILD/viewer/sch-browser
  [ $r = cairo ] || out=$out-$r
  rm -rf "$out"
  log "browser comparison ($r)"
  in_image playwright node "$ROOT/app/test/sch-compare.mjs" --dist "$ROOT/app/dist" --core "$K" --fonts "$FONTS" \
    --sch "$BUILD/viewer/sch" --out "$out" --dpi "$DPI" --renderer $r \
    $([ $r = cairo ] || echo --vs "$BUILD/viewer/sch-browser") "$@" || status=1
done
python3 -I "$ROOT/scripts/compare/sch-view-summary.py" "$BUILD/viewer/sch-browser/results.json" \
  "$BUILD/viewer/sch-browser-webgpu/results.json" | tee "$BUILD/viewer/sch-summary.md"
exit $status
