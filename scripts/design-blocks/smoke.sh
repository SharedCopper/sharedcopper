#!/usr/bin/env bash
# M12 e core-level test: design blocks (core-harness/test/design-blocks-smoke.mjs): made from a selection, a sheet and
# a board, drawn, and placed as items, as a linked group and as a sheet, each shared through a server copy.
#   scripts/design-blocks/smoke.sh [<name of a KiCad demo project>]   (default: complex_hierarchy)
# Output: build/design-blocks/log.txt
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
demo=${1:-complex_hierarchy}
OUT=$BUILD/design-blocks
mkdir -p "$OUT"
set +e
in_image emsdk node "$ROOT/core-harness/test/design-blocks-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" \
  "$BUILD/src/kicad/demos/$demo" "$demo.kicad_sch" >"$OUT/stdout.json" 2>"$OUT/log.txt"
status=$?
set -e
grep -E "^(ok|FAIL) " "$OUT/log.txt" || tail -20 "$OUT/log.txt"
exit $status
