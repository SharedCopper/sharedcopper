#!/usr/bin/env bash
# M11 c5, M16 a, b, and g: KiCad's Import Graphics, the file half (core-harness/src/import_graphics.h), for boards,
# schematics, symbols, and drawing sheets, on KiCad's own DXF and SVG test files and icons (in the fetched source; nothing of it is in
# this repository):
#   native   core-harness import-graphics (native, patched tree)
#   wasm     core-harness import-graphics (wasm, Node)
#   module   the importer module the page's worker loads (kicad-web-import.mjs, Node; graphics-smoke.mjs)
# Each file runs with a few of the dialog's settings; the three must agree byte for byte (what the dialog reads of
# the file, and the items as pcbnew's clipboard, with the same UUID seed), and the import must make items.
#
#   scripts/import-graphics/suite.sh
# Needs the native harness and the wasm build (core-harness, kicad-web-import).
# -> build/import-graphics/summary.txt; exit 1 on any difference or failure.
set -uo pipefail
. "$(dirname "$0")/../lib/common.sh"

SEED=1234
SRC=$BUILD/src/kicad
C=$BUILD/import-graphics
NATIVE=$BUILD/native/core/extra/core-harness/core-harness
WASM=$BUILD/wasm/kicad/extra/core-harness/core-harness.js
MODULE=$BUILD/wasm/kicad/extra/core-harness/kicad-web-import.mjs
for f in "$NATIVE" "$WASM" "$MODULE"; do [ -e "$f" ] || die "missing $f"; done

# file (under the KiCad source) and the dialog's settings (import_graphics.h)
cases=(
  "common/import_gfx/examples/test_outlines.dxf|{\"dxfUnits\":2,\"lineWidth\":200000,\"scale\":1,\"layerMode\":\"current\",\"layer\":17}"
  "common/import_gfx/examples/basic_ellipses.dxf|{\"dxfUnits\":2,\"lineWidth\":150000,\"scale\":2,\"x\":5000000,\"y\":-3000000,\"layerMode\":\"single\",\"layer\":35}"
  "qa/data/common/import_gfx/issue26011_lwpolyline.dxf|{\"dxfUnits\":2,\"scale\":1,\"origin\":[1000000,2000000],\"layerMode\":\"current\",\"layer\":17}"
  "qa/data/common/import_gfx/issue22127_fusion360_splines.dxf|{\"dxfUnits\":2,\"scale\":0.5,\"layerMode\":\"current\",\"layer\":25}"
  "qa/data/common/import_gfx/single_node_closed_path.svg|{\"scale\":1,\"layerMode\":\"current\",\"layer\":17}"
  "qa/data/cli/artwork_generation_regressions/ZoneFill-4.0.7-F_Cu.svg|{\"scale\":1,\"layerMode\":\"single\",\"layer\":35}"
  "resources/linux/icons/hicolor/128x128/apps/pcbnew.png|{\"scale\":1,\"layerMode\":\"current\",\"layer\":17}"
  "resources/linux/icons/hicolor/128x128/apps/eeschema.png|{\"scale\":2,\"scaleY\":3,\"threshold\":0.3,\"invert\":true,\"layerMode\":\"current\",\"layer\":17}"
  "common/import_gfx/examples/test_outlines.dxf|{\"target\":\"schematic\",\"group\":true,\"dxfUnits\":2,\"lineWidth\":200000,\"scale\":1,\"x\":5000000,\"y\":3000000}"
  "resources/linux/icons/hicolor/128x128/apps/pcbnew.png|{\"target\":\"schematic\",\"scale\":1}"
  "common/import_gfx/examples/test_outlines.dxf|{\"target\":\"symbol\",\"dxfUnits\":2,\"lineWidth\":200000,\"scale\":0.5,\"x\":1100000,\"y\":2300000}"
  "resources/linux/icons/hicolor/128x128/apps/eeschema.png|{\"target\":\"symbol\",\"scale\":1}"
  "common/import_gfx/examples/test_outlines.dxf|{\"target\":\"drawing-sheet\",\"dxfUnits\":2,\"lineWidth\":200000,\"scale\":1,\"x\":5000000,\"y\":3000000}"
  "resources/linux/icons/hicolor/128x128/apps/pcbnew.png|{\"target\":\"drawing-sheet\",\"scale\":1}"
)

rm -rf "$C"
mkdir -p "$C"
export LC_ALL=C.UTF-8 TZ=UTC
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
export KICAD_WEB_FONT_DIRS=$FONTS

config_dir() { # name -> fresh KICAD_CONFIG_HOME
  local d=$C/cfg/$1
  for v in "$d" "$d/10.99"; do
    mkdir -p "$v"
    printf '(fp_lib_table\n  (version 7)\n)\n' >"$v/fp-lib-table"
    printf '(sym_lib_table\n  (version 7)\n)\n' >"$v/sym-lib-table"
  done
  printf '%s' "$d"
}

