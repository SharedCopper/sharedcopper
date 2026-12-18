#!/usr/bin/env bash
# Configure and build KiCad's core for wasm32 (KICAD_WEB_CORE, patches/kicad). Runs INSIDE the
# emsdk image (scripts/build-kicad-wasm.sh starts it) after scripts/wasm/deps.sh.
#
#   kicad.sh configure          (re)run CMake
#   kicad.sh build [target...]  ninja the given targets (default: all), configuring first if needed
#   kicad.sh status             list which library targets have been built
#
# Env: KEEP_GOING=1 builds with `ninja -k 0` to collect every error in one pass.
#      KICAD_EXTRA_SUBDIRS overrides the extra CMake subdirectories (default: core-harness). The
#      image build (Dockerfile) builds KiCad's libraries with it empty, so a harness change does not
#      invalidate that layer, then reconfigures with the harness.
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
. "$ROOT/scripts/wasm/flags.sh"

SYSROOT=$BUILD/wasm/sysroot
HOST=$BUILD/host
SRC=$BUILD/src/kicad
B=$BUILD/wasm/kicad
EMC=$(em-config CACHE)/sysroot
EXTRA_SUBDIRS=${KICAD_EXTRA_SUBDIRS-$ROOT/core-harness}
# WebGPU bindings for the RHI's WebGPU device: the local copy in the image (docker/base/toolchain.Dockerfile),
# so the link never downloads the port
EMDAWNWEBGPU_PORT=/opt/emdawnwebgpu/emdawnwebgpu_pkg/emdawnwebgpu.port.py
[ -f "$EMDAWNWEBGPU_PORT" ] || die "emdawnwebgpu missing at $EMDAWNWEBGPU_PORT (rebuild the emsdk image)"
command -v naga >/dev/null || die "naga missing (rebuild the emsdk image)"

export PKG_CONFIG_LIBDIR=$SYSROOT/lib/pkgconfig:$SYSROOT/share/pkgconfig
unset PKG_CONFIG_PATH

host_lemon() {
  if [ ! -x "$HOST/bin/lemon" ] || [ "$SRC/thirdparty/lemon/lemon.c" -nt "$HOST/bin/lemon" ]; then
    mkdir -p "$HOST/bin"
    cc -O2 -o "$HOST/bin/lemon" "$SRC/thirdparty/lemon/lemon.c"
  fi
}

configure() {
  host_lemon
  [ -x "$HOST/bin/protoc" ] || die "host protoc missing; run scripts/build-deps-wasm.sh first"
  [ -x "$SYSROOT/bin/wx-config" ] || die "wx-config missing; run scripts/build-deps-wasm.sh first"
  local launcher=()
  command -v ccache >/dev/null && launcher=(-DCMAKE_C_COMPILER_LAUNCHER=ccache -DCMAKE_CXX_COMPILER_LAUNCHER=ccache)
  emcmake cmake -S "$SRC" -B "$B" -G Ninja \
    -DCMAKE_BUILD_TYPE=Release \
    "${launcher[@]}" \
    -DKICAD_WEB_CORE=ON \
    -DKICAD_WEB_LAYER="$ROOT/web" \
    -DKICAD_EXTRA_SUBDIRS="$EXTRA_SUBDIRS" \
    -DCMAKE_MODULE_PATH="$ROOT/web/cmake" \
    -DCMAKE_PROJECT_INCLUDE="$ROOT/web/cmake/WebCoreProject.cmake" \
    -DCMAKE_PREFIX_PATH="$SYSROOT" \
    -DCMAKE_FIND_ROOT_PATH="$SYSROOT" \
    -DCMAKE_C_FLAGS="$EMFLAGS -ffile-prefix-map=$ROOT/=" \
    -DCMAKE_CXX_FLAGS="$EMFLAGS -ffile-prefix-map=$ROOT/= -Xclang -fno-pch-timestamp" \
    -DCMAKE_EXE_LINKER_FLAGS="$EM_LDFLAGS" \
    -DwxWidgets_CONFIG_EXECUTABLE="$SYSROOT/bin/wx-config" \
    -DLEMON_EXE="$HOST/bin/lemon" \
    -DKICAD_USE_CMAKE_FINDPROTOBUF=ON \
    -DProtobuf_PROTOC_EXECUTABLE="$HOST/bin/protoc" \
    -DProtobuf_INCLUDE_DIR="$SYSROOT/include" \
    -DProtobuf_LIBRARY="$SYSROOT/lib/libprotobuf.a" \
    -DZLIB_ROOT="$SYSROOT" \
    -DZSTD_INCLUDE_DIR="$SYSROOT/include" -DZSTD_LIBRARY="$SYSROOT/lib/libzstd.a" \
    -DBoost_ROOT="$SYSROOT" -DBoost_NO_SYSTEM_PATHS=ON \
    -DGLM_INCLUDE_DIR="$SYSROOT/include" \
    -DPython3_EXECUTABLE=/usr/bin/python3 -DPYTHON_EXECUTABLE=/usr/bin/python3 \
    -DKICAD_BUILD_QA_TESTS=OFF -DKICAD_BUILD_I18N=OFF -DKICAD_USE_SENTRY=OFF \
    -DKICAD_UPDATE_CHECK=OFF -DKICAD_INSTALL_DEMOS=OFF -DKICAD_USE_PCH=ON \
    -DKICAD_EMDAWNWEBGPU_PORT="$EMDAWNWEBGPU_PORT"
}

case ${1:-build} in
  configure)
    configure ;;
  build)
    shift || true
    # Re-run CMake when the configure recipe (or the web layer's CMake files, or what configuring makes
    # of wx: web/wx-headless, from the wx this build linked, deps.sh's stamp) changed.
    want=$( { declare -f configure; echo "$EMFLAGS" "${GUT_DISTINCT:-}"; cat "$ROOT"/web/cmake/*.cmake "$ROOT"/web/wasm_object.py \
              "$ROOT"/web/wx-headless/*.{py,txt} "$BUILD"/wasm/stamps/wx
              [ -z "$EXTRA_SUBDIRS" ] || { echo "$EXTRA_SUBDIRS"; cat "$ROOT"/core-harness/CMakeLists.txt; }; } |
            sha256sum | cut -c1-16)
    if [ ! -f "$B/build.ninja" ] || [ "$(cat "$B/.sharedcopper-configure" 2>/dev/null)" != "$want" ]; then
      configure
      echo "$want" >"$B/.sharedcopper-configure"
    fi
    ninja -C "$B" -j "$JOBS" ${KEEP_GOING:+-k 0} "$@" ;;
  status)
    find "$B" -name '*.a' -newer "$B/CMakeCache.txt" -printf '%TY-%Tm-%Td %TH:%TM  %s  %p\n' | sort ;;
  *) die "usage: kicad.sh configure|build [targets]|status" ;;
esac
