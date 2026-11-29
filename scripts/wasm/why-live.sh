#!/usr/bin/env bash
# Why is code in a built wasm module (scripts/wasm/why_live.py)? Runs in the emsdk image, after
# scripts/build-kicad-wasm.sh build. The module is linked once more with a link map, then its
# relocatable inputs are walked as wasm-ld's garbage collection walks them.
#   in_image emsdk bash scripts/wasm/why-live.sh [--target kicad-web-core.mjs] [why_live.py options]
#   e.g. --entries, --why 'wxDialog::wxDialog', --cut-obj 'libcommon.a\(dialog_shim', --group '^libwx_'
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
B=$BUILD/wasm/kicad
target=kicad-web-core.mjs
if [ "${1:-}" = --target ]; then target=$2; shift 2; fi
W=$BUILD/wasm/why-live
mkdir -p "$W"
map=$W/$target.map
cmd=$(ninja -C "$B" -t commands "extra/core-harness/$target" | tail -1)
cd "$B"
if [ ! -s "$map" ] || [ "extra/core-harness/$target" -nt "$map" ]; then
  relink=${cmd/em++ /em++ -Wl,-Map=$map }
  eval "$relink" >"$W/relink.log" 2>&1
  touch "$map"
fi
# The link's inputs: its objects and archives, and those of any response file
inputs=()
for t in $cmd; do
  case $t in
    @*) for r in $(cat "${t#@}"); do case $r in *.o | *.a) inputs+=("$r") ;; esac; done ;;
    -*) ;;
    *.o | *.a) inputs+=("$t") ;;
  esac
done
python3 "$ROOT/scripts/wasm/why_live.py" "$map" "$(dirname "$(command -v em++)")/../bin/llvm-cxxfilt" \
  "${inputs[@]}" "$@"
