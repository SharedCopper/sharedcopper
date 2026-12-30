#!/usr/bin/env bash
# The engine modules start and open KiCad's demo projects without an assertion or an error
# (core-harness/test/asserts-smoke.mjs).
#   scripts/asserts/smoke.sh
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
in_image emsdk node "$ROOT/core-harness/test/asserts-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness" "$BUILD/src/kicad/demos"
