#!/usr/bin/env bash
# Core-level test of what is drawn on a sheet and of its points (core-harness/test/sch-shapes-smoke.mjs): shapes, text
# boxes, tables, and images, each shared through a server copy, and loaded again from what they save.
#   scripts/sch-shapes/smoke.sh [<name of a KiCad demo project>]   (default: complex_hierarchy)
# Output: build/sch-shapes/log.txt
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
demo=${1:-complex_hierarchy}
OUT=$BUILD/sch-shapes
mkdir -p "$OUT"
set +e
in_image emsdk node "$ROOT/core-harness/test/sch-shapes-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" \
  "$BUILD/src/kicad/demos/$demo" "$demo.kicad_sch" >"$OUT/stdout.json" 2>"$OUT/log.txt"
status=$?
set -e
grep -E "^(ok|FAIL) " "$OUT/log.txt" || tail -20 "$OUT/log.txt"
exit $status
