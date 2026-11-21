// SPDX-License-Identifier: AGPL-3.0-or-later
// Stand-in for libcurl (kicad_curl/*: PCM, HTTP libraries, update check) in the wasm build.
//
// The browser core makes no HTTP requests itself; the host page does. KiCad initialises curl at
// startup (KICAD_CURL::Init), so global init succeeds, and the version string says what this is.
// Built into build/wasm/sysroot/lib/libcurl.a by scripts/wasm/deps.sh. Functions are added as the
// link reports them (docs/build/m0-recipe.md §3.1, R10).

#include <curl/curl.h>

CURLcode curl_global_init( long flags )
{
    (void) flags;
    return CURLE_OK;
}

void curl_global_cleanup( void )
{
}

char* curl_version( void )
{
    return (char*) "none (KiCad web core: no libcurl)";
}
