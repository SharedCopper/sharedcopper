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
 *
 * The last stdout line is a JSON result with timings ("RESULT {...}").
 */

#include "footprints.h"
#include "harness.h"
#include "headless_app.h"
#include "selection_script.h"
#include "viewer.h"

#include <nlohmann/json.hpp>

#include <chrono>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <sstream>
#include <string>

#include <wx/string.h>


static int usage()
{
    fprintf( stderr, "usage: core-harness selfcheck | upgrade IN OUT | "
                     "drc IN REPORT.json [--refill-zones] [--save-board OUT] | stats IN | "
                     "select IN SCRIPT.json OUT.json | exchange IN LIBROOT REQUEST.json OUT RESULT.json\n" );
    return 2;
}


int main( int argc, char** argv )
{
    if( argc < 2 )
        return usage();

    using CLOCK = std::chrono::steady_clock;
    auto     t0 = CLOCK::now();
    wxString err;

    if( !KICADWEB::StartHeadless( argc, argv, &err ) )
    {
        fprintf( stderr, "init failed: %s\n", err.ToStdString().c_str() );
        return 1;
    }

    double      initMs = std::chrono::duration<double, std::milli>( CLOCK::now() - t0 ).count();
    std::string cmd = argv[1];
    std::string result;
    int         rc = 0;

    auto load = [&]( const char* aPath ) -> int
    {
        int h = KICADWEB::LoadBoard( wxString::FromUTF8( aPath ), &err );

        if( !h )
            fprintf( stderr, "load failed: %s\n", err.ToStdString().c_str() );

        return h;
    };

    if( cmd == "selfcheck" )
    {
        result = KICADWEB::SelfCheck();
        rc = result.find( "\"ok\":true" ) != std::string::npos ? 0 : 1;
    }
    else if( cmd == "upgrade" && argc == 4 )
    {
        int h = load( argv[2] );

        if( !h )
            return 1;

        if( !KICADWEB::UpgradeSave( h, wxString::FromUTF8( argv[3] ), &err ) )
        {
            fprintf( stderr, "save failed: %s\n", err.ToStdString().c_str() );
            return 1;
        }

        result = KICADWEB::Stats( h );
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

        result = KICADWEB::RunDrc( h, refill, wxString::FromUTF8( argv[3] ) );

        if( saveTo && !KICADWEB::SaveBoard( h, wxString::FromUTF8( saveTo ), &err ) )
        {
            fprintf( stderr, "save failed: %s\n", err.ToStdString().c_str() );
            return 1;
        }

        result = KICADWEB::Stats( h );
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
        int v = KICADWEB::ViewerCreate( h, vp.value( "width", 1400 ), vp.value( "height", 900 ) );

        if( !v )
        {
            fprintf( stderr, "viewer failed\n" );
            return 1;
        }

        if( vp.contains( "nmPerPixel" ) )
        {
            KICADWEB::ViewerSetViewport( v, vp.value( "x0", 0.0 ), vp.value( "y0", 0.0 ),
                                         vp.value( "nmPerPixel", 1.0 ) );
        }

        std::string   out = KICADWEB::SelectionRunScript( h, v, ss.str() );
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

        std::string    out = KICADWEB::EditExchangeFootprints( h, argv[3], ss.str() );
        nlohmann::json j = nlohmann::json::parse( out, nullptr, false );
        std::ofstream  file( argv[6], std::ios::binary );
        file << out;

        if( !j.is_object() || !j.value( "ok", false ) )
        {
            fprintf( stderr, "exchange failed: %s\n", out.c_str() );
            return 1;
        }

        if( !KICADWEB::UpgradeSave( h, wxString::FromUTF8( argv[5] ), &err, true ) )
        {
            fprintf( stderr, "save failed: %s\n", err.ToStdString().c_str() );
            return 1;
        }

        result = nlohmann::json( { { "exchanged", j["results"].size() }, { "ops", j["ops"].size() } } ).dump();
    }
    else if( cmd == "stats" && argc == 3 )
    {
        int h = load( argv[2] );

        if( !h )
            return 1;

        result = KICADWEB::Stats( h );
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
