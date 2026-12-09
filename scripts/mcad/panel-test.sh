#!/usr/bin/env bash
# The MCAD panel test (docs/design/mcad-panel.md; app/test/mcad-panel.mjs): the server and two headless Chromium
# pages on a KiCad demo board; linking the SolidWorks add-in (its link code), the add-in's proposals over HTTP in
# IDX, the badge and the merged card on both pages, a stale change skipped, Preview, Apply with one unchecked (one
# group, one Ctrl+Z), the other page's notice, Reject all, the sync log, Unlink; desktop and phone screenshots.
#
#   scripts/mcad/panel-test.sh [demos/<dir>/<name>.kicad_pcb]      (default: pic_programmer)
# Needs the wasm core (build-kicad-wasm.sh build kicad-web-core). Output: build/mcad/panel/ (results.json, *.png)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/mcad/panel
CORE=$BUILD/wasm/kicad/extra/core-harness
[ -e "$CORE/kicad-web-core.mjs" ] || die "missing $CORE/kicad-web-core.mjs"
pcb=$BUILD/src/kicad/${1:-demos/pic_programmer/pic_programmer.kicad_pcb}
[ -f "$pcb" ] || die "missing $pcb"

log "building the app"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
rm -rf "$OUT"
mkdir -p "$OUT"
log "MCAD panel test"
in_image playwright node "$ROOT/app/test/mcad-panel.mjs" --server "$ROOT/server/src/main.ts" --core "$CORE" --fonts "$FONTS" \
  --app "$ROOT/app/dist" --board "$pcb" --out "$OUT"
