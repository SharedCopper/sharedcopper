#!/usr/bin/env bash
# Moving items on a board, end to end (app/test/board-moves.mjs): M, Move with Reference, Move Individually, Pack and
# Move, Get and Move Footprint, Mirror About a Line, Copy with Reference, Set Offset Between Points, and what moves snap
# to, through the document server (data dir) and headless Chromium pages in the Playwright image. Nothing opens on any
# screen.
#
#   scripts/board-moves-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/board-moves-test/<renderer>/ (results-<renderer>.json, screenshots, the data dir)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
renderers=("$@")
[ ${#renderers[@]} -gt 0 ] || renderers=(cairo)
CORE=$BUILD/wasm/kicad/extra/core-harness
log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
status=0
for r in "${renderers[@]}"; do
  log "Board moves test ($r)"
  in_image playwright node "$ROOT/app/test/board-moves.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$CORE" --fonts "$FONTS" --app "$ROOT/app/dist" \
    --out "$BUILD/board-moves-test/$r" --renderer "$r" || status=1
done
exit $status
