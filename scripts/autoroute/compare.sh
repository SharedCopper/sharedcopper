#!/usr/bin/env bash
# The autorouters on one board, through the same path a user's run takes (scripts/autoroute/route.ts --local:
# KiCad's Specctra export, the router, KiCad's session import), scored by the oracle kicad-cli: DRC with the zones
# refilled, on the board as it is and as each router leaves it.
#
#   SHAREDCOPPER_ROUTER=<program> scripts/autoroute/compare.sh [board.kicad_pcb] [seconds per run] [threads]
#   (default: the ESP-XB2 head test copy, 300 s, 8 threads)
# Needs the wasm core (core-image.sh) and the oracle (build-native.sh oracle). Routers run one after another, on the
# same threads. Output: build/autoroute/compare/<stem>/ (<router>.kicad_pcb, .json, .log, .drc.json,
# summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
[ -n "${SHAREDCOPPER_ROUTER:-}" ] || die "SHAREDCOPPER_ROUTER (the sharedcopper-router program) is required"
board=${1:-$ROOT/.cache/testboards/esp-xb2-head/esp-xb2-head.kicad_pcb}
limit=${2:-300}
threads=${3:-8}
stem=$(basename "$board" .kicad_pcb)
OUT=$BUILD/autoroute/compare/$stem
CORE=$BUILD/wasm/kicad/extra/core-harness
ORACLE=$BUILD/native/oracle-install
for f in "$board" "$CORE/kicad-web-core.mjs" "$ORACLE/bin/kicad-cli" "$SHAREDCOPPER_ROUTER"; do [ -e "$f" ] || die "missing $f"; done
rm -rf "$OUT"
mkdir -p "$OUT"
JAR=$(bash "$ROOT/scripts/autoroute/fetch-freerouting.sh" | tail -1)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
install -m 755 "$SHAREDCOPPER_ROUTER" "$OUT/sharedcopper-router"

drc() { # name: $OUT/<name>.kicad_pcb -> <name>.drc.json
  cp "${board%.kicad_pcb}.kicad_pro" "$OUT/$1.kicad_pro"
  in_image native env LD_LIBRARY_PATH="$ORACLE/lib" KICAD_STOCK_DATA_HOME="$ORACLE/share/kicad" \
    FONTCONFIG_FILE="$FONTS/fonts.conf" KICAD_CONFIG_HOME="$OUT/config-$1" "$ORACLE/bin/kicad-cli" \
    pcb drc --format json --units mm --severity-all --refill-zones -o "$OUT/$1.drc.json" "$OUT/$1.kicad_pcb" >"$OUT/$1.drc.log" 2>&1
}
route() { # name, route.ts arguments
  local name=$1
  shift
  log "$name"
  in_image autoroute node "$ROOT/scripts/autoroute/route.ts" "$board" --out "$OUT/$name.kicad_pcb" --local --core "$CORE" \
    --time-limit "$limit" --threads "$threads" --result "$OUT/$name.json" "$@" 2>&1 | tee "$OUT/$name.log"
}

cp "$board" "$OUT/before.kicad_pcb"
route sharedcopper --router sharedcopper --router-bin "$OUT/sharedcopper-router"
# (the image's JAVA)
route freerouting --router freerouting --jar "$JAR" --java /opt/java/openjdk/bin/java
log "DRC"
pids=()
for n in before freerouting sharedcopper; do drc "$n" & pids+=($!); done
for p in "${pids[@]}"; do wait "$p"; done
python3 "$ROOT/scripts/autoroute/compare.py" "$OUT" | tee "$OUT/summary.txt"
