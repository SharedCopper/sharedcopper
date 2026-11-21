/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Embind API of the KiCad web core (docs/build/m0-recipe.md §5.2). Every call is synchronous
 * and blocks on KiCad's thread pool, so the module must run on Node's main thread or in a Web
 * Worker, never on a browser's main thread.
 *
 *   init(configJson)              -> 0 on success (idempotent)
 *   loadBoard(pcb, pro?)          -> handle > 0 (throws on error); pro may be null/undefined
 *   saveBoard(h)                  -> Uint8Array, kicad-cli `pcb upgrade --force` semantics
 *   runDrc(h, optsJson)           -> JSON report (kicad-cli --format json), plus "summary"
 *   fillZones(h)                  -> JSON summary
 *   stats(h), selfCheck(), version()
 *   freeBoard(h)
 */

#include "harness.h"
#include "headless_app.h"

#include <emscripten/bind.h>
#include <emscripten/val.h>

#include <fstream>
#include <sstream>
#include <stdexcept>
#include <string>
#include <sys/stat.h>

#include <wx/string.h>

using emscripten::val;

namespace
{
int g_nextDir = 1;


void writeBytes( const std::string& aPath, const val& aBytes )
{
    std::vector<uint8_t> data = emscripten::convertJSArrayToNumberVector<uint8_t>( aBytes );
    std::ofstream        out( aPath, std::ios::binary );
    out.write( reinterpret_cast<const char*>( data.data() ), data.size() );
}


std::string readText( const std::string& aPath )
{
    std::ifstream      in( aPath, std::ios::binary );
    std::ostringstream ss;
    ss << in.rdbuf();
    return ss.str();
}


val toUint8Array( const std::string& aData )
{
    val view = val( emscripten::typed_memory_view( aData.size(),
                                                   reinterpret_cast<const uint8_t*>( aData.data() ) ) );
    // Copy out of the wasm heap: the view dies with aData.
    return val::global( "Uint8Array" ).new_( view );
}


std::map<int, std::string> g_paths;


int init( std::string aConfigJson )
{
    static char  arg0[] = "kicad-web-core";
    static char* argv[] = { arg0, nullptr };
    wxString     err;

    if( !KICADWEB::StartHeadless( 1, argv, &err ) )
        throw std::runtime_error( "init failed: " + err.ToStdString() );

    return 0;
}


int loadBoard( val aPcb, val aPro )
{
    std::string dir = "/work/" + std::to_string( g_nextDir++ );
    mkdir( "/work", 0755 );
    mkdir( dir.c_str(), 0755 );

    std::string pcb = dir + "/board.kicad_pcb";
    writeBytes( pcb, aPcb );

    if( !aPro.isNull() && !aPro.isUndefined() )
        writeBytes( dir + "/board.kicad_pro", aPro );

    wxString err;
    int      h = KICADWEB::LoadBoard( wxString::FromUTF8( pcb ), &err );

    if( !h )
        throw std::runtime_error( "loadBoard: " + err.ToStdString() );

    g_paths[h] = dir;
    return h;
}


val saveBoard( int aHandle )
{
    std::string out = g_paths[aHandle] + "/saved.kicad_pcb";
    wxString    err;

    if( !KICADWEB::UpgradeSave( aHandle, wxString::FromUTF8( out ), &err ) )
        throw std::runtime_error( "saveBoard: " + err.ToStdString() );

    return toUint8Array( readText( out ) );
}


std::string runDrc( int aHandle, std::string aOptsJson )
{
    bool        refill = aOptsJson.find( "\"refillZones\":true" ) != std::string::npos;
    std::string report = g_paths[aHandle] + "/drc.json";
    std::string summary = KICADWEB::RunDrc( aHandle, refill, wxString::FromUTF8( report ) );
    return "{\"summary\":" + summary + ",\"report\":" + readText( report ) + "}";
}


std::string fillZones( int aHandle ) { return KICADWEB::FillZones( aHandle ); }
std::string stats( int aHandle ) { return KICADWEB::Stats( aHandle ); }
std::string selfCheck() { return KICADWEB::SelfCheck(); }
std::string version() { return KICADWEB::Version(); }


void freeBoard( int aHandle )
{
    KICADWEB::FreeBoard( aHandle );
    g_paths.erase( aHandle );
}

} // namespace


EMSCRIPTEN_BINDINGS( kicad_web_core )
{
    emscripten::function( "init", &init );
    emscripten::function( "loadBoard", &loadBoard );
    emscripten::function( "saveBoard", &saveBoard );
    emscripten::function( "runDrc", &runDrc );
    emscripten::function( "fillZones", &fillZones );
    emscripten::function( "stats", &stats );
    emscripten::function( "selfCheck", &selfCheck );
    emscripten::function( "version", &version );
    emscripten::function( "freeBoard", &freeBoard );
}
