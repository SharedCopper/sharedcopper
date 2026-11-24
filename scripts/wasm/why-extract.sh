#!/usr/bin/env bash
# Debug helper (emsdk image): re-run the wasm link of core-harness.js with --why-extract, to see
# which reference pulled each archive member into the link. Output: build/wasm/why-extract.txt.
#   in_image emsdk bash scripts/wasm/why-extract.sh
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
B=$BUILD/wasm/kicad
cmd=$(ninja -C "$B" -t commands extra/core-harness/core-harness.js | tail -1)
cd "$B"
# The command is ": && em++ ... && :"; put the flag right after em++.
cmd=${cmd/em++ /em++ -Wl,--why-extract=$BUILD/wasm/why-extract.txt }
eval "$cmd" >"$BUILD/wasm/why-extract.log" 2>&1 || true
wc -l "$BUILD/wasm/why-extract.txt"
