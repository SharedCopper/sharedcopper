#!/usr/bin/env bash
# Autorouting's board side at core level (plans/autoroute.md), native and wasm:
#   1. DSN export (core-harness dsn) = kicad-cli pcb export specctra (the pristine oracle), byte for
#      byte, on the test board and KiCad's routed demos; native = wasm
#   2. round trip of a routed board: DSN -> Freerouting (1 pass, no optimizer) -> session import:
#      every track and via comes back as itself (kept), nothing added or removed, footprints unmoved
#   3. a real run on the test board: DSN -> Freerouting (a few passes) -> import -> DRC
#
#   scripts/autoroute/smoke.sh [board.kicad_pcb]   (default: the ESP-XB2 head test copy)
# Needs: the native harness (build-native.sh harness), the wasm core-harness.js (build-kicad-wasm.sh
# build core-harness), the oracle (build-native.sh oracle). Output: build/autoroute/smoke/
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
# shellcheck source=../../freerouting.lock
. "$ROOT/freerouting.lock"

board=${1:-$ROOT/.cache/testboards/esp-xb2-head/esp-xb2-head.kicad_pcb}
[ -f "$board" ] || die "missing $board"
ORACLE_PREFIX=${ORACLE_PREFIX:-$BUILD/native/oracle-install}
NATIVE=$BUILD/native/core/extra/core-harness/core-harness
WASM=$BUILD/wasm/kicad/extra/core-harness/core-harness.js
for f in "$ORACLE_PREFIX/bin/kicad-cli" "$NATIVE"; do [ -x "$f" ] || die "missing $f"; done
OUT=$BUILD/autoroute/smoke
rm -rf "$OUT"
mkdir -p "$OUT"
JAR=$(bash "$ROOT/scripts/autoroute/fetch-freerouting.sh" | tail -1)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
export KICAD_WEB_FONT_DIRS=$FONTS
fail=0
check() { # name, condition result (0 ok)
  if [ "$2" = 0 ]; then echo "PASS $1"; else echo "FAIL $1"; fail=1; fi
}

oracle() { in_image native env LD_LIBRARY_PATH="$ORACLE_PREFIX/lib" KICAD_STOCK_DATA_HOME="$ORACLE_PREFIX/share/kicad" \
  FONTCONFIG_FILE="$FONTS/fonts.conf" "$ORACLE_PREFIX/bin/kicad-cli" "$@"; }
native() { in_image native "$NATIVE" "$@"; }
wasm() { in_image emsdk node "$WASM" "$@"; }
# Freerouting, unmodified, on the pinned Temurin JRE; no network
freerouting() {
  docker run --rm --network none --hostname localhost -u "$(id -u):$(id -g)" -v "$ROOT:$ROOT" -w "$ROOT" \
    -e HOME="$OUT/home" "$TEMURIN_IMAGE" java -Xmx4g -jar "$JAR" --gui.enabled=false \
    --usage_and_diagnostic_data.disable_analytics=true --api_server.enabled=false --logging.file.enabled=false \
    --user_data_path="$OUT/home/freerouting" "$@"
}
mkdir -p "$OUT/home"
# The checks report; a failed one does not stop the rest
set +e

# ---- 1. DSN export vs the oracle
demos=(video pic_programmer kit-dev-coldfire-xilinx_5213 interf_u)
boards=("$board")
for d in "${demos[@]}"; do boards+=("$BUILD/src/kicad/demos/$d/$d.kicad_pcb"); done
for b in "${boards[@]}"; do
  stem=$(basename "$b" .kicad_pcb)
  w=$OUT/dsn/$stem
  mkdir -p "$w"
  cp "$b" "$w/$stem.kicad_pcb"
  [ -f "${b%.kicad_pcb}.kicad_pro" ] && cp "${b%.kicad_pcb}.kicad_pro" "$w/$stem.kicad_pro"
  oracle pcb export specctra -o "$w/oracle.dsn" "$w/$stem.kicad_pcb" >"$w/oracle.log" 2>&1 || true
  # The design is named after the output path, as kicad-cli names it
  printf '{"name": "%s"}' "$w/oracle.dsn" >"$w/opts.json"
  native dsn "$w/$stem.kicad_pcb" "$w/native.dsn" "$w/opts.json" "$w/native.json" >"$w/native.log" 2>&1 || true
  cmp -s "$w/oracle.dsn" "$w/native.dsn"
  check "dsn $stem: native = kicad-cli" $?
  if [ -f "$WASM" ]; then
    wasm dsn "$w/$stem.kicad_pcb" "$w/wasm.dsn" "$w/opts.json" "$w/wasm.json" >"$w/wasm.log" 2>&1 || true
    cmp -s "$w/native.dsn" "$w/wasm.dsn"
    check "dsn $stem: wasm = native" $?
  fi
done

