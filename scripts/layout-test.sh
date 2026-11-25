#!/usr/bin/env bash
# M4 two-browser layout test (app/test/layout.mjs): the layout tools under collaboration on a real
# board, server + two headless Chromium clients in the Playwright image. Then the KiCad 10.0 round
# trip: the board downloaded "for KiCad 10.0" after all the edits must load, re-save and run DRC in
# KiCad 10.0.8's kicad-cli (scripts/compare/v10-check.sh, diffed against the original).
#
#   scripts/layout-test.sh [board.kicad_pcb]   (default: the ESP-XB2 head test copy, KiCad 10.0)
#   env: RENDERER=webgpu draws both clients with KiCad's GPU canvas on WebGPU (default cairo)
# Output: build/layout/e2e/ or build/layout/e2e-<renderer>/ (results.json, screenshots,
#         final.kicad_pcb, download.kicad_pcb, journal/)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

board=${1:-$ROOT/.cache/testboards/esp-xb2-head/esp-xb2-head.kicad_pcb}
[ -f "$board" ] || die "missing $board"
OUT=$BUILD/layout/e2e${RENDERER:+-$RENDERER}
rm -rf "$OUT"
mkdir -p "$OUT"

log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)

FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
FPLIB=$(bash "$ROOT/scripts/fplib/fetch.sh" | tail -1)
log "two-browser layout test"
set +e
in_image playwright node "$ROOT/app/test/layout.mjs" --server "$ROOT/server/src/main.ts" \
  --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --app "$ROOT/app/dist" \
  --fplib "$FPLIB" --board "$board" --out "$OUT" --renderer "${RENDERER:-cairo}"
status=$?
set -e

if [ -f "$OUT/download.kicad_pcb" ]; then
  log "KiCad 10.0.8: load, re-save and DRC the download, diff against the original"
  mkdir -p "$OUT/v10"
  name=layout-download${RENDERER:+-$RENDERER}
  cp "$OUT/download.kicad_pcb" "$OUT/v10/$name.kicad_pcb"
  bash "$ROOT/scripts/compare/v10-check.sh" --original "$board" "$OUT/v10/$name.kicad_pcb" || status=1
  d=$BUILD/v10-check/v10-$name
  [ -f "$d/diff.txt" ] && cp "$d/diff.txt" "$OUT/v10-diff.txt"
fi
exit "$status"
