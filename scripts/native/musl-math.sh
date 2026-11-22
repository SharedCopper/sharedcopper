#!/usr/bin/env bash
# Build Emscripten's copy of musl's libm (the code the wasm build uses for sin, cos, atan2, ...)
# as a native x86-64 shared library that a glibc program can LD_PRELOAD, exporting only the
# functions named in $1 (comma separated). Used to test whether libm differences explain
# native-vs-wasm output differences.
#
#   musl-math.sh sin,cos,sincos   -> prints build/musl-math/libmuslm-<hash>.so
#
# Sources come from the emsdk image, are compiled with musl's own headers in the musl (Alpine)
# image (glibc's math.h clashes with musl's internal declarations), and are linked in the native
# image. Helper scripts go through files: docker run gets no stdin here.
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

funcs=${1:?comma-separated function list}
M=$BUILD/musl-math
mkdir -p "$M"
[ -d "$M/musl" ] ||
  in_image emsdk bash -c "cp -r /emsdk/upstream/emscripten/system/lib/libc/musl '$M/musl'"

if [ ! -f "$M/obj/.done" ]; then
  mkdir -p "$M/obj"
  cat >"$M/compile.sh" <<'EOS'
set -u
M=$1
n=0
for f in "$M"/musl/src/math/*.c; do
  # Generic C, as in the wasm build; src/include first for musl's internal features.h.
  if gcc -O2 -fPIC -fno-builtin -ffp-contract=off -fno-stack-protector -w \
       -I "$M/musl/src/include" -I "$M/musl/src/internal" -I "$M/musl/arch/generic" \
       -c "$f" -o "$M/obj/$(basename "$f" .c).o" 2>>"$M/compile-errors.txt"; then
    n=$((n+1))
  fi
done
echo "compiled $n of $(ls "$M"/musl/src/math/*.c | wc -l) musl math sources" >&2
touch "$M/obj/.done"
EOS
  in_image musl bash "$M/compile.sh" "$M" >&2
fi

tag=$(echo "$funcs" | sha256sum | cut -c1-10)
out=$M/libmuslm-$tag.so
if [ ! -f "$out" ]; then
  cat >"$M/link.sh" <<'EOS'
set -euo pipefail
M=$1 funcs=$2 out=$3
{ echo "{ global:"; tr ',' '\n' <<<"$funcs" | sed 's/$/;/'; echo "local: *; };"; } >"$out.map"
gcc -shared -o "$out" $(ls "$M"/obj/*.o | grep -v "_small.o$") -Wl,--version-script="$out.map" \
    $(tr ',' '\n' <<<"$funcs" | sed 's/^/-Wl,--undefined=/') -lm
echo "exports: $(nm -D --defined-only "$out" | awk '{print $3}' | tr '\n' ' ')" >&2
EOS
  in_image native bash "$M/link.sh" "$M" "$funcs" "$out" >&2
  [ -f "$out" ] || die "musl math library not built"
fi
printf '%s\n' "$out"
