/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb placement tools (plans/prototype.md, M6): Align/Distribute on KiCad's own code
 * (pcbnew/tools/align_distribute_ops.h, KiCad patch 0034), each action one capturing commit.
 * Derived from KiCad sources (Copyright CERN and The KiCad Developers, GPL-3.0-or-later).
 */

#include "placement.h"
#include "capture.h"
#include "harness.h"
#include "viewer.h"

#include <board.h>
#include <board_commit.h>
#include <footprint.h>
#include <pcbnew_settings.h>
#include <tool/tool_manager.h>
#include <tools/align_distribute_ops.h>
#include <tools/pcb_selection.h>

#include <nlohmann/json.hpp>

#include <functional>
#include <map>

using json = nlohmann::json;

namespace
{

json errorJson( const std::string& aWhy )
{
    return { { "ok", false }, { "error", aWhy } };
}


/// The items named by a JSON array of KIIDs as a PCB_SELECTION (what RequestSelection() handed
/// SelectionForAction()); "" when every one exists, else why not.
std::string resolveSelection( BOARD* aBoard, const std::string& aKiidsJson, PCB_SELECTION& aOut )
{
    json ids = json::parse( aKiidsJson, nullptr, false );

    if( !ids.is_array() || ids.empty() )
        return "nothing selected";

    for( const json& id : ids )
    {
        BOARD_ITEM* item = id.is_string()
                                   ? aBoard->ResolveItem( KIID( wxString::FromUTF8( id.get<std::string>() ) ), true )
                                   : nullptr;

        if( !item || item->Type() == PCB_NETINFO_T || item->Type() == PCB_T )
            return "no such item " + id.dump();

        aOut.Add( item );
    }

    return "";
}


bool allowFreePads( int aBoard )
{
    if( PCBNEW_SETTINGS* cfg = dynamic_cast<PCBNEW_SETTINGS*>( KICADWEB::GetToolManager( aBoard )->GetSettings() ) )
        return cfg->m_AllowFreePads;

    return false;
}


/// Run @a aEdit on a capturing commit and push it as @a aMessage if it staged anything.
json pushEdit( int aBoard, const std::function<void( BOARD_COMMIT& )>& aEdit, const wxString& aMessage )
{
    std::vector<json>        groups;
    std::vector<BOARD_ITEM*> orphans;

    {
        std::unique_ptr<BOARD_COMMIT> commit =
                KICADWEB::MakeCaptureCommit( KICADWEB::GetToolManager( aBoard ), &groups, &orphans );
        aEdit( *commit );

        if( !commit->Empty() )
            commit->Push( aMessage );
    }

    json ops = KICADWEB::MergeOpGroups( aBoard, groups );

    for( BOARD_ITEM* item : orphans )
        delete item;

    KICADWEB::ViewerAfterCommit( aBoard );
    return { { "ok", true }, { "ops", ops } };
}

} // namespace


std::string KICADWEB::EditAlign( int aBoard, const std::string& aKiidsJson, const std::string& aMode, double aX,
                                 double aY )
{
    static const std::map<std::string, ALIGN_MODE> modes = {
        { "left", ALIGN_MODE::LEFT }, { "centerX", ALIGN_MODE::CENTER_X }, { "right", ALIGN_MODE::RIGHT },
        { "top", ALIGN_MODE::TOP },   { "centerY", ALIGN_MODE::CENTER_Y }, { "bottom", ALIGN_MODE::BOTTOM },
    };

    BOARD* board = GetBoard( aBoard );

    if( !board || !GetToolManager( aBoard ) )
        return errorJson( "bad board handle" ).dump();

    auto mode = modes.find( aMode );

    if( mode == modes.end() )
        return errorJson( "align: unknown mode " + aMode ).dump();

    PCB_SELECTION selection;

    if( std::string err = resolveSelection( board, aKiidsJson, selection ); !err.empty() )
        return errorJson( "align: " + err ).dump();

    size_t   moved = 0;
    VECTOR2I cursor( KiROUND( aX ), KiROUND( aY ) );
    bool     freePads = allowFreePads( aBoard );

    // The view is never mirrored here, so no left/right swap (ALIGN_DISTRIBUTE_TOOL::AlignLeft)
    json r = pushEdit(
            aBoard,
            [&]( BOARD_COMMIT& c )
            {
                moved = AlignItems( selection, mode->second, cursor, freePads, c );
            },
            AlignCommitMessage( mode->second ) );

    r["moved"] = moved;
    return r.dump();
}


