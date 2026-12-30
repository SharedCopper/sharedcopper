# Pinned wasm32 dependency sources. NAME_URL may list mirrors separated by spaces.
# sha256 values are cross-checked against PCBJam's pins (scripts/common/versions.sh @9a082484,
# themselves checked against distro ports) where the file is the same; the rest were recorded
# on first download (TOFU) on 2026-11-21 and are marked so.

ZLIB_VERSION=1.3.1
ZLIB_URL="https://zlib.net/fossils/zlib-1.3.1.tar.gz https://github.com/madler/zlib/releases/download/v1.3.1/zlib-1.3.1.tar.gz"
ZLIB_SHA256=9a93b2b7dfdac77ceba5a558a580e74667dd6fede4585b91eefb60f03b72df23

# TOFU. Noble ships libpng 1.6.43 (cairo's PNG surface: common/plotters/PNG_plotter.cpp).
LIBPNG_VERSION=1.6.43
LIBPNG_URL="https://download.sourceforge.net/libpng/libpng-1.6.43.tar.xz https://github.com/pnggroup/libpng/archive/refs/tags/v1.6.43.tar.gz"
LIBPNG_SHA256=6a5ca0652392a2d7c9db2ae5b40210843c0bbc081cbd410825ab00cc59f14a6c

ZSTD_VERSION=1.5.5
ZSTD_URL=https://github.com/facebook/zstd/releases/download/v1.5.5/zstd-1.5.5.tar.gz
ZSTD_SHA256=9c4396cc829cfae319a6e2615202e82aad41372073482fce286fac78646d3ee4

PROTOBUF_VERSION=3.21.12
PROTOBUF_URL=https://github.com/protocolbuffers/protobuf/releases/download/v21.12/protobuf-cpp-3.21.12.tar.gz
PROTOBUF_SHA256=4eab9b524aa5913c6fffb20b2a8abf5ef7f95a80bc0701f3a6dbb4c607f73460

BOOST_VERSION=1.84.0
BOOST_URL="https://archives.boost.io/release/1.84.0/source/boost_1_84_0.tar.gz https://sourceforge.net/projects/boost/files/boost/1.84.0/boost_1_84_0.tar.gz/download"
BOOST_SHA256=a5800f405508f5df8114558ca9855d2640a2de8f0445f051fa1c7c3383045724

FREETYPE_VERSION=2.13.2
FREETYPE_URL="https://download.savannah.gnu.org/releases/freetype/freetype-2.13.2.tar.xz https://downloads.sourceforge.net/freetype/freetype-2.13.2.tar.xz"
FREETYPE_SHA256=12991c4e55c506dd7f9b765933e62fd2be2e06d421505d7950a132e4f1bb484d

HARFBUZZ_VERSION=8.3.0
HARFBUZZ_URL=https://github.com/harfbuzz/harfbuzz/releases/download/8.3.0/harfbuzz-8.3.0.tar.xz
HARFBUZZ_SHA256=109501eaeb8bde3eadb25fab4164e993fbace29c3d775bcaa1c1e58e2f15f847

PIXMAN_VERSION=0.42.2
PIXMAN_URL=https://cairographics.org/releases/pixman-0.42.2.tar.gz
PIXMAN_SHA256=ea1480efada2fd948bc75366f7c349e1c96d3297d09a3fe62626e38e234a625e

CAIRO_VERSION=1.18.0
CAIRO_URL=https://cairographics.org/releases/cairo-1.18.0.tar.xz
CAIRO_SHA256=243a0736b978a33dee29f9cca7521733b78a65b5418206fef7bd1c3d4cf10b64

GLM_VERSION=0.9.9.8
GLM_URL=https://github.com/g-truc/glm/releases/download/0.9.9.8/glm-0.9.9.8.zip
GLM_SHA256=37e2a3d62ea3322e43593c34bae29f57e3e251ea89f4067506c94043769ade4c

# TOFU (2026-12-07). RapidJSON, header-only, for OCCT's glTF writer (TKDEGLTF: KiCad's GLB export). Its last
# release (1.1.0, 2016) doesn't build with current compilers; a master commit is what distributions package.
RAPIDJSON_VERSION=297637bc0a0f00dc504dbc1a47ebdaa577f8ae19
RAPIDJSON_URL=https://github.com/Tencent/rapidjson/archive/297637bc0a0f00dc504dbc1a47ebdaa577f8ae19.tar.gz
RAPIDJSON_SHA256=104f57d1512da80740a3eca7d7b2acee7f749d79dbf15328ad1869c5c962011b

# TOFU (2026-12-29). Mesa's GLU, for its polygon tessellator (KiCad's VRML export): Emscripten has only the header.
GLU_VERSION=9.0.3
GLU_URL=https://archive.mesa3d.org/glu/glu-9.0.3.tar.xz
GLU_SHA256=bd43fe12f374b1192eb15fe20e45ff456b9bc26ab57f0eee919f96ca0f8a330f

# TOFU (2026-12-06). Open CASCADE for the 3D model loaders (kicad-web-models, not the core): KiCad's
# STEP/IGES reader. GitHub's tag archive; if its bytes ever change, check the new one and update the sum.
OCCT_VERSION=8.0.2
OCCT_URL=https://github.com/Open-Cascade-SAS/OCCT/archive/refs/tags/V8_0_2.tar.gz
OCCT_SHA256=4b3ecaa559cd4f772a8a763668ca692bf79a36b05c41e8871139eb8d4625de9c

# Headers only (the library is our stub in web/stubs).
CURL_VERSION=8.5.0
CURL_URL=https://curl.se/download/curl-8.5.0.tar.gz
CURL_SHA256=05fc17ff25b793a437a0906e0484b82172a9f4de02be5ed447e0cab8c3475add

LIBGIT2_VERSION=1.7.1
LIBGIT2_URL=https://github.com/libgit2/libgit2/archive/refs/tags/v1.7.1.tar.gz
LIBGIT2_SHA256=17d2b292f21be3892b704dddff29327b3564f96099a1c53b00edc23160c71327

# TOFU. Noble ships nng 1.7.2; headers only (stub library).
NNG_VERSION=1.7.2
NNG_URL=https://github.com/nanomsg/nng/archive/refs/tags/v1.7.2.tar.gz
NNG_SHA256=40e6af7bdd5d02ee98ba8fe5fd5c149ce3e5a555f202cdc837e3ead2d7cc7534

# TOFU. Noble ships SQLite 3.45.1.
SQLITE_VERSION=3.45.1
SQLITE_URL=https://www.sqlite.org/2024/sqlite-autoconf-3450100.tar.gz
SQLITE_SHA256=cd9c27841b7a5932c9897651e20b86c701dd740556989b01ca596fcfa3d49a0a

# PCBJam's wx fork (DOM port, 3.2.6-based), branch wasm-port, 2026-11-03 5:06 AM PST (13:06Z).
WX_REPO=https://github.com/PCBJam/wxWidgets.git
WX_COMMIT=852e2c5ef91d3048706c2917da09dfbc94b8bb11
