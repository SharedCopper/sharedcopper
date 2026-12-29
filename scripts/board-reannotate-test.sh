#!/usr/bin/env bash
# Reannotate by Position, end to end (app/test/board-reannotate.mjs): the board of KiCad's pic_programmer demo renumbered
# with its schematic following, undo and redo from either side, with two people through the document server (data dir)
# and headless Chromium pages in the Playwright image. Nothing opens on any screen.
#
#   scripts/board-reannotate-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/board-reannotate-test/<renderer>/ (results-<renderer>.json, screenshots, the data dir)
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
  log "Reannotate by Position test ($r)"
  in_image playwright node "$ROOT/app/test/board-reannotate.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$CORE" --fonts "$FONTS" --app "$ROOT/app/dist" --demos "$BUILD/src/kicad/demos" \
    --out "$BUILD/board-reannotate-test/$r" --renderer "$r" || status=1
done
exit $status
