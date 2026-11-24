#!/usr/bin/env bash
# Decoupling links (plans/decoupling-links.md) under collaboration (app/test/decoupling.mjs): the
# suggester's unit tests (bun), then server + two headless Chromium clients in the Playwright image on
# a KiCad demo project with its schematics: suggest from the schematic, links drawn, following a drag,
# the inspector's field, undo. Nothing opens on any screen.
#
#   scripts/decoupling-test.sh [demo-dir expected-pairs]
#   (default: KiCad's kit-dev-coldfire-xilinx_5213 demo; pairs "C203=U202,..." D1 must suggest)
# Output: build/decoupling/e2e/<board>/ (results.json, screenshots, journal/)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

demo=${1:-$BUILD/src/kicad/demos/kit-dev-coldfire-xilinx_5213}
expect=${2:-C203=U202,C208=U203,C216=U204,C219=U205,C301=U301,C311=U301}
board=$(ls "$demo"/*.kicad_pcb | grep -v unrouted | head -1)
[ -f "$board" ] || die "no board in $demo"

log "unit tests: schematic reader and suggester"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run test >&2)

log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)

name=$(basename "$board" .kicad_pcb)
OUT=$BUILD/decoupling/e2e/$name
rm -rf "$OUT"
mkdir -p "$OUT"
log "decoupling test on $name"
in_image playwright node "$ROOT/app/test/decoupling.mjs" --server "$ROOT/server/src/main.ts" \
  --core "$BUILD/wasm/kicad/extra/core-harness" --fonts "$FONTS" --app "$ROOT/app/dist" \
  --board "$board" --sch "$demo" --expect "$expect" --out "$OUT"
