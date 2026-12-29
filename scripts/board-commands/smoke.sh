#!/usr/bin/env bash
# Core-level test of the board's commands on selected items (core-harness/test/board-commands-smoke.mjs; KiCad patches
# 0178 and 0179): Mirror, Swap, Modify Shapes, Create from Selection, Break Track, and the Select and Unroute commands,
# each shared through a second copy and undone. Then the pristine kicad-cli saves the board they changed: ours, ids aside.
#   scripts/board-commands/smoke.sh
# Output: build/board-commands/ (report.json, log.txt, resave/)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
OUT=$BUILD/board-commands
ORACLE=$BUILD/native/oracle-install
[ -x "$ORACLE/bin/kicad-cli" ] || die "missing $ORACLE/bin/kicad-cli (scripts/build-native.sh oracle)"
mkdir -p "$OUT/resave"
rm -f "$OUT/final.kicad_pcb"
status=0
in_image emsdk env "OUT=$OUT/report.json" "OUT_BOARD=$OUT/final.kicad_pcb" node "$ROOT/core-harness/test/board-commands-smoke.mjs" \
  "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" >"$OUT/stdout.json" 2>"$OUT/log.txt" || status=1
grep -E "^(ok|FAIL) |checks passed" "$OUT/log.txt" || tail -20 "$OUT/log.txt"

FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
cp "$OUT/final.kicad_pcb" "$OUT/resave/final.kicad_pcb"
in_image native env "KICAD_STOCK_DATA_HOME=$ORACLE/share/kicad" "FONTCONFIG_FILE=$FONTS/fonts.conf" \
  "LD_LIBRARY_PATH=$ORACLE/lib" "KICAD_CONFIG_HOME=$OUT/resave/cfg" \
  "$ORACLE/bin/kicad-cli" pcb upgrade --force "$OUT/resave/final.kicad_pcb" >/dev/null || status=1
if diff <(grep -v '(uuid ' "$OUT/final.kicad_pcb") <(grep -v '(uuid ' "$OUT/resave/final.kicad_pcb") >"$OUT/resave/diff.txt"; then
  echo "kicad-cli's save is ours"
else
  echo "FAIL kicad-cli's save differs"
  head -20 "$OUT/resave/diff.txt"
  status=1
fi
exit $status
