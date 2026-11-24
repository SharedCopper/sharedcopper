#!/usr/bin/env bash
# M6 per-user view state (app/test/viewstate.mjs): server + headless Chromium contexts in the Playwright
# image. A user's view of a board comes back after a reload and stays theirs (another browser, another
# user, another board id start from pcbnew's defaults); without storage the page still works. Nothing
# opens on any screen.
#
#   scripts/viewstate-test.sh [board.kicad_pcb]   (default: the ESP-XB2 head test copy)
# Output: build/viewstate/ (results.json, screenshots)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

board=${1:-$ROOT/.cache/testboards/esp-xb2-head/esp-xb2-head.kicad_pcb}
[ -f "$board" ] || die "missing $board"
OUT=$BUILD/viewstate
rm -rf "$OUT"
mkdir -p "$OUT"

log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)

log "view state test on $(basename "$board" .kicad_pcb)"
in_image playwright node "$ROOT/app/test/viewstate.mjs" --server "$ROOT/server/src/main.ts" \
  --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --app "$ROOT/app/dist" \
  --board "$board" --out "$OUT"
