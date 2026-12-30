#!/usr/bin/env bash
# The PCB Calculator's formulas (core-harness/calc/calc.cpp: KiCad's own sources) as a small WebAssembly module, for the
# plugin in plugins/calculator. Runs INSIDE the emsdk image, after scripts/fetch-kicad.sh; it needs none of KiCad's
# libraries and takes some seconds.
#
#   calc.sh [output]    (default: build/wasm/kicad/extra/core-harness/kicad-web-calc.wasm, beside the core's modules)
#
# A module without threads, so not with flags.sh's flags: a plugin's box has no shared memory (plans/m18-plugins.md).
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
SRC=${KICAD_SRC:-$BUILD/src/kicad}
OUT=${1:-$BUILD/wasm/kicad/extra/core-harness/kicad-web-calc.wasm}
mkdir -p "$(dirname "$OUT")"
sources=("$ROOT/core-harness/calc/calc.cpp" "$SRC/common/r_divider_solver.cpp" "$SRC/common/track_width_calculations.cpp"
  "$SRC/pcb_calculator/eseries.cpp" "$SRC/pcb_calculator/resistor_substitution_utils.cpp"
  "$SRC/pcb_calculator/calculator_panels/iec60664.cpp" "$SRC"/common/transline_calculations/*.cpp)
# (iec60664.cpp includes <iostream> and uses none of it: its header is skipped, which makes the module a lot smaller.
# KiCad's config.h says that <cmath> has asinh and the like)
em++ -std=c++20 -Oz -DNDEBUG -DFMT_HEADER_ONLY -D_LIBCPP_IOSTREAM -DHAVE_CMATH_ASINH -DHAVE_CMATH_ACOSH -DHAVE_CMATH_ATANH \
  -fwasm-exceptions -sWASM_LEGACY_EXCEPTIONS=1 -sSTANDALONE_WASM -sFILESYSTEM=0 -sALLOW_MEMORY_GROWTH=1 --no-entry \
  -I"$SRC/include" -I"$SRC/common" -I"$SRC/pcb_calculator" -I"$SRC/thirdparty/fmt/include" \
  "${sources[@]}" -o "$OUT"
log "$(basename "$OUT"): $(wc -c <"$OUT") bytes"
