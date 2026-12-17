#!/usr/bin/env bash
# M11 c1 and c2 core-level test: pcbnew's drawing tools (core-harness/src/pcb_drawing.h) and point editor, one UI
# event per call.
#  1. scripts/project-sync/smoke.sh with scripts/pcb-drawing/steps.json on three copies of each project, native
#     and wasm: chained lines (with their auto constraints), a line taken back with Backspace, Ctrl's free angle
#     from a hotkey start, a wider line moved to another layer mid-draw, a rectangle, a circle, an ellipse, arcs in
#     three modes (a tangent arc from a line's end), a Bezier chain, an elliptical arc, graphic polygons (closed
#     by a double click and on the first corner), a closed path of lines, and undos; then (M11 c2, pcbnew's point
#     editor, core-harness/src/point_edit.h) a rectangle's corner, a chained line's shared end (its constraint
#     drags the other line along), a line's end with Ctrl, an arc's start and a circle's radius dragged, a drag
#     cancelled, and a press away from every handle; (M11 c3) texts, text boxes and tables with their dialogs;
#     (M11 c4) dimensions of every type, a leader's dialog, Dimension Properties (a driving length moving a
#     line's end), an orthogonal dimension's end dragged; (M11 c5) a reference image placed and edited in its
#     dialog, Import Graphics (following the pointer, placed at once, cancelled), and Copy Courtyard to
#     Edge.Cuts; every commit is an op group that converges on every copy, native == wasm.
#  2. KiCad reading the result: the pristine kicad-cli's own save (`pcb upgrade --force`) of the final board is
#     ours (ids aside), and differs from the original.
#
#   scripts/pcb-drawing/smoke.sh [demos/<dir>/<name>.kicad_pcb ...]
# Output: build/pcb-drawing/ (sync/: the project-sync smoke's files; resave/; summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/pcb-drawing
ORACLE=$BUILD/native/oracle-install
SRC=$BUILD/src/kicad
[ -x "$ORACLE/bin/kicad-cli" ] || die "missing $ORACLE/bin/kicad-cli (scripts/build-native.sh oracle)"
rm -rf "$OUT"
mkdir -p "$OUT/resave"
export LC_ALL=C TZ=UTC

projects=("$@")
[ ${#projects[@]} -gt 0 ] || projects=(demos/pic_programmer/pic_programmer.kicad_pcb
  demos/complex_hierarchy/complex_hierarchy.kicad_pcb demos/video/video.kicad_pcb)

status=0
log "Drawing tool steps (project-sync smoke)"
OUT=$OUT/sync STEPS=$ROOT/scripts/pcb-drawing/steps.json \
  bash "$ROOT/scripts/project-sync/smoke.sh" "${projects[@]}" | tee "$OUT/summary.txt" || status=1

log "KiCad's own save of the final boards"
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
for p in "${projects[@]}"; do
  name=$(basename "$p" .kicad_pcb)
  ours=$OUT/sync/sync-native-$name.json.copy0.kicad_pcb
  mkdir -p "$OUT/resave/$name"
  cp "$ours" "$OUT/resave/$name/$name.kicad_pcb"
  in_image native env "KICAD_STOCK_DATA_HOME=$ORACLE/share/kicad" "FONTCONFIG_FILE=$FONTS/fonts.conf" \
    "LD_LIBRARY_PATH=$ORACLE/lib" "KICAD_CONFIG_HOME=$OUT/resave/cfg" \
    "$ORACLE/bin/kicad-cli" pcb upgrade --force "$OUT/resave/$name/$name.kicad_pcb" >/dev/null || status=1
  if cmp -s <(grep -v '(uuid ' "$ours") <(grep -v '(uuid ' "$OUT/resave/$name/$name.kicad_pcb"); then
    echo "  $name: kicad-cli's save is ours" | tee -a "$OUT/summary.txt"
  else
    echo "  $name: kicad-cli's save DIFFERS" | tee -a "$OUT/summary.txt"
    diff <(grep -v '(uuid ' "$ours") <(grep -v '(uuid ' "$OUT/resave/$name/$name.kicad_pcb") | head -20
    status=1
  fi
  if cmp -s "$ours" "$SRC/$p"; then
    echo "  $name: unchanged from the original" | tee -a "$OUT/summary.txt"
    status=1
  fi
done
exit "$status"
