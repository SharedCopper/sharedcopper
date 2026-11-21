#!/usr/bin/env bash
# Build the wasm32 dependencies (scripts/wasm/deps.sh) inside the pinned emsdk image.
#   scripts/build-deps-wasm.sh [dep...]
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
timed deps-wasm in_image emsdk bash scripts/wasm/deps.sh "$@"
