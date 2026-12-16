#!/usr/bin/env bash
# M11 f5 core-level test: the layer pair presets (core-harness/src/board_setup.h's "board-layer-pairs") and
# Place Vias' layer pair (pcb_drawing.h's "layerPair", KiCad patch 0128).
#  1. scripts/project-sync/smoke.sh with scripts/layer-pairs/steps.json on three copies of the video demo (four
#     copper layers), native and wasm: presets added by both people, renamed, disabled, unnamed, deleted and undone
#     as ops that converge on every copy (each piecesState's "expect" holds); a duplicate (in either order), a
#     layer that is not copper or not the board's and one layer twice refused with their messages; the project
#     file the drc step saves read back by KiCad's PROJECT_FILE equal to the copy's (its reloadDiffers); blind
#     vias placed with the host's pair span the pair's layers; native == wasm.
#  2. The saved project file's "board.layer_pairs" is the last state's presets, in their order (KiCad's
#     PARAM_LAYER_PAIRS: layer ids).
#
#   scripts/layer-pairs/smoke.sh [demos/<dir>/<name>.kicad_pcb ...]
# Output: build/layer-pairs/ (sync/: the project-sync smoke's files; summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/layer-pairs
rm -rf "$OUT"
mkdir -p "$OUT"
export LC_ALL=C TZ=UTC

projects=("$@")
[ ${#projects[@]} -gt 0 ] || projects=(demos/video/video.kicad_pcb)

status=0
log "Layer pair steps (project-sync smoke)"
OUT=$OUT/sync STEPS=$ROOT/scripts/layer-pairs/steps.json \
  bash "$ROOT/scripts/project-sync/smoke.sh" "${projects[@]}" | tee "$OUT/summary.txt" || status=1

log "The saved project files' layer pairs"
names=()
for p in "${projects[@]}"; do names+=("$(basename "$p" .kicad_pcb)"); done
python3 -I - "$OUT/sync" "${names[@]}" <<'EOF' | tee -a "$OUT/summary.txt" || status=1
import json
import os
import sys

sync, names = sys.argv[1], sys.argv[2:]
failed = False


def layer_id(name):
    """KiCad's PCB_LAYER_ID of a canonical copper layer name (F_Cu 0, B_Cu 2, In1_Cu 4, ...)."""
    if name == "F.Cu":
        return 0
    if name == "B.Cu":
        return 2
    return 2 + 2 * int(name[2:-3])


for name in names:
    for side in ("native", "wasm"):
        r = json.load(open(os.path.join(sync, f"sync-{side}-{name}.json"), encoding="utf-8"))
        steps = r.get("steps", [])
        last = [s for s in steps if s.get("do") == "piecesState"][-1]["pieces"]["board-layer-pairs"]["pairs"]
        drc = [s for s in steps if s.get("do") == "drc"][-1]
        held = json.loads(drc["projectFile"]).get("board", {}).get("layer_pairs")
        want = []
        for key, pair in sorted(last.items(), key=lambda kv: (kv[1]["order"], kv[0])):
            entry = {"topLayer": layer_id(pair["top"]), "bottomLayer": layer_id(pair["bottom"]), "enabled": pair["enabled"]}
            if "name" in pair:
                entry["name"] = pair["name"]
            want.append(entry)
        ok = held == want and len(want) > 0 and not drc.get("reloadDiffers")
        failed |= not ok
        print(f"  {name} {side}: board.layer_pairs {'is' if ok else 'is NOT'} the last state's ({len(want)} presets)")
        if not ok:
            print(f"    file: {json.dumps(held)}\n    want: {json.dumps(want)}\n    reloadDiffers: {json.dumps(drc.get('reloadDiffers'))}")
sys.exit(1 if failed else 0)
EOF
exit "$status"
