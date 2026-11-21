#!/usr/bin/env bash
# Run the wasm core-harness CLI under Node inside the emsdk image:  wasm-cli.sh <args...>
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
exec node "$BUILD/wasm/kicad/extra/core-harness/core-harness.js" "$@"
