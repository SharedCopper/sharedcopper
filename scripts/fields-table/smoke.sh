#!/usr/bin/env bash
# M10 c core-level test: the Symbol Fields Table and BOM export (core-harness/src/sch_fields_table.h).
#  1. scripts/project-sync/smoke.sh with scripts/fields-table/steps.json on three copies of each project,
#     native and wasm: kicad-cli's BOM exports (presets, format presets, its own options, the legacy XML),
#     the table opened, edited (bulk edits of grouped rows, a new field, DNP and exclude flags) and
#     applied as one op group while another copy's table has pending edits, undo, the view's actions
#     (grouping, sorting, filter, scope, expanding a group) and KiCad's refusals, the project's own
#     presets saved (one op each) and used, undone: every step converges and native == wasm.
#  2. KiCad's own exports on the same inputs: the pristine pinned kicad-cli (`sch export bom` with the
#     same options, `sch export python-bom`) on the projects as uploaded and on the server copy's final
#     files equals what the steps tagged "oracle" exported.
#
#   scripts/fields-table/smoke.sh [demos/<dir>/<name>.kicad_pcb ...]
# Output: build/fields-table/ (sync/: the project-sync smoke's files; oracle/; summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/fields-table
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
log "Symbol Fields Table and BOM steps (project-sync smoke)"
OUT=$OUT/sync STEPS=$ROOT/scripts/fields-table/steps.json \
  bash "$ROOT/scripts/project-sync/smoke.sh" "${projects[@]}" | tee "$OUT/summary.txt" || status=1

log "kicad-cli's BOM exports on the same inputs"
cfg=$OUT/oracle/cfg
for v in "$cfg" "$cfg/10.99"; do
  mkdir -p "$v"
  printf 'MaximumThreads=8\n' >"$v/kicad_advanced"
  printf '(fp_lib_table\n  (version 7)\n)\n' >"$v/fp-lib-table"
  printf '(sym_lib_table\n  (version 7)\n)\n' >"$v/sym-lib-table"
done
in_image native env "KICAD_CONFIG_HOME=$cfg" "LD_LIBRARY_PATH=$ORACLE/lib" python3 -I "$ROOT/scripts/fields-table/oracle.py" \
  "$ORACLE/bin/kicad-cli" "$ROOT/scripts/fields-table/steps.json" "$OUT/sync" "$OUT/oracle" "${projects[@]/#/$SRC/}" |
  tee -a "$OUT/summary.txt" || status=1
exit "$status"
