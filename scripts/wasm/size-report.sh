#!/usr/bin/env bash
# Size report for the Embind module (runs inside the emsdk image):
#  - wasm-opt -O3 and -Oz passes over kicad-web-core.wasm, raw / gzip / brotli
#  - where the code bytes come from (scripts/wasm/size_breakdown.py)
# Optimised modules land in build/wasm/opt-<level>/ next to a copy of the JS glue, so they can be
# run (core-harness/test/embind-smoke.mjs) to prove they still work.
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

K=$BUILD/wasm/kicad/extra/core-harness
B=/emsdk/upstream/bin
# The module's features (threads, bulk memory, legacy EH, ...) are all enabled; the pass only
# uses what the input already needs. The optimised module is run afterwards to prove it works.
FEATURES="--all-features"

for level in O3 Oz; do
  d=$BUILD/wasm/opt-$level
  mkdir -p "$d"
  if [ ! -f "$d/kicad-web-core.wasm" ] || [ "$K/kicad-web-core.wasm" -nt "$d/kicad-web-core.wasm" ]; then
    s=$(date +%s)
    # shellcheck disable=SC2086
    "$B/wasm-opt" -$level $FEATURES "$K/kicad-web-core.wasm" -o "$d/kicad-web-core.wasm"
    echo "wasm-opt -$level: $(( $(date +%s) - s )) s" >&2
  fi
  cp "$K/kicad-web-core.mjs" "$d/"
done

node "$ROOT/core-harness/test/sizes.mjs" "$K/kicad-web-core.wasm" "$BUILD/wasm/opt-O3/kicad-web-core.wasm" \
  "$BUILD/wasm/opt-Oz/kicad-web-core.wasm"
# the JS glue, and the importer module (only fetched to convert another tool's board)
node "$ROOT/core-harness/test/sizes.mjs" "$K/kicad-web-core.mjs" "$K/kicad-web-import.mjs" "$K/kicad-web-import.wasm"

echo
mapfile -t archives < <(find "$BUILD/wasm/kicad" "$BUILD/wasm/sysroot/lib" \
  "$EM_CACHE/sysroot/lib/wasm32-emscripten" -name '*.a' 2>/dev/null)
python3 "$ROOT/scripts/wasm/size_breakdown.py" "$K/kicad-web-core.wasm" "$K/kicad-web-core.mjs.symbols" \
  "$B/llvm-nm" "${archives[@]}"
