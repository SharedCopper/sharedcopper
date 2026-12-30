/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * core-harness command line, built natively and for Node (wasm with NODERAWFS):
 *
 *   core-harness selfcheck
 *   core-harness upgrade <in.kicad_pcb> <out.kicad_pcb>
 *       = kicad-cli pcb upgrade --force (on a copy)
 *   core-harness drc <in.kicad_pcb> <report.json> [--refill-zones] [--save-board <out.kicad_pcb>]
 *       = kicad-cli pcb drc --format json --units mm --severity-all [--refill-zones --save-board]
 *   core-harness stats <in.kicad_pcb>
 *   core-harness select <in.kicad_pcb> <script.json> <out.json>
 *       KiCad's selection tool on a viewer of the board (selection_script.h); the script's
 *       "viewer": {"width", "height", "x0", "y0", "nmPerPixel"} sets the view
 *   core-harness exchange <in.kicad_pcb> <libroot> <request.json> <out.kicad_pcb> <result.json>
 *       pcbnew's Change/Update Footprints (footprints.h EditExchangeFootprints, libraries at
 *       <libroot>/<nickname>.pretty), saved as every collaborating copy saves (tracks in reload order)
 *   core-harness dsn <in.kicad_pcb> <out.dsn> [<options.json>] [<result.json>]
 *       the board as a Specctra DSN design (autoroute.h AutorouteExportDsn; with no options, what
 *       kicad-cli pcb export specctra writes, named <out.dsn> as given)
 *   core-harness export <in.kicad_pcb> <command> <options.json text> <out dir>
 *       = kicad-cli pcb export <command> (pcb_exports.h: its options as JSON), the files written into <out dir>
 *   core-harness scene <in.kicad_pcb> <options.json text> <out.scene>
 *       what a 3D view of the board draws (board_scene.h BoardScene)
 *   core-harness import <folder of another tool's files> <out dir> [<options.json text>]
 *       the design in the folder as a KiCad project (import_project.h ImportProject), its files written into the
 *       (empty) <out dir>; a board alone = kicad-cli pcb import
 *   core-harness import-graphics <file.dxf|svg> <settings.json text> <out.txt>
 *       pcbnew's Import Graphics' items (import_graphics.h ImportGraphics), pcbnew's clipboard text
 *       written to <out.txt>; with <out.txt> "-", what the dialog reads of the file (GraphicsInfo)
 *   core-harness ses <in.kicad_pcb> <in.ses> <out.kicad_pcb> [<options.json>] [<result.json>]
 *       a router's session applied as one commit (AutorouteImportSes), the board saved as
 *       `pcb drc --save-board` saves it
 *   core-harness mcad export <in.kicad_pcb> <out.json> [<options.json>]
 *       the board's mechanical and copper geometry for an MCAD tool (mcad.h McadExport)
 *   core-harness mcad apply <in.kicad_pcb> <changes.json> <out.kicad_pcb> [<result.json>]
 *       an MCAD tool's changes applied as one commit (McadApply), the board saved as
 *       `pcb drc --save-board` saves it
 *
 * Schematics (schematic.h; IN is the root .kicad_sch of a hierarchy, symbols from its lib_symbols):
 *   core-harness sch load <in.kicad_sch>                  sheets, symbols, nets, load time
 *   core-harness sch save <in.kicad_sch> <out.kicad_sch>  = kicad-cli sch upgrade --force (on a copy)
 *   core-harness sch erc <in.kicad_sch> <report.json>
 *       = kicad-cli sch erc --format json --units mm --severity-all
 *   core-harness sch netlist <in.kicad_sch> <out.net>     = kicad-cli sch export netlist (KiCad s-expr)
 *   core-harness sch nets <in.kicad_sch> <out.json>       the connection graph's nets and their pins
 *   core-harness sch fidelity <in.kicad_sch> <out.json>   item state round trips (sch_collab.h) on
 *       the hierarchy as a document starts (duplicate KIIDs replaced, saved and loaded again in a
 *       copy of the project, <dir>-resaved), whether that save is a fixed point, the apply path
 *   core-harness sch edit <script.json> <out.json> <a.kicad_sch> <s.kicad_sch> <b.kicad_sch>
 *       scripted collaborative edits on three copies of a project (sch_edit_script.h); writes
 *       <out.json> and each copy's sheet files (<out.json>.copyN.json)
 *
 * The last stdout line is a JSON result with timings ("RESULT {...}").
 */

