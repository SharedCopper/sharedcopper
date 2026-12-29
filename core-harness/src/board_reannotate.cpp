/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: new references by where the footprints are (board_reannotate.h).
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "board_reannotate.h"
#include "capture.h"
#include "harness.h"

#include <board.h>
#include <board_commit.h>
#include <footprint.h>
#include <pcb_group.h>
#include <project.h>
#include <project/project_file.h>
#include <tools/geographical_reannotate.h>

#include <wx/tokenzr.h>

#include <nlohmann/json.hpp>

#include <map>
#include <set>
#include <string>

using json = nlohmann::json;

namespace
{
std::string utf8( const wxString& aText )
{
    return std::string( aText.utf8_str() );
}


json errorReply( const std::string& aWhy )
{
    return { { "ok", false }, { "error", aWhy } };
}


/// The footprints @a aItem stands for: itself, the one it is in, or a group's.
void addFootprints( EDA_ITEM* aItem, std::set<KIID>& aOut )
{
    if( aItem->Type() == PCB_GROUP_T )
    {
        for( EDA_ITEM* member : static_cast<PCB_GROUP*>( aItem )->GetItems() )
            addFootprints( member, aOut );
    }
    else if( aItem->Type() == PCB_FOOTPRINT_T )
    {
        aOut.insert( aItem->m_Uuid );
    }
    else if( aItem->IsBOARD_ITEM() )
    {
        if( const FOOTPRINT* fp = static_cast<BOARD_ITEM*>( aItem )->GetParentFootprint() )
            aOut.insert( fp->m_Uuid );
    }
}


/// "" once @a aOut has the options, or what is wrong with them.
std::string readOptions( BOARD& aBoard, const json& aJson, REANNOTATE_OPTIONS& aOut )
{
    static const std::map<std::string, int> corners = {
        { "topLeft", 0 }, { "topRight", 1 }, { "bottomLeft", 2 }, { "bottomRight", 3 }
    };
    static const REANNOTATE_ORDER orders[2][4] = {
        { REANNOTATE_ORDER::DOWN_RIGHT, REANNOTATE_ORDER::DOWN_LEFT, REANNOTATE_ORDER::UP_RIGHT, REANNOTATE_ORDER::UP_LEFT },
        { REANNOTATE_ORDER::RIGHT_DOWN, REANNOTATE_ORDER::LEFT_DOWN, REANNOTATE_ORDER::RIGHT_UP, REANNOTATE_ORDER::LEFT_UP }
    };
    static const std::map<std::string, REANNOTATE_SCOPE> scopes = {
        { "all", REANNOTATE_SCOPE::ALL },
        { "front", REANNOTATE_SCOPE::FRONT },
        { "back", REANNOTATE_SCOPE::BACK },
        { "selection", REANNOTATE_SCOPE::SELECTION },
    };

    const std::string along = aJson.value( "along", "rows" );
    auto              corner = corners.find( aJson.value( "corner", "topLeft" ) );
    auto              scope = scopes.find( aJson.value( "scope", "all" ) );
    const int         grid = aJson.value( "grid", 1000000 );
    const int         frontStart = aJson.value( "frontStart", 1 );
    const int         backStart = aJson.value( "backStart", 0 );

    if( ( along != "rows" && along != "columns" ) || corner == corners.end() || scope == scopes.end() )
        return "unknown order or scope";

    if( grid < 0 || frontStart < 0 || backStart < 0 )
        return "a number is negative";

    aOut.Order = orders[along == "columns"][corner->second];
    aOut.Scope = scope->second;
    aOut.ReferenceLocation = aJson.value( "by", "footprint" ) == "reference";
    aOut.SortGrid = VECTOR2I( grid, grid );
    aOut.ExcludeLocked = aJson.value( "skipLocked", false );
    aOut.FrontStart = frontStart;
    aOut.BackStart = backStart;
    aOut.FrontPrefix = wxString::FromUTF8( aJson.value( "frontPrefix", "" ) );
    aOut.BackPrefix = wxString::FromUTF8( aJson.value( "backPrefix", "" ) );
    aOut.RemoveFrontPrefix = aJson.value( "removeFrontPrefix", false );
    aOut.RemoveBackPrefix = aJson.value( "removeBackPrefix", false );

    wxStringTokenizer skip( wxString::FromUTF8( aJson.value( "skip", "" ) ), ", \t\r\n", wxTOKEN_STRTOK );

    while( skip.HasMoreTokens() )
        aOut.Excluded.push_back( skip.GetNextToken() );

    for( const json& kiid : aJson.value( "kiids", json::array() ) )
    {
        if( BOARD_ITEM* item = aBoard.ResolveItem( KIID( kiid.get<std::string>() ), true ) )
            addFootprints( item, aOut.Selection );
    }

    if( const PROJECT* project = aBoard.GetProject() )
    {
        aOut.SuffixMode = project->GetProjectFile()
                                  .Get<bool>( "schematic.annotation.reused_sheet_suffixes" )
                                  .value_or( false );
    }

    if( auto sch = aJson.find( "schematic" ); sch != aJson.end() && sch->is_object() )
    {
        aOut.SheetSuffixes = ParseRefSuffixes( sch->at( "suffixes" ).get<std::string>() );

        std::set<wxString> onBoard;

        for( const FOOTPRINT* fp : aBoard.Footprints() )
            onBoard.insert( fp->GetPath().AsString() );

        // (a part of several units names one of them)
        std::map<wxString, bool> placed;

        for( const json& symbol : sch->at( "symbols" ) )
        {
            const wxString path = wxString::FromUTF8( symbol.at( "path" ).get<std::string>() );
            placed[wxString::FromUTF8( symbol.at( "ref" ).get<std::string>() )] |= onBoard.count( path ) > 0;
        }

        for( const auto& [ref, here] : placed )
        {
            if( !here )
                aOut.TakenElsewhere.insert( ref );
        }
    }

    return "";
}
} // namespace


