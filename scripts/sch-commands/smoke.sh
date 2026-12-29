#!/usr/bin/env bash
# Core-level test of the schematic menu commands (core-harness/test/sch-commands-smoke.mjs): align, justify, tables,
# wires, sheet pins, Paste Special, and repeat, each shared through a server copy, and loaded again from what they
# save.
#   scripts/sch-commands/smoke.sh [<name of a KiCad demo project>]   (default: complex_hierarchy)
# Output: build/sch-commands/log.txt
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
demo=${1:-complex_hierarchy}
OUT=$BUILD/sch-commands
mkdir -p "$OUT"
set +e
in_image emsdk node "$ROOT/core-harness/test/sch-commands-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" \
  "$BUILD/src/kicad/demos/$demo" "$demo.kicad_sch" >"$OUT/stdout.json" 2>"$OUT/log.txt"
status=$?
set -e
grep -E "^(ok|FAIL) " "$OUT/log.txt" || tail -20 "$OUT/log.txt"
exit $status
