#!/usr/bin/env bash
# The simulator's engine, up to date: build/wasm/spice/ngspice.{mjs,wasm} (scripts/wasm/spice.sh, which compiles only what
# changed). Whatever builds the app needs it, several at a time too.
#   scripts/spice-engine.sh
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
mkdir -p "$BUILD/wasm"
exec 8>"$BUILD/wasm/spice.lock"
flock 8
bash "$ROOT/scripts/fetch-ngspice.sh"
in_image emsdk bash "$ROOT/scripts/wasm/spice.sh"
