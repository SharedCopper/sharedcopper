#!/usr/bin/env bash
# Debug helper (emsdk image): which object in Emscripten's libc defines each math function, i.e.
# whether the wasm build uses musl's or llvm-libc's implementation.
. "$(dirname "$0")/flags.sh"
emcc $EMFLAGS "$(dirname "$0")/libm-probe.c" -o /tmp/libm-probe.js >/dev/null 2>&1 || exit 1
cd "$EM_CACHE/sysroot/lib/wasm32-emscripten" || exit 1
ls | grep -E '^libc(-|_)' | head -20
for f in ${@:-sin cos sincos atan2 atan tan exp pow hypot asin acos cbrt log}; do
  for a in libc-mt*.a; do
    /emsdk/upstream/bin/llvm-nm -A --defined-only "$a" 2>/dev/null |
      grep -E ": [0-9a-f]+ [TW] $f\$" | head -1 | sed -E "s/ [0-9a-f]+ [TW] / /"
  done
done
