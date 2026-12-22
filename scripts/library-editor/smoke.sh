#!/usr/bin/env bash
# M12 b and c core-level test: a library as a document, symbols (core-harness/src/sym_library.h, `core-harness lib`) or
# footprints (fp_library.h, `core-harness fplib`), native and wasm, on libraries from KiCad's demos and QA data, and two
# of KiCad's official ones as folders.
#  1. Two clients and the server edit one library (steps.py and fp_steps.py make a script for each): symbols or
#     footprints added, duplicated, renamed, derived, and deleted, items changed, undo and redo, and what the editor
#     refuses. After each step every copy, and one opened from the save, is the same document (library_script.h);
#     native == wasm.
#  2. The library written without an edit is what the pristine pinned kicad-cli writes when it upgrades the same
#     library, and kicad-cli reads the edited one and writes the same files.
#  3. Exported for KiCad 10.0, a real KiCad 10.0.8 opens it and writes the same files
#     (but for its version, and units with nothing in them, which it leaves out).
#
#   scripts/library-editor/smoke.sh [symbols | footprints]
# Output: build/library-editor/ or build/footprint-editor/ (libs/ and scripts/: the inputs; <side>/<library>/: result.json, now/, v10/;
#   oracle/ and kicad10/: as KiCad wrote them; summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

HERE=$ROOT/scripts/library-editor
KIND=${1:-symbols}
case $KIND in
symbols) OUT=$BUILD/library-editor ;;
footprints) OUT=$BUILD/footprint-editor ;;
*) die "usage: smoke.sh [symbols | footprints]" ;;
esac
NATIVE=$BUILD/native/core/extra/core-harness/core-harness
WASM=$BUILD/wasm/kicad/extra/core-harness/core-harness.js
ORACLE=$BUILD/native/oracle-install
KICAD=$BUILD/src/kicad
for f in "$NATIVE" "$WASM" "$KICAD/demos" "$KICAD/qa/data"; do [ -e "$f" ] || die "missing $f"; done
[ -x "$ORACLE/bin/kicad-cli" ] || die "missing $ORACLE/bin/kicad-cli (scripts/build-native.sh oracle)"
if [ "$KIND" = symbols ]; then
  STEPS=steps.py
  OFFICIAL=$(bash "$ROOT/scripts/symlib/fetch.sh" | tail -1)
else
  STEPS=fp_steps.py
  OFFICIAL=$(bash "$ROOT/scripts/fplib/fetch.sh" | tail -1)
fi
rm -rf "$OUT"
mkdir -p "$OUT"
export LC_ALL=C TZ=UTC

log "the libraries and their edits"
python3 -I "$HERE/$STEPS" "$KICAD" "$OFFICIAL" "$OUT"

config() { # dir
  local v
  for v in "$1" "$1/10.99" "$1/10.0"; do
    mkdir -p "$v"
    printf '(fp_lib_table\n  (version 7)\n)\n' >"$v/fp-lib-table"
    printf '(sym_lib_table\n  (version 7)\n)\n' >"$v/sym-lib-table"
  done
}
for side in native wasm oracle kicad10; do config "$OUT/cfg/$side"; done

status=0
log "editing them, native and wasm"
pids=()
in_image native env "KICAD_CONFIG_HOME=$OUT/cfg/native" bash "$HERE/edit.sh" "$KIND" "$OUT" native "$NATIVE" & pids+=($!)
in_image emsdk env "KICAD_CONFIG_HOME=$OUT/cfg/wasm" bash "$HERE/edit.sh" "$KIND" "$OUT" wasm node "$WASM" & pids+=($!)
for pid in "${pids[@]}"; do wait "$pid" || status=1; done

log "KiCad reading and writing them"
python3 -I "$HERE/check.py" inputs "$OUT"
pids=()
in_image native env "KICAD_CONFIG_HOME=$OUT/cfg/oracle" "KICAD_STOCK_DATA_HOME=$ORACLE/share/kicad" "LD_LIBRARY_PATH=$ORACLE/lib" \
  bash "$HERE/upgrade.sh" "$KIND" "$OUT/oracle" "$ORACLE/bin/kicad-cli" & pids+=($!)
in_image kicad10 env "KICAD_CONFIG_HOME=$OUT/cfg/kicad10" bash "$HERE/upgrade.sh" "$KIND" "$OUT/kicad10" kicad-cli & pids+=($!)
for pid in "${pids[@]}"; do wait "$pid" || status=1; done

python3 -I "$HERE/check.py" check "$OUT" | tee "$OUT/summary.txt" || status=1
exit "$status"
