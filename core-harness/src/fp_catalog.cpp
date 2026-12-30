/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the footprints of a library, for the lists that show them (see fp_catalog.h).
 */

#include "fp_catalog.h"

#include <footprint.h>
#include <ki_exception.h>
#include <pad.h>
#include <pcb_io/kicad_sexpr/pcb_io_kicad_sexpr.h>
#include <string_utils.h>

#include <algorithm>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


wxString wx( const std::string& aStr )
{
    return wxString::FromUTF8( aStr );
}


/// The pad kinds a footprint has, as the official libraries' index names them (scripts/fplib/bundle.mjs):
/// "smd", "tht", "mixed" or "".
const char* padKind( const FOOTPRINT& aFp )
{
    bool smd = false, tht = false;

    for( const PAD* pad : aFp.Pads() )
    {
        smd |= pad->GetAttribute() == PAD_ATTRIB::SMD;
        tht |= pad->GetAttribute() == PAD_ATTRIB::PTH;
    }

    return smd ? ( tht ? "mixed" : "smd" ) : tht ? "tht" : "";
}


/// The library table dialog's status for a footprint library
std::string checkLibrary( const std::string& aPath )
{
    std::string err;
    return SHAREDCOPPER::FootprintRows( aPath, &err ).is_null() ? err : std::string();
}


[[maybe_unused]] const bool g_registered = SHAREDCOPPER::SetLibraryCheck( SHAREDCOPPER::LIB_KIND::FOOTPRINT, checkLibrary );

} // namespace


json SHAREDCOPPER::FootprintRows( const std::string& aLibDir, std::string* aError, bool aKind )
{
    json rows = json::array();

    try
    {
        PCB_IO_KICAD_SEXPR io;
        wxArrayString      names;
        wxString           path = wx( aLibDir );

        io.FootprintEnumerate( names, path, false );

        // KiCad's footprint order within a library (FOOTPRINT_INFO's operator<)
        std::vector<wxString> sorted( names.begin(), names.end() );
        std::sort( sorted.begin(), sorted.end(),
                   []( const wxString& a, const wxString& b )
                   {
                       return StrNumCmp( a, b, CMP_T::CASE_SENSITIVE ) < 0;
                   } );

        for( const wxString& name : sorted )
        {
            const FOOTPRINT* fp = io.GetEnumeratedFootprint( path, name );

            if( !fp ) // FOOTPRINT_INFO_IMPL::load(): a malformed footprint has no pads
            {
                rows.push_back( { utf8( name ), "", "", 0 } );

                if( aKind )
                    rows.back().push_back( "" );

                continue;
            }

            rows.push_back( { utf8( name ), utf8( fp->GetLibDescription() ), utf8( fp->GetKeywords() ),
                              fp->GetNumberedPadCount() } );

            if( aKind )
                rows.back().push_back( padKind( *fp ) );
        }
    }
    catch( const IO_ERROR& e )
    {
        *aError = utf8( e.What() );
        return nullptr;
    }

    return rows;
}


std::string SHAREDCOPPER::FootprintInfoRows( const std::string& aLibDir )
{
    std::string err;
    json        rows = FootprintRows( aLibDir, &err );

    if( rows.is_null() )
        return json( { { "ok", false }, { "error", err } } ).dump();

    return json( { { "ok", true }, { "footprints", rows } } ).dump();
}


std::string SHAREDCOPPER::LibFootprintCatalog( int aSch, const std::string& aLibRoot )
{
    LIBRARIES tables( LIB_KIND::FOOTPRINT, LibProject( aSch ), aLibRoot );
    json      libs = json::array(), errors = json::array();

    for( const LIBRARY_ENTRY& entry : tables.Own() )
    {
        std::string err = utf8( entry.error );
        json        rows = err.empty() ? FootprintRows( entry.path, &err, true ) : json();
        json        lib = { { "nickname", utf8( entry.nickname ) },
                            { "scope", ScopeName( entry.scope ) },
                            { "uri", utf8( entry.uri ) },
                            { "footprints", rows.is_null() ? json::array() : rows } };

        if( rows.is_null() )
            lib["error"] = LibMessage( entry, err );

        libs.push_back( lib );
    }

    for( const wxString& e : tables.TableErrors() )
        errors.push_back( utf8( e ) );

    return json( { { "ok", true }, { "libs", libs }, { "official", json::parse( tables.OfficialJson() ) },
                   { "pinned", json::parse( tables.PinnedJson() ) }, { "tableErrors", errors } } )
            .dump();
}
