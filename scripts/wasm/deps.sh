#!/usr/bin/env bash
# Build the wasm32 dependencies into build/wasm/sysroot. Runs INSIDE the emsdk image
# (scripts/build-deps-wasm.sh starts it). Each dependency is skipped when its stamp matches a hash
# of its recipe (the build_<name> function body, its version line and the shared flags), so
# re-runs only rebuild what changed.
#
#   deps.sh [name...]     build the named deps (default: all, in dependency order)
#   FORCE=1 deps.sh zstd  rebuild even if stamped
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
. "$ROOT/scripts/wasm/versions.sh"
. "$ROOT/scripts/wasm/flags.sh"

SYSROOT=$BUILD/wasm/sysroot
OBJ=$BUILD/wasm/obj
STAMPS=$BUILD/wasm/stamps
SRCS=$BUILD/src
HOST=$BUILD/host
DL=$CACHE/downloads
mkdir -p "$SYSROOT"/{include,lib/pkgconfig,share} "$OBJ" "$STAMPS" "$SRCS" "$HOST/bin" "$DL"

# Keep the host's pkg-config files out of cross builds.
export PKG_CONFIG_LIBDIR=$SYSROOT/lib/pkgconfig:$SYSROOT/share/pkgconfig
unset PKG_CONFIG_PATH

ALL=(zlib libpng zstd protobuf boost freetype harfbuzz pixman cairo glm curl_headers libgit2_headers
     nng_headers sqlite webstubs wx rapidjson occt)

# --- helpers -------------------------------------------------------------------------------

# fetch NAME: download NAME_URL (first mirror that works) to .cache/downloads and verify
# NAME_SHA256. An empty pin prints the hash and continues (TOFU); record it in versions.sh.
fetch() {
  local var=$1 urls sha file url got
  urls=${var}_URL; urls=${!urls}
  sha=${var}_SHA256; sha=${!sha:-}
  file=$(basename "${urls%% *}")
  [ "$file" = download ] && file=$(basename "$(dirname "${urls%% *}")")
  file=$(echo "$var" | tr A-Z a-z)-$file
  if [ ! -f "$DL/$file" ]; then
    for url in $urls; do
      echo "  downloading $url" >&2
      curl -fsSL --retry 3 --connect-timeout 20 -o "$DL/$file.part" "$url" || continue
      # (a mirror that serves something else is skipped: CI once got another file from zlib.net)
      got=$(sha256sum "$DL/$file.part" | cut -d' ' -f1)
      if [ -n "$sha" ] && [ "$got" != "$sha" ]; then
        echo "  $url: sha256 mismatch (got $got, want $sha); trying the next mirror" >&2
        rm -f "$DL/$file.part"
        continue
      fi
      mv "$DL/$file.part" "$DL/$file"
      break
    done
    [ -f "$DL/$file" ] || die "could not download $var (no mirror gave sha256 ${sha:-anything})"
  fi
  got=$(sha256sum "$DL/$file" | cut -d' ' -f1)
  if [ -z "$sha" ]; then
    echo "  TOFU: ${var}_SHA256=$got  (record it in scripts/wasm/versions.sh)" >&2
  elif [ "$got" != "$sha" ]; then
    rm -f "$DL/$file"
    die "$var sha256 mismatch: got $got, want $sha"
  fi
  printf '%s' "$DL/$file"
}

