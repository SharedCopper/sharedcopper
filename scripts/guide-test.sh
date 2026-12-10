#!/usr/bin/env bash
# The user guide and contextual help in the real app (app/test/guide.mjs; plans/app-docs.md): /docs and its pages,
# the not-found page, phone width and dark mode, the editors' ? shortcut overlay and help links. Server + headless
# Chromium in the Playwright image; nothing opens on any screen.
#
#   scripts/guide-test.sh [board.kicad_pcb]   (default: the ESP-XB2 head test copy)
#   env: CORE (the core's build dir; default this checkout's build/wasm/kicad/extra/core-harness)
# Output: build/guide/ (results.json, screenshots, server.log)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

board=${1:-$ROOT/.cache/testboards/esp-xb2-head/esp-xb2-head.kicad_pcb}
[ -f "$board" ] || die "missing $board"
OUT=$BUILD/guide
rm -rf "$OUT"
mkdir -p "$OUT"

log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)

log "guide and help test"
in_image playwright node "$ROOT/app/test/guide.mjs" --server "$ROOT/server/src/main.ts" \
  --core "${CORE:-$BUILD/wasm/kicad/extra/core-harness}" --fonts "$FONTS" --app "$ROOT/app/dist" \
  --board "$board" --out "$OUT"
