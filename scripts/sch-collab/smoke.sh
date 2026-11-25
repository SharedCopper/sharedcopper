#!/usr/bin/env bash
# M9 core-level schematic collaboration test (core-harness/src/sch_collab.h). Runs on the build host;
# each side runs in its image, on fresh copies of each project.
#  1. Fidelity, every schematic of the M7 corpus, native and wasm (`core-harness sch fidelity`):
#     every top-level item's state round trip in both encodings (protobuf, KiCad's s-expression),
#     then the apply path on the whole hierarchy (every item set to its own state; every item but the
#     sheets removed and added back): the sheet files must save as before.
#  2. Scripted collaborative edits (scripts/sch-collab/edits.json) on a few hierarchies: three copies
#     (client a, server, client b), the native and the wasm harness (`core-harness sch edit`): every
#     step converges, and native == wasm (ops, canonical results, fingerprints, final files). Symbols
#     placed by the script come from the pinned symbol libraries (symlib.lock, scripts/symlib/fetch.sh).
#
#   scripts/sch-collab/smoke.sh [root.kicad_sch ...]    (paths relative to the KiCad tree)
# Output: build/sch-collab/ (fidelity-<side>-<project>.json, edit-<side>-<project>.json, summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

SRC=$BUILD/src/kicad
OUT=$BUILD/sch-collab
NATIVE=$BUILD/native/core/extra/core-harness/core-harness
WASM=$BUILD/wasm/kicad/extra/core-harness/core-harness.js
EDITS=${EDITS:-$ROOT/scripts/sch-collab/edits.json}
. "$ROOT/scripts/compare/sch-corpus.sh"

schematics=("$@")
[ ${#schematics[@]} -gt 0 ] || schematics=("${SCH_CORPUS[@]}")
EDIT_PROJECTS=${EDIT_PROJECTS:-"demos/complex_hierarchy/complex_hierarchy.kicad_sch demos/video/video.kicad_sch demos/pic_programmer/pic_programmer.kicad_sch demos/multichannel/multichannel_mixer.kicad_sch"}

for f in "$NATIVE" "$WASM" "$EDITS"; do [ -e "$f" ] || die "missing $f"; done
rm -rf "$OUT"
mkdir -p "$OUT"
SYMLIB=$(bash "$ROOT/scripts/symlib/fetch.sh" | tail -1)
export LC_ALL=C TZ=UTC
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
export KICAD_WEB_FONT_DIRS=$FONTS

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

side_cmd() { # side -> the harness command (array in CMD)
  case $1 in
    native) CMD=(in_image native env "KICAD_CONFIG_HOME=$KICAD_CONFIG_HOME" "KICAD_WEB_SYMLIB=$SYMLIB" "KICAD_WEB_SYMLIB_ROOT=$OUT/symlib-fs-$1" "$NATIVE") ;;
    wasm)   CMD=(in_image emsdk env "KICAD_CONFIG_HOME=$KICAD_CONFIG_HOME" "KICAD_WEB_SYMLIB=$SYMLIB" "KICAD_WEB_SYMLIB_ROOT=$OUT/symlib-fs-$1" node "$WASM") ;;
  esac
}

status=0
for root in "${schematics[@]}"; do
  name=$(basename "$root" .kicad_sch)
  for side in native wasm; do
    w=$OUT/runs/fidelity-$side-$name
    copy_project "$root" "$w"
    KICAD_CONFIG_HOME=$(config_dir "fidelity-$side-$name")
    side_cmd "$side"
    if ! "${CMD[@]}" sch fidelity "$w/$(basename "$root")" "$OUT/fidelity-$side-$name.json" >>"$OUT/log.txt" 2>&1; then
      log "fidelity: $side failed on $name (log.txt)"
      status=1
    fi
  done
done

for root in $EDIT_PROJECTS; do
  name=$(basename "$root" .kicad_sch)
  for side in native wasm; do
    roots=()
    for c in a s b; do
      w=$OUT/runs/edit-$side-$name-$c
      copy_project "$root" "$w"
      roots+=("$w/$(basename "$root")")
    done
    KICAD_CONFIG_HOME=$(config_dir "edit-$side-$name")
    side_cmd "$side"
    if ! "${CMD[@]}" sch edit "$EDITS" "$OUT/edit-$side-$name.json" "${roots[@]}" >>"$OUT/log.txt" 2>&1; then
      log "edits: $side failed on $name (log.txt)"
      status=1
    fi
  done
done

in_image emsdk python3 -I "$ROOT/scripts/sch-collab/summary.py" "$OUT" | tee "$OUT/summary.txt" || status=1
exit "$status"
