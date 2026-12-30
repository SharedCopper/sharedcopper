#!/usr/bin/env bash
# Native builds in the sharedcopper-native image (Ubuntu 24.04):
#   scripts/build-native.sh oracle     kicad-cli from the pristine pinned commit (~30-40 min cold)
#   scripts/build-native.sh harness    core-harness, natively, from the patched tree
# Logs: build/logs/native-<what>.log.
#
# The oracles (kicad-cli from the pinned commit, with no patch or a few) are the same for every checkout on the host,
# so each is built once into $SHARED_CACHE/oracle/<variant>-<key> (lib/common.sh) and linked into the checkout as
# build/native/[<variant>-]oracle-install. The key hashes the patch series, this recipe and the native image; a
# checkout that needs one another checkout is building waits for it (flock). Installs unused for 30 days are removed.
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

what=${1:?oracle|harness}
fetch=()
case $what in
  oracle) fetch=(env KICAD_NO_PATCHES=1) src=$BUILD/src/kicad-pristine ;;
  # The pristine commit plus only the Clipper2 determinism fix (0020), to show that this fix
  # is the only difference between our fills and stock kicad-cli's.
  oracle-clipper) fetch=(env KICAD_ONLY_PATCHES='0020-*') src=$BUILD/src/kicad-clipper ;;
  # The pristine commit plus every determinism fix (sort ties that differ between libc++ and
  # libstdc++, or on history or memory layout: Clipper2 0020, netlist pins 0042, netlist unit order
  # 0043, unit pins 0044; the importers' Allegro user layers 0088 and outline chaining 0089; the packed
  # R-tree's bulk load 0104), to show that they are the whole difference between our core and stock
  # kicad-cli (M7, plans/core-size.md).
  oracle-det) fetch=(env KICAD_ONLY_PATCHES='@(0020|0042|0043|0044|0088|0089|0104)-*') src=$BUILD/src/kicad-det ;;
  harness|harness-clang) fetch=(env) src=$BUILD/src/kicad ;;
  *) die "usage: build-native.sh oracle|oracle-clipper|oracle-det|harness|harness-clang" ;;
esac
mkdir -p "$LOGS"

build() {
  "${fetch[@]}" bash "$ROOT/scripts/fetch-kicad.sh" "$src"
  set +e
  timed "native-$what" in_image native bash scripts/native/kicad.sh "$what" 2>&1 | tee "$LOGS/native-$what.log"
  local status=${PIPESTATUS[0]}
  set -e
  return "$status"
}

case $what in
  harness*)
    build
    # A KiCad function its libraries don't export is only missed when the harness starts
    status=0 dir=core
    [ "$what" = harness ] || dir=core-clang
    in_image native env LD_BIND_NOW=1 "$BUILD/native/$dir/extra/core-harness/core-harness" >"$LOGS/native-start.log" 2>&1 || status=$?
    [ $status != 127 ] || die "the harness doesn't start: $(grep -a 'lookup error\|cannot open' "$LOGS/native-start.log" | tail -1)"
    exit
    ;;
esac

variant=${what#oracle}
variant=${variant#-}
link=$BUILD/native/${variant:+$variant-}oracle-install
series=$("${fetch[@]}" KICAD_SERIES_ONLY=1 bash "$ROOT/scripts/fetch-kicad.sh" "$src")
key=$( { echo "$series"; sed -n '/^common_flags=(/,/^)/p; /^  oracle|oracle-\*)/,/;;$/p' "$ROOT/scripts/native/kicad.sh"
         image_tag native; } | sha256sum | cut -c1-16)
shared=$SHARED_CACHE/oracle/${variant:-pristine}-$key
mkdir -p "$SHARED_CACHE/oracle" "$BUILD/native"
exec 8>"$shared.lock"
flock 8
if [ -f "$shared/.complete" ]; then
  log "kicad-cli $what: the host's shared build $shared"
else
  log "kicad-cli $what: building into $shared"
  export ORACLE_INSTALL_PREFIX=$shared
  build
  touch "$shared/.complete"
fi
touch "$shared/.complete" # last used
[ -L "$link" ] || [ ! -e "$link" ] || rm -rf "$link" # this checkout's own install from before the shared ones
ln -sfn "$shared" "$link"
in_image native env LD_LIBRARY_PATH="$link/lib" "$link/bin/kicad-cli" version
flock -u 8

# Installs no checkout has used for 30 days (each is a few GB), unless another build holds them
for stamp in "$SHARED_CACHE"/oracle/*/.complete; do
  d=${stamp%/.complete}
  [ "$d" != "$shared" ] && [ -n "$(find "$stamp" -mtime +30)" ] || continue
  ( flock -n 9 || exit 0; log "removing the unused oracle $d"; rm -rf "$d"; rm -f "$d.lock" ) 9>"$d.lock"
done
