// SPDX-License-Identifier: AGPL-3.0-or-later
// Stand-in for libcurl (kicad_curl/*: PCM, HTTP libraries, update check) in the wasm build.
//
// The browser core never uses this library, but KiCad's CMake requires it and some linked code
// references it. This archive (built into build/wasm/sysroot/lib by scripts/wasm/deps.sh) lets
// KiCad's find_package() succeed unchanged. Functions are added here as the link reports them;
// each returns an error code, so nothing fails silently (docs/build/m0-recipe.md §3.1, R10).

int kicadweb_curl_stub_present = 1;
