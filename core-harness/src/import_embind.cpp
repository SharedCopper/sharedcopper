/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Embind API of the importer module (kicad-web-import.mjs): KiCad's importers of other tools'
 * boards, apart from the core every browser downloads. The browser loads it in its own Worker when
 * someone converts a file there; the server, in a worker thread when someone has it convert one.
 * One conversion per instance is the intended use (import_board.h).
 *
 *   setEnv(name, value)           process environment (KICAD_WEB_FONT_DIRS), before init()
 *   init()                        -> 0 on success (idempotent)
 *   importBoard(name, data, format) -> JSON (import_board.h's ImportBoard): data is the other tool's
 *                                 file as a Uint8Array, name its file name, format "auto" or
 *                                 kicad-cli's --format value
 *   graphicsInfo(name, data, settings) -> JSON (import_graphics.h's GraphicsInfo): what pcbnew's
 *                                 Import Graphics dialog reads of a DXF or SVG file
 *   importGraphics(name, data, settings) -> JSON (ImportGraphics): its items, as pcbnew's clipboard
 *   version()
 */

#include "headless_app.h"
#include "import_board.h"
#include "import_graphics.h"

#include <build_version.h>
#include <kiface_base.h>
#include <cli/exit_codes.h>

#include <emscripten/bind.h>
#include <emscripten/val.h>

#include <cstdio>
#include <cstdlib>
#include <dirent.h>
#include <fstream>
#include <stdexcept>
#include <string>
#include <sys/stat.h>
#include <unistd.h>
#include <vector>

using emscripten::val;


// The importer module has pcbnew's face only, and no jobs but the import, which runs through
// import_board.cpp's own KIWAY.
const SHAREDCOPPER::HEADLESS_FACES& SHAREDCOPPER::HeadlessFaces()
{
    static const HEADLESS_FACES faces = {
        []( KIWAY::FACE_T ) -> KIFACE* { return nullptr; },
        []( PGM_BASE&, KIWAY& ) { return true; },
        []( JOB*, REPORTER*, PROGRESS_REPORTER* ) { return int( CLI::EXIT_CODES::ERR_UNKNOWN ); },
        nullptr,
        nullptr,
        nullptr,
    };

    return faces;
}


namespace
{
int g_serial = 0;


void setEnv( std::string aName, std::string aValue )
{
    setenv( aName.c_str(), aValue.c_str(), 1 );
}


int init()
{
    static char  arg0[] = "kicad-web-import";
    static char* argv[] = { arg0, nullptr };
    wxString     err;

    if( !SHAREDCOPPER::StartHeadless( 1, argv, &err ) )
        throw std::runtime_error( "init failed: " + err.ToStdString() );

    return 0;
}


std::string importBoard( std::string aName, val aData, std::string aFormat )
{
    // the file's own name (the importers name the project and its library after it), nothing above it
    size_t slash = aName.find_last_of( "/\\" );

    if( slash != std::string::npos )
        aName = aName.substr( slash + 1 );

    if( aName.empty() || aName == "." || aName == ".." )
        aName = "board";

    std::string dir = "/import-" + std::to_string( ++g_serial );
    std::string in = dir + "/in", out = dir + "/out";

    for( const std::string& d : { dir, in, out } )
        mkdir( d.c_str(), 0755 );

    std::vector<uint8_t> bytes = emscripten::convertJSArrayToNumberVector<uint8_t>( aData );
    std::string          path = in + "/" + aName;
    std::ofstream( path, std::ios::binary ).write( reinterpret_cast<const char*>( bytes.data() ), bytes.size() );

    return SHAREDCOPPER::ImportBoard( path, aFormat, out );
}


/// The file in the module's file system under its own name (whose extension picks the plugin)
std::string graphicsFile( std::string aName, const val& aData )
{
    size_t slash = aName.find_last_of( "/\\" );

    if( slash != std::string::npos )
        aName = aName.substr( slash + 1 );

    if( aName.empty() || aName == "." || aName == ".." )
        aName = "graphics";

    std::string dir = "/graphics-" + std::to_string( ++g_serial );
    mkdir( dir.c_str(), 0755 );

    std::vector<uint8_t> bytes = emscripten::convertJSArrayToNumberVector<uint8_t>( aData );
    std::string          path = dir + "/" + aName;
    std::ofstream( path, std::ios::binary ).write( reinterpret_cast<const char*>( bytes.data() ), bytes.size() );
    return path;
}


std::string graphicsInfo( std::string aName, val aData, std::string aSettings )
{
    return SHAREDCOPPER::GraphicsInfo( graphicsFile( aName, aData ), aSettings );
}


std::string importGraphics( std::string aName, val aData, std::string aSettings )
{
    return SHAREDCOPPER::ImportGraphics( graphicsFile( aName, aData ), aSettings );
}


std::string version()
{
    return std::string( GetBuildVersion().utf8_str() );
}

} // namespace


EMSCRIPTEN_BINDINGS( kicad_web_import )
{
    emscripten::function( "setEnv", &setEnv );
    emscripten::function( "init", &init );
    emscripten::function( "importBoard", &importBoard );
    emscripten::function( "graphicsInfo", &graphicsInfo );
    emscripten::function( "importGraphics", &importGraphics );
    emscripten::function( "version", &version );
}
