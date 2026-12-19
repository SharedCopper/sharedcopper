#!/usr/bin/env bash
# M10 a: SharedCopper's Update PCB from Schematic vs KiCad's own on the same inputs. KiCad's side is the
# pristine pinned kicad-cli (`oracle`) as a headless IPC API server: the schematic's netlist
# (`kicad-cli sch export netlist --format kicadsexpr`) imported into the board with the API's
# ImportNetlist (BOARD_NETLIST_UPDATER with HEADLESS_PCB_CONTEXT, KiCad's own headless Update PCB),
# then SaveDocument. Ours is the native harness (`core-harness project sync`, one updatePcb step).
# Before both, a value and a footprint assignment are changed in the schematic so there is something
# to update. The boards are compared footprint by footprint (library id, value, side, position,
# rotation, fields, pad nets, attributes) and by their net names (scripts/project-sync/compare.py).
#
#   scripts/project-sync/oracle.sh <libroot> [demos/<dir>/<name>.kicad_pcb ...]
# (libroot: the official libraries as .pretty folders, as smoke.sh unpacks them.)
# Output: build/project-sync/oracle/<name>/ and build/project-sync/oracle/summary.txt
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

LIBROOT=$1
shift
SRC=$BUILD/src/kicad
OUT=$BUILD/project-sync/oracle
ORACLE=$BUILD/native/oracle-install
NATIVE=$BUILD/native/core/extra/core-harness/core-harness
projects=("$@")
[ ${#projects[@]} -gt 0 ] || projects=(demos/pic_programmer/pic_programmer.kicad_pcb demos/video/video.kicad_pcb
  demos/complex_hierarchy/complex_hierarchy.kicad_pcb)
[ -x "$ORACLE/bin/kicad-cli" ] || die "missing $ORACLE/bin/kicad-cli (scripts/build-native.sh oracle)"
rm -rf "$OUT"
mkdir -p "$OUT"
export LC_ALL=C TZ=UTC

# KiCad's global footprint table names the official libraries where SharedCopper's page has them, and so does its
# variable for them, as an install sets it (a project's table may name them through an older version's: video's)
cfg=$OUT/cfg
for v in "$cfg" "$cfg/10.99"; do
  mkdir -p "$v"
  printf 'MaximumThreads=8\n' >"$v/kicad_advanced"
  {
    printf '(fp_lib_table\n  (version 7)\n'
    for d in "$LIBROOT"/*.pretty; do
      printf '  (lib (name "%s")(type "KiCad")(uri "%s")(options "")(descr ""))\n' "$(basename "$d" .pretty)" "$d"
    done
    printf ')\n'
  } >"$v/fp-lib-table"
  printf '(sym_lib_table\n  (version 7)\n)\n' >"$v/sym-lib-table"
done
ocli() { in_image native env "KICAD_CONFIG_HOME=$cfg" "KICAD10_FOOTPRINT_DIR=$LIBROOT" "LD_LIBRARY_PATH=$ORACLE/lib" "$ORACLE/bin/kicad-cli" "$@"; }

status=0
for pcb in "${projects[@]}"; do
  name=$(basename "$pcb" .kicad_pcb)
  d=$OUT/$name
  mkdir -p "$d/kicad" "$d/ours"
  cp -r "$(dirname "$SRC/$pcb")/." "$d/kicad/"
  # The schematic change both sides update from: the last placed symbol's value, and the last
  # non-empty footprint assignment (in the root sheet)
  python3 -I - "$d/kicad/$name.kicad_sch" <<'EOF'
import re, sys
p = sys.argv[1]
s = open(p, encoding="utf-8").read()
body = s.index("(lib_symbols")
end = s.index("\n\t)", body)  # the end of lib_symbols (one tab deep)
vals = [m for m in re.finditer(r'\(property "Value" "([^"]*)"', s) if m.start() > end]
fps = [m for m in re.finditer(r'\(property "Footprint" "([^"]+)"', s) if m.start() > end]
if vals:
    m = vals[-1]
    s = s[:m.start(1)] + "M10-ORACLE" + s[m.end(1):]
if fps:
    m = [f for f in re.finditer(r'\(property "Footprint" "([^"]+)"', s) if f.start() > end][-2 if len(fps) > 1 else -1]
    s = s[:m.start(1)] + "Resistor_SMD:R_0603_1608Metric" + s[m.end(1):]
open(p, "w", encoding="utf-8", newline="").write(s)
print(f"changed a value ({len(vals)} candidates) and a footprint ({len(fps)} candidates)")
EOF
  cp -r "$d/kicad/." "$d/ours/"

  # KiCad: the netlist, the headless API server, ImportNetlist (the API's defaults are the dialog's:
  # by UUID, replace footprints, update fields), SaveDocument
  ocli sch export netlist --format kicadsexpr -o "$d/kicad/netlist.net" "$d/kicad/$name.kicad_sch" >"$d/netlist.log" 2>&1 || {
    log "oracle: netlist export failed on $name"; status=1; continue; }
  printf '# kiapi.board.commands.ImportNetlist\nboard { type: DOCTYPE_PCB board_filename: "%s.kicad_pcb" }\nnetlist_path: "%s"\nmatch_mode: NMM_UUID\nupdate_footprints: true\n' \
    "$name" "$d/kicad/netlist.net" >"$d/import.txt"
  printf '# kiapi.common.commands.SaveDocument\ndocument { type: DOCTYPE_PCB board_filename: "%s.kicad_pcb" }\n' "$name" >"$d/save.txt"
  sock=$d/api.sock
  in_image native bash -c "
    export KICAD_CONFIG_HOME='$cfg' KICAD10_FOOTPRINT_DIR='$LIBROOT' LD_LIBRARY_PATH='$ORACLE/lib'
    '$ORACLE/bin/kicad-cli' api-server --socket '$sock' '$d/kicad/$name.kicad_pcb' >'$d/server.log' 2>&1 &
    srv=\$!
    python3 -I '$ROOT/scripts/project-sync/api_client.py' '$sock' '$SRC/api/proto' '$d/import.txt' '$d/save.txt' >'$d/api.txt' 2>&1
    rc=\$?
    kill \$srv 2>/dev/null; wait \$srv 2>/dev/null
    exit \$rc" || { log "oracle: the API client failed on $name ($d/api.txt)"; status=1; continue; }

  # Ours: the native harness, the same update (one step, the dialog's defaults)
  printf '{"steps": [{"do": "updatePcb", "by": "a"}]}\n' >"$d/steps.json"
  boards=()
  for c in a s b; do
    mkdir -p "$d/ours-$c"
    cp -r "$d/ours/." "$d/ours-$c/"
    boards+=("$d/ours-$c/$name.kicad_pcb")
  done
  in_image native env "KICAD_CONFIG_HOME=$cfg" "$NATIVE" project sync "$d/steps.json" "$d/ours.json" "$LIBROOT" "${boards[@]}" >"$d/ours.log" 2>&1 || {
    log "oracle: our update failed on $name ($d/ours.log)"; status=1; continue; }

  python3 -I "$ROOT/scripts/project-sync/compare.py" "$d/kicad/$name.kicad_pcb" "$d/ours.json.copy0.kicad_pcb" "$d/api.txt" "$d/ours.json" \
    "$d/kicad/netlist.net" \
    | tee "$d/compare.txt" | sed "s/^/$name: /" || status=1
done
cat "$OUT"/*/compare.txt >"$OUT/summary.txt" 2>/dev/null || true
exit $status
