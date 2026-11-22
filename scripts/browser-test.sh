#!/usr/bin/env bash
# Run the KiCad web core in a module Web Worker in headless Chromium and Firefox (Playwright
# image on the build host; nothing opens on any screen), with COOP/COEP headers, on boards from
# the last scripts/compare/run.sh. Prints one JSON line per browser.
#   scripts/browser-test.sh [core-dir] [board-stem ...]
#   core-dir defaults to build/wasm/kicad/extra/core-harness (e.g. build/wasm/opt-O3 instead)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
core=${1:-$BUILD/wasm/kicad/extra/core-harness}
shift || true
boards=("$@")
[ ${#boards[@]} -gt 0 ] || boards=(pic_programmer video)
in_image playwright node "$ROOT/core-harness/test/browser/run.mjs" --core "$core" \
  --runs "$BUILD/compare/runs" --browser "${BROWSERS:-chromium,firefox}" --threads "${THREADS:-8}" \
  "${boards[@]}"
