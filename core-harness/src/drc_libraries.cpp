/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the footprint libraries for DRC (see drc_libraries.h).
 */

#include "drc_libraries.h"
#include "harness.h"
#include "lib_tables.h"

#include <board.h>
#include <footprint.h>
#include <footprint_library_adapter.h>
#include <libraries/library_manager.h>
#include <pgm_base.h>
#include <project_pcb.h>
#include <string_utils.h>

#include <nlohmann/json.hpp>
#include <wx/ffile.h>
#include <wx/filename.h>

#include <set>

using nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return aStr.ToStdString( wxConvUTF8 );
}


/// The nicknames the board's footprints have, as LIB_IDs have them.
std::set<wxString> nicknames( const BOARD& aBoard )
{
    std::set<wxString> names;

    for( const FOOTPRINT* footprint : aBoard.Footprints() )
    {
        if( const wxString name = footprint->GetFPID().GetLibNickname(); !name.IsEmpty() )
            names.insert( name );
    }

    return names;
}

} // namespace


SHAREDCOPPER::DRC_LIBRARIES::DRC_LIBRARIES( BOARD& aBoard, const PROJECT* aProject, const std::string& aOfficialRoot )
{
    LIBRARIES libs( LIB_KIND::FOOTPRINT, aProject, aOfficialRoot );
    json      rows = json::array();

    for( const wxString& nickname : nicknames( aBoard ) )
    {
        LIBRARY_ENTRY entry;

        if( !libs.Find( nickname, &entry ) )
            continue;

        const bool here = libs.Available( nickname );

        // One that no table names, and that isn't an official one either: KiCad's "does not include"
        if( !here && entry.stock )
            continue;

        rows.push_back( { { "nickname", utf8( UnescapeString( nickname ) ) },
                          { "uri", here ? entry.path : utf8( entry.uri ) },
                          { "type", "KiCad" },
                          { "options", "" },
                          { "descr", "" },
                          { "enabled", !entry.disabled },
                          { "visible", true } } );
    }

    static int s_next = 0;
    wxFileName dir;
    dir.AssignDir( wxFileName::GetTempDir() );
    dir.AppendDir( wxString::Format( wxS( "drc-libs-%lu-%d" ), wxGetProcessId(), ++s_next ) );
    dir.Mkdir( wxS_DIR_DEFAULT, wxPATH_MKDIR_FULL );
    m_dir = utf8( dir.GetPath() );

    json table = json::parse( LibTableWrite( "footprint", rows.dump() ), nullptr, false );

    if( table.is_object() && table.value( "ok", false ) )
    {
        wxFFile file( dir.GetPath() + wxS( "/fp-lib-table" ), wxS( "wb" ) );
        file.Write( wxString::FromUTF8( table.value( "text", std::string() ) ), wxConvUTF8 );
    }

    Pgm().GetLibraryManager().LoadProjectTables( dir.GetPath(), { LIBRARY_TABLE_TYPE::FOOTPRINT } );

    FOOTPRINT_LIBRARY_ADAPTER* adapter = PROJECT_PCB::FootprintLibAdapter( aBoard.GetProject() );
    adapter->AsyncLoad();
    adapter->BlockUntilLoaded();
}


SHAREDCOPPER::DRC_LIBRARIES::~DRC_LIBRARIES()
{
    // The active project's own table again
    Pgm().GetLibraryManager().LoadProjectTables( { LIBRARY_TABLE_TYPE::FOOTPRINT } );
    wxFileName::Rmdir( wxString::FromUTF8( m_dir ), wxPATH_RMDIR_RECURSIVE );
}


std::string SHAREDCOPPER::DrcLibraryNeeds( int aBoard, int aSch, const std::string& aOfficialRoot )
{
    const BOARD* board = GetBoard( aBoard );

    if( !board )
        return R"({"ok":false,"error":"bad board handle"})";

    LIBRARIES libs( LIB_KIND::FOOTPRINT, aSch > 0 ? LibProject( aSch ) : board->GetProject(), aOfficialRoot );
    json      needs = json::array();

    for( const wxString& nickname : nicknames( *board ) )
        needs.push_back( json::parse( LibNeed( libs, nickname ) ) );

    return json( { { "ok", true }, { "libs", needs } } ).dump();
}