#include "autoroute.h"
#include "base64.h"
#include "board_scene.h"
#include "cvpcb.h"
#include "design_blocks.h"
#include "footprints.h"
#include "fp_catalog.h"
#include "harness.h"
#include "headless_app.h"
#include "import_graphics.h"
#include "import_project.h"
#include "mcad.h"
#include "pcb_exports.h"
#include "project_sync_script.h"
#include "sch_collab.h"
#include "sch_edit_script.h"
#include "sch_exports.h"
#include "sch_symbols.h"
#include "schematic.h"
#include "selection_script.h"
#include "sym_edit_script.h"
#include "fp_edit_script.h"
#include "fp_library.h"
#include "sym_library.h"
#include "viewer.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <filesystem>
#include <cstring>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>

#include <wx/string.h>

#if defined( __linux__ ) && !defined( __EMSCRIPTEN__ )
#include <csignal>
#include <execinfo.h>
#include <unistd.h>

/// A crash prints its call stack (native only) before the default handler ends the process
static void crashHandler( int aSignal )
{
    void* frames[64];
    int   n = backtrace( frames, 64 );

    fprintf( stderr, "core-harness: signal %d, call stack:\n", aSignal );
    backtrace_symbols_fd( frames, n, STDERR_FILENO );
    signal( aSignal, SIG_DFL );
    raise( aSignal );
}
#endif


static int usage()
{
    fprintf( stderr, "usage: core-harness selfcheck | upgrade IN OUT | "
                     "drc IN REPORT.json [--refill-zones] [--save-board OUT] | stats IN | scene IN OPTIONS OUT | "
                     "select IN SCRIPT.json OUT.json | exchange IN LIBROOT REQUEST.json OUT RESULT.json | "
                     "dsn IN OUT.dsn [OPTIONS.json [RESULT.json]] | export IN COMMAND OPTIONS OUT_DIR | "
                     "ses IN IN.ses OUT [OPTIONS.json [RESULT.json]] | "
                     "sch load IN.kicad_sch | sch save IN OUT | sch erc IN REPORT.json | "
                     "sch netlist IN OUT.net | sch nets IN OUT.json | sch fidelity IN OUT.json | "
                     "sch edit SCRIPT OUT A S B | "
                     "project sync SCRIPT OUT LIBROOT A.kicad_pcb S.kicad_pcb B.kicad_pcb | "
                     "fplib info LIBROOT OUT.json VERSION | "
                     "fplib edit LIBRARY.pretty SCRIPT.json OUT.json | fplib export LIBRARY.pretty TARGET OUT_DIR | "
                     "libs SCRIPT.json OUT.json FPROOT SYMROOT [PROJECT.kicad_sch] | "
                     "lib edit LIBRARY SCRIPT.json OUT.json | lib export LIBRARY TARGET OUT_DIR\n" );
    return 2;
}


static std::string readText( const char* aPath )
{
    std::ifstream      in( aPath, std::ios::binary );
    std::ostringstream ss;

    if( !in )
    {
        fprintf( stderr, "cannot read %s\n", aPath );
        exit( 1 );
    }

    ss << in.rdbuf();
    return ss.str();
}


static void writeText( const char* aPath, const std::string& aText )
{
    std::ofstream out( aPath, std::ios::binary );
    out << aText;

    if( !out )
    {
        fprintf( stderr, "cannot write %s\n", aPath );
        exit( 1 );
    }
}


/// A symbol library on disk (a .kicad_sym file or a .kicad_symdir folder) as SymLibLoad() takes it
static std::string libraryJson( const char* aPath )
{
    namespace fs = std::filesystem;
    nlohmann::json files = nlohmann::json::object();
    const bool     folder = fs::is_directory( aPath );

    if( folder )
    {
        for( const fs::directory_entry& e : fs::directory_iterator( aPath ) )
        {
            if( e.path().extension() == ".kicad_sym" || e.path().extension() == ".kicad_mod" )
                files[e.path().filename().string()] = readText( e.path().string().c_str() );
        }
    }
    else
    {
        files[fs::path( aPath ).filename().string()] = readText( aPath );
    }

    return nlohmann::json{ { "files", files }, { "folder", folder } }.dump();
}


