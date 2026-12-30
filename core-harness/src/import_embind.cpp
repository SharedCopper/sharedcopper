/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Embind API of the importer module (kicad-web-import.mjs): KiCad's importers of other tools'
 * projects, apart from the core every browser downloads. The browser loads it in its own Worker when
 * someone converts a design there; the server, in a worker thread when someone has it convert one.
 * One conversion per instance is the intended use (import_project.h).
 *
 *   setEnv(name, value)           process environment (KICAD_WEB_FONT_DIRS), before init()
 *   init()                        -> 0 on success (idempotent)
 *   addFile(path, data)           one of the other tool's files (a Uint8Array) at its place in the
 *                                 design's folder
 *   importProject(options)        -> JSON (import_project.h's ImportProject) of the files added:
 *                                 the converted project, or the designs to choose from, and then the
 *                                 same call with options {"choice"} converts that one
 *   graphicsInfo(name, data, settings) -> JSON (import_graphics.h's GraphicsInfo): what pcbnew's
 *                                 Import Graphics dialog reads of a DXF, SVG, or image file
 *   graphicsPreview(settings) -> {width, height, level: Uint8Array}: the image graphicsInfo() read last,
 *                                 black where it will be traced (GraphicsPreview)
 *   importGraphics(name, data, settings) -> JSON (ImportGraphics): its items, as pcbnew's clipboard
 *   version()
 */

#include "embind_util.h"
#include "headless_app.h"
#include "import_graphics.h"
#include "import_project.h"
#include "schematic.h"

#include <build_version.h>
#include <kiface_base.h>
#include <cli/exit_codes.h>

#include <emscripten/bind.h>
#include <emscripten/val.h>

#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <stdexcept>
#include <string>
#include <sys/stat.h>
#include <vector>

using emscripten::val;


// The importer module has pcbnew's and eeschema's faces, and no jobs but the imports, which import_project.cpp runs
// itself.
const SHAREDCOPPER::HEADLESS_FACES& SHAREDCOPPER::HeadlessFaces()
{
    static const HEADLESS_FACES faces = {
        []( KIWAY::FACE_T aFace ) -> KIFACE* { return aFace == KIWAY::FACE_SCH ? SchKiface() : nullptr; },
        []( PGM_BASE& aProgram, KIWAY& aKiway ) { return SchKiface()->OnKifaceStart( &aProgram, KFCTL_CLI, &aKiway ); },
        []( JOB*, REPORTER*, PROGRESS_REPORTER* ) { return int( CLI::EXIT_CODES::ERR_UNKNOWN ); },
        nullptr,
        nullptr,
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
    static char  arg0[] = "/usr/bin/kicad-web-import";
    static char* argv[] = { arg0, nullptr };
    wxString     err;

    if( !SHAREDCOPPER::StartHeadless( 1, argv, &err ) )
        throw std::runtime_error( "init failed: " + err.ToStdString() );

    return 0;
}


/// The design's folder, and the converted project's: one of each per instance
const std::string IN_DIR = "/import/in";
const std::string OUT_DIR = "/import/out";


void writeFile( const std::string& aPath, const val& aData )
{
    std::vector<uint8_t> bytes = emscripten::convertJSArrayToNumberVector<uint8_t>( aData );
    std::ofstream( aPath, std::ios::binary ).write( reinterpret_cast<const char*>( bytes.data() ), bytes.size() );
}


void addFile( std::string aPath, val aData )
{
    // (nothing above the folder)
    std::filesystem::path path;

    for( const std::filesystem::path& part : std::filesystem::path( aPath ).relative_path() )
    {
        if( part != ".." && part != "." )
            path /= part;
    }

    if( path.empty() )
        throw std::runtime_error( "addFile: a file needs a name" );

    path = std::filesystem::path( IN_DIR ) / path;
    std::filesystem::create_directories( path.parent_path() );
    writeFile( path.string(), aData );
}


std::string importProject( std::string aOptions )
{
    std::filesystem::create_directories( IN_DIR );
    std::filesystem::create_directories( OUT_DIR );
    return SHAREDCOPPER::ImportProject( IN_DIR, aOptions, OUT_DIR );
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

    writeFile( dir + "/" + aName, aData );
    return dir + "/" + aName;
}


std::string graphicsInfo( std::string aName, val aData, std::string aSettings )
{
    return SHAREDCOPPER::GraphicsInfo( graphicsFile( aName, aData ), aSettings );
}


val graphicsPreview( std::string aSettings )
{
    return SHAREDCOPPER::EMBIND::PreviewVal( SHAREDCOPPER::GraphicsPreview( aSettings ) );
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
    emscripten::function( "addFile", &addFile );
    emscripten::function( "importProject", &importProject );
    emscripten::function( "graphicsInfo", &graphicsInfo );
    emscripten::function( "graphicsPreview", &graphicsPreview );
    emscripten::function( "importGraphics", &importGraphics );
    emscripten::function( "version", &version );
}
