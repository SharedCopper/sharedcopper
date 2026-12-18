#!/usr/bin/env bash
# Native (Ubuntu 24.04) builds from the pinned KiCad commit. Runs INSIDE the sharedcopper-native image
# (scripts/build-native.sh starts it).
#
#   kicad.sh oracle    full KiCad from the PRISTINE commit, installed to $ORACLE_INSTALL_PREFIX (scripts/build-native.sh:
#                      the host's shared install, linked in as build/native/oracle-install)
#                      (provides kicad-cli, the reference for byte comparisons)
#   kicad.sh harness   KICAD_WEB_CORE=ON + core-harness from the PATCHED tree, native, to compare
#                      the wasm build against the same code compiled natively
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

N=$BUILD/native
mkdir -p "$N"

# Sources live in the tree ($ROOT), and the ccache is shared between trees (lib/common.sh): keep $ROOT out of
# __FILE__ and debug info, so an object from the cache is the one this tree would compile
prefix_map="-ffile-prefix-map=$ROOT/="
common_flags=(
  -G Ninja -DCMAKE_BUILD_TYPE=Release
  -DCMAKE_C_COMPILER_LAUNCHER=ccache -DCMAKE_CXX_COMPILER_LAUNCHER=ccache
  -DKICAD_BUILD_QA_TESTS=OFF -DKICAD_BUILD_I18N=OFF -DKICAD_USE_SENTRY=OFF
  -DKICAD_UPDATE_CHECK=OFF -DKICAD_INSTALL_DEMOS=OFF -DKICAD_USE_PCH=ON
)

case ${1:-} in
  oracle|oracle-*)
    # oracle: pristine commit. oracle-<name>: the tree build/src/kicad-<name> (e.g. the pristine
    # commit plus one fix), installed to build/native/<name>-install.
    name=${1#oracle}; name=${name#-}
    src=$BUILD/src/kicad-${name:-pristine}
    # Installed where scripts/build-native.sh says: the host's shared install of this series (it links it in here)
    b=$N/${name:+$name-}oracle
    prefix=${ORACLE_INSTALL_PREFIX:?set by scripts/build-native.sh}
    grep -qxF "CMAKE_INSTALL_PREFIX:PATH=$prefix" "$b/CMakeCache.txt" 2>/dev/null ||
      cmake -S "$src" -B "$b" "${common_flags[@]}" -DCMAKE_INSTALL_PREFIX="$prefix" \
        -DCMAKE_C_FLAGS="$prefix_map" -DCMAKE_CXX_FLAGS="$prefix_map"
    ninja -C "$b" -j "$JOBS"
    ninja -C "$b" install >/dev/null
    LD_LIBRARY_PATH="$prefix/lib" "$prefix/bin/kicad-cli" version ;;
  harness|harness-clang)
    # harness-clang: the same build compiled by clang (with libstdc++), to tell compiler effects
    # from library/ABI effects when native and wasm results differ.
    src=$BUILD/src/kicad
    b=$N/core
    compiler=()
    if [ "$1" = harness-clang ]; then
      b=$N/core-clang
      # (No C++20 module scanning: it would need clang-scan-deps.)
      compiler=(-DCMAKE_C_COMPILER=clang -DCMAKE_CXX_COMPILER=clang++ -DCMAKE_CXX_SCAN_FOR_MODULES=OFF)
    fi
    want=$( { echo "$1"; sed -n '/^  harness|/,/^  \*)/p' "$0"; cat "$ROOT/core-harness/CMakeLists.txt"; } | sha256sum | cut -c1-16)
    if [ ! -f "$b/build.ninja" ] || [ "$(cat "$b/.sharedcopper-configure" 2>/dev/null)" != "$want" ]; then
      # Function/data sections let the linker drop the editor code that whole-linked generators
      # drag in (see core-harness/CMakeLists.txt); wasm objects have that granularity anyway.
      cmake -S "$src" -B "$b" "${common_flags[@]}" "${compiler[@]}" -DKICAD_WEB_CORE=ON \
        -DKICAD_WEB_LAYER="$ROOT/web" -DKICAD_EXTRA_SUBDIRS="$ROOT/core-harness" \
        -DCMAKE_C_FLAGS="-ffunction-sections -fdata-sections $prefix_map" \
        -DCMAKE_CXX_FLAGS="-ffunction-sections -fdata-sections $prefix_map"
      echo "$want" >"$b/.sharedcopper-configure"
    fi
    ninja -C "$b" -j "$JOBS" core-harness ;;
  *) die "usage: kicad.sh oracle|harness|harness-clang" ;;
esac
