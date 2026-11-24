#!/usr/bin/env bash
# Probe: run the oracle kicad-cli's schematic jobs (upgrade, ERC, netlist) on one schematic, with
# the pinned environment of sch-suite.sh. Output in build/compare-sch-probe/.
#   scripts/compare/sch-oracle-probe.sh demos/complex_hierarchy/complex_hierarchy.kicad_sch
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

root=${1:?root.kicad_sch relative to the KiCad tree}
P=$BUILD/native/oracle-install
W=$BUILD/compare-sch-probe
rm -rf "$W"
mkdir -p "$W/cfg/10.99" "$W/p"
for v in "$W/cfg" "$W/cfg/10.99"; do
  printf 'MaximumThreads=8\n' >"$v/kicad_advanced"
  printf '(fp_lib_table\n  (version 7)\n)\n' >"$v/fp-lib-table"
  printf '(sym_lib_table\n  (version 7)\n)\n' >"$v/sym-lib-table"
done
cp -r "$(dirname "$BUILD/src/kicad/$root")/." "$W/p/"
f=$W/p/$(basename "$root")
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
export KICAD_CONFIG_HOME=$W/cfg LC_ALL=C TZ=UTC
cli=(in_image native env LD_LIBRARY_PATH="$P/lib" KICAD_STOCK_DATA_HOME="$P/share/kicad"
     FONTCONFIG_FILE="$FONTS/fonts.conf" "$P/bin/kicad-cli")
"${cli[@]}" sch erc --format json --units mm --severity-all -o "$W/erc.json" "$f" || echo "erc rc=$?"
"${cli[@]}" sch export netlist --format kicadsexpr -o "$W/out.net" "$f" || echo "netlist rc=$?"
"${cli[@]}" sch upgrade --force "$f" || echo "upgrade rc=$?"
ls -la "$W"