std::string KICADWEB::PlacementBoxes( int aBoard, const std::string& aKiidsJson )
{
    BOARD* board = GetBoard( aBoard );
    json   ids = json::parse( aKiidsJson, nullptr, false );
    json   out = json::array();

    if( !board || !ids.is_array() )
        return out.dump();

    for( const json& id : ids )
    {
        BOARD_ITEM* item = id.is_string()
                                   ? board->ResolveItem( KIID( wxString::FromUTF8( id.get<std::string>() ) ), true )
                                   : nullptr;

        if( !item )
        {
            out.push_back( nullptr );
            continue;
        }

        BOX2I box = item->Type() == PCB_FOOTPRINT_T ? static_cast<FOOTPRINT*>( item )->GetBoundingBox( false )
                                                    : item->GetBoundingBox();
        BOARD_ITEM* top = item->GetParentFootprint() ? item->GetParentFootprint() : item;
        EDA_ANGLE   angle = item->Type() == PCB_FOOTPRINT_T ? static_cast<FOOTPRINT*>( item )->GetOrientation()
                                                            : ANGLE_0;

        out.push_back( { { "kiid", id }, { "top", std::string( top->m_Uuid.AsString().utf8_str() ) },
                         { "box", { box.GetLeft(), box.GetTop(), box.GetRight(), box.GetBottom() } },
                         { "pos", { item->GetPosition().x, item->GetPosition().y } },
                         { "angle", angle.AsDegrees() }, { "locked", item->IsLocked() } } );
    }

    return out.dump();
}


std::string KICADWEB::EditDistribute( int aBoard, const std::string& aKiidsJson, const std::string& aMode )
{
    static const std::map<std::string, DISTRIBUTE_MODE> modes = {
        { "horizontalCenters", DISTRIBUTE_MODE::HORIZONTALLY_CENTERS },
        { "horizontalGaps", DISTRIBUTE_MODE::HORIZONTALLY_GAPS },
        { "verticalCenters", DISTRIBUTE_MODE::VERTICALLY_CENTERS },
        { "verticalGaps", DISTRIBUTE_MODE::VERTICALLY_GAPS },
    };

    // The undo descriptions pcbnew gives them (the actions' friendly names, pcb_actions.cpp)
    static const std::map<DISTRIBUTE_MODE, const char*> messages = {
        { DISTRIBUTE_MODE::HORIZONTALLY_CENTERS, "Distribute Horizontally by Centers" },
        { DISTRIBUTE_MODE::HORIZONTALLY_GAPS, "Distribute Horizontally with Even Gaps" },
        { DISTRIBUTE_MODE::VERTICALLY_CENTERS, "Distribute Vertically by Centers" },
        { DISTRIBUTE_MODE::VERTICALLY_GAPS, "Distribute Vertically with Even Gaps" },
    };

    BOARD* board = GetBoard( aBoard );

    if( !board || !GetToolManager( aBoard ) )
        return errorJson( "bad board handle" ).dump();

    auto mode = modes.find( aMode );

    if( mode == modes.end() )
        return errorJson( "distribute: unknown mode " + aMode ).dump();

    PCB_SELECTION selection;

    if( std::string err = resolveSelection( board, aKiidsJson, selection ); !err.empty() )
        return errorJson( "distribute: " + err ).dump();

    // ALIGN_DISTRIBUTE_TOOL::DistributeItems: one at each end and at least one in the middle
    if( selection.Size() < 3 )
        return errorJson( "distribute: needs at least three items" ).dump();

    return pushEdit(
                   aBoard,
                   [&]( BOARD_COMMIT& c )
                   {
                       DistributeItems( selection, mode->second, c );
                   },
                   wxString::FromUTF8( messages.at( mode->second ) ) )
            .dump();
}
