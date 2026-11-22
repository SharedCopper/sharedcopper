#!/usr/bin/env bash
# Run DRC with another native harness binary (e.g. the clang build) and diff its report against
# the native and wasm reports from the last scripts/compare/run.sh.
#   drc-bin-test.sh <binary> <board-stem> [drc|fill]
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
bin=${1:?binary} b=${2:?board} job=${3:-drc}
R=$BUILD/compare/runs
w=$BUILD/drc-bin/$b
rm -rf "$w"; mkdir -p "$w"
cp "$R/$b/oracle/drc/$b".kicad_* "$w/"; rm -f "$w/drc.json"
export LC_ALL=C TZ=UTC KICAD_WEB_FONT_DIRS=$BUILD/fonts KICAD_CONFIG_HOME=$R/cfg-native-$b-$job
extra=(); [ "$job" = fill ] && extra=(--refill-zones)
in_image native "$bin" drc "$w/$b.kicad_pcb" "$w/drc.json" "${extra[@]}" >"$w/log.txt" 2>&1
for s in native wasm; do
  printf 'vs %-6s: ' $s
  python3 -I "$ROOT/scripts/compare/drc-diff.py" "$w/drc.json" "$R/$b/$s/$job/drc.json" | head -1
done
