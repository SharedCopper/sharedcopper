#!/usr/bin/env bash
# Draw > Board Information, end to end (app/test/board-tables.mjs): a drill chart, a drill map, a stackup table, and the
# board's characteristics, their properties, and the drill symbols, with two people through the document server
# (data dir) and headless Chromium pages in the Playwright image. Nothing opens on any screen.
#
#   scripts/board-tables-test.sh [cairo|webgpu ...]    (default: cairo)
# Output: build/board-tables-test/<renderer>/ (results-<renderer>.json, screenshots, the data dir)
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
  log "Board tables test ($r)"
  in_image playwright node "$ROOT/app/test/board-tables.mjs" --server "$ROOT/server/src/main.ts" \
    --core "$CORE" --fonts "$FONTS" --app "$ROOT/app/dist" \
    --out "$BUILD/board-tables-test/$r" --renderer "$r" || status=1
done
exit $status