# ---- 2. round trip of a routed board: nothing changes
for stem in video pic_programmer; do
  w=$OUT/roundtrip/$stem
  mkdir -p "$w"
  cp "$OUT/dsn/$stem/$stem.kicad_pcb" "$w/$stem.kicad_pcb"
  [ -f "$OUT/dsn/$stem/$stem.kicad_pro" ] && cp "$OUT/dsn/$stem/$stem.kicad_pro" "$w/"
  native dsn "$w/$stem.kicad_pcb" "$w/$stem.dsn" >"$w/dsn.log" 2>&1
  rt=$w/$stem.dsn
  [ -f "$w/$stem.kicad_pro" ] && rt+=+$w/$stem.kicad_pro
  rt+=+$w/$stem.kicad_pcb
  freerouting -de "$rt" -do "$w/$stem.ses" --router.autorouter.max_passes=1 \
    --router.optimizer.enabled=false --router.fanout.enabled=false --router.job_timeout=00:10:00 >"$w/freerouting.log" 2>&1 || true
  if [ ! -f "$w/$stem.ses" ]; then check "roundtrip $stem: session written" 1; continue; fi
  native ses "$w/$stem.kicad_pcb" "$w/$stem.ses" "$w/after.kicad_pcb" /dev/null "$w/import.json" >"$w/ses.log" 2>&1
  check "roundtrip $stem: import ran" $?
  python3 - "$w/import.json" <<'EOF'
import json, sys
r = json.load(open(sys.argv[1]))
print(f"  roundtrip: added {r['added']}, removed {r['removed']}, kept {r['kept']}, skipped {r['skipped']}, ops {r.get('opCount')}, unconnected {r['unconnected']}")
EOF
  # Every existing item kept (a router may add tracks for what was unrouted); footprints unmoved
  # The original as the harness saves it (the same format as the import's save)
  native upgrade "$w/$stem.kicad_pcb" "$w/before.kicad_pcb" >"$w/upgrade.log" 2>&1
  python3 "$ROOT/scripts/autoroute/roundtrip-check.py" "$w/before.kicad_pcb" "$w/after.kicad_pcb"
  check "roundtrip $stem: existing tracks and footprints kept" $?
done

# ---- 3. a real run on the test board, then DRC
stem=$(basename "$board" .kicad_pcb)
w=$OUT/route/$stem
mkdir -p "$w"
cp "$OUT/dsn/$stem/$stem.kicad_pcb" "$w/"
[ -f "$OUT/dsn/$stem/$stem.kicad_pro" ] && cp "$OUT/dsn/$stem/$stem.kicad_pro" "$w/"
echo '{"keepExisting": true, "boardMinimums": true}' >"$w/opts.json"
native dsn "$w/$stem.kicad_pcb" "$w/$stem.dsn" "$w/opts.json" "$w/dsn.json" >"$w/dsn.log" 2>&1
inputs=$w/$stem.dsn
[ -f "$w/$stem.kicad_pro" ] && inputs+=+$w/$stem.kicad_pro
inputs+=+$w/$stem.kicad_pcb
t0=$(date +%s)
freerouting -de "$inputs" -do "$w/$stem.ses" --router.autorouter.max_passes="${PASSES:-5}" \
  --router.job_timeout="${ROUTE_LIMIT:-00:08:00}" >"$w/freerouting.log" 2>&1 || true
echo "  freerouting: $(( $(date +%s) - t0 )) s"
grep -E "Auto-routing pass|Optimi|completed" "$w/freerouting.log" | tail -4 | sed 's/^/  /'
if [ -f "$w/$stem.ses" ]; then
  python3 -c "import json; print(json.dumps(json.load(open('$w/dsn.json'))['ignoreClasses']))" >/dev/null
  echo "{\"routable\": $(python3 -c "import json; print(json.dumps(json.load(open('$w/dsn.json'))['routable']))")}" >"$w/import-opts.json"
  native ses "$w/$stem.kicad_pcb" "$w/$stem.ses" "$w/routed.kicad_pcb" "$w/import-opts.json" "$w/import.json" >"$w/ses.log" 2>&1
  check "route $stem: import" $?
  python3 -c "import json,sys; r=json.load(open(sys.argv[1])); print('  import:', {k: r[k] for k in ('added','removed','kept','skipped','unconnected','opCount')})" "$w/import.json"
  python3 -c "import json,sys; r=json.load(open(sys.argv[1])); sys.exit(0 if r['added']>0 and r['removed']==0 else 1)" "$w/import.json"
  check "route $stem: routes added, nothing removed" $?
  cp "$w/$stem.kicad_pro" "$w/routed.kicad_pro" 2>/dev/null || true
  # DRC with the zones refilled (the fills of the input predate the new tracks), before and after
  native drc "$w/$stem.kicad_pcb" "$w/drc-before.json" --refill-zones >"$w/drc-before.log" 2>&1 || true
  native drc "$w/routed.kicad_pcb" "$w/drc.json" --refill-zones >"$w/drc.log" 2>&1 || true
  python3 - "$w/drc-before.json" "$w/drc.json" <<'EOF' || true
import json, sys, collections
for label, path in (("before", sys.argv[1]), ("after", sys.argv[2])):
    r = json.load(open(path))
    c = collections.Counter(v["type"] for v in r.get("violations", []))
    print(f"  DRC {label}: {len(r.get('violations', []))} violations {dict(c.most_common(6))}, {len(r.get('unconnected_items', []))} unconnected")
EOF
else
  check "route $stem: session written" 1
fi

echo
[ "$fail" = 0 ] && echo "autoroute smoke: all passed" || echo "autoroute smoke: FAILURES"
exit $fail
