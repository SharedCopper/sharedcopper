#!/usr/bin/env bash
# M10 b core-level test: Assign Footprints (core-harness/src/cvpcb.h, CvPcb's model).
#  1. The official libraries' footprint info (fp-info.json) as the image makes it (the wasm core in
#     Node, server/scripts/fp-info.mjs) equals the native harness's (`core-harness fplib info` on the
#     same libraries unpacked): KiCad's reader gives every footprint the same description, keywords
#     and numbered pad count on both.
#  2. scripts/project-sync/smoke.sh with scripts/project-sync/steps-cvpcb.json: CvPcb's symbol and
#     filtered footprint lists, assignments applied (one op group), undone, a footprint assignment
#     removed, then Update PCB carrying them to the board; on three copies of each project, native
#     and wasm: every step converges and native == wasm.
#
#   scripts/cvpcb/smoke.sh [demos/<dir>/<name>.kicad_pcb ...]
# Output: build/cvpcb/ (fp-info-native.json, the project-sync smoke's files, summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/cvpcb
NATIVE=$BUILD/native/core/extra/core-harness/core-harness
CORE=$BUILD/wasm/kicad/extra/core-harness
for f in "$NATIVE" "$CORE/kicad-web-core.mjs"; do [ -e "$f" ] || die "missing $f"; done
rm -rf "$OUT"
mkdir -p "$OUT"
FPLIB=$(bash "$ROOT/scripts/fplib/fetch.sh" | tail -1)
export LC_ALL=C TZ=UTC

log "footprint info (wasm core in Node)"
in_image playwright node "$ROOT/server/scripts/fp-info.mjs" "$CORE" "$FPLIB" | tee "$OUT/fp-info.log"

log "footprint info (native harness)"
python3 -I - "$FPLIB" "$OUT/fplib-all" <<'EOF'
import json, os, sys
fplib, root = sys.argv[1], sys.argv[2]
index = json.load(open(os.path.join(fplib, "index.json"), encoding="utf-8"))
for lib in index["libs"]:
    bundle = json.load(open(os.path.join(fplib, "libs", lib["name"] + ".json"), encoding="utf-8"))
    d = os.path.join(root, lib["name"] + ".pretty")
    os.makedirs(d, exist_ok=True)
    for name, text in bundle["footprints"].items():
        open(os.path.join(d, name + ".kicad_mod"), "w", encoding="utf-8", newline="").write(text)
print(f"unpacked {len(index['libs'])} libraries")
EOF
version=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$FPLIB/index.json")
cfg=$OUT/cfg
for v in "$cfg" "$cfg/10.99"; do
  mkdir -p "$v"
  printf 'MaximumThreads=8\n' >"$v/kicad_advanced"
  printf '(fp_lib_table\n  (version 7)\n)\n' >"$v/fp-lib-table"
  printf '(sym_lib_table\n  (version 7)\n)\n' >"$v/sym-lib-table"
done
in_image native env "KICAD_CONFIG_HOME=$cfg" "$NATIVE" fplib info "$OUT/fplib-all" "$OUT/fp-info-native.json" "$version" | tee -a "$OUT/fp-info.log"
status=0
python3 -I - "$FPLIB/fp-info.json" "$OUT/fp-info-native.json" <<'EOF' | tee "$OUT/summary.txt" || status=1
import json, sys
w = json.load(open(sys.argv[1], encoding="utf-8"))
n = json.load(open(sys.argv[2], encoding="utf-8"))
wf, nf = w["footprints"], n["footprints"]
same = wf == nf and w["version"] == n["version"]
pads = sum(1 for r in wf if r[4] > 0)
print(f"fp-info: {len(wf)} footprints in {len({r[0] for r in wf})} libraries ({pads} with numbered pads); native == wasm: {'yes' if same else 'NO'}")
if not same:
    for a, b in zip(wf, nf):
        if a != b:
            print(f"  first difference: wasm {a} vs native {b}")
            break
    sys.exit(1)
EOF
rm -rf "$OUT/fplib-all"

log "Assign Footprints steps (project-sync smoke)"
OUT=$OUT/sync STEPS=$ROOT/scripts/project-sync/steps-cvpcb.json KICAD_WEB_FPINFO=$FPLIB/fp-info.json \
  bash "$ROOT/scripts/project-sync/smoke.sh" "$@" | tee -a "$OUT/summary.txt" || status=1
exit "$status"