std::string SHAREDCOPPER::BoardReannotate( int aBoard, const std::string& aOptsJson, bool aDryRun )
{
    BOARD*     board = GetBoard( aBoard );
    const json opts = json::parse( aOptsJson, nullptr, false );

    if( !board || board->IsFootprintHolder() || !opts.is_object() )
        return errorReply( "not a board" ).dump();

    REANNOTATE_OPTIONS options;

    try
    {
        if( std::string why = readOptions( *board, opts, options ); !why.empty() )
            return errorReply( why ).dump();
    }
    catch( const json::exception& e )
    {
        return errorReply( e.what() ).dump();
    }

    const GEOGRAPHICAL_REANNOTATOR reannotator( board->Footprints(), options );

    if( !reannotator.Duplicates().empty() )
    {
        json reply = errorReply( "Some references would be used more than once." );
        reply["duplicates"] = json::array();

        for( const wxString& ref : reannotator.Duplicates() )
            reply["duplicates"].push_back( utf8( ref ) );

        return reply.dump();
    }

    std::map<KIID, const REFDES_CHANGE*> changes;

    for( const REFDES_CHANGE& change : reannotator.Changes() )
        changes[change.Uuid] = &change;

    json list = json::array();
    int  parts = 0;
    int  unknown = 0;

    for( const std::vector<REFDES_INFO>* side : { &reannotator.FrontFootprints(), &reannotator.BackFootprints() } )
    {
        for( const REFDES_INFO& fp : *side )
        {
            const REFDES_CHANGE& change = *changes.at( fp.Uuid );

            unknown += change.Action == UNKNOWN_SUFFIX_REFDES;
            parts += change.Action == UPDATE_REFDES;

            if( change.NewRefDes != change.OldRefDesString )
            {
                list.push_back( { { "kiid", utf8( fp.Uuid.AsString() ) },
                                  { "from", utf8( change.OldRefDesString ) },
                                  { "to", utf8( change.NewRefDes ) },
                                  { "front", fp.Front } } );
            }
        }
    }

    json reply = { { "ok", true },
                   { "changes", list },
                   { "parts", parts },
                   { "bad", reannotator.BadRefDes().size() },
                   { "unknownSuffix", unknown },
                   { "ops", json::array() } };

    if( !aDryRun && !list.empty() )
    {
        json r = PushEdit( aBoard, [&]( BOARD_COMMIT& aCommit ) { reannotator.Apply( aCommit ); }, _( "Annotation" ) );

        if( !r.value( "ok", false ) )
            return r.dump();

        reply["ops"] = r["ops"];
    }

    return reply.dump();
}
