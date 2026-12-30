#!/usr/bin/env bash
# Other tools' designs converted by KiCad's importers, on KiCad's own test data (in the fetched source,
# build/src/kicad/qa/data; nothing of it is in this repository). Boards first, one file each:
#   oracle   the pinned commit's `kicad-cli pcb import`
#   native   core-harness import (native, patched tree)
#   wasm     core-harness import (wasm, Node)
#   module   the importer module the browser and the server load (kicad-web-import.mjs, Node)
# The three of ours run with the same UUID seed and must agree byte for byte (board, project file,
# design rules, footprint library), or, where KiCad's own ties make the order of items depend on
# memory addresses, in canonical form (a board's: canon.py; a project's: canon-project.py); kicad-cli's board must equal ours in canonical form (canon.py:
# random UUIDs replaced, ties the writer breaks by UUID re-ordered, user layers named by their names;
# and without cached outline glyphs, whose substitute font the web core picks differently). Where it
# doesn't, the board must equal that of kicad-cli with our determinism patches (oracle-det in the
# table: build-native.sh oracle-det, built the first time it is needed).
#
# Then whole projects (schematic and board): ours must agree in the same way, and the result opens in the editors'
# core, where Update PCB from Schematic finds every part on the board already (core-harness/test/import-check.mjs).
#
#   scripts/convert/suite.sh [file ...]    (default: the lists below; paths under qa/data/pcbnew/plugins, boards only)
#
# Needs the native oracle and harness and the wasm build (core-harness, kicad-web-import, kicad-web-core).
# -> build/convert/summary.txt; exit 1 on any difference or failure.
set -uo pipefail
. "$(dirname "$0")/../lib/common.sh"

THREADS=${THREADS:-8}
SEED=1234
DATA=$BUILD/src/kicad/qa/data/pcbnew/plugins
C=$BUILD/convert
ORACLE_PREFIX=$BUILD/native/oracle-install
ORACLE=$ORACLE_PREFIX/bin/kicad-cli
DET_PREFIX=$BUILD/native/det-oracle-install
NATIVE=$BUILD/native/core/extra/core-harness/core-harness
WASM=$BUILD/wasm/kicad/extra/core-harness/core-harness.js
MODULE=$BUILD/wasm/kicad/extra/core-harness/kicad-web-import.mjs
CORE=$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs
for f in "$ORACLE" "$NATIVE" "$WASM" "$MODULE" "$CORE"; do [ -e "$f" ] || die "missing $f"; done

