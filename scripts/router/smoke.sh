#!/usr/bin/env bash
# Core-level router test (core-harness/test/router-smoke.mjs): routes, a via, shove, cancel and a
# router drag on a real board, each shared through a server copy; all copies must converge. Then a
# project-file op (a new net class, presets) received live and its net routed at once (issue #1).
#   scripts/router/smoke.sh [board.kicad_pcb]   (default: the ESP-XB2 head test copy)
# Output: build/router/smoke/ (report.json, log, final board)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
board=${1:-$ROOT/.cache/testboards/esp-xb2-head/esp-xb2-head.kicad_pcb}
OUT=$BUILD/router/smoke
mkdir -p "$OUT"
set +e
OUT_BOARD=$OUT/final.kicad_pcb OUT=$OUT/report.json \
  node "$ROOT/core-harness/test/router-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" \
  "$board" >"$OUT/stdout.json" 2>"$OUT/log.txt"
status=$?
set -e
cat "$OUT/log.txt"
python3 - "$OUT/report.json" <<'EOF' || true
import json, sys
r = json.load(open(sys.argv[1]))
print("timings (ms):", json.dumps(r.get("timings")))
for x in r.get("routes", []): print("route:", json.dumps(x))
print("drag:", json.dumps(r.get("drag")))
EOF
exit $status
