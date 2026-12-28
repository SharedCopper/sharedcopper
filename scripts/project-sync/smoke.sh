#!/usr/bin/env bash
# M10 a core-level test: Update PCB from Schematic and Update Schematic from PCB
# (core-harness/src/project_sync.h) on three copies of KiCad demo projects (two clients and the server),
# the native and the wasm harness (`core-harness project sync`, scripts/project-sync/steps.json):
# every step converges (the copies' boards save identically, their sheet files have the same
# fingerprints), and native == wasm (reports, ops, canonical results, final files). The footprint
# libraries are the pinned official ones (fplib.lock), unpacked from the server's bundles; the
# projects' own libraries come from their fp-lib-table.
#
#   scripts/project-sync/smoke.sh [demos/<dir>/<name>.kicad_pcb ...]
# STEPS (another steps file, or a folder of one per project, <name>.json: scripts/project-sync/swap for the
# autorouter's pin swaps, project_swap.h, on the projects it has files for), OUT (another output directory) and KICAD_WEB_FPINFO (the official
# libraries' footprint info for Assign Footprints' steps, scripts/cvpcb/smoke.sh) may be set.
# Output: build/project-sync/ (sync-<side>-<project>.json, .copyN.kicad_pcb / .sch.json, summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

SRC=$BUILD/src/kicad
OUT=${OUT:-$BUILD/project-sync}
NATIVE=$BUILD/native/core/extra/core-harness/core-harness
WASM=$BUILD/wasm/kicad/extra/core-harness/core-harness.js
STEPS=${STEPS:-$ROOT/scripts/project-sync/steps.json}

projects=("$@")
if [ ${#projects[@]} -eq 0 ] && [ -d "$STEPS" ]; then
  for f in "$STEPS"/*.json; do n=$(basename "$f" .json); projects+=("demos/$n/$n.kicad_pcb"); done
fi
[ ${#projects[@]} -gt 0 ] || projects=(demos/pic_programmer/pic_programmer.kicad_pcb demos/video/video.kicad_pcb
  demos/complex_hierarchy/complex_hierarchy.kicad_pcb
  demos/kit-dev-coldfire-xilinx_5213/kit-dev-coldfire-xilinx_5213.kicad_pcb)

# SIDES=native: a quick look while writing steps, with no comparison (and no wasm build)
SIDES=${SIDES:-native wasm}
[ "$SIDES" = native ] && WASM=$NATIVE
for f in "$NATIVE" "$WASM" "$STEPS"; do [ -e "$f" ] || die "missing $f"; done
rm -rf "$OUT"
mkdir -p "$OUT"
FPLIB=$(bash "$ROOT/scripts/fplib/fetch.sh" | tail -1)
SYMLIB=$(bash "$ROOT/scripts/symlib/fetch.sh" | tail -1)
export LC_ALL=C TZ=UTC
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
export KICAD_WEB_FONT_DIRS=$FONTS

# The official libraries the projects' symbols and boards name, unpacked as KiCad's .pretty folders
LIBROOT=$OUT/fplib
mkdir -p "$LIBROOT"
python3 -I - "$FPLIB" "$LIBROOT" "${projects[@]/#/$SRC/}" <<'EOF'
import glob, json, os, re, sys
fplib, root, boards = sys.argv[1], sys.argv[2], sys.argv[3:]
libs = set()
for pcb in boards:
    d = os.path.dirname(pcb)
    for f in glob.glob(os.path.join(d, "*.kicad_sch")) + [pcb]:
        text = open(f, encoding="utf-8").read()
        libs.update(re.findall(r'\(property "Footprint" "([^":]+):', text))
        libs.update(re.findall(r'\(footprint "([^":]+):', text))
libs.add("Resistor_SMD")   # the steps assign a footprint from it
n = 0
for lib in sorted(libs):
    path = os.path.join(fplib, "libs", lib + ".json")
    if not os.path.exists(path):
        continue   # a project library (its fp-lib-table) or one the release does not have
    bundle = json.load(open(path, encoding="utf-8"))
    d = os.path.join(root, lib + ".pretty")
    os.makedirs(d, exist_ok=True)
    for name, text in bundle["footprints"].items():
        open(os.path.join(d, name + ".kicad_mod"), "w", encoding="utf-8", newline="").write(text)
    n += 1
print(f"unpacked {n} libraries")
EOF

config_dir() { # name -> fresh KICAD_CONFIG_HOME
  local d=$OUT/cfg/$1
  for v in "$d" "$d/10.99"; do
    mkdir -p "$v"
    printf 'MaximumThreads=8\n' >"$v/kicad_advanced"
    printf '(fp_lib_table\n  (version 7)\n)\n' >"$v/fp-lib-table"
    printf '(sym_lib_table\n  (version 7)\n)\n' >"$v/sym-lib-table"
  done
  printf '%s' "$d"
}

status=0
for pcb in "${projects[@]}"; do
  name=$(basename "$pcb" .kicad_pcb)
  for side in $SIDES; do
    boards=()
    for c in a s b; do
      w=$OUT/runs/$side-$name-$c
      mkdir -p "$w"
      cp -r "$(dirname "$SRC/$pcb")/." "$w/"
      boards+=("$w/$(basename "$pcb")")
    done
    KICAD_CONFIG_HOME=$(config_dir "$side-$name")
    case $side in
      native) CMD=(in_image native env "KICAD_CONFIG_HOME=$KICAD_CONFIG_HOME" "KICAD_WEB_SYMLIB=$SYMLIB" "KICAD_WEB_SYMLIB_ROOT=$OUT/symlib-fs-$side" "KICAD_WEB_FPINFO=${KICAD_WEB_FPINFO:-}" "$NATIVE") ;;
      wasm)   CMD=(in_image emsdk env "KICAD_CONFIG_HOME=$KICAD_CONFIG_HOME" "KICAD_WEB_SYMLIB=$SYMLIB" "KICAD_WEB_SYMLIB_ROOT=$OUT/symlib-fs-$side" "KICAD_WEB_FPINFO=${KICAD_WEB_FPINFO:-}" node "$WASM") ;;
    esac
    steps=$STEPS
    [ -d "$STEPS" ] && steps=$STEPS/$name.json
    if ! "${CMD[@]}" project sync "$steps" "$OUT/sync-$side-$name.json" "$LIBROOT" "${boards[@]}" >>"$OUT/log.txt" 2>&1; then
      log "sync: $side failed on $name (log.txt)"
      status=1
    fi
  done
done

[ "$SIDES" != native ] || exit "$status"
in_image emsdk python3 -I "$ROOT/scripts/project-sync/summary.py" "$OUT" | tee "$OUT/summary.txt" || status=1
exit "$status"
