#!/usr/bin/env bash
# Router approach (a) spike (plans/prototype.md, M4): can KiCad's coroutine tools run on Emscripten
# fibers with our build flags (native Wasm exceptions, pthreads)? Builds scripts/router/fiber-spike.cpp
# once per stack-switching mode, runs it in Node, then relinks the real core (kicad-web-core) with
# the same mode to measure what it costs. Output: build/router/fiber-spike/ (report.txt).
#   scripts/router/fiber-spike.sh            (after scripts/build-kicad-wasm.sh build)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/router/fiber-spike
mkdir -p "$OUT"
cat >"$OUT/run.sh" <<'EOF'
#!/usr/bin/env bash
# Runs inside the emsdk image.
set -uo pipefail
. "$ROOT/scripts/wasm/flags.sh"
OUT=$1
SRC=$ROOT/scripts/router/fiber-spike.cpp
B=$ROOT/build/wasm/kicad
report=$OUT/report.txt
: >"$report"
note() { echo "$*" | tee -a "$report"; }

try() {
  local name=$1; shift
  note "== $name: em++ $*"
  if em++ -O2 "$@" "$SRC" -o "$OUT/$name.js" >"$OUT/$name.build.log" 2>&1; then
    note "   build: ok"
    if node "${NODE_FLAGS[@]}" "$OUT/$name.js" >"$OUT/$name.run.log" 2>&1; then
      note "   run: ok: $(tr '\n' ' ' <"$OUT/$name.run.log")"
    else
      note "   run: FAILED: $(head -c 400 "$OUT/$name.run.log" | tr '\n' ' ')"
    fi
  else
    note "   build: FAILED: $(grep -m3 -i 'error' "$OUT/$name.build.log" | tr '\n' ' ')"
  fi
}

NODE_FLAGS=()
# Our flags: native Wasm exceptions (legacy encoding), wasm setjmp, threads
OURS=(-pthread -fwasm-exceptions -sSUPPORT_LONGJMP=wasm -sWASM_LEGACY_EXCEPTIONS=1)
try asyncify-wasmeh "${OURS[@]}" -sASYNCIFY=1
try asyncify-wasmeh-new "-pthread" -fwasm-exceptions -sSUPPORT_LONGJMP=wasm -sWASM_LEGACY_EXCEPTIONS=0 -sASYNCIFY=1
NODE_FLAGS=(--experimental-wasm-jspi)
try jspi-wasmeh "${OURS[@]}" -sJSPI=1
NODE_FLAGS=()
# For comparison: what the fibers need instead (JavaScript-based exceptions)
try asyncify-jseh -pthread -fexceptions -sASYNCIFY=1

# The real core, relinked with each mode (same objects, link flags + mode)
if [ -f "$B/build.ninja" ]; then
  cmd=$(cd "$B" && ninja -t commands extra/core-harness/kicad-web-core.mjs | tail -1)
  base=$(stat -c %s "$B/extra/core-harness/kicad-web-core.wasm")
  note "== kicad-web-core.wasm as built: $base bytes, gzip $(gzip -9 -c "$B/extra/core-harness/kicad-web-core.wasm" | wc -c)"
  em++ -O2 $EMFLAGS -c "$ROOT/scripts/router/fiber-probe.cpp" -o "$OUT/fiber-probe.o"
  # Without a fiber switch in the program Asyncify instruments nothing (the relink is the same
  # size), so each variant links the probe: a switch reachable through an indirect call.
  for variant in "probe:" "probe-asyncify:-sASYNCIFY=1" "probe-asyncify-ignore-indirect:-sASYNCIFY=1 -sASYNCIFY_IGNORE_INDIRECT=1"; do
    tag=${variant%%:*}
    flags=${variant#*:}
    # (the flags go in the em++ command itself: ninja's link line ends with "&& :")
    relink=${cmd//-o extra\/core-harness\/kicad-web-core.mjs/$flags -o $OUT\/core-$tag.mjs $OUT\/fiber-probe.o}
    t0=$(date +%s)
    if (cd "$B" && eval "$relink") >"$OUT/core-$tag.log" 2>&1; then
      w=$OUT/core-$tag.wasm
      note "   relink $tag ($flags): ok in $(( $(date +%s) - t0 )) s, $(stat -c %s "$w") bytes, gzip $(gzip -9 -c "$w" | wc -c)"
    else
      note "   relink $tag ($flags): FAILED after $(( $(date +%s) - t0 )) s: $(grep -m3 -i 'error' "$OUT/core-$tag.log" | tr '\n' ' ' | head -c 600)"
    fi
  done
fi
EOF
in_image emsdk bash "$OUT/run.sh" "$OUT"
echo "--- $OUT/report.txt"
cat "$OUT/report.txt"
