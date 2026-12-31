#!/usr/bin/env bash
# Core-level test of the router's settings, Optimize Tracks, and Spread Tracks (core-harness/test/router-tracks-smoke.mjs),
# on a board of its own.
#   scripts/router-tracks/smoke.sh
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
in_image emsdk node "$ROOT/core-harness/test/router-tracks-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs"
