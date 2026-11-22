#!/usr/bin/env bash
# Does swapping glibc's libm for musl's (the wasm build's) make the native harness produce the wasm
# output? Re-runs the native fill job with LD_PRELOAD of selected musl functions and compares
# hashes with the last scripts/compare/run.sh outputs (build/compare/runs).
#
#   libm-test.sh <func,func,...> [board-stem ...]   (default boards: StickHub CM5_MINIMA_3 video)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

funcs=${1:?functions}
shift
boards=("$@")
[ ${#boards[@]} -gt 0 ] || boards=(StickHub CM5_MINIMA_3 video)
lib=$(bash "$ROOT/scripts/native/musl-math.sh" "$funcs" | tail -1)
R=$BUILD/compare/runs
NATIVE=$BUILD/native/core/extra/core-harness/core-harness
export LC_ALL=C TZ=UTC KICAD_WEB_FONT_DIRS=$BUILD/fonts

for b in "${boards[@]}"; do
  w=$BUILD/libm-test/$b
  rm -rf "$w"; mkdir -p "$w"
  cp "$R/$b/oracle/drc/$b".kicad_* "$w/"
  rm -f "$w/drc.json"
  export KICAD_CONFIG_HOME=$R/cfg-native-$b-fill
  in_image native env LD_PRELOAD="$lib" "$NATIVE" drc "$w/$b.kicad_pcb" "$w/drc.json" \
    --refill-zones --save-board "$w/$b.kicad_pcb" >"$w/log.txt" 2>&1 || { tail -5 "$w/log.txt"; exit 1; }
  h=$(sha256sum <"$w/$b.kicad_pcb" | cut -c1-12)
  hn=$(sha256sum <"$R/$b/native/fill/$b.kicad_pcb" | cut -c1-12)
  hw=$(sha256sum <"$R/$b/wasm/fill/$b.kicad_pcb" | cut -c1-12)
  verdict=other
  [ "$h" = "$hw" ] && verdict="= WASM"
  [ "$h" = "$hn" ] && verdict="= native (no effect)"
  printf '%-14s musl[%s]: %s  (native %s, wasm %s)\n' "$b" "$funcs" "$verdict" "$hn" "$hw"
done
