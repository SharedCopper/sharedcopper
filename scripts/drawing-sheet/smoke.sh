#!/usr/bin/env bash
# M16 g core-level test: a drawing sheet as a document (core-harness/test/drawing-sheet-smoke.mjs, wks_document.h), on
# the drawing sheets KiCad ships (the pinned templates).
#
#   scripts/drawing-sheet/smoke.sh
# Output: build/drawing-sheet/smoke.txt
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/drawing-sheet
TEMPLATES=$(bash "$ROOT/scripts/templates/fetch.sh" | tail -1)
[ -d "$TEMPLATES/sheets" ] || die "missing $TEMPLATES/sheets (scripts/templates/fetch.sh)"
mkdir -p "$OUT"
status=0
in_image emsdk node "$ROOT/core-harness/test/drawing-sheet-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" \
  "$TEMPLATES/sheets" 2>"$OUT/smoke.txt" || status=1
grep -v '^ok ' "$OUT/smoke.txt" >&2 || true
exit $status
