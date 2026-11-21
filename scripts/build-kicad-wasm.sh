#!/usr/bin/env bash
# Fetch + patch KiCad, then configure/build its core for wasm32 inside the emsdk image.
#   scripts/build-kicad-wasm.sh [configure | build [target...] | status]
# Logs: build/logs/kicad-<action>.log; wall times: build/logs/timings.log.
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

bash "$ROOT/scripts/fetch-kicad.sh"
action=${1:-build}
mkdir -p "$LOGS"
set +e
timed "kicad-$action${2:+-$2}" in_image emsdk bash scripts/wasm/kicad.sh "$@" 2>&1 | tee "$LOGS/kicad-$action.log"
status=${PIPESTATUS[0]}
exit "$status"
