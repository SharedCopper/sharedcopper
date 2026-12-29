#!/usr/bin/env bash
# The board's commands on what is selected, end to end (app/test/board-commands.mjs): the right-click menu's Select,
# Routing, Modify Shapes, and Create from Selection, Mirror, and Swap, with their dialogs and keys, through the document
# server (data dir) and headless Chromium pages in the Playwright image. Nothing opens on any screen.
#
#   scripts/board-commands-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/board-commands-test/<renderer>/ (results-<renderer>.json, screenshots, the data dir)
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
  log "Board commands test ($r)"
  in_image playwright node "$ROOT/app/test/board-commands.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$CORE" --fonts "$FONTS" --app "$ROOT/app/dist" \
    --out "$BUILD/board-commands-test/$r" --renderer "$r" || status=1
done
exit $status
