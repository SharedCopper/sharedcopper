#!/usr/bin/env bash
# Zone-fill stage fingerprints, native vs wasm (SHAREDCOPPER_FILL_TRACE, KiCad patch 0019), for one
# board; prints the first stage at which each zone/layer differs.
#
#   fill-trace.sh <board-stem>      (uses the input copy from the last scripts/compare/run.sh)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

b=${1:?board stem}
R=$BUILD/compare/runs
T=$BUILD/fill-trace/$b
NATIVE=$BUILD/native/core/extra/core-harness/core-harness
WASM=$BUILD/wasm/kicad/extra/core-harness/core-harness.js
export LC_ALL=C TZ=UTC KICAD_WEB_FONT_DIRS=$BUILD/fonts
export KICAD_CONFIG_HOME=$R/cfg-native-$b-fill

for side in native wasm; do
  w=$T/$side
  rm -rf "$w"; mkdir -p "$w"
  cp "$R/$b/oracle/drc/$b".kicad_* "$w/"
  rm -f "$w/drc.json"
  if [ $side = native ]; then cmd=(in_image native env SHAREDCOPPER_FILL_TRACE=1 "$NATIVE")
  else cmd=(in_image emsdk env SHAREDCOPPER_FILL_TRACE=1 node "$WASM"); fi
  "${cmd[@]}" drc "$w/$b.kicad_pcb" "$w/drc.json" --refill-zones --save-board "$w/$b.kicad_pcb" \
    2>&1 | grep '^FILLTRACE' >"$w/trace.txt" || true
  echo "$side: $(wc -l <"$w/trace.txt") trace lines" >&2
done

python3 -I - "$T/native/trace.txt" "$T/wasm/trace.txt" <<'EOF'
import sys
def load(p):
    seq = {}
    for line in open(p):
        _, zone, layer, stage, count, h = line.split()
        seq.setdefault((zone, layer), []).append((stage, count, h))
    return seq
a, b = load(sys.argv[1]), load(sys.argv[2])
for key in sorted(set(a) | set(b)):
    sa, sb = a.get(key, []), b.get(key, [])
    if sa == sb:
        continue
    for i, (x, y) in enumerate(zip(sa, sb)):
        if x != y:
            print(f"{key[0][:8]} {key[1]}: first difference at stage {i} '{x[0]}': native {x[1]} pts {x[2]}, wasm {y[1]} pts {y[2]}")
            if i:
                print(f"    previous stage '{sa[i-1][0]}' identical ({sa[i-1][1]} pts)")
            break
    else:
        print(f"{key[0][:8]} {key[1]}: stage lists differ in length {len(sa)} vs {len(sb)}")
print("done")
EOF
