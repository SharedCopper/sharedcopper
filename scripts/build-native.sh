#!/usr/bin/env bash
# Native builds in the sharedcopper-native image (Ubuntu 24.04):
#   scripts/build-native.sh oracle     kicad-cli from the pristine pinned commit (~30-40 min cold)
#   scripts/build-native.sh harness    core-harness, natively, from the patched tree
# Logs: build/logs/native-<what>.log.
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

what=${1:?oracle|harness}
case $what in
  oracle) KICAD_NO_PATCHES=1 bash "$ROOT/scripts/fetch-kicad.sh" "$BUILD/src/kicad-pristine" ;;
  # The pristine commit plus only the Clipper2 determinism fix (0020), to show that this fix
  # is the only difference between our fills and stock kicad-cli's.
  oracle-clipper) KICAD_ONLY_PATCHES='0020-*' bash "$ROOT/scripts/fetch-kicad.sh" "$BUILD/src/kicad-clipper" ;;
  # The pristine commit plus every determinism fix (sort ties that differ between libc++ and
  # libstdc++, or on history or memory layout: Clipper2 0020, netlist pins 0042, netlist unit order
  # 0043, unit pins 0044; the importers' Allegro user layers 0088 and outline chaining 0089; the packed
  # R-tree's bulk load 0104), to show that they are the whole difference between our core and stock
  # kicad-cli (M7, plans/core-size.md).
  oracle-det) KICAD_ONLY_PATCHES='@(0020|0042|0043|0044|0088|0089|0104)-*' bash "$ROOT/scripts/fetch-kicad.sh" "$BUILD/src/kicad-det" ;;
  harness|harness-clang) bash "$ROOT/scripts/fetch-kicad.sh" ;;
esac
mkdir -p "$LOGS"
set +e
timed "native-$what" in_image native bash scripts/native/kicad.sh "$what" 2>&1 | tee "$LOGS/native-$what.log"
exit "${PIPESTATUS[0]}"
