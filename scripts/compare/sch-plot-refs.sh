#!/usr/bin/env bash
# M8: what the schematic viewer is compared with. For each schematic of the corpus (sch-corpus.sh):
#   project/          a fresh copy of the project
#   node/             the wasm core's schematic viewer under Node (core-harness/test/sch-viewer-smoke.mjs):
#                     its sheet list (sheets.json), every sheet drawn by the Cairo canvas in print mode
#                     at kicad-cli's PNG mapping (<page>.png), and the viewer API checked on each
#                     (hit test, symbol search, net highlight; node.jsonl)
#   ref/              kicad-cli's plot of each sheet: `sch export png --dpi $DPI --pages <page>`
#   ref-nosheet/      the same without the drawing sheet (-e)
# The browser comparison (scripts/sch-view-test.sh) draws the same sheets with the app's Cairo and
# WebGPU canvases and compares them with ref/ and ref-nosheet/.
#
#   scripts/compare/sch-plot-refs.sh [root.kicad_sch ...]   (relative to the KiCad tree; default: the corpus)
#   env: DPI (default 150)
# Output: build/viewer/sch/<stem>/...
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
. "$(dirname "$0")/sch-corpus.sh"

DPI=${DPI:-150}
SRC=$BUILD/src/kicad
OUT=$BUILD/viewer/sch
ORACLE_PREFIX=${ORACLE_PREFIX:-$BUILD/native/oracle-install}
K=$BUILD/wasm/kicad/extra/core-harness
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
for f in "$ORACLE_PREFIX/bin/kicad-cli" "$K/kicad-web-core.mjs"; do [ -e "$f" ] || die "missing $f"; done

roots=("$@")
[ ${#roots[@]} -gt 0 ] || roots=("${SCH_CORPUS[@]}")

cfg=$OUT/cfg
for v in "$cfg" "$cfg/10.99"; do
  mkdir -p "$v"
  printf 'MaximumThreads=8\n' >"$v/kicad_advanced"
  printf '(fp_lib_table\n  (version 7)\n)\n' >"$v/fp-lib-table"
  printf '(sym_lib_table\n  (version 7)\n)\n' >"$v/sym-lib-table"
done

oracle() {
  in_image native env LC_ALL=C TZ=UTC KICAD_CONFIG_HOME="$cfg" LD_LIBRARY_PATH="$ORACLE_PREFIX/lib" \
    KICAD_STOCK_DATA_HOME="$ORACLE_PREFIX/share/kicad" FONTCONFIG_FILE="$FONTS/fonts.conf" \
    "$ORACLE_PREFIX/bin/kicad-cli" "$@"
}

for root in "${roots[@]}"; do
  stem=$(basename "$root" .kicad_sch)
  d=$OUT/$stem
  rm -rf "$d"
  mkdir -p "$d/ref" "$d/ref-nosheet"
  copy_project "$root" "$d/project"
  log "$stem"

  if ! in_image emsdk env FONT_DIR="$FONTS" node "$ROOT/core-harness/test/sch-viewer-smoke.mjs" \
      "$K/kicad-web-core.mjs" "$d/node" "$DPI" "$d/project" "$(basename "$root")" >"$d/node.jsonl" 2>"$d/node.err"; then
    echo "  $stem: viewer smoke FAILED (see $d/node.jsonl, node.err)" >&2
  fi
  [ -f "$d/node/sheets.json" ] || continue

  # One page at a time (--pages); for plots -o names a directory, the file is named after the sheet
  plot() { # page out-dir file [kicad-cli options]
    local page=$1 dir=$2 file=$3 tmp=$2/p-${3%.png}
    shift 3
    mkdir -p "$tmp"
    if oracle sch export png --dpi "$DPI" --pages "$page" "$@" -o "$tmp" "$d/project/$(basename "$root")" \
      >"$dir/${file%.png}.log" 2>&1 && [ "$(find "$tmp" -type f -name '*.png' | wc -l)" = 1 ]; then
      mv "$(find "$tmp" -type f -name '*.png')" "$dir/$file"
      rmdir "$tmp"
    else
      echo "  $stem page $page: kicad-cli FAILED ($dir/${file%.png}.log)" >&2
    fi
  }
  python3 -I -c 'import json,sys; [print(s["page"]) for s in json.load(open(sys.argv[1]))]' "$d/node/sheets.json" |
    while read -r page; do
      file=${page//\//_}.png
      start=$(date +%s%3N)
      plot "$page" "$d/ref" "$file"
      plot "$page" "$d/ref-nosheet" "$file" -e
      echo "  $stem page $page: $(( $(date +%s%3N) - start )) ms" >&2
    done
done
