#!/usr/bin/env bash
# M13 end to end: the server's 3D models (server/test/model-glb-test.ts, no core), then the board in 3D
# (app/test/view3d.mjs) through the document server (data dir) and headless Chromium pages in the Playwright image, WebGL
# in software: what is drawn, the keys, picking, everyone's edits, Split, a reload, a phone, a board alone. The models
# are the test's own; nothing is fetched. Nothing opens on any screen.
#
#   [ONLY=<regex of steps>] scripts/view3d-test.sh
# Output: build/view3d-test/ (results.json, screenshots, the data dir)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
DEMOS=$BUILD/src/kicad/demos
[ -d "$DEMOS/complex_hierarchy" ] || die "missing $DEMOS (scripts/fetch-kicad.sh)"
log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
status=0
log "3D models"
in_image playwright node --test "$ROOT/server/test/model-glb-test.ts" >&2 || status=1
log "3D view"
in_image playwright node "$ROOT/app/test/view3d.mjs" --server "$ROOT/server/src/main.ts" \
  --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --app "$ROOT/app/dist" --demos "$DEMOS" \
  --out "$BUILD/view3d-test" --only "${ONLY:-}" || status=1
exit $status
