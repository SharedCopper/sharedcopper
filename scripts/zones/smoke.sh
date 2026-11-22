#!/usr/bin/env bash
# Core-level zone test (core-harness/test/zones-smoke.mjs): draw, settings, outline, fill, unfill and a
# fill job, each shared through a server copy; all copies must converge.
#   scripts/zones/smoke.sh [board.kicad_pcb]   (default: the ESP-XB2 head test copy)
# Output: build/zones/smoke/ (report.json, log.txt, final.kicad_pcb)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
board=${1:-$ROOT/.cache/testboards/esp-xb2-head/esp-xb2-head.kicad_pcb}
OUT=$BUILD/zones/smoke
mkdir -p "$OUT"
set +e
OUT_BOARD=$OUT/final.kicad_pcb OUT=$OUT/report.json \
  node "$ROOT/core-harness/test/zones-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" \
  "$board" >"$OUT/stdout.json" 2>"$OUT/log.txt"
status=$?
set -e
grep -E "^(ok|FAIL) " "$OUT/log.txt" || tail -20 "$OUT/log.txt"
python3 -c 'import json,sys; r=json.load(open(sys.argv[1])); print("timings (ms):", json.dumps(r.get("timings")), "zones:", r.get("zones"))' "$OUT/report.json" || true
exit $status
