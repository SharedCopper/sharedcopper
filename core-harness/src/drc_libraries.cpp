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
#include <project_pcb.h>

#include <nlohmann/json.hpp>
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
    NAMED_LIBRARIES named{ LIB_KIND::FOOTPRINT, aOfficialRoot, {} };

    for( const wxString& nickname : nicknames( aBoard ) )
        named.items[nickname];

    m_tables = std::make_unique<CHECK_LIBRARIES>( aProject, std::vector<NAMED_LIBRARIES>{ named } );

    FOOTPRINT_LIBRARY_ADAPTER* adapter = PROJECT_PCB::FootprintLibAdapter( aBoard.GetProject() );
    adapter->AsyncLoad();
    adapter->BlockUntilLoaded();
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
