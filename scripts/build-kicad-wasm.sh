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

# The build must never reach the network (an Emscripten port download means a stray -sUSE_*).
if grep -q "retrieving port" "$LOGS/kicad-$action.log"; then
  echo "error: the build downloaded an Emscripten port:" >&2
  grep "retrieving port" "$LOGS/kicad-$action.log" >&2
  exit 1
fi
# The PCB Calculator's module, beside the core's (some seconds), the simulator's engine (some minutes the first time), and
# Python for plugins (a download)
if [ "$status" = 0 ] && [ "$action" = build ]; then
  in_image emsdk bash scripts/wasm/calc.sh
  bash "$ROOT/scripts/fetch-ngspice.sh"
  in_image emsdk bash scripts/wasm/spice.sh
  bash "$ROOT/scripts/fetch-python.sh"
fi
exit "$status"
