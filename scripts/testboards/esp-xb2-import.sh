#!/usr/bin/env bash
# The ESP-XB2 import fixture (.cache/testboards/esp-xb2-import) the import, git remote, access and hosting tests
# use, made from an ESP-XB2 checkout (a private repo, so not in git here):
#   live/  the head board's project just before commit 9e93807, as KiCad lays it out in one folder: esp-xb2-head.kicad_{pcb,pro,sch},
#          its library tables, and the project library in lib/ (ESP-XB2.kicad_sym, ESP-XB2.pretty; the tables'
#          ${KIPRJMOD}/../lib/ become ${KIPRJMOD}/lib/)
#   new/   the files of live/ that 9e93807 changed (the B3a import: "ESP-XB2@9e93807"), and a README the tests skip.
#          The tests also import a changed footprint and changed design rules, which that commit doesn't have, so
#          live/ has Castellated_1x1 from before deab977 changed it, and new/ the project file of eacf32a (0.09 mm
#          clearance and track width, where live/ has 0.15 mm)
#
#   scripts/testboards/esp-xb2-import.sh <ESP-XB2 checkout>
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

repo=${1:?usage: esp-xb2-import.sh <ESP-XB2 checkout>}
commit=9e93807
footprint=deab977
rules=eacf32a
out=$CACHE/testboards/esp-xb2-import
for c in $commit $footprint $rules; do
  git -C "$repo" cat-file -e "$c^{commit}" || die "$c is not a commit of $repo"
done
rm -rf "$out"
mkdir -p "$out/live" "$out/new"

# tree <rev> <dir>: the project's files at <rev>
tree() {
  local rev=$1 dir=$2 f
  for f in esp-xb2-head.kicad_pcb esp-xb2-head.kicad_pro esp-xb2-head.kicad_sch fp-lib-table sym-lib-table; do
    git -C "$repo" show "$rev:hardware/pcb/head/$f" >"$dir/$f"
  done
  sed -i 's#${KIPRJMOD}/../lib/#${KIPRJMOD}/lib/#' "$dir/fp-lib-table" "$dir/sym-lib-table"
  mkdir -p "$dir/lib/ESP-XB2.pretty"
  git -C "$repo" show "$rev:hardware/pcb/lib/ESP-XB2.kicad_sym" >"$dir/lib/ESP-XB2.kicad_sym"
  git -C "$repo" ls-tree --name-only "$rev" hardware/pcb/lib/ESP-XB2.pretty/ | while read -r f; do
    git -C "$repo" show "$rev:$f" >"$dir/lib/ESP-XB2.pretty/$(basename "$f")"
  done
}
tree "$commit^" "$out/live"
git -C "$repo" show "$footprint^:hardware/pcb/lib/ESP-XB2.pretty/Castellated_1x1.kicad_mod" \
  >"$out/live/lib/ESP-XB2.pretty/Castellated_1x1.kicad_mod"
t=$(mktemp -d)
trap 'rm -rf "$t"' EXIT
tree "$commit" "$t"
git -C "$repo" show "$rules:hardware/pcb/head/esp-xb2-head.kicad_pro" >"$t/esp-xb2-head.kicad_pro"
(cd "$t" && find . -type f | sed 's#^\./##') | while read -r f; do
  if ! cmp -s "$t/$f" "$out/live/$f"; then
    mkdir -p "$(dirname "$out/new/$f")"
    cp "$t/$f" "$out/new/$f"
  fi
done
printf 'ESP-XB2@%s: the files it changed in the head board project, a footprint, and design rules (scripts/testboards/esp-xb2-import.sh)\n' \
  "$(git -C "$repo" rev-parse --short=7 "$commit")" >"$out/new/README"
(cd "$out" && find . -type f | sort)
