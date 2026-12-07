#!/usr/bin/env bash
# The git renders' 3D views (server/test/pcb-render-test.ts, plans/pcb-iso-renders.md) on the ESP-XB2 head board:
# its models from KiCad's 3D model library (models.lock, fetched once into .cache/models3d), KiCad's raytracer in the
# job worker's core, and the same bytes every time. Nothing opens on any screen.
#
#   [RENDER_VIEWS='{"name": {pcb render's options}}'] scripts/pcb-render-test.sh
# Needs the ESP-XB2 fixture in .cache/testboards/esp-xb2-import (not in git) and the wasm core and models module in
# build/wasm/kicad/extra/core-harness.
# Output: build/pcb-render-test/ (results.json, the PNGs)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

board=${RENDER_BOARD:-$ROOT/.cache/testboards/esp-xb2-import/live/esp-xb2-head.kicad_pcb}
[ -f "$board" ] || die "missing the board $board"
core=$BUILD/wasm/kicad/extra/core-harness
for m in kicad-web-core kicad-web-models; do
  [ -f "$core/$m.wasm" ] || die "missing $m in $core"
done
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
log "3D render test"
# RENDER_VIEWS: JSON {view: pcb render's options} in place of the test's views (to try cameras)
export RENDER_VIEWS=${RENDER_VIEWS:-}
DOCKER_EXTRA_ARGS="${DOCKER_EXTRA_ARGS:-} -e RENDER_VIEWS" in_image playwright node "$ROOT/server/test/pcb-render-test.ts" --core "$core" --fonts "$FONTS" --board "$board" \
  --out "$BUILD/pcb-render-test" --library "$ROOT/.cache/models3d"
