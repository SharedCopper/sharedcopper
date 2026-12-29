#!/usr/bin/env bash
# M12 e core-level test: groups on a sheet (core-harness/test/sch-groups-smoke.mjs): made, changed, entered, moved,
# copied, nested, taken apart and undone, each shared through a server copy, and loaded again from what they save.
#   scripts/sch-groups/smoke.sh [<name of a KiCad demo project>]   (default: complex_hierarchy)
# Output: build/sch-groups/log.txt
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
demo=${1:-complex_hierarchy}
OUT=$BUILD/sch-groups
mkdir -p "$OUT"
set +e
in_image emsdk node "$ROOT/core-harness/test/sch-groups-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" \
  "$BUILD/src/kicad/demos/$demo" "$demo.kicad_sch" >"$OUT/stdout.json" 2>"$OUT/log.txt"
status=$?
set -e
grep -E "^(ok|FAIL) " "$OUT/log.txt" || tail -20 "$OUT/log.txt"
exit $status
