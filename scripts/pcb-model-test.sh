#!/usr/bin/env bash
# The board's 3D model files (server/test/pcb-model-test.ts, plans/pcb-3d-export-b3d3.md) on the ESP-XB2 head board:
# its models from KiCad's 3D model library (models.lock, fetched once into .cache/models3d), KiCad's STEP exporter in
# the job worker's core with OCCT, and the same bytes every time. Nothing opens on any screen.
#
#   [MODEL_EXPORTS='{"name": {"command": "step", "options": {...}}}'] scripts/pcb-model-test.sh
# Needs the ESP-XB2 fixture in .cache/testboards/esp-xb2-import (not in git) and the wasm core with OCCT in
# build/wasm/kicad/extra/core-harness.
# Output: build/pcb-model-test/ (results.json, the files)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

board=${MODEL_BOARD:-$ROOT/.cache/testboards/esp-xb2-import/live/esp-xb2-head.kicad_pcb}
[ -f "$board" ] || die "missing the board $board"
core=$BUILD/wasm/kicad/extra/core-harness
[ -f "$core/kicad-web-core-mcad.wasm" ] || die "missing kicad-web-core-mcad in $core"
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
log "3D model test"
# MODEL_EXPORTS: JSON {file name: {command, options}} in place of the test's exports
export MODEL_EXPORTS=${MODEL_EXPORTS:-}
DOCKER_EXTRA_ARGS="${DOCKER_EXTRA_ARGS:-} -e MODEL_EXPORTS" in_image playwright node "$ROOT/server/test/pcb-model-test.ts" --core "$core" --fonts "$FONTS" --board "$board" \
  --out "$BUILD/pcb-model-test" --library "$ROOT/.cache/models3d"
