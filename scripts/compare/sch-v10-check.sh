#!/usr/bin/env bash
# Check a project's schematic exported "for KiCad 10.0" with a real KiCad 10.0.x kicad-cli
# (docker/kicad10.Dockerfile): every sheet file loads and re-saves (`sch upgrade --force`) cleanly at
# the 10.0 file version, the re-save equals the export (KiCad 10 writes what it read), and ERC runs
# on the root sheet.
#
#   scripts/compare/sch-v10-check.sh <project dir> <root.kicad_sch> [<name>]
# Output: build/sch-v10-check/<name>/ (the copy, re-saved files, logs, erc.json, diff.txt) and
# build/sch-v10-check/summary.tsv.
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

[ $# -ge 2 ] || die "usage: sch-v10-check.sh <project dir> <root.kicad_sch> [name]"
src=$1 root=$2 name=${3:-$(basename "$1")}
OUT=$BUILD/sch-v10-check
d=$OUT/$name
mkdir -p "$OUT"
rm -rf "$d"
mkdir -p "$d/project" "$d/exported"
cp -r "$src/." "$d/project/"
cp -r "$src/." "$d/exported/"

cfg=$OUT/cfg
mkdir -p "$cfg/10.0"
for v in "$cfg" "$cfg/10.0"; do
  printf '(fp_lib_table\n  (version 7)\n)\n' >"$v/fp-lib-table"
  printf '(sym_lib_table\n  (version 7)\n)\n' >"$v/sym-lib-table"
done
kicad10() { KICAD_CONFIG_HOME=$cfg LC_ALL=C TZ=UTC in_image kicad10 "$@"; }
log "$(kicad10 kicad-cli version 2>/dev/null | tail -1)"

status=0
: >"$d/diff.txt"
while IFS= read -r f; do
  rel=${f#"$d/project/"}
  st=0
  kicad10 kicad-cli sch upgrade --force "$f" >>"$d/upgrade.log" 2>&1 || st=$?
  ver=$(grep -m1 -o '(version [0-9]*)' "$f" | tr -dc 0-9)
  exported=$(grep -m1 -o '(version [0-9]*)' "$d/exported/$rel" | tr -dc 0-9)
  diff "$d/exported/$rel" "$f" >>"$d/diff.txt" || true
  lines=$(diff "$d/exported/$rel" "$f" | grep -c '^[<>]' || true)
  printf '%s\t%s\tresave_exit=%s\tversion=%s\texported_version=%s\tdiff_lines=%s\n' "$name" "$rel" "$st" "$ver" "$exported" "$lines" |
    tee -a "$OUT/summary.tsv"
  # (A design block library's files are downloaded as they were uploaded, so theirs may be older)
  case $rel in
    *.kicad_blocks/*) [ "$st" = 0 ] && [ "$exported" -le "$ver" ] || status=1 ;;
    *) [ "$st" = 0 ] && [ "$ver" = "$exported" ] || status=1 ;;
  esac
done < <(find "$d/project" -name '*.kicad_sch' | sort)

erc=0
kicad10 kicad-cli sch erc --format json --units mm --severity-all -o "$d/erc.json" "$d/project/$root" >"$d/erc.log" 2>&1 || erc=$?
count=$(python3 -c 'import json,sys; r=json.load(open(sys.argv[1])); print(sum(len(s.get("violations",[])) for s in r.get("sheets",[])))' "$d/erc.json" 2>/dev/null || echo "?")
# The project's ERC exclusions (its .kicad_pro): the violations KiCad reports as excluded
excluded=$(python3 -c 'import json,sys; r=json.load(open(sys.argv[1])); print(sum(1 for s in r.get("sheets",[]) for v in s.get("violations",[]) if v.get("excluded")))' "$d/erc.json" 2>/dev/null || echo "?")
printf '%s\tERC exit=%s violations=%s excluded=%s\n' "$name" "$erc" "$count" "$excluded" | tee -a "$OUT/summary.tsv"
[ "$erc" = 0 ] || [ "$erc" = 5 ] || status=1
# MIN_ERC_EXCLUDED: the exclusions made before the download must still be there
if [ -n "${MIN_ERC_EXCLUDED:-}" ] && ! [ "$excluded" -ge "$MIN_ERC_EXCLUDED" ] 2>/dev/null; then
  log "expected at least $MIN_ERC_EXCLUDED excluded violation(s), KiCad 10 reports $excluded"
  status=1
fi
exit "$status"
