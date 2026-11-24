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

// --- easy interface (KICAD_CURL_EASY: HTTP symbol libraries, sch_io_http_lib.cpp) ---------------
// No session can be made: KICAD_CURL_EASY's constructor sees NULL and throws "Unable to initialize
// CURL session", which the HTTP library plugin reports as a library that cannot be read. The rest
// is never reached without a session.

CURL* curl_easy_init( void )
{
    return NULL;
}

CURLcode curl_easy_setopt( CURL* curl, CURLoption option, ... )
{
    (void) curl;
    (void) option;
    return CURLE_UNSUPPORTED_PROTOCOL;
}

CURLcode curl_easy_perform( CURL* curl )
{
    (void) curl;
    return CURLE_UNSUPPORTED_PROTOCOL;
}

CURLcode curl_easy_getinfo( CURL* curl, CURLINFO info, ... )
{
    (void) curl;
    (void) info;
    return CURLE_UNSUPPORTED_PROTOCOL;
}

void curl_easy_cleanup( CURL* curl )
{
    (void) curl;
}

const char* curl_easy_strerror( CURLcode code )
{
    (void) code;
    return "libcurl is not available in the KiCad web core";
}

struct curl_slist* curl_slist_append( struct curl_slist* list, const char* data )
{
    (void) data;
    return list;
}

void curl_slist_free_all( struct curl_slist* list )
{
    (void) list;
}
