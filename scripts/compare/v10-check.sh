#!/usr/bin/env bash
# Check boards exported "for KiCad 10.0" with a real KiCad 10.0.x kicad-cli (docker/kicad10.Dockerfile):
# each must load and re-save (`pcb upgrade --force`) cleanly, keep `(version 20260206)`, and run DRC.
# With --original, the original 10.0 board is re-saved the same way and diffed against each
# re-saved export, so the diff shows exactly what the round trip through SharedCopper changed.
#
#   scripts/compare/v10-check.sh [--original <v10 board>] <exported.kicad_pcb>...
# Output: build/v10-check/<name>/ (re-saved files, logs, drc.json, diff.txt) and a summary.
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

original=
if [ "${1:-}" = --original ]; then original=$2; shift 2; fi
[ $# -gt 0 ] || die "usage: v10-check.sh [--original <board>] <exported.kicad_pcb>..."

OUT=$BUILD/v10-check
mkdir -p "$OUT"
cfg=$OUT/cfg
mkdir -p "$cfg/10.0"
for v in "$cfg" "$cfg/10.0"; do
  printf '(fp_lib_table\n  (version 7)\n)\n' >"$v/fp-lib-table"
  printf '(sym_lib_table\n  (version 7)\n)\n' >"$v/sym-lib-table"
done

kicad10() { KICAD_CONFIG_HOME=$cfg LC_ALL=C TZ=UTC in_image kicad10 "$@"; }
log "$(kicad10 kicad-cli version 2>/dev/null | tail -1)"

# check <name> <board>: copy (with its project) into $OUT/<name>/, re-save, DRC
check() {
  local name=$1 board=$2 d=$OUT/$1 stem pro
  # Every copy gets the original's name and project, so the re-saves are comparable
  stem=${STEM:-$(basename "$board" .kicad_pcb)}
  rm -rf "$d"; mkdir -p "$d"
  cp "$board" "$d/$stem.kicad_pcb"
  pro=${PRO:-${board%.kicad_pcb}.kicad_pro}
  [ -f "$pro" ] && cp "$pro" "$d/$stem.kicad_pro"
  cp "$d/$stem.kicad_pcb" "$d/input.kicad_pcb"
  local st=0
  kicad10 kicad-cli pcb upgrade --force "$d/$stem.kicad_pcb" >"$d/upgrade.log" 2>&1 || st=$?
  local ver
  ver=$(grep -m1 -o '(version [0-9]*)' "$d/$stem.kicad_pcb" | tr -dc 0-9)
  local drc=0
  kicad10 kicad-cli pcb drc --format json --units mm --severity-all -o "$d/drc.json" "$d/$stem.kicad_pcb" \
    >"$d/drc.log" 2>&1 || drc=$?
  local counts
  counts=$(python3 -c 'import json,sys; r=json.load(open(sys.argv[1])); print(len(r.get("violations",[])), len(r.get("unconnected_items",[])))' "$d/drc.json" 2>/dev/null || echo "? ?")
  printf '%s\tresave_exit=%s\tversion=%s\tdrc_exit=%s\tviolations/unconnected=%s\t%s\n' \
    "$name" "$st" "$ver" "$drc" "${counts// //}" "$(grep -iE 'error|fail' "$d/upgrade.log" | head -1)" | tee -a "$OUT/summary.tsv"
  [ "$st" = 0 ] && [ "$ver" = 20260206 ]
}

: >"$OUT/summary.tsv"
status=0
if [ -n "$original" ]; then
  STEM=$(basename "$original" .kicad_pcb)
  PRO=${original%.kicad_pcb}.kicad_pro
  check original "$original" || status=1
fi
for f in "$@"; do
  name=$(basename "$(dirname "$f")")-$(basename "$f" .kicad_pcb)
  check "$name" "$f" || status=1
  if [ -n "$original" ]; then
    diff "$OUT/original/$STEM.kicad_pcb" "$OUT/$name/$STEM.kicad_pcb" >"$OUT/$name/diff.txt" || true
    printf '%s\tdiff vs original (both re-saved by KiCad 10): %s lines\n' "$name" "$(wc -l <"$OUT/$name/diff.txt")" | tee -a "$OUT/summary.tsv"
  fi
done
exit "$status"