int main( int argc, char** argv )
{
    if( argc < 2 )
        return usage();

    using CLOCK = std::chrono::steady_clock;
    auto     t0 = CLOCK::now();
    wxString err;

    if( !SHAREDCOPPER::StartHeadless( argc, argv, &err ) )
    {
        fprintf( stderr, "init failed: %s\n", err.ToStdString().c_str() );
        return 1;
    }

#if defined( __linux__ ) && !defined( __EMSCRIPTEN__ )
    for( int sig : { SIGSEGV, SIGBUS, SIGFPE, SIGILL, SIGABRT } )
        signal( sig, crashHandler );
#endif

    double      initMs = std::chrono::duration<double, std::milli>( CLOCK::now() - t0 ).count();
    std::string cmd = argv[1];
    std::string result;
    int         rc = 0;

    auto load = [&]( const char* aPath ) -> int
    {
        int h = SHAREDCOPPER::LoadBoard( wxString::FromUTF8( aPath ), &err );

        if( !h )
            fprintf( stderr, "load failed: %s\n", err.ToStdString().c_str() );

        return h;
    };

    if( cmd == "selfcheck" )
    {
        result = SHAREDCOPPER::SelfCheck();
        rc = result.find( "\"ok\":true" ) != std::string::npos ? 0 : 1;
    }
    else if( cmd == "upgrade" && argc == 4 )
    {
        int h = load( argv[2] );

        if( !h )
            return 1;

        if( !SHAREDCOPPER::UpgradeSave( h, wxString::FromUTF8( argv[3] ), &err ) )
        {
            fprintf( stderr, "save failed: %s\n", err.ToStdString().c_str() );
            return 1;
        }

        result = SHAREDCOPPER::Stats( h );
    }
    else if( cmd == "drc" && argc >= 4 )
    {
        bool        refill = false;
        const char* saveTo = nullptr;

        for( int i = 4; i < argc; ++i )
        {
            if( !strcmp( argv[i], "--refill-zones" ) )
                refill = true;
            else if( !strcmp( argv[i], "--save-board" ) && i + 1 < argc )
                saveTo = argv[++i];
            else
                return usage();
        }

        int h = load( argv[2] );

        if( !h )
            return 1;

        result = SHAREDCOPPER::RunDrc( h, refill, wxString::FromUTF8( argv[3] ) );

        if( saveTo && !SHAREDCOPPER::SaveBoard( h, wxString::FromUTF8( saveTo ), &err ) )
        {
            fprintf( stderr, "save failed: %s\n", err.ToStdString().c_str() );
            return 1;
        }

        result = SHAREDCOPPER::Stats( h );
    }
    else if( cmd == "select" && argc == 5 )
    {
        int h = load( argv[2] );

        if( !h )
            return 1;

        std::ifstream     in( argv[3], std::ios::binary );
        std::stringstream ss;
        ss << in.rdbuf();

        nlohmann::json script = nlohmann::json::parse( ss.str(), nullptr, false );
        nlohmann::json vp = script.is_object() ? script.value( "viewer", nlohmann::json::object() )
                                               : nlohmann::json::object();
        int v = SHAREDCOPPER::ViewerCreate( h, vp.value( "width", 1400 ), vp.value( "height", 900 ) );

        if( !v )
        {
            fprintf( stderr, "viewer failed\n" );
            return 1;
        }

        if( vp.contains( "nmPerPixel" ) )
        {
            SHAREDCOPPER::ViewerSetViewport( v, vp.value( "x0", 0.0 ), vp.value( "y0", 0.0 ),
                                             vp.value( "nmPerPixel", 1.0 ) );
        }

        std::string   out = SHAREDCOPPER::SelectionRunScript( h, v, ss.str() );
        std::ofstream file( argv[4], std::ios::binary );
        file << out;
        result = nlohmann::json( { { "steps", nlohmann::json::parse( out )["steps"].size() } } ).dump();
    }
    else if( cmd == "exchange" && argc == 7 )
    {
        int h = load( argv[2] );

        if( !h )
            return 1;

        std::ifstream     in( argv[4], std::ios::binary );
        std::stringstream ss;
        ss << in.rdbuf();

        std::string    out = SHAREDCOPPER::EditExchangeFootprints( h, argv[3], ss.str() );
        nlohmann::json j = nlohmann::json::parse( out, nullptr, false );
        std::ofstream  file( argv[6], std::ios::binary );
        file << out;

        if( !j.is_object() || !j.value( "ok", false ) )
        {
            fprintf( stderr, "exchange failed: %s\n", out.c_str() );
            return 1;
        }

        if( !SHAREDCOPPER::UpgradeSave( h, wxString::FromUTF8( argv[5] ), &err, true ) )
        {
            fprintf( stderr, "save failed: %s\n", err.ToStdString().c_str() );
            return 1;
        }

        result = nlohmann::json( { { "exchanged", j["results"].size() }, { "ops", j["ops"].size() } } ).dump();
    }
    else if( cmd == "sch" && argc == 8 && !strcmp( argv[2], "edit" ) )
    {
        // Three copies of one project (as two clients and the server): seeded KIIDs, so the native
        // and the wasm run make the same new items
        SHAREDCOPPER::SeedKiids( 20261124 );
        int copies[3];

        for( int i = 0; i < 3; ++i )
        {
            copies[i] = SHAREDCOPPER::SchLoad( wxString::FromUTF8( argv[5 + i] ), false, &err );

            if( !copies[i] )
            {
                fprintf( stderr, "load failed: %s\n", err.ToStdString().c_str() );
                return 1;
            }
        }

        std::ifstream      in( argv[3], std::ios::binary );
        std::ostringstream script;
        script << in.rdbuf();
        std::string out = SHAREDCOPPER::RunSchEditScript( copies[0], copies[1], copies[2], script.str() );
        std::ofstream( argv[4], std::ios::binary ) << out;

        nlohmann::json j = nlohmann::json::parse( out );
        rc = j.value( "ok", false ) ? 0 : 1;
        result = nlohmann::json{ { "ok", j.value( "ok", false ) }, { "steps", j["steps"].size() } }.dump();

        for( int i = 0; i < 3; ++i )
        {
            std::ofstream( std::string( argv[4] ) + ".copy" + std::to_string( i ) + ".json", std::ios::binary )
                    << SHAREDCOPPER::SchCollabSave( copies[i] );
        }
    }
    else if( cmd == "project" && argc == 9 && !strcmp( argv[2], "sync" ) )
    {
        // Three copies of one project (board + schematic of the same name, as two clients and the
        // server): seeded KIIDs, so the native and the wasm run make the same new items
        namespace fs = std::filesystem;
        SHAREDCOPPER::SeedKiids( 20261125 );
        int boards[3], schs[3];

        for( int i = 0; i < 3; ++i )
        {
            fs::path pcb( argv[6 + i] );
            boards[i] = load( argv[6 + i] );
            schs[i] = SHAREDCOPPER::SchLoad( wxString::FromUTF8( pcb.replace_extension( ".kicad_sch" ).string() ), false, &err );

            if( !boards[i] || !schs[i] )
            {
                fprintf( stderr, "load failed: %s\n", err.ToStdString().c_str() );
                return 1;
            }
        }

        // Assign Footprints' list of the official libraries (fp-info.json, `fplib info`)
        if( const char* info = getenv( "KICAD_WEB_FPINFO" ); info && *info )
        {
            std::ifstream      fin( info, std::ios::binary );
            std::ostringstream text;
            text << fin.rdbuf();
            nlohmann::json r = nlohmann::json::parse( SHAREDCOPPER::CvpcbSetFootprintInfo( text.str() ) );

            if( !r.value( "ok", false ) )
            {
                fprintf( stderr, "footprint info %s: %s\n", info, r.value( "error", "" ).c_str() );
                return 1;
            }
        }

        std::ifstream      in( argv[3], std::ios::binary );
        std::ostringstream script;
        script << in.rdbuf();
        std::string out = SHAREDCOPPER::RunProjectSyncScript( boards, schs, argv[5], script.str() );
        std::ofstream( argv[4], std::ios::binary ) << out;

        nlohmann::json j = nlohmann::json::parse( out );
        rc = j.value( "ok", false ) ? 0 : 1;
        result = nlohmann::json{ { "ok", j.value( "ok", false ) }, { "steps", j["steps"].size() } }.dump();

        // The final copies, for the KiCad 10 round trip and the comparison
        for( int i = 0; i < 3; ++i )
        {
            std::string base = std::string( argv[4] ) + ".copy" + std::to_string( i );
            SHAREDCOPPER::UpgradeSave( boards[i], wxString::FromUTF8( base + ".kicad_pcb" ), &err, true );
            std::ofstream( base + ".sch.json", std::ios::binary ) << SHAREDCOPPER::SchCollabSave( schs[i] );
        }
    }
    else if( ( cmd == "lib" || cmd == "fplib" ) && argc == 6 && !strcmp( argv[2], "edit" ) )
    {
        // Seeded KIIDs, so the native and the wasm run make the same document
        SHAREDCOPPER::SeedKiids( 20261220 );
        std::string    out = ( cmd == "lib" ? SHAREDCOPPER::RunSymEditScript : SHAREDCOPPER::RunFpEditScript )(
                libraryJson( argv[3] ), readText( argv[4] ) );
        nlohmann::json j = nlohmann::json::parse( out );
        writeText( argv[5], out );
        rc = j.value( "ok", false ) ? 0 : 1;
        result = nlohmann::json{ { "ok", j["ok"] }, { "steps", j["steps"].size() } }.dump();
    }
    else if( cmd == "lib" && argc == 6 && !strcmp( argv[2], "export" ) )
    {
        // The library's files for an older KiCad ("" for this one's format), as its document writes them
        int lib = SHAREDCOPPER::SymLibLoad( libraryJson( argv[3] ) );

        if( !lib )
        {
            fprintf( stderr, "load failed: %s\n", SHAREDCOPPER::SymLibError().c_str() );
            return 1;
        }

        nlohmann::json j = nlohmann::json::parse( SHAREDCOPPER::SymLibExport( lib, argv[4], false ) );
        nlohmann::json files = j.value( "files", nlohmann::json::object() );
        std::filesystem::create_directories( argv[5] );

        for( const auto& [file, text] : files.items() )
            writeText( ( std::filesystem::path( argv[5] ) / file ).string().c_str(), text.get<std::string>() );

        j.erase( "files" );
        rc = j.value( "ok", false ) ? 0 : 1;
        result = j.dump();
        SHAREDCOPPER::SymLibFree( lib );
    }
    else if( cmd == "fplib" && argc == 6 && !strcmp( argv[2], "export" ) )
    {
        // As `lib export`, and once more over the files as they were read: none of them changes
        const std::string in = libraryJson( argv[3] );
        const int         lib = SHAREDCOPPER::FpLibLoad( in );

        if( !lib )
        {
            fprintf( stderr, "load failed: %s\n", SHAREDCOPPER::FpLibError().c_str() );
            return 1;
        }

        nlohmann::json j = nlohmann::json::parse( SHAREDCOPPER::FpLibExport( lib, argv[4], "" ) );
        nlohmann::json files = j.value( "files", nlohmann::json::object() );
        nlohmann::json was = nlohmann::json::parse( in )["files"];
        nlohmann::json kept = nlohmann::json::parse( SHAREDCOPPER::FpLibExport( lib, argv[4], was.dump() ) );
        std::filesystem::create_directories( argv[5] );

        for( const auto& [file, text] : files.items() )
            writeText( ( std::filesystem::path( argv[5] ) / file ).string().c_str(), text.get<std::string>() );

        // (and what was just written is known to be the footprint)
        nlohmann::json again = nlohmann::json::parse( SHAREDCOPPER::FpLibExport( lib, argv[4], files.dump() ) );

        j.erase( "files" );
        j["kept"] = kept.value( "files", nlohmann::json() ) == was;
        j["again"] = again.value( "files", nlohmann::json() ) == files;
        rc = j.value( "ok", false ) && j["kept"] && j["again"] ? 0 : 1;
        result = j.dump();
        SHAREDCOPPER::FpLibFree( lib );
    }
    else if( cmd == "fplib" && argc == 6 && !strcmp( argv[2], "info" ) )
    {
        // fplib info <root of .pretty folders> <out.json> <version>: FOOTPRINT_INFO_IMPL::load()'s
        // fields of every footprint (what Assign Footprints filters), libraries in name order
        namespace fs = std::filesystem;
        std::vector<std::string> libs;

        for( const fs::directory_entry& e : fs::directory_iterator( argv[3] ) )
        {
            if( e.is_directory() && e.path().extension() == ".pretty" )
                libs.push_back( e.path().stem().string() );
        }

        std::sort( libs.begin(), libs.end() );
        nlohmann::json rows = nlohmann::json::array();

        for( const std::string& lib : libs )
        {
            nlohmann::json r = nlohmann::json::parse(
                    SHAREDCOPPER::FootprintInfoRows( ( fs::path( argv[3] ) / ( lib + ".pretty" ) ).string() ) );

            if( !r.value( "ok", false ) )
            {
                fprintf( stderr, "%s: %s\n", lib.c_str(), r.value( "error", "" ).c_str() );
                return 1;
            }

            for( nlohmann::json& fp : r["footprints"] )
                rows.push_back( { lib, fp[0], fp[1], fp[2], fp[3] } );
        }

        std::ofstream( argv[4], std::ios::binary )
                << nlohmann::json{ { "version", argv[5] }, { "footprints", rows } }.dump();
        result = nlohmann::json{ { "ok", true }, { "libraries", libs.size() }, { "footprints", rows.size() } }.dump();
    }
    else if( cmd == "libs" && ( argc == 6 || argc == 7 ) )
    {
        // The library tables' calls (lib_tables.h), as the page makes them: [{"call", "kind", "text" | "rows" |
        // "uri" | "nickname" | "path"}], one answer each
        int h = argc == 7 ? SHAREDCOPPER::SchLoad( wxString::FromUTF8( argv[6] ), true, &err ) : 0;

        if( argc == 7 && !h )
        {
            fprintf( stderr, "load failed: %s\n", err.ToStdString().c_str() );
            return 1;
        }

        nlohmann::json script = nlohmann::json::parse( readText( argv[2] ) );
        nlohmann::json answers = nlohmann::json::array();

        for( const nlohmann::json& step : script )
        {
            const std::string call = step.at( "call" ), kind = step.value( "kind", "footprint" );
            const char*       root = kind == "symbol" ? argv[5] : kind == "footprint" ? argv[4] : "";
            std::string       r;

            if( call == "read" )
                r = SHAREDCOPPER::LibTableRead( kind, step.at( "text" ) );
            else if( call == "write" )
                r = SHAREDCOPPER::LibTableWrite( kind, step.at( "rows" ).dump() );
            else if( call == "status" )
                r = SHAREDCOPPER::LibTableStatus( kind, h, root, step.at( "rows" ).dump() );
            else if( call == "check" )
                r = SHAREDCOPPER::LibCheck( kind, step.at( "path" ) );
            else if( call == "rowFor" )
                r = SHAREDCOPPER::LibTableRowFor( kind, step.at( "uri" ) );
            else if( call == "find" )
                r = SHAREDCOPPER::LibFind( kind, h, root, step.at( "nickname" ) );
            else if( call == "catalog" )
                r = kind == "symbol"      ? SHAREDCOPPER::LibSymbolCatalog( h, root )
                    : kind == "footprint" ? SHAREDCOPPER::LibFootprintCatalog( h, root )
                                          : SHAREDCOPPER::LibDesignBlockCatalog( h );
            else
                r = "{\"ok\": false, \"error\": \"unknown call\"}";

            answers.push_back( nlohmann::json::parse( r ) );
        }

        std::ofstream( argv[3], std::ios::binary ) << answers.dump( 1 ) << "\n";
        result = nlohmann::json{ { "ok", true }, { "calls", answers.size() } }.dump();
    }
    else if( cmd == "sch" && argc >= 4 )
    {
        std::string sub = argv[2];

        // As kicad-cli's job handler: `sch upgrade` loads without the root-sheet checks, ERC and
        // netlist export with them.
        int h = SHAREDCOPPER::SchLoad( wxString::FromUTF8( argv[3] ), sub != "save", &err );

        if( !h )
        {
            fprintf( stderr, "load failed: %s\n", err.ToStdString().c_str() );
            return 1;
        }

        if( sub == "load" && argc == 4 )
        {
            result = SHAREDCOPPER::SchStats( h );
        }
        else if( sub == "save" && argc == 5 )
        {
            if( !SHAREDCOPPER::SchUpgradeSave( h, wxString::FromUTF8( argv[4] ), &err ) )
            {
                fprintf( stderr, "save failed: %s\n", err.ToStdString().c_str() );
                return 1;
            }

            result = SHAREDCOPPER::SchStats( h );
        }
        else if( sub == "erc" && argc == 5 )
        {
            nlohmann::json erc = nlohmann::json::parse( SHAREDCOPPER::SchErc( h, wxString::FromUTF8( argv[4] ) ) );
            nlohmann::json stats = nlohmann::json::parse( SHAREDCOPPER::SchStats( h ) );
            stats["violations"] = erc["violations"];
            rc = erc.value( "report_written", false ) ? 0 : 1;
            result = stats.dump();
        }
        else if( sub == "netlist" && argc == 5 )
        {
            nlohmann::json net = nlohmann::json::parse( SHAREDCOPPER::SchNetlist( h, wxString::FromUTF8( argv[4] ) ) );
            nlohmann::json stats = nlohmann::json::parse( SHAREDCOPPER::SchStats( h ) );
            rc = net.value( "ok", false ) ? 0 : 1;
            result = stats.dump();
        }
        else if( sub == "export" && argc == 7 )
        {
            // M10 f: `sch export <file> plot|netlist <options JSON> <out dir>`, kicad-cli's plot or netlist job
            // (sch_exports.h) on the schematic as loaded, its files written into the folder
            namespace fs = std::filesystem;
            std::string    kind = argv[4];
            nlohmann::json r = nlohmann::json::parse( kind == "plot" ? SHAREDCOPPER::SchPlotJob( h, argv[5] )
                                                                     : SHAREDCOPPER::SchNetlistJob( h, argv[5] ) );

            for( nlohmann::json& f : r["files"] )
            {
                fs::path path = fs::path( argv[6] ) / f.value( "name", "" );
                fs::create_directories( path.parent_path() );
                std::ofstream( path, std::ios::binary ) << SHAREDCOPPER::Base64Decode( f.value( "data", "" ) );
                f.erase( "data" );
            }

            r.erase( "text" );
            rc = r.value( "ok", false ) ? 0 : 1;
            result = r.dump();
        }
        else if( sub == "nets" && argc == 5 )
        {
            std::ofstream file( argv[4], std::ios::binary );
            file << SHAREDCOPPER::SchNets( h );
            result = SHAREDCOPPER::SchStats( h );
        }
        else if( sub == "fidelity" && argc == 5 )
        {
            // As a document is made (server/src/projects.ts): duplicate KIIDs replaced, saved, and
            // that save loaded again (in a copy of the project next to it); the checks run on it
            namespace fs = std::filesystem;
            int            dups = SHAREDCOPPER::SchReplaceDuplicateKiids( h );
            nlohmann::json first = nlohmann::json::parse( SHAREDCOPPER::SchCollabSave( h ) );
            fs::path       in( argv[3] );
            fs::path       dir = fs::absolute( in ).parent_path();
            fs::path       copy = dir.string() + "-resaved";
            fs::remove_all( copy );
            fs::copy( dir, copy, fs::copy_options::recursive );

            for( const auto& [rel, text] : first.items() )
                std::ofstream( copy / rel, std::ios::binary ) << text.get<std::string>();

            int h2 = SHAREDCOPPER::SchLoad( wxString::FromUTF8( ( copy / in.filename() ).string() ), false, &err );

            if( !h2 )
            {
                fprintf( stderr, "reload failed: %s\n", err.ToStdString().c_str() );
                return 1;
            }

            nlohmann::json second = nlohmann::json::parse( SHAREDCOPPER::SchCollabSave( h2 ) );
            nlohmann::json j = nlohmann::json::parse( SHAREDCOPPER::SchFidelityReport( h2, 40 ) );
            j["duplicates"] = dups;
            j["fixedPoint"] = first == second;

            for( const auto& [rel, text] : first.items() )
            {
                std::string a = text.get<std::string>();
                std::string b = second.value( rel, std::string() );

                if( a == b )
                    continue;

                size_t at = 0;

                while( at < a.size() && at < b.size() && a[at] == b[at] )
                    at++;

                size_t from = at > 100 ? at - 100 : 0;
                j["fixedPointDiff"] = { { "file", rel }, { "save", a.substr( from, 220 ) }, { "resave", b.substr( from, 220 ) } };
                break;
            }

            j["apply"] = nlohmann::json::parse( SHAREDCOPPER::SchApplyRoundTrip( h2 ) );
            std::ofstream( argv[4], std::ios::binary ) << j.dump();
            result = nlohmann::json{ { "protobuf", j["protobuf"].value( "same", 0 ) },
                                     { "sexpr", j["sexpr"].value( "same", 0 ) },
                                     { "total", j["sexpr"].value( "total", 0 ) },
                                     { "fixedPoint", j["fixedPoint"] },
                                     { "duplicates", dups },
                                     { "applyModify", j["apply"]["modify"].value( "same", false ) },
                                     { "applyReadd", j["apply"]["readd"].value( "same", false ) } }.dump();
        }
        else
        {
            return usage();
        }
    }
    else if( ( cmd == "dsn" && argc >= 4 && argc <= 6 ) || ( cmd == "ses" && argc >= 5 && argc <= 7 ) )
    {
        const bool  isDsn = cmd == "dsn";
        const int   optArg = isDsn ? 4 : 5;
        std::string options = argc > optArg ? readText( argv[optArg] ) : std::string( "{}" );
        int         h = load( argv[2] );

        if( !h )
            return 1;

        nlohmann::json r;

        if( isDsn )
        {
            nlohmann::json opts = nlohmann::json::parse( options );

            if( !opts.contains( "name" ) )
                opts["name"] = argv[3];

            r = nlohmann::json::parse( SHAREDCOPPER::AutorouteExportDsn( h, opts.dump() ) );

            if( r.value( "ok", false ) )
            {
                writeText( argv[3], r["dsn"].get<std::string>() );
                r.erase( "dsn" );
            }
        }
        else
        {
            r = nlohmann::json::parse( SHAREDCOPPER::AutorouteImportSes( h, readText( argv[3] ), options ) );

            if( r.value( "ok", false ) && !SHAREDCOPPER::SaveBoard( h, wxString::FromUTF8( argv[4] ), &err ) )
            {
                fprintf( stderr, "save failed: %s\n", err.ToStdString().c_str() );
                return 1;
            }

            if( r.contains( "ops" ) )
            {
                r["opCount"] = r["ops"].size();
                r.erase( "ops" );
            }
        }

        if( argc > optArg + 1 )
            writeText( argv[optArg + 1], r.dump( 1 ) );

        rc = r.value( "ok", false ) ? 0 : 1;

        if( !rc )
            fprintf( stderr, "%s failed: %s\n", cmd.c_str(), r.value( "error", std::string() ).c_str() );

        r.erase( "routable" );
        result = r.dump();
    }
    else if( cmd == "mcad" && argc >= 5
             && ( ( std::string( argv[2] ) == "export" && argc <= 6 )
                  || ( std::string( argv[2] ) == "apply" && argc >= 6 && argc <= 7 ) ) )
    {
        const bool isExport = std::string( argv[2] ) == "export";
        int        h = load( argv[3] );

        if( !h )
            return 1;

        nlohmann::json r;

        if( isExport )
        {
            std::string options = argc > 5 ? readText( argv[5] ) : std::string( "{}" );
            std::string out = SHAREDCOPPER::McadExport( h, options );
            r = nlohmann::json::parse( out );

            if( r.value( "ok", false ) )
                writeText( argv[4], out );

            auto count = [&]( const char* aKey )
            {
                return r.contains( aKey ) ? r[aKey].size() : 0;
            };

            result = nlohmann::json{ { "ok", r.value( "ok", false ) },
                                     { "components", count( "components" ) },
                                     { "copper", count( "copper" ) },
                                     { "holes", count( "holes" ) },
                                     { "keepouts", count( "keepouts" ) },
                                     { "outlineValid", r.contains( "board" ) && r["board"].value( "valid", false ) },
                                     { "ms", r.value( "ms", 0.0 ) } }
                             .dump();
        }
        else
        {
            r = nlohmann::json::parse( SHAREDCOPPER::McadApply( h, readText( argv[4] ) ) );

            if( r.value( "ok", false ) && !SHAREDCOPPER::SaveBoard( h, wxString::FromUTF8( argv[5] ), &err ) )
            {
                fprintf( stderr, "save failed: %s\n", err.ToStdString().c_str() );
                return 1;
            }

            if( r.contains( "ops" ) )
            {
                r["opCount"] = r["ops"].size();
                r.erase( "ops" );
            }

            if( argc > 6 )
                writeText( argv[6], r.dump( 1 ) );

            result = r.dump();
        }

        rc = r.value( "ok", false ) ? 0 : 1;

        if( !rc )
            fprintf( stderr, "mcad %s failed: %s\n", argv[2], r.value( "error", std::string() ).c_str() );
    }
    else if( cmd == "export" && argc == 6 )
    {
        // M11 g: `export <in.kicad_pcb> <command> <options JSON> <out dir>`, kicad-cli's `pcb export <command>`
        // (pcb_exports.h) on the board as loaded, its files written into the folder
        namespace fs = std::filesystem;
        int h = load( argv[2] );

        if( !h )
            return 1;

        nlohmann::json r = nlohmann::json::parse( SHAREDCOPPER::PcbExportJob( h, argv[3], argv[4] ) );

        for( nlohmann::json& f : r["files"] )
        {
            fs::path path = fs::path( argv[5] ) / f.value( "name", "" );
            fs::create_directories( path.parent_path() );
            std::ofstream( path, std::ios::binary ) << SHAREDCOPPER::Base64Decode( f.value( "data", "" ) );
            f.erase( "data" );
        }

        rc = r.value( "ok", false ) ? 0 : 1;
        result = r.dump();
    }
    else if( cmd == "scene" && argc == 5 )
    {
        int h = load( argv[2] );

        if( !h )
            return 1;

        auto                 start = CLOCK::now();
        std::string          err;
        std::vector<uint8_t> scene = SHAREDCOPPER::BoardScene( h, argv[3], &err );
        double               ms = std::chrono::duration<double, std::milli>( CLOCK::now() - start ).count();

        std::ofstream( argv[4], std::ios::binary )
                .write( reinterpret_cast<const char*>( scene.data() ), scene.size() );
        rc = scene.empty() ? 1 : 0;
        result = nlohmann::json{ { "ok", !scene.empty() }, { "error", err }, { "bytes", scene.size() }, { "ms", ms } }
                         .dump();
    }
    else if( cmd == "import" && ( argc == 4 || argc == 5 ) )
    {
        namespace fs = std::filesystem;
        fs::create_directories( argv[3] );
        nlohmann::json r = nlohmann::json::parse( SHAREDCOPPER::ImportProject( argv[2], argc == 5 ? argv[4] : "{}", argv[3] ) );

        for( nlohmann::json& f : r["files"] )
        {
            f["bytes"] = SHAREDCOPPER::Base64Decode( f.value( "data", "" ) ).size();
            f.erase( "data" );
        }

        rc = r.value( "ok", false ) ? 0 : 1;
        result = r.dump();
    }
    else if( cmd == "import-graphics" && argc == 5 )
    {
        if( std::string( argv[4] ) == "-" )
        {
            result = SHAREDCOPPER::GraphicsInfo( argv[2], argv[3] );
            rc = nlohmann::json::parse( result ).value( "ok", false ) ? 0 : 1;
        }
        else
        {
            nlohmann::json r = nlohmann::json::parse( SHAREDCOPPER::ImportGraphics( argv[2], argv[3] ) );
            std::ofstream( argv[4], std::ios::binary ) << r.value( "text", std::string() );
            r.erase( "text" );
            rc = r.value( "ok", false ) ? 0 : 1;
            result = r.dump();
        }
    }
    else if( cmd == "stats" && argc == 3 )
    {
        int h = load( argv[2] );

        if( !h )
            return 1;

        result = SHAREDCOPPER::Stats( h );
    }
    else
    {
        return usage();
    }

    double totalMs = std::chrono::duration<double, std::milli>( CLOCK::now() - t0 ).count();
    printf( "RESULT {\"cmd\":\"%s\",\"init_ms\":%.1f,\"total_ms\":%.1f,\"result\":%s}\n",
            cmd.c_str(), initMs, totalMs, result.c_str() );
    fflush( stdout );

    // Like kicad-cli, skip static teardown of the KiCad singletons.
    _Exit( rc );
}
