#!/usr/bin/env bash
# M10 g core-level test: eeschema's symbol edits (core-harness/src/sch_symbol_edits.h, sch_selection.h).
#  1. scripts/project-sync/smoke.sh with scripts/sch-symbols/steps.json on three copies of each project,
#     native and wasm: design variants added, renamed, copied, described, deleted (KiCad's refusal of a
#     name that differs only in case) and undone, each person in a variant of their own; DNP and exclude
#     flags toggled on a selection in a variant and in the default; Swap, Swap Pins (refused: KiCad's
#     preference is off), Swap Pin Labels and Swap Unit Labels (KiCad's own refusals where the pins have
#     no single label); Update Symbols from Library (the project's own libraries) with the dialog's
#     defaults and with resets, undone; Change Symbols to official library symbols, a pin's alternate
#     function set and cleared, a library that does not exist (KiCad's report); Annotate with the reused
#     sheet numbering (the project setting as an op): every step converges and native == wasm.
#  2. KiCad's own BOM exports on the server copy's final files (the variants and the flags as KiCad reads
#     them from the files we save): the pristine pinned kicad-cli `sch export bom` with the same options
#     (--variant included) equals what the steps tagged "oracle" exported.
#
#   scripts/sch-symbols/smoke.sh [demos/<dir>/<name>.kicad_pcb ...]
# Output: build/sch-symbols/ (sync/: the project-sync smoke's files; oracle/; summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/sch-symbols
ORACLE=$BUILD/native/oracle-install
SRC=$BUILD/src/kicad
[ -x "$ORACLE/bin/kicad-cli" ] || die "missing $ORACLE/bin/kicad-cli (scripts/build-native.sh oracle)"
rm -rf "$OUT"
mkdir -p "$OUT/oracle"
export LC_ALL=C TZ=UTC

projects=("$@")
[ ${#projects[@]} -gt 0 ] || projects=(demos/pic_programmer/pic_programmer.kicad_pcb demos/video/video.kicad_pcb
  demos/complex_hierarchy/complex_hierarchy.kicad_pcb
  demos/kit-dev-coldfire-xilinx_5213/kit-dev-coldfire-xilinx_5213.kicad_pcb)

status=0
log "symbol edit steps (project-sync smoke)"
OUT=$OUT/sync STEPS=$ROOT/scripts/sch-symbols/steps.json \
  bash "$ROOT/scripts/project-sync/smoke.sh" "${projects[@]}" | tee "$OUT/summary.txt" || status=1

log "kicad-cli's BOM exports of the final files"
cfg=$OUT/oracle/cfg
for v in "$cfg" "$cfg/10.99"; do
  mkdir -p "$v"
  printf 'MaximumThreads=8\n' >"$v/kicad_advanced"
  printf '(fp_lib_table\n  (version 7)\n)\n' >"$v/fp-lib-table"
  printf '(sym_lib_table\n  (version 7)\n)\n' >"$v/sym-lib-table"
done
in_image native env "KICAD_CONFIG_HOME=$cfg" "LD_LIBRARY_PATH=$ORACLE/lib" python3 -I "$ROOT/scripts/fields-table/oracle.py" \
  "$ORACLE/bin/kicad-cli" "$ROOT/scripts/sch-symbols/steps.json" "$OUT/sync" "$OUT/oracle" "${projects[@]/#/$SRC/}" |
  tee -a "$OUT/summary.txt" || status=1
exit "$status"
