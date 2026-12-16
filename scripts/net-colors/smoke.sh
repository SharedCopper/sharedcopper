#!/usr/bin/env bash
# M11 f6 core-level test: the nets' colors (core-harness/src/project_pieces.h's "net-settings" "net_colors") and
# the viewer's net color mode (viewer.h's "netColorMode").
#  1. scripts/project-sync/smoke.sh with scripts/net-colors/steps.json on three copies of pic_programmer, native
#     and wasm: a net's color set and cleared as ops that converge on every copy (each piecesState's "expect"
#     holds), a color that is not one refused; the copy's viewer drawing the net's color (and a net class's PCB
#     color) on copper and the ratsnest with All, on the ratsnest only with Ratsnest, nowhere with Off, after a
#     local op and a remote one (netColorView's pixel counts); the project file the drc step saves read back by
#     KiCad's PROJECT_FILE equal to the copy's (its reloadDiffers); native == wasm.
#  2. The saved project file's "net_settings.net_colors" is the last state's.
#
#   scripts/net-colors/smoke.sh [demos/<dir>/<name>.kicad_pcb ...]
# Output: build/net-colors/ (sync/: the project-sync smoke's files; summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/net-colors
rm -rf "$OUT"
mkdir -p "$OUT"
export LC_ALL=C TZ=UTC

projects=("$@")
[ ${#projects[@]} -gt 0 ] || projects=(demos/pic_programmer/pic_programmer.kicad_pcb)

status=0
log "Net color steps (project-sync smoke)"
OUT=$OUT/sync STEPS=$ROOT/scripts/net-colors/steps.json \
  bash "$ROOT/scripts/project-sync/smoke.sh" "${projects[@]}" | tee "$OUT/summary.txt" || status=1

log "The saved project files' net colors and the renders"
names=()
for p in "${projects[@]}"; do names+=("$(basename "$p" .kicad_pcb)"); done
python3 -I - "$OUT/sync" "${names[@]}" <<'EOF' | tee -a "$OUT/summary.txt" || status=1
import json
import os
import sys

sync, names = sys.argv[1], sys.argv[2:]
failed = False

for name in names:
    for side in ("native", "wasm"):
        r = json.load(open(os.path.join(sync, f"sync-{side}-{name}.json"), encoding="utf-8"))
        steps = r.get("steps", [])
        last = [s for s in steps if s.get("do") == "piecesState"][-1]["pieces"]["net-settings"]["net_colors"]
        drc = [s for s in steps if s.get("do") == "drc"][-1]
        held = json.loads(drc["projectFile"]).get("net_settings", {}).get("net_colors")
        ok = held == last and len(last) > 0 and not drc.get("reloadDiffers")
        failed |= not ok
        print(f"  {name} {side}: net_settings.net_colors {'is' if ok else 'is NOT'} the last state's ({len(last)} nets)")
        if not ok:
            print(f"    file: {json.dumps(held)}\n    want: {json.dumps(last)}\n    reloadDiffers: {json.dumps(drc.get('reloadDiffers'))}")
        views = [s for s in steps if s.get("do") == "netColorView"]
        for s in views:
            res = s.get("result", {})
            counts = ", ".join(f"{m} {c['copper']}/{c['withRatsnest']}" for m, c in res.get("modes", {}).items())
            print(f"    {s.get('by')} {res.get('net')}: {'ok' if s.get('ok') else 'FAILED'} (pixels without/with the ratsnest: {counts})")
sys.exit(1 if failed else 0)
EOF
exit "$status"
