#!/usr/bin/env bash
# DRC determinism probe: run native and wasm DRC N times with MaximumThreads=T on one board and
# report how many distinct reports each produced and whether native and wasm overlap.
#   drc-repeat.sh <board-stem> [runs=3] [threads=8]
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
b=${1:?board} n=${2:-3} t=${3:-8}
R=$BUILD/compare/runs
W=$BUILD/drc-repeat/$b-t$t
rm -rf "$W"; mkdir -p "$W/cfg/10.99"
for d in "$W/cfg" "$W/cfg/10.99"; do
  printf 'MaximumThreads=%s\n' "$t" >"$d/kicad_advanced"
  printf '(fp_lib_table\n  (version 7)\n)\n' >"$d/fp-lib-table"
  printf '(sym_lib_table\n  (version 7)\n)\n' >"$d/sym-lib-table"
done
export LC_ALL=C TZ=UTC KICAD_WEB_FONT_DIRS=$BUILD/fonts KICAD_CONFIG_HOME=$W/cfg
for side in native wasm; do
  for i in $(seq "$n"); do
    w=$W/$side-$i; mkdir -p "$w"; cp "$R/$b/oracle/drc/$b".kicad_* "$w/"; rm -f "$w/drc.json"
    if [ $side = native ]; then cmd=(in_image native "$BUILD/native/core/extra/core-harness/core-harness")
    else cmd=(in_image emsdk node "$BUILD/wasm/kicad/extra/core-harness/core-harness.js"); fi
    "${cmd[@]}" drc "$w/$b.kicad_pcb" "$w/drc.json" >"$w/log.txt" 2>&1
    python3 -I -c 'import json,sys; d=json.load(open(sys.argv[1])); [d.pop(k,None) for k in ("date","kicad_version","source")]; [d.__setitem__(k, sorted(d[k], key=lambda v: json.dumps(v, sort_keys=True))) for k in ("violations","unconnected_items") if k in d]; print(json.dumps(d,sort_keys=True))' "$w/drc.json" | sha256sum | cut -c1-12 >"$w/hash"
  done
  echo "$side: $(cat "$W"/$side-*/hash | sort -u | tr '\n' ' ')"
done
