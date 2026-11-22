#!/usr/bin/env bash
# Is a native-vs-wasm DRC report difference a libm effect? Re-runs the native DRC with Emscripten's
# musl math preloaded (scripts/native/musl-math.sh) and diffs the report against the wasm one from
# the last scripts/compare/run.sh.
#   drc-libm-test.sh <func,func,...> <board-stem> [drc|fill]
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
funcs=${1:?functions} b=${2:?board} job=${3:-drc}
lib=$(bash "$ROOT/scripts/native/musl-math.sh" "$funcs" | tail -1)
R=$BUILD/compare/runs
w=$BUILD/drc-libm/$b
rm -rf "$w"; mkdir -p "$w"
cp "$R/$b/oracle/drc/$b".kicad_* "$w/"; rm -f "$w/drc.json"
export LC_ALL=C TZ=UTC KICAD_WEB_FONT_DIRS=$BUILD/fonts KICAD_CONFIG_HOME=$R/cfg-native-$b-$job
extra=(); [ "$job" = fill ] && extra=(--refill-zones)
in_image native env LD_PRELOAD="$lib" "$BUILD/native/core/extra/core-harness/core-harness" \
  drc "$w/$b.kicad_pcb" "$w/drc.json" "${extra[@]}" >"$w/log.txt" 2>&1
echo "native+musl[$funcs] vs wasm:"
python3 -I "$ROOT/scripts/compare/drc-diff.py" "$w/drc.json" "$R/$b/wasm/$job/drc.json" | head -1
echo "native+musl vs native (glibc):"
python3 -I "$ROOT/scripts/compare/drc-diff.py" "$w/drc.json" "$R/$b/native/$job/drc.json" | head -1