# unpack NAME DIR: fresh extraction of NAME's archive into DIR (top-level dir stripped).
unpack() {
  local var=$1 dir=$2 file
  file=$(fetch "$var")
  rm -rf "$dir"
  mkdir -p "$dir"
  case $file in
    *.zip)
      local tmp; tmp=$(mktemp -d)
      unzip -q "$file" -d "$tmp"
      mv "$tmp"/*/* "$dir"/ 2>/dev/null || mv "$tmp"/* "$dir"/
      rm -rf "$tmp" ;;
    *) tar -xf "$file" -C "$dir" --strip-components=1 ;;
  esac
}

em_cmake() {
  local name=$1 src=$2
  shift 2
  rm -rf "${OBJ:?}/$name"
  emcmake cmake -S "$src" -B "$OBJ/$name" -G Ninja \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_INSTALL_PREFIX="$SYSROOT" \
    -DCMAKE_PREFIX_PATH="$SYSROOT" \
    -DCMAKE_FIND_ROOT_PATH="$SYSROOT" \
    -DBUILD_SHARED_LIBS=OFF \
    -DCMAKE_C_FLAGS="$EMFLAGS" \
    -DCMAKE_CXX_FLAGS="$EMFLAGS" \
    -DCMAKE_EXE_LINKER_FLAGS="$EM_LDFLAGS" \
    -DCMAKE_POLICY_VERSION_MINIMUM=3.5 \
    "$@"
  cmake --build "$OBJ/$name" -j "$JOBS"
  cmake --install "$OBJ/$name"
}

# Meson cross file (named $1) with the shared flags plus extra C/C++ args ("${@:2}"). Extra args
# belong here: -Dc_args on the meson command line replaces the cross file's c_args.
meson_cross() {
  local f=$OBJ/emscripten-$1.cross args="" a
  shift
  for a in $EMFLAGS -I"$SYSROOT/include" "$@"; do args+="'$a', "; done
  cat >"$f" <<EOF
[binaries]
c = 'emcc'
cpp = 'em++'
ar = 'emar'
ranlib = 'emranlib'
strip = 'emstrip'
pkg-config = 'pkg-config'

[host_machine]
system = 'emscripten'
cpu_family = 'wasm32'
cpu = 'wasm32'
endian = 'little'

[properties]
needs_exe_wrapper = true
pkg_config_libdir = '$SYSROOT/lib/pkgconfig'

[built-in options]
default_library = 'static'
b_staticpic = false
b_pie = false
c_args = [${args%, }]
cpp_args = [${args%, }]
c_link_args = ['-pthread', '-L$SYSROOT/lib']
cpp_link_args = ['-pthread', '-L$SYSROOT/lib']
EOF
  printf '%s' "$f"
}

copy_headers() { # src_dir dest_subdir
  mkdir -p "$SYSROOT/include/$2"
  cp -a "$1"/. "$SYSROOT/include/$2"/
}

# --- recipes -------------------------------------------------------------------------------

build_zlib() {
  local s=$SRCS/zlib
  unpack ZLIB "$s"
  (cd "$s" && CFLAGS="$EMFLAGS" emconfigure ./configure --static --prefix="$SYSROOT" &&
     emmake make -j "$JOBS" libz.a && emmake make install)
}

build_libpng() {
  unpack LIBPNG "$SRCS/libpng"
  em_cmake libpng "$SRCS/libpng" -DPNG_SHARED=OFF -DPNG_STATIC=ON -DPNG_TESTS=OFF \
    -DPNG_EXECUTABLES=OFF -DPNG_TOOLS=OFF -DZLIB_ROOT="$SYSROOT"
}

build_zstd() {
  unpack ZSTD "$SRCS/zstd"
  em_cmake zstd "$SRCS/zstd/build/cmake" -DZSTD_BUILD_PROGRAMS=OFF -DZSTD_BUILD_SHARED=OFF \
    -DZSTD_BUILD_STATIC=ON -DZSTD_BUILD_TESTS=OFF -DZSTD_MULTITHREAD_SUPPORT=ON
}

build_protobuf() {
  local s=$SRCS/protobuf
  unpack PROTOBUF "$s"
  # Host protoc from the same tarball (KiCad generates the API sources at build time).
  rm -rf "$HOST/protobuf"
  cmake -S "$s" -B "$HOST/protobuf" -G Ninja -DCMAKE_BUILD_TYPE=Release \
    -Dprotobuf_BUILD_TESTS=OFF -Dprotobuf_WITH_ZLIB=OFF -DCMAKE_POLICY_VERSION_MINIMUM=3.5
  cmake --build "$HOST/protobuf" -j "$JOBS" --target protoc
  cp "$HOST/protobuf/protoc" "$HOST/bin/protoc"
  # protoc finds the well-known types (google/protobuf/any.proto, ...) in <bin>/../include.
  rm -rf "$HOST/include/google/protobuf"
  (cd "$s/src" && find google/protobuf -name '*.proto' ! -name '*test*' ! -path '*/compiler/*' \
     -exec install -D -m 644 {} "$HOST/include/{}" \;)
  em_cmake protobuf "$s" -Dprotobuf_BUILD_TESTS=OFF -Dprotobuf_BUILD_PROTOC_BINARIES=OFF \
    -Dprotobuf_BUILD_LIBPROTOC=OFF -Dprotobuf_BUILD_SHARED_LIBS=OFF -Dprotobuf_WITH_ZLIB=OFF
}

build_boost() {
  local s=$SRCS/boost
  unpack BOOST "$s"
  (cd "$s" && ./bootstrap.sh --with-toolset=gcc >/dev/null)
  cat >"$s/user-config.jam" <<EOF
using clang : emscripten : em++ :
  <cxxflags>"$EMFLAGS"
  <cflags>"$EMFLAGS"
  <linkflags>"$EM_LDFLAGS"
  <archiver>emar
  <ranlib>emranlib ;
EOF
  # Headers (all of them) plus Boost.Locale, which KiCad requires (CMakeLists.txt:866).
  (cd "$s" && ./b2 -j"$JOBS" -q -d1 --user-config=user-config.jam --build-dir="$OBJ/boost" \
     --prefix="$SYSROOT" --with-locale toolset=clang-emscripten variant=release link=static \
     threading=multi boost.locale.icu=off boost.locale.iconv=on \
     boost.locale.posix=on boost.locale.std=on boost.locale.winapi=off install)
}

build_freetype() {
  unpack FREETYPE "$SRCS/freetype"
  em_cmake freetype "$SRCS/freetype" -DFT_DISABLE_BZIP2=ON -DFT_DISABLE_BROTLI=ON \
    -DFT_DISABLE_HARFBUZZ=ON -DFT_DISABLE_PNG=ON -DFT_REQUIRE_ZLIB=ON
}

build_harfbuzz() {
  unpack HARFBUZZ "$SRCS/harfbuzz"
  em_cmake harfbuzz "$SRCS/harfbuzz" -DHB_HAVE_FREETYPE=ON -DHB_HAVE_GLIB=OFF -DHB_HAVE_ICU=OFF \
    -DHB_HAVE_GOBJECT=OFF -DHB_HAVE_CAIRO=OFF -DHB_BUILD_UTILS=OFF -DHB_BUILD_SUBSET=OFF \
    -DCMAKE_CXX_FLAGS="$EMFLAGS -DHB_NO_PRAGMA_GCC_DIAGNOSTIC_ERROR"
}

build_pixman() {
  local cross
  unpack PIXMAN "$SRCS/pixman"
  cross=$(meson_cross pixman)
  rm -rf "$OBJ/pixman"
  meson setup "$OBJ/pixman" "$SRCS/pixman" --cross-file "$cross" --prefix="$SYSROOT" \
    --libdir=lib --buildtype=release -Dgtk=disabled -Dlibpng=disabled -Dtests=disabled \
    -Dopenmp=disabled
  ninja -C "$OBJ/pixman" -j "$JOBS"
  ninja -C "$OBJ/pixman" install
}

build_cairo() {
  local cross
  unpack CAIRO "$SRCS/cairo"
  # cairo-ft-private.h uses FT_Color without including its header (PCBJam build-cairo.sh).
  cross=$(meson_cross cairo -DHAVE_CTIME_R=1 -DHAVE_LOCALTIME_R=1 -DHAVE_GMTIME_R=1 \
            -I"$SYSROOT/include/freetype2" -include ft2build.h -include freetype/ftcolor.h)
  rm -rf "$OBJ/cairo"
  meson setup "$OBJ/cairo" "$SRCS/cairo" --cross-file "$cross" --prefix="$SYSROOT" \
    --libdir=lib --buildtype=release --wrap-mode=nodownload \
    -Dfontconfig=disabled -Dfreetype=enabled -Dglib=disabled -Dpng=enabled -Dxlib=disabled \
    -Dxcb=disabled -Dquartz=disabled -Dtee=disabled -Dzlib=enabled -Dtests=disabled \
    -Dspectre=disabled -Dsymbol-lookup=disabled -Dgtk_doc=false
  # Only the libraries: cairo's utility programs don't link under Emscripten (PCBJam
  # build-cairo.sh), so build the two static libraries and install the "devel" tag (libraries,
  # headers, .pc files) without the programs.
  ninja -C "$OBJ/cairo" -j "$JOBS" src/libcairo.a util/cairo-script/libcairo-script-interpreter.a
  meson install -C "$OBJ/cairo" --no-rebuild --tags devel
}

build_glm() {
  unpack GLM "$SRCS/glm"
  rm -rf "$SYSROOT/include/glm"
  copy_headers "$SRCS/glm/glm" glm
}

build_rapidjson() {
  unpack RAPIDJSON "$SRCS/rapidjson"
  rm -rf "$SYSROOT/include/rapidjson"
  copy_headers "$SRCS/rapidjson/include/rapidjson" rapidjson
}

build_curl_headers() {
  unpack CURL "$SRCS/curl"
  rm -rf "$SYSROOT/include/curl"
  copy_headers "$SRCS/curl/include/curl" curl
}

build_libgit2_headers() {
  unpack LIBGIT2 "$SRCS/libgit2"
  rm -rf "$SYSROOT/include/git2"
  cp "$SRCS/libgit2/include/git2.h" "$SYSROOT/include/"
  copy_headers "$SRCS/libgit2/include/git2" git2
}

build_nng_headers() {
  unpack NNG "$SRCS/nng"
  rm -rf "$SYSROOT/include/nng"
  copy_headers "$SRCS/nng/include/nng" nng
}

build_sqlite() {
  local s=$SRCS/sqlite o=$OBJ/sqlite
  unpack SQLITE "$s"
  rm -rf "$o"; mkdir -p "$o"
  emcc $EMFLAGS -DSQLITE_THREADSAFE=1 -DSQLITE_OMIT_LOAD_EXTENSION=1 -DSQLITE_ENABLE_FTS5=1 \
    -DSQLITE_ENABLE_COLUMN_METADATA=1 -c "$s/sqlite3.c" -o "$o/sqlite3.o"
  emar rcs "$SYSROOT/lib/libsqlite3.a" "$o/sqlite3.o"
  cp "$s/sqlite3.h" "$s/sqlite3ext.h" "$SYSROOT/include/"
}

# Open CASCADE, static, for KiCad's STEP/IGES model loader (plugins/3d/oce) in kicad-web-models only:
# no module switched on, just the toolkits the loader names (KiCad's KICAD_3D_IMPORT_OCC_NAMES) and
# what they pull in. No Tcl/Tk, FreeType, OpenGL/GLES or Draw: TKV3d/TKService come in through XCAF's
# colours but never draw.
build_occt() {
  local s=$SRCS/occt m
  unpack OCCT "$s"
  local off=()
  for m in FoundationClasses ModelingData ModelingAlgorithms Visualization ApplicationFramework DataExchange Draw DETools; do
    off+=(-DBUILD_MODULE_$m=OFF)
  done
  # -UOCC_CONVERT_SIGNALS: OCCT defines it on every non-MSVC build, turning OCC_CATCH_SIGNALS into setjmp inside
  # try blocks; wasm has no signals to convert, and wasm setjmp in a legacy-EH try makes LLVM emit a br_table with
  # an invalid depth (ShapeUpgrade_ShapeDivide::Perform: wasm-opt "popping from empty stack" at link). KiCad's
  # loaders include OCCT's headers without it too, so Standard_ErrorHandler is the same class on both sides.
  # STL, VRML, glTF, PLY and RWMesh: KiCad's 3D model exports (kicad-web-core-mcad) write and read them; glTF
  # needs RapidJSON (OCCT leaves TKDEGLTF out without it).
  em_cmake occt "$s" \
    -DCMAKE_CXX_FLAGS="$EMFLAGS -UOCC_CONVERT_SIGNALS" \
    "${off[@]}" \
    -DBUILD_ADDITIONAL_TOOLKITS="TKDESTEP TKDEIGES TKXCAF TKMesh TKBO TKPrim TKTObj TKDESTL TKDEVRML TKDEGLTF TKDEPLY TKRWMesh" \
    -DBUILD_LIBRARY_TYPE=Static \
    -DBUILD_DOC_Overview=OFF -DBUILD_SAMPLES_QT=OFF -DBUILD_Inspector=OFF -DBUILD_GTEST=OFF \
    -DUSE_TK=OFF -DUSE_FREETYPE=OFF -DUSE_FREEIMAGE=OFF -DUSE_OPENGL=OFF -DUSE_GLES2=OFF \
    -DUSE_RAPIDJSON=ON -D3RDPARTY_RAPIDJSON_INCLUDE_DIR="$SYSROOT/include" -DUSE_DRACO=OFF -DUSE_TBB=OFF -DUSE_VTK=OFF -DUSE_XLIB=OFF \
    -DUSE_FFMPEG=OFF -DUSE_OPENVR=OFF -DUSE_EIGEN=OFF \
    -DINSTALL_DIR="$SYSROOT" -DINSTALL_DIR_INCLUDE=include/opencascade -DINSTALL_DIR_LIB=lib \
    -DINSTALL_DIR_RESOURCE=share/opencascade/resources -DINSTALL_DIR_DATA=share/opencascade/data \
    -DINSTALL_DIR_SAMPLES=share/opencascade/samples -DINSTALL_DIR_DOC=share/doc/opencascade \
    -DINSTALL_DIR_CMAKE=lib/cmake/opencascade -DINSTALL_DIR_SCRIPT=share/opencascade/scripts \
    -DINSTALL_DIR_BIN=bin
  ls -l "$SYSROOT"/lib/libTK*.a
}

# Our C stubs for libraries the core links but must not use in the browser (curl, libgit2, nng).
# They stand in for the real archives so KiCad's unmodified find_package() calls succeed.
build_webstubs() {
  local o=$OBJ/webstubs f n
  rm -rf "$o"; mkdir -p "$o"
  for f in "$ROOT"/web/stubs/*_stub.c; do
    n=$(basename "$f" _stub.c)
    emcc $EMFLAGS -I"$ROOT/web/include" -I"$SYSROOT/include" -c "$f" -o "$o/$n.o"
    rm -f "$SYSROOT/lib/lib$n.a"
    emar rcs "$SYSROOT/lib/lib$n.a" "$o/$n.o"
  done
  # Recipe hash input: the stub sources themselves.
  cat "$ROOT"/web/stubs/*_stub.c >/dev/null
}

build_wx() {
  local s=$SRCS/wxwidgets o=$OBJ/wx
  if [ "$(git -C "$s" rev-parse HEAD 2>/dev/null)" != "$WX_COMMIT" ]; then
    rm -rf "$s"
    git init -q "$s"
    git -C "$s" remote add origin "$WX_REPO"
    git -C "$s" fetch -q --depth 1 origin "$WX_COMMIT"
    git -C "$s" -c advice.detachedHead=false checkout -q FETCH_HEAD
    git -C "$s" submodule -q update --init --depth 1 --jobs 8 \
      3rdparty/pcre 3rdparty/nanosvg src/expat src/png src/jpeg
  fi
  # Use the system config.sub (knows the bare "emscripten" alias) for wx and its nested
  # configures, via a SHELL wrapper (approach from PCBJam scripts/config/).
  # (Copied so it is executable whatever mode git checked it out with.)
  install -m 755 "$ROOT/scripts/wasm/config-shell.sh" "$OBJ/config-shell.sh"
  export CONFIG_SHELL=$OBJ/config-shell.sh SHELL=$OBJ/config-shell.sh
  for g in aclocal.m4 configure Makefile.in src/config.h.in; do
    [ -e "$s/3rdparty/pcre/$g" ] && touch "$s/3rdparty/pcre/$g"
  done
  rm -rf "$o"; mkdir -p "$o"
  # No --enable-utf8: keep wchar_t wxString like the native oracle (m0-recipe.md §3.2).
  (cd "$o" &&
   CFLAGS="$EMFLAGS -I$SYSROOT/include" CXXFLAGS="$EMFLAGS -I$SYSROOT/include -I$o/3rdparty/pcre/src" \
   LDFLAGS="$EM_LDFLAGS -L$SYSROOT/lib" \
   emconfigure "$s/configure" --host=wasm32-unknown-emscripten --prefix="$SYSROOT" --without-subdirs \
     --disable-shared --with-opengl --enable-exceptions --disable-richtext --without-libtiff \
     --disable-xlocale --with-cxx=17 --with-zlib=sys --with-regex=builtin \
     --with-libpng=builtin --with-libjpeg=builtin --with-expat=builtin \
     --disable-mediactrl --disable-webview)
  [ -e "$s/3rdparty/pcre/src/pcre2_chartables.c" ] ||
    ln -sf pcre2_chartables.c.dist "$s/3rdparty/pcre/src/pcre2_chartables.c"
  emmake make -C "$o/3rdparty/pcre" -j "$JOBS"
  emmake make -C "$o" -j "$JOBS" || emmake make -C "$o" -j1
  emmake make -C "$o" install
  # The fork's install rules leave out headers the wasm toolkit's public headers include
  # (wx/generic/statusbr.h, wx/generic/listctrl.h, ...). Add the whole source header tree
  # without overwriting anything install put there.
  cp -rn "$s/include/wx/." "$SYSROOT/include/wx-3.2/wx/"
  # The fork's configure adds `-sUSE_LIBPNG=1 -sUSE_ZLIB=1` (Emscripten ports) to the link flags
  # wx-config reports. wx itself uses its builtin libpng (--with-libpng=builtin) and our zlib
  # (-lz from the sysroot), and a port would be downloaded from GitHub at link time. Drop them.
  sed -i -e 's/ *-sUSE_LIBPNG=1//g' -e 's/ *-sUSE_ZLIB=1//g' "$SYSROOT"/lib/wx/config/*
  ! grep -l -- '-sUSE_' "$SYSROOT"/lib/wx/config/*
  # The port's JavaScript side (functions its EM_ASM blocks call, e.g. the localStorage-backed
  # wxConfig): programs link these with --pre-js, wx.js first.
  install -D -m 644 "$s/build/wasm/wx.js" "$SYSROOT/share/wx-wasm/wx.js"
  install -D -m 644 "$s/build/wasm/wx-dom.js" "$SYSROOT/share/wx-wasm/wx-dom.js"
  # wx installs host-suffixed archives (libwx_wasmu_core-3.2-wasm32-unknown-emscripten.a) but
  # wx-config --libs names them without the suffix (libwx_wasmu_core-3.2.a). Link the short names.
  local f
  for f in "$SYSROOT"/lib/libwx*-3.2-wasm32-unknown-emscripten.a; do
    ln -sf "$(basename "$f")" "${f%-wasm32-unknown-emscripten.a}.a"
  done
  # KiCad asks wx-config for richtext and webview; we build neither (PCBJam does the same).
  for c in richtext webview; do
    [ -e "$SYSROOT/lib/libwx_wasmu_$c-3.2.a" ] || emar rcs "$SYSROOT/lib/libwx_wasmu_$c-3.2.a"
  done
  ls -l "$SYSROOT"/lib/libwx*
}

# --- driver --------------------------------------------------------------------------------

recipe_hash() {
  local n=$1 v
  v=$(echo "${n%%_*}" | tr a-z A-Z)
  { declare -f "build_$n"; declare -f em_cmake meson_cross unpack; echo "$EMFLAGS $EM_LDFLAGS $EMSDK_VERSION";
    set | grep -E "^${v}_(VERSION|SHA256|COMMIT)=" || true
    if [ "$n" = webstubs ]; then cat "$ROOT"/web/stubs/* "$ROOT"/web/include/fontconfig/fontconfig.h; fi
    if [ "$n" = wx ]; then cat "$ROOT/scripts/wasm/config-shell.sh"; fi
  } | sha256sum | cut -c1-16
}

# One dependency per process: errexit must be live inside the recipe, which it is not when a
# function runs under `||` in the driver.
if [ "${1:-}" = --one ]; then
  "build_$2"
  exit 0
fi

targets=("$@")
[ ${#targets[@]} -gt 0 ] || targets=("${ALL[@]}")
for n in "${targets[@]}"; do
  declare -F "build_$n" >/dev/null || die "unknown dependency: $n"
  h=$(recipe_hash "$n")
  if [ -z "${FORCE:-}" ] && [ "$(cat "$STAMPS/$n" 2>/dev/null)" = "$h" ]; then
    echo "  $n: up to date ($h)"
    continue
  fi
  log "dep $n ($h)"
  rm -f "$STAMPS/$n"
  if ! timed "dep-$n" bash "${BASH_SOURCE[0]}" --one "$n" > >(tee "$LOGS/dep-$n.log") 2>&1; then
    sleep 1
    die "dep $n failed; see build/logs/dep-$n.log"
  fi
  echo "$h" >"$STAMPS/$n"
done
log "dependencies ready in $SYSROOT"