printf 'file\tnative\twasm\tmodule\tcount\tsame\n' >"$C/results.tsv"
failures=0
n=0
for c in "${cases[@]}"; do
  n=$((n + 1))
  file=${c%%|*}
  settings=${c#*|}
  src=$SRC/$file
  [ -f "$src" ] || die "missing $src"
  d=$C/runs/$n
  mkdir -p "$d"
  cp "$src" "$d/$(basename "$file")"
  in=$d/$(basename "$file")
  log "import graphics $file"
  declare -A ok=()

  for side in native wasm; do
    if [ $side = native ]; then cmd=("$NATIVE"); image=native; else cmd=(node "$WASM"); image=emsdk; fi
    KICAD_CONFIG_HOME=$(config_dir "$n-$side") in_image $image env KICAD_WEB_SEED=$SEED \
      "${cmd[@]}" import-graphics "$in" "$settings" - >"$d/$side.info" 2>"$d/$side.log"
    local_info=$?
    KICAD_CONFIG_HOME=$(config_dir "$n-$side") in_image $image env KICAD_WEB_SEED=$SEED \
      "${cmd[@]}" import-graphics "$in" "$settings" "$d/$side.txt" >"$d/$side.json" 2>>"$d/$side.log"
    ok[$side]=$((local_info + $?))
  done
  in_image emsdk env KICAD_WEB_SEED=$SEED \
    node "$ROOT/core-harness/test/graphics-smoke.mjs" "$MODULE" "$in" "$settings" "$d/module.txt" "$d/module.info" \
    >"$d/module.json" 2>"$d/module.log"
  ok[module]=$?

  # (the CLI's last line is "RESULT {..., "result": {...}}" with its timings; the module prints the result alone:
  # each side's result, re-serialized alike)
  for f in "$d"/native.info "$d"/native.json "$d"/wasm.info "$d"/wasm.json "$d"/module.info "$d"/module.json; do
    python3 -I -c '
import json, sys
lines = [l for l in open(sys.argv[1], encoding="utf-8").read().splitlines() if l.strip()]
last = lines[-1] if lines else "{}"
r = json.loads(last[len("RESULT "):])["result"] if last.startswith("RESULT ") else json.loads(last)
open(sys.argv[1] + ".result", "w", encoding="utf-8").write(json.dumps(r, sort_keys=True))
' "$f" 2>>"$d/compare.log" || : >"$f.result"
  done
  # (joining lines that nearly meet goes through a set of pointers: the same shapes, in any order)
  for side in native wasm module; do
    python3 -I "$ROOT/scripts/convert/canon.py" --items "$d/$side.txt" "$d/$side.canon" 2>>"$d/compare.log" || : >"$d/$side.canon"
  done
  count=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1])).get("count", 0))' "$d/native.json.result" 2>/dev/null || echo 0)
  same=NO
  if [ "${ok[native]}${ok[wasm]}${ok[module]}" = 000 ] &&
     cmp -s "$d/native.canon" "$d/wasm.canon" && cmp -s "$d/native.canon" "$d/module.canon" &&
     cmp -s "$d/native.info.result" "$d/wasm.info.result" && cmp -s "$d/native.info.result" "$d/module.info.result" &&
     cmp -s "$d/native.json.result" "$d/wasm.json.result" && cmp -s "$d/native.json.result" "$d/module.json.result"; then
    same=yes
  fi
  [ "$same" = yes ] && [ "$count" -gt 0 ] || failures=$((failures + 1))
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$file" "${ok[native]}" "${ok[wasm]}" "${ok[module]}" "$count" "$same" >>"$C/results.tsv"
  unset ok
done

# An SVG's text: the native core draws it with the system's fonts (Fontconfig), the browser with the pinned ones
# (web/font/fontconfig_web.cpp), so the outlines differ, but there are as many
file=qa/data/cli/basic_test/basic_test.svg
settings='{"scale":1,"layerMode":"current","layer":17}'
d=$C/runs/text
mkdir -p "$d"
cp "$SRC/$file" "$d/text.svg"
KICAD_CONFIG_HOME=$(config_dir text-native) in_image native env KICAD_WEB_SEED=$SEED \
  "$NATIVE" import-graphics "$d/text.svg" "$settings" "$d/native.txt" >"$d/native.json" 2>"$d/native.log"
in_image emsdk env KICAD_WEB_SEED=$SEED \
  node "$ROOT/core-harness/test/graphics-smoke.mjs" "$MODULE" "$d/text.svg" "$settings" "$d/module.txt" "$d/module.info" \
  >"$d/module.json" 2>"$d/module.log"
polys() { grep -c '(gr_poly' "$1" 2>/dev/null || true; }
[ "$(polys "$d/native.txt")" -gt 300 ] && [ "$(polys "$d/native.txt")" = "$(polys "$d/module.txt")" ] && same=yes || same=NO
[ "$same" = yes ] || failures=$((failures + 1))
printf '%s\t-\t-\t-\t%s\t%s\n' "$file (text)" "$(polys "$d/module.txt")" "$same" >>"$C/results.tsv"

column -t -s $'\t' "$C/results.tsv" | tee "$C/summary.txt"
echo "failures: $failures" | tee -a "$C/summary.txt"
[ "$failures" -eq 0 ]
