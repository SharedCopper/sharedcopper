#!/usr/bin/env bash
# The simulator's engine: ngspice (scripts/fetch-ngspice.sh) as a WebAssembly module, for the plugin in
# plugins/simulator (plans/m15-simulator.md). Runs INSIDE the emsdk image; it needs nothing of KiCad's.
#
#   spice.sh [output]    (default: build/wasm/spice/ngspice.mjs, with ngspice.wasm beside it)
#
# A module without threads, so not with flags.sh's flags: a plugin's box has no shared memory (plans/m18-plugins.md).
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
# shellcheck source=../../ngspice.lock
. "$ROOT/ngspice.lock"
SRC=${NGSPICE_SRC:-$BUILD/src/ngspice/$(cat "$BUILD/src/ngspice/current")}
WORK=${SPICE_WORK:-$BUILD/wasm/spice}
OUT=${1:-$WORK/ngspice.mjs}
HERE=$ROOT/core-harness/spice
mkdir -p "$WORK/obj" "$WORK/icm" "$(dirname "$OUT")"

# ---- XSPICE's code models: ngspice's own preprocessor, cmpp, writes the C of each. (Not the two that start other
# programs or load other libraries.)
if [ "$(cat "$WORK/cmpp.of" 2>/dev/null)" != "$SRC" ]; then
  emcc -O1 -w -sNODERAWFS=1 -sENVIRONMENT=node -sEXIT_RUNTIME=1 "$SRC"/src/xspice/cmpp/*.c -o "$WORK/cmpp.cjs"
  echo "$SRC" >"$WORK/cmpp.of"
fi
cmpp() { CMPP_IDIR=. CMPP_ODIR=. node "$WORK/cmpp.cjs" "$@"; }
generated=()
for lib in spice2poly analog digital xtradev xtraevt table tlines; do
  from=$SRC/src/xspice/icm/$lib
  dir=$WORK/icm/$lib
  if [ "$(cat "$dir/done" 2>/dev/null)" != "$SRC" ]; then
    mkdir -p "$dir"
    cp -r "$from"/* "$dir/"
    for list in modpath udnpath; do
      tr -d '\r' <"$from/$list.lst" | grep -vxE 'd_cosim|d_process|' >"$dir/$list.lst" || true
    done
    while read -r model; do
      (cd "$dir/$model" && cmpp -ifs && cmpp -mod)
    done <"$dir/modpath.lst"
    (cd "$dir" && cmpp -lst)
    echo "$SRC" >"$dir/done"
  fi
  while read -r model; do generated+=("$dir/$model/cfunc.c" "$dir/$model/ifspec.c"); done <"$dir/modpath.lst"
  while read -r node; do generated+=("$dir/$node/udnfunc.c"); done <"$dir/udnpath.lst"
done
generated+=("$SRC"/src/xspice/tlines/*.c)

# ---- The sources of ngspice's shared library, as its own project for Windows lists them, less what a browser hasn't
{
  grep -oE 'ClCompile Include="[^"]*"' "$SRC/visualc/sharedspice.vcxproj" | sed 's/.*="//; s/"$//; s#\\#/#g
    s#^\./tmp-bison/inpptree-parser#../src/spicelib/parser/inpptree-parser#; s#^\./tmp-bison/parse-bison#../src/frontend/parse-bison#' |
    grep '^\.\./src/' | sed "s#^\.\./#$SRC/#" |
    grep -vE '/src/(ciderlib|osdi|maths/KLU)/|/devices/(numd2?|numos|nbjt2?)/|bindCSC\.c$|/inp2n\.c$'
  printf '%s\n' "${generated[@]}" "$SRC/src/maths/sparse/spsmp.c" "$HERE/models.c" "$HERE/spice.c"
} | sort -u >"$WORK/sources"

cat >"$WORK/flags" <<EOF
-O2 -w -DNDEBUG -DSIMULATOR -DVERSION=\\"$NGSPICE_VERSION\\"
-fwasm-exceptions -sWASM_LEGACY_EXCEPTIONS=1 -sSUPPORT_LONGJMP=wasm
-I$HERE/include -I$WORK/icm -I$SRC/src/include -I$SRC/src/include/cppduals -I$SRC/src/maths/poly -I$SRC/src/frontend
-I$SRC/src/spicelib/devices -I$SRC/src/spicelib/parser -I$SRC/src
EOF
cmp -s "$WORK/flags" "$WORK/flags.used" || cp "$WORK/flags" "$WORK/flags.used"
object() {
  case $1 in
    */icm/*) name=icm/${1##*/icm/} ;;
    */core-harness/*) name=own/${1##*/core-harness/} ;;
    *) name=${1##*/src/} ;;
  esac
  echo "$WORK/obj/${name//\//__}.o"
}
compile() {
  local extra=()
  # (Some code models leave out headers that they use. The interface needs locks, which do nothing here.)
  case $1 in
    */sharedspice.c | */misc/alloc.c | */frontend/dvec.c) extra=(-DHAVE_LIBPTHREAD=1 -Dlow_latency) ;;
    */icm/* | */xspice/tlines/*) extra=(-include stdlib.h -include ngspice/cm.h "-I$WORK/icm/table" "-I$SRC/src/xspice/tlines") ;;
  esac
  case $1 in
    *.cpp) em++ -std=c++17 "@$WORK/flags.used" -c "$1" -o "$2" ;;
    *) emcc "@$WORK/flags.used" "${extra[@]}" -c "$1" -o "$2" ;;
  esac || { echo "failed: $1" >&2; return 1; }
}
: >"$WORK/objects"
: >"$WORK/stale"
while read -r src; do
  obj=$(object "$src")
  echo "$obj" >>"$WORK/objects"
  if [ "$obj" -nt "$src" ] && [ "$obj" -nt "$WORK/flags.used" ] && [ "$obj" -nt "$HERE/include/ngspice/config.h" ]; then continue; fi
  printf '%s\n%s\n' "$src" "$obj" >>"$WORK/stale"
done <"$WORK/sources"
export WORK SRC
export -f compile
xargs -d '\n' -r -n 2 -P "$JOBS" bash -c 'compile "$1" "$2"' _ <"$WORK/stale"

# (Nothing to link again: the same parts, all older, as this script is)
export OUT
if [ -f "${OUT%.mjs}.wasm" ] && [ "$OUT" -nt "$0" ] && cmp -s "$WORK/objects" "$WORK/objects.linked" &&
  [ -z "$(xargs -d '\n' sh -c 'find "$@" -newer "$OUT"' _ <"$WORK/objects")" ]; then
  exit 0
fi
em++ -O2 -fwasm-exceptions -sWASM_LEGACY_EXCEPTIONS=1 -sSUPPORT_LONGJMP=wasm -Wl,--wrap=OUTstopnow \
  -sMODULARIZE -sEXPORT_ES6 -sENVIRONMENT=web,worker,node -sDYNAMIC_EXECUTION=0 -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=4GB -sSTACK_SIZE=5MB \
  -sFORCE_FILESYSTEM=1 -sEXPORTED_FUNCTIONS=_malloc,_free \
  -sEXPORTED_RUNTIME_METHODS=FS,UTF8ToString,stringToNewUTF8,HEAPU32,HEAP32,HEAPF64 "@$WORK/objects" -o "$OUT"
cp "$WORK/objects" "$WORK/objects.linked"
log "$(basename "${OUT%.mjs}.wasm"): $(wc -c <"${OUT%.mjs}.wasm") bytes"
