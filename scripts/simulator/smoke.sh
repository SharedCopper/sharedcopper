#!/usr/bin/env bash
# The simulator's engine (core-harness/test/spice-smoke.mjs), and KiCad's simulation demos and the schematics of its own
# SPICE tests, from the sheet to the curves, against the native ngspice's results (simulation-smoke.mjs; what to compare
# with is core-harness/test/simulation-expected.json).
# Output: build/spice-smoke/, build/simulation-smoke/
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
symlib=$(bash "$ROOT/scripts/symlib/fetch.sh" | tail -1)
engine=$BUILD/wasm/spice/ngspice.mjs
[ -f "$engine" ] || { bash "$ROOT/scripts/fetch-ngspice.sh" && in_image emsdk bash "$ROOT/scripts/wasm/spice.sh"; } >&2
status=0
in_image emsdk node "$ROOT/core-harness/test/spice-smoke.mjs" --engine "$engine" --out "$BUILD/spice-smoke" || status=1
mkdir -p "$BUILD/simulation-smoke"
in_image emsdk node "$ROOT/core-harness/test/simulation-smoke.mjs" --engine "$engine" \
  --core "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" --stock "$symlib" --out "$BUILD/simulation-smoke" \
  "$BUILD/src/kicad/demos/simulation" "$BUILD/src/kicad/qa/data/eeschema/spice_netlists" \
  2>"$BUILD/simulation-smoke/stderr.txt" | grep -E "^(ok|FAIL) |passed" || status=1
exit $status
