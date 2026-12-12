#!/usr/bin/env bash
# A project's own footprint libraries (${KIPRJMOD} rows of its fp-lib-table) in a core holding several projects,
# loaded as a page loads them (core-harness/test/project-libs-smoke.mjs), on KiCad demos whose schematics use
# their project libraries.
#
#   scripts/project-libs-test.sh
# Needs build/src/kicad (scripts/fetch-kicad.sh) and the wasm core (scripts/build-kicad-wasm.sh, or
# scripts/core-image.sh).
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
DEMOS=$BUILD/src/kicad/demos
CORE=$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs
for f in "$DEMOS" "$CORE"; do [ -e "$f" ] || die "missing $f"; done
in_image emsdk node "$ROOT/core-harness/test/project-libs-smoke.mjs" "$CORE" \
  "$DEMOS/pic_programmer" "$DEMOS/interf_u" "$DEMOS/ecc83:ecc83-pp" "$DEMOS/kit-dev-coldfire-xilinx_5213" \
  "$DEMOS/video" "$DEMOS/cm5_minima:CM5_MINIMA_3"
