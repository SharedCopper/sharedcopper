#!/usr/bin/env bash
# M6 placement tools under collaboration (app/test/placement.mjs): server + two headless Chromium
# clients in the Playwright image, the tools by mouse and keyboard, convergence and one-step undo.
# Then, for a KiCad 10.0 board, the KiCad 10.0.8 round trip of the result (scripts/compare/v10-check.sh).
# Nothing opens on any screen.
#
#   scripts/placement-test.sh [board.kicad_pcb ...]
#   (defaults: the ESP-XB2 head test copy; KiCad's vme-wren demo)
# Output: build/placement/e2e/<board>/ (results.json, screenshots, journal/, download.kicad_pcb, v10/)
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
  name=$(basename "$board" .kicad_pcb)
  OUT=$BUILD/placement/e2e/$name
  rm -rf "$OUT"
  mkdir -p "$OUT"
  log "placement test on $name"
  in_image playwright node "$ROOT/app/test/placement.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --app "$ROOT/app/dist" \
    --board "$board" --out "$OUT" || status=1
  # The round trip is for boards made with KiCad 10.0 (the corpus demos are in master's format)
  if [ -f "$OUT/download.kicad_pcb" ] && head -3 "$board" | grep -q 'version 20260206'; then
    log "KiCad 10.0.8: load, re-save and DRC the download of $name, diff against the original"
    mkdir -p "$OUT/v10"
    cp "$OUT/download.kicad_pcb" "$OUT/v10/placement-$name.kicad_pcb"
    bash "$ROOT/scripts/compare/v10-check.sh" --original "$board" "$OUT/v10/placement-$name.kicad_pcb" || status=1
  fi
done
exit "$status"
