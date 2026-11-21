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
 *
 * The last stdout line is a JSON result with timings ("RESULT {...}").
 */

#include "harness.h"
#include "headless_app.h"

#include <chrono>
#include <cstdio>
#include <cstring>
#include <string>

#include <wx/string.h>


static int usage()
{
    fprintf( stderr, "usage: core-harness selfcheck | upgrade IN OUT | "
                     "drc IN REPORT.json [--refill-zones] [--save-board OUT] | stats IN\n" );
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
