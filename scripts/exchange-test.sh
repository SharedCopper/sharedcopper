#!/usr/bin/env bash
# Change Footprints under collaboration (app/test/exchange.mjs): server + two headless Chromium clients
# in the Playwright image, the Node CLI (scripts/exchange/exchange-footprints.ts) as a third
# collaborator. Then the KiCad 10.0 round trip of the result (scripts/compare/v10-check.sh).
#
#   scripts/exchange-test.sh [board.kicad_pcb] [changes.json]
#   (defaults: the ESP-XB2 head test copy; scripts/exchange/esp-xb2-head-0201.json)
# Output: build/exchange/e2e/ (results.json, cli/ and cli.log, journal/, download.kicad_pcb)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

board=${1:-$ROOT/.cache/testboards/esp-xb2-head/esp-xb2-head.kicad_pcb}
changes=${2:-$ROOT/scripts/exchange/esp-xb2-head-0201.json}
for f in "$board" "$changes"; do [ -f "$f" ] || die "missing $f"; done
OUT=$BUILD/exchange/e2e
rm -rf "$OUT"
mkdir -p "$OUT"

log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)

FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
FPLIB=$(bash "$ROOT/scripts/fplib/fetch.sh" | tail -1)
log "two browsers and the CLI"
set +e
in_image playwright node "$ROOT/app/test/exchange.mjs" --server "$ROOT/server/src/main.ts" \
  --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --app "$ROOT/app/dist" --fplib "$FPLIB" \
  --board "$board" --changes "$changes" --cli "$ROOT/scripts/exchange/exchange-footprints.ts" --out "$OUT"
status=$?
set -e

if [ -f "$OUT/download.kicad_pcb" ]; then
  log "KiCad 10.0.8: load, re-save and DRC the download, diff against the original"
  mkdir -p "$OUT/v10"
  cp "$OUT/download.kicad_pcb" "$OUT/v10/exchange-download.kicad_pcb"
  bash "$ROOT/scripts/compare/v10-check.sh" --original "$board" "$OUT/v10/exchange-download.kicad_pcb" || status=1
fi
exit "$status"
