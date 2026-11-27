#!/usr/bin/env bash
# M10 d core-level test: Schematic Setup as project-settings ops (core-harness/src/sch_setup.h).
#  1. scripts/project-sync/smoke.sh with scripts/sch-setup/steps.json on three copies of each project,
#     native and wasm: Formatting, Violation Severity, Pin Conflicts Map, Compare Symbol with Library,
#     Field Name Templates and Annotation changed (KiCad's refusals: a connection grid under 25 mils, a
#     text size out of its range, an unknown severity, a mandatory or repeated field name); undo and redo
#     put back only what the op changed; two people changing one page at once both keep theirs (the
#     server's per-value merge); Annotate's order and numbering join its op group as the project's:
#     every step converges, every copy holds the same Setup, native == wasm. M10 d2: Net Classes and Text
#     Variables changed on the schematic and the board at once (every copy's board holds what its schematic
#     holds; KiCad's refusals: a class name in use, the Default removed, an empty variable name), Bus Alias
#     Definitions, Embedded Files (two added, the bytes read back, one removed and put back, fonts on), Net
#     Chains (potential chains committed, a class and a colour, a rename, a delete, an invalid name refused).
#  2. KiCad reading the result (scripts/sch-setup/oracle.py): the server copy's project file holds every
#     page under KiCad's own keys, its root sheet file the net chains and embedded files, the pristine pinned
#     kicad-cli's XML netlist gives every net the class ours does (the new class's pattern took effect) and
#     its ERC on the final files equals our core's (and differs from the original's: the severities and the
#     pin map took effect).
#
#   scripts/sch-setup/smoke.sh [demos/<dir>/<name>.kicad_pcb ...]
# Output: build/sch-setup/ (sync/: the project-sync smoke's files; oracle/; summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/sch-setup
ORACLE=$BUILD/native/oracle-install
NATIVE=$BUILD/native/core/extra/core-harness/core-harness
SRC=$BUILD/src/kicad
[ -x "$ORACLE/bin/kicad-cli" ] || die "missing $ORACLE/bin/kicad-cli (scripts/build-native.sh oracle)"
[ -x "$NATIVE" ] || die "missing $NATIVE (scripts/build-native.sh harness)"
rm -rf "$OUT"
mkdir -p "$OUT/oracle"
export LC_ALL=C TZ=UTC

projects=("$@")
[ ${#projects[@]} -gt 0 ] || projects=(demos/pic_programmer/pic_programmer.kicad_pcb demos/video/video.kicad_pcb
  demos/complex_hierarchy/complex_hierarchy.kicad_pcb
  demos/kit-dev-coldfire-xilinx_5213/kit-dev-coldfire-xilinx_5213.kicad_pcb)

status=0
log "Schematic Setup steps (project-sync smoke)"
OUT=$OUT/sync STEPS=$ROOT/scripts/sch-setup/steps.json \
  bash "$ROOT/scripts/project-sync/smoke.sh" "${projects[@]}" | tee "$OUT/summary.txt" || status=1

log "KiCad reading the final files: the project file, kicad-cli's ERC"
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
in_image native env "KICAD_STOCK_DATA_HOME=$ORACLE/share/kicad" "FONTCONFIG_FILE=$FONTS/fonts.conf" \
  "KICAD_WEB_FONT_DIRS=$FONTS" python3 -I "$ROOT/scripts/sch-setup/oracle.py" \
  "$ORACLE/bin/kicad-cli" "$ORACLE/lib" "$NATIVE" "$OUT/sync" "$OUT/oracle" "${projects[@]/#/$SRC/}" |
  tee -a "$OUT/summary.txt" || status=1
exit "$status"
