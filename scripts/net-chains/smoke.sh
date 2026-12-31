#!/usr/bin/env bash
# Net chains on a schematic and its board, under Node (core-harness/test/net-chains-smoke.mjs).
#
#   scripts/net-chains/smoke.sh
# Output: build/net-chains/log.txt
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
demo=pic_programmer
OUT=$BUILD/net-chains
mkdir -p "$OUT"
set +e
in_image emsdk node "$ROOT/core-harness/test/net-chains-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" \
  "$BUILD/src/kicad/demos/$demo" "$demo.kicad_sch" >"$OUT/log.txt" 2>&1
status=$?
set -e
grep -E "^(ok|FAIL) " "$OUT/log.txt" || tail -20 "$OUT/log.txt"
exit $status