# name | options | files or folders under qa/data (a folder's files keep their places in it), one per ";"
# | the nets that its schematic must have, as {net: [pins]}, where that's known (core-harness/test/import-nets.mjs)
# | "differs" where the source's own schematic and board aren't quite the same design
projects=(
  'altium|{}|pcbnew/plugins/altium/eDP_adapter_dvt1_source'
  'altium-folder|{}|eeschema/plugins/altium/issue22943'
  'eagle|{}|eeschema/io/eagle/eagle-import-testfile.sch;eeschema/io/eagle/eagle-import-testfile.brd'
  'eagle-spaces|{}|pcbnew/plugins/eagle/Adafruit-AHT20-PCB'
  # (the designators of the first aren't complete, so its board isn't checked against its schematic)
  'diptrace|{}|eeschema/plugins/diptrace/re-arm_pub.dch;pcbnew/plugins/diptrace/re-arm_pub.dip|eeschema/plugins/diptrace/re-arm_pub.nets.json'
  'diptrace-old|{}|eeschema/plugins/diptrace/pppp.dch|eeschema/plugins/diptrace/pppp.nets.json'
  'diptrace-sheets|{}|eeschema/plugins/diptrace/z80_board.dch;pcbnew/plugins/diptrace/z80_board.dip|eeschema/plugins/diptrace/z80_board.nets.json|differs'
  'easyedapro|{"choice":"0"}|pcbnew/plugins/easyedapro/ProProject_Yuzuki Chameleon_2023-09-02.epro'
  'easyedapro-v3|{"choice":"0"}|pcbnew/plugins/easyedapro/ProProject_LS2K0300Core_2025-11-14.epro2'
  'geda|{}|eeschema/io/geda/hierarchy_test.sch;eeschema/io/geda/hierarchy_sub.sch'
  # KiCad's own from before KiCad 6: .sch with .brd and no library names; a board alone; .sch with library tables
  'kicad-video|{}|pcbnew/plugins/legacy_demos/video'
  'kicad-pic|{}|pcbnew/plugins/legacy_demos/pic_programmer'
  'kicad-board|{}|pcbnew/plugins/legacy_demos/microwave'
  'kicad-tables|{}|eeschema/netlists/complex_hierarchy/complex_hierarchy.pro;eeschema/netlists/complex_hierarchy/complex_hierarchy.sch;eeschema/netlists/complex_hierarchy/ampli_ht.sch;eeschema/netlists/complex_hierarchy/complex_hierarchy-cache.lib;eeschema/netlists/complex_hierarchy/complex_hierarchy_schlib.lib;eeschema/netlists/complex_hierarchy/sym-lib-table;eeschema/netlists/complex_hierarchy/fp-lib-table'
)
[ $# -eq 0 ] || projects=()

files=("$@")
[ ${#files[@]} -gt 0 ] || files=(
  "altium/HiFive/HiFive1.B01.PcbDoc"
  "altium/eDP_adapter_dvt1_source/eDP_adapter_dvt1.PcbDoc"
  "altium/issue25362/OpenRex_V1I1_PCB_reduced.PcbDoc"
  "altium/issue25374/altium_import_netname.CSPcbDoc"
  "allegro/boards/mainBoard/mainBoard.brd"
  "allegro/boards/led_youtube/led_youtube.brd"
  "allegro/boards/TRS80_POWER/TRS80_POWER.brd"
  "autotrax/DEMO.PCB"
  "cadstar/pin_names/test3_pinname_pads.cpa"
  "cadstar/route_offset/minimal_route_offset_curved_track.cpa"
  "diptrace/project4.dip"
  "diptrace/keyboard.dip"
  "eagle/test_eagle_23016/test_eagle.brd"
  "eagle/issue18515_managed_lib.brd"
  "eagle/Adafruit-AHT20-PCB/Adafruit AHT20 Temperature & Humidity.brd"
  "eagle_binary/blink1_v1a.brd"
  "easyeda/PCB_PCB_ESP32-PICO-D4 smart watch_2023-09-02.json"
  "fabmaster/cds2f_only_2_comp.txt"
  "geda/powermeter.pcb"
  "pads/ClaySight_MK1/ClaySight_MK1.asc"
  "pads/LCORE_2/LCORE_2.pcb"
  "pads/synthetic_pad_shapes.asc"
  "pcad/pcad_4layer_glyph_test_ascii.PCB"
  "sprint_layout/12F629_SM.lay6"
)

rm -rf "$C"
mkdir -p "$C"
# a desktop's UTF-8 locale: in the C locale KiCad drops non-ASCII font names
export LC_ALL=C.UTF-8 TZ=UTC
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
export KICAD_WEB_FONT_DIRS=$FONTS

config_dir() { # name -> fresh KICAD_CONFIG_HOME
  local d=$C/cfg/$1
  for v in "$d" "$d/10.99"; do
    mkdir -p "$v"
    printf 'MaximumThreads=%s\n' "$THREADS" >"$v/kicad_advanced"
    printf '(fp_lib_table\n  (version 7)\n)\n' >"$v/fp-lib-table"
    printf '(sym_lib_table\n  (version 7)\n)\n' >"$v/sym-lib-table"
  done
  printf '%s' "$d"
}
now_ms() { date +%s%3N; }

kicad_cli_import() { # install prefix, config name, input, output board
  KICAD_CONFIG_HOME=$(config_dir "$2") in_image native env LD_LIBRARY_PATH="$1/lib" \
    KICAD_STOCK_DATA_HOME="$1/share/kicad" FONTCONFIG_FILE="$FONTS/fonts.conf" \
    "$1/bin/kicad-cli" pcb import --format auto -o "$4" "$3"
}

# (timeout: Node now and then hangs in its own exit, after the module has written everything)
printf 'file\tbytes\toracle\tnative\twasm\tmodule\tnative=wasm=module\toracle=native\tfootprints\ttracks\tzones\tmodule_ms\n' \
  >"$C/results.tsv"
failures=0
n=0
for file in "${files[@]}"; do
  n=$((n + 1))
  src=$DATA/$file
  [ -f "$src" ] || die "missing $src"
  name=$(basename "$file")
  stem=${name%.*}
  d=$C/runs/$n
  mkdir -p "$d/in" "$d/oracle" "$d/native" "$d/wasm" "$d/module"
  cp "$src" "$d/in/$name"
  in=$d/in/$name
  declare -A ok=()
  ms_module=0
  log "convert $file"

  kicad_cli_import "$ORACLE_PREFIX" "$n-oracle" "$in" "$d/oracle/$stem.kicad_pcb" >"$d/oracle.log" 2>&1
  ok[oracle]=$?
  KICAD_CONFIG_HOME=$(config_dir "$n-native") in_image native env KICAD_WEB_SEED=$SEED \
    "$NATIVE" import "$d/in" "$d/native" >"$d/native.log" 2>&1
  ok[native]=$?
  KICAD_CONFIG_HOME=$(config_dir "$n-wasm") in_image emsdk env KICAD_WEB_SEED=$SEED \
    node "$WASM" import "$d/in" "$d/wasm" >"$d/wasm.log" 2>&1
  ok[wasm]=$?
  t0=$(now_ms)
  in_image emsdk env KICAD_WEB_SEED=$SEED THREADS="$THREADS" \
    timeout -k 5 300 node "$ROOT/core-harness/test/import-smoke.mjs" "$MODULE" "$in" "$d/module" >"$d/module.log" 2>&1
  ok[module]=$?
  ms_module=$(($(now_ms) - t0))
  # the command line writes no project-local settings either
  find "$d/native" "$d/wasm" "$d/module" -name '*.kicad_prl' -delete

  same=- oracle_same=-
  if [ "${ok[native]}${ok[wasm]}${ok[module]}" = 000 ]; then
    if diff -r "$d/native" "$d/wasm" >"$d/native-wasm.diff" 2>&1 &&
       diff -r "$d/native" "$d/module" >"$d/native-module.diff" 2>&1; then
      same=yes
    else
      # the same files but for the order of items (ties): the board canonical, every other file as is
      same=order
      for side in native wasm module; do
        python3 -I "$ROOT/scripts/convert/canon.py" "$d/$side/$stem.kicad_pcb" "$d/$side.canon"
        diff -rq -x '*.kicad_pcb' "$d/native" "$d/$side" >>"$d/files.diff" 2>&1 || same=NO
        cmp -s "$d/native.canon" "$d/$side.canon" || same=NO
      done
    fi
  fi
  if [ "${ok[oracle]}${ok[native]}" = 00 ]; then
    for side in oracle native; do
      python3 -I "$ROOT/scripts/convert/canon.py" --no-render-cache "$d/$side/$stem.kicad_pcb" "$d/$side.oracle-canon"
    done
    if diff "$d/oracle.oracle-canon" "$d/native.oracle-canon" >"$d/oracle-native.diff" 2>&1; then
      oracle_same=yes
    else
      [ -x "$DET_PREFIX/bin/kicad-cli" ] || bash "$ROOT/scripts/build-native.sh" oracle-det >"$C/oracle-det-build.log" 2>&1 ||
        die "kicad-cli with the determinism patches did not build ($C/oracle-det-build.log)"
      mkdir -p "$d/oracle-det"
      kicad_cli_import "$DET_PREFIX" "$n-det" "$in" "$d/oracle-det/$stem.kicad_pcb" >"$d/oracle-det.log" 2>&1
      python3 -I "$ROOT/scripts/convert/canon.py" --no-render-cache "$d/oracle-det/$stem.kicad_pcb" "$d/det.oracle-canon"
      if diff "$d/det.oracle-canon" "$d/native.oracle-canon" >"$d/det-native.diff" 2>&1; then
        oracle_same=oracle-det
      else
        oracle_same=NO
      fi
    fi
  fi
  counts=$(python3 -I -c '
import json, sys
for line in open(sys.argv[1], errors="replace"):
    if line.startswith("{"):
        s = ((json.loads(line).get("board") or {}).get("report") or {}).get("statistics", {})
        print(s.get("footprints", "-"), s.get("tracks", "-"), s.get("zones", "-"))
        break
else:
    print("- - -")' "$d/module.log")
  read -r fps tracks zones <<<"$counts"
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$file" "$(stat -c %s "$src")" "${ok[oracle]}" \
    "${ok[native]}" "${ok[wasm]}" "${ok[module]}" "$same" "$oracle_same" "$fps" "$tracks" "$zones" "$ms_module" \
    >>"$C/results.tsv"
  echo "  oracle ${ok[oracle]} native ${ok[native]} wasm ${ok[wasm]} module ${ok[module]} ours=$same oracle=$oracle_same" >&2
  # ours must agree with each other, and with kicad-cli wherever kicad-cli imports the file
  if [ "${ok[oracle]}" = 0 ]; then
    [ "$same" != NO ] && [ "$same" != - ] && [ "$oracle_same" != NO ] && [ "$oracle_same" != - ] ||
      failures=$((failures + 1))
  else
    [ "${ok[native]}" != 0 ] && [ "${ok[wasm]}" != 0 ] && [ "${ok[module]}" != 0 ] || failures=$((failures + 1))
  fi
done

printf 'project\tnative\twasm\tmodule\tnative=wasm=module\topens\tsheets\tsymbols\n' >"$C/projects.tsv"
for project in "${projects[@]}"; do
  IFS='|' read -r label options paths nets differs <<<"$project"
  d=$C/projects/$label
  mkdir -p "$d/in" "$d/native" "$d/wasm" "$d/module"
  log "convert the $label project"
  IFS=';' read -ra sources <<<"$paths"
  for path in "${sources[@]}"; do
    src=$BUILD/src/kicad/qa/data/$path
    [ -e "$src" ] || die "missing $src"
    if [ -d "$src" ]; then cp -r "$src/." "$d/in/"; else cp "$src" "$d/in/"; fi
  done

  KICAD_CONFIG_HOME=$(config_dir "$label-native") in_image native env KICAD_WEB_SEED=$SEED \
    "$NATIVE" import "$d/in" "$d/native" "$options" >"$d/native.log" 2>&1
  native=$?
  KICAD_CONFIG_HOME=$(config_dir "$label-wasm") in_image emsdk env KICAD_WEB_SEED=$SEED \
    node "$WASM" import "$d/in" "$d/wasm" "$options" >"$d/wasm.log" 2>&1
  wasm=$?
  in_image emsdk env KICAD_WEB_SEED=$SEED THREADS="$THREADS" \
    timeout -k 5 300 node "$ROOT/core-harness/test/import-smoke.mjs" "$MODULE" "$d/in" "$d/module" "$options" >"$d/module.log" 2>&1
  module=$?
  find "$d/native" "$d/wasm" "$d/module" -name '*.kicad_prl' -delete

  same=yes
  if ! diff -r "$d/native" "$d/wasm" >"$d/native-wasm.diff" 2>&1 ||
     ! diff -r "$d/native" "$d/module" >"$d/native-module.diff" 2>&1; then
    same=order
    for side in native wasm module; do
      python3 -I "$ROOT/scripts/convert/canon-project.py" "$d/$side" "$d/$side.canon" || same=NO
      diff "$d/native.canon" "$d/$side.canon" >>"$d/files.diff" 2>&1 || same=NO
    done
  fi

  opens=yes
  stem=$(basename "$(find "$d/module" -maxdepth 1 -name '*.kicad_pro')" .kicad_pro)
  # (a board alone has no schematic to check it against)
  [ ! -e "$d/module/$stem.kicad_sch" ] ||
    in_image emsdk node "$ROOT/core-harness/test/import-check.mjs" "$CORE" "$d/module" "$stem" $differs \
      >"$d/check.json" 2>"$d/check.log" || opens=NO
  [ -z "$nets" ] ||
    in_image emsdk node "$ROOT/core-harness/test/import-nets.mjs" "$CORE" "$d/module" "$stem" \
      "$BUILD/src/kicad/qa/data/$nets" >"$d/nets.log" 2>&1 || opens=NETS
  counts=$(python3 -I -c '
import json, sys
try:
    r = json.load(open(sys.argv[1]))
except (OSError, ValueError):
    r = {}
print(r.get("sheets", "-"), r.get("symbols", "-"))' "$d/check.json")
  read -r sheets symbols <<<"$counts"
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$label" "$native" "$wasm" "$module" "$same" "$opens" "$sheets" \
    "$symbols" >>"$C/projects.tsv"
  echo "  native $native wasm $wasm module $module ours=$same opens=$opens" >&2
  [ "$native$wasm$module" = 000 ] && [ "$same" != NO ] && [ "$opens" = yes ] || failures=$((failures + 1))
done

{
  column -t -s $'\t' "$C/results.tsv"
  echo
  column -t -s $'\t' "$C/projects.tsv"
  echo
  echo "boards: $n, projects: ${#projects[@]}, failures: $failures"
} | tee "$C/summary.txt"
[ "$failures" = 0 ]
