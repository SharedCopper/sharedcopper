/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper editing basics (plans/prototype.md, M4 increment 4): rotate and flip (pcbnew's EDIT_TOOL),
 * copy and paste in KiCad's own clipboard format (CLIPBOARD_IO, the s-expression pcbnew puts on the system clipboard, so a selection copied
 * in KiCad pastes here and back). Each edit is a capturing commit (collaboration ops). Derived from
 * KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "basics.h"
#include "capture.h"
#include "constraint_solve.h"
#include "harness.h"
#include "viewer.h"

#include <board.h>
#include <board_commit.h>
#include <footprint.h>
#include <kicad_clipboard.h>
#include <pad.h>
#include <pcb_group.h>
#include <pcb_track.h>
#include <pcbnew_settings.h>
#include <tools/pcb_selection.h>
#include <gal/graphics_abstraction_layer.h>
#include <tool/tool_manager.h>
#include <view/view.h>
#include <zone.h>

#include <nlohmann/json.hpp>

#include <functional>
#include <map>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


json errorJson( const std::string& aWhy )
{
    return { { "ok", false }, { "error", aWhy } };
}


/// What an edit can take: a top-level item, or a footprint's field or text (what pcbnew's selection
/// tool selects inside a footprint in the board editor; PCB_SELECTION_TOOL::Selectable()), and for a
/// copy its pads too. @a aAllowGroups: a group or a generator, which turns and flips with its members.
bool isEditable( const BOARD_ITEM* aItem, bool aAllowPads, bool aAllowGroups )
{
    if( !aItem )
        return false;

    if( aItem->GetParentFootprint() )
    {
        return aItem->Type() == PCB_FIELD_T || aItem->Type() == PCB_TEXT_T
               || ( aAllowPads && aItem->Type() == PCB_PAD_T );
    }

    switch( aItem->Type() )
    {
    case PCB_MARKER_T:
    case PCB_NETINFO_T:
    case PCB_CONSTRAINT_T:
    case PCB_T: return false;
    case PCB_GROUP_T:
    case PCB_GENERATOR_T: return aAllowGroups;
    default: return true;
    }
}


/// What a commit stages for an item: a footprint's child is edited as part of its footprint (the
/// footprint is what the collaboration ops carry).
BOARD_ITEM* stagedFor( BOARD_ITEM* aItem )
{
    return aItem->GetParentFootprint() ? aItem->GetParentFootprint() : aItem;
}


/// An edit's result with pcbnew's warning when it left a constraint of @a aItems unsatisfied ("notice")
json& withNotice( json& aResult, BOARD* aBoard, const std::vector<BOARD_ITEM*>& aItems )
{
    if( std::string notice = SHAREDCOPPER::ConstraintNotice( aBoard, aItems ); !notice.empty() )
        aResult["notice"] = notice;

    return aResult;
}


/// Editable items named by a JSON array of KIIDs; "" when all exist and are unlocked, else why not.
std::string resolveAll( BOARD* aBoard, const std::string& aKiidsJson, std::vector<BOARD_ITEM*>& aOut,
                        bool aAllowLocked, bool aAllowPads = false, bool aAllowGroups = false )
{
    json ids = json::parse( aKiidsJson, nullptr, false );

    if( !ids.is_array() || ids.empty() )
        return "nothing selected";

    for( const json& id : ids )
    {
        BOARD_ITEM* item = id.is_string() ? aBoard->ResolveItem( KIID( wxString::FromUTF8( id.get<std::string>() ) ), true )
                                          : nullptr;

        if( !isEditable( item, aAllowPads, aAllowGroups ) )
            return "no editable item " + id.dump();

        if( item->IsLocked() && !aAllowLocked )
            return "locked: " + id.get<std::string>();

        aOut.push_back( item );
    }

    return "";
}


/// The point a selection turns or flips about (EDIT_TOOL::updateModificationPoint(): a lone item's
/// position, else the centre of the selection's bounding box, snapped to the grid when the view
/// snaps).
VECTOR2I pivotOf( int aBoard, const std::vector<BOARD_ITEM*>& aItems )
{
    if( aItems.size() == 1 )
        return aItems[0]->GetPosition();

    BOX2I bb;

    for( BOARD_ITEM* item : aItems )
        bb.Merge( item->GetBoundingBox() );

    VECTOR2D      c = bb.GetCenter();
    TOOL_MANAGER* tools = SHAREDCOPPER::GetToolManager( aBoard );

    if( tools && tools->GetView() && tools->GetView()->GetGAL()->GetGridSnapping() )
        c = tools->GetView()->GetGAL()->GetGridPoint( c );

    return VECTOR2I( KiROUND( c.x ), KiROUND( c.y ) );
}

} // namespace


FLIP_DIRECTION SHAREDCOPPER::FlipDirectionOf( int aBoard )
{
    if( PCBNEW_SETTINGS* cfg = dynamic_cast<PCBNEW_SETTINGS*>( GetToolManager( aBoard )->GetSettings() ) )
        return cfg->m_FlipDirection;

    return FLIP_DIRECTION::LEFT_RIGHT;
}


std::string SHAREDCOPPER::EditRotate( int aBoard, const std::string& aKiidsJson, double aDegrees )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errorJson( "bad board handle" ).dump();

    std::vector<BOARD_ITEM*> items;

    if( std::string err = resolveAll( board, aKiidsJson, items, false, false, true ); !err.empty() )
        return errorJson( "rotate: " + err ).dump();

    VECTOR2I  pivot = pivotOf( aBoard, items );
    EDA_ANGLE angle( aDegrees, DEGREES_T );

    json r = SHAREDCOPPER::PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& c )
            {
                for( BOARD_ITEM* item : items )
                {
                    StageMoving( c, stagedFor( item ) );
                    item->Rotate( pivot, angle );
                }

                SolveAfterMove( board, items, c );
            },
            wxS( "Rotate" ) );

    return withNotice( r, board, items ).dump();
}


std::string SHAREDCOPPER::EditFlip( int aBoard, const std::string& aKiidsJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errorJson( "bad board handle" ).dump();

    std::vector<BOARD_ITEM*> items;

    if( std::string err = resolveAll( board, aKiidsJson, items, false, false, true ); !err.empty() )
        return errorJson( "flip: " + err ).dump();

    VECTOR2I       pivot = pivotOf( aBoard, items );
    FLIP_DIRECTION dir = SHAREDCOPPER::FlipDirectionOf( aBoard );

    json r = SHAREDCOPPER::PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& c )
            {
                for( BOARD_ITEM* item : items )
                {
                    StageMoving( c, stagedFor( item ) );
                    item->Flip( pivot, dir );
                }

                SolveAfterMove( board, items, c );
            },
            wxS( "Change Side / Flip" ) );

    return withNotice( r, board, items ).dump();
}


std::string SHAREDCOPPER::EditCopy( int aBoard, const std::string& aKiidsJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errorJson( "bad board handle" ).dump();

    std::vector<BOARD_ITEM*> items;

    if( std::string err = resolveAll( board, aKiidsJson, items, true, true ); !err.empty() )
        return errorJson( "copy: " + err ).dump();

    PCB_SELECTION selection;
    BOX2I         bb;

    for( BOARD_ITEM* item : items )
    {
        selection.Add( item );
        bb.Merge( item->GetBoundingBox() );
    }

    // pcbnew copies relative to a reference point the user picks or the selection's anchor; the
    // centre of the selection is what "paste at the pointer" then puts under the pointer
    selection.SetReferencePoint( bb.GetCenter() );

    wxString     text;
    CLIPBOARD_IO io;
    io.SetBoard( board );
    io.SetWriter( [&]( const wxString& aData ) { text = aData; } );
    io.SaveSelection( selection, false );

    json j;
    j["ok"] = !text.IsEmpty();
    j["text"] = utf8( text );
    j["count"] = items.size();
    return j.dump();
}


std::string SHAREDCOPPER::EditPaste( int aBoard, const std::string& aText, double aX, double aY )
{
    BOARD* board = GetBoard( aBoard );

    if( !board || !GetToolManager( aBoard ) )
        return errorJson( "bad board handle" ).dump();

    CLIPBOARD_IO io;
    io.SetReader( [&]() { return wxString::FromUTF8( aText ); } );
    std::unique_ptr<BOARD_ITEM> parsed( io.Parse() );

    if( !parsed )
        return errorJson( "paste: not KiCad board items" ).dump();

    // What to place: a whole board's items (pcbnew's clipboard), or a single footprint
    std::vector<BOARD_ITEM*> items;
    BOARD*                   clip = parsed->Type() == PCB_T ? static_cast<BOARD*>( parsed.get() ) : nullptr;

    // As PCB_CONTROL::Paste + placeBoardItems: nets mapped by name onto this board (every connected
    // item, footprint pads included; a net the board lacks becomes unconnected), component classes
    // resolved against this board, then the items taken out of the clipboard board (which owns the
    // nets and classes they pointed at until now)
    if( clip )
    {
        clip->MapNets( board );

        for( FOOTPRINT* fp : clip->Footprints() )
        {
            fp->ResolveComponentClassNames( board, fp->GetTransientComponentClassNames() );
            fp->ClearTransientComponentClassNames();
        }

        for( BOARD_ITEM* item : clip->GetItemSet() )
        {
            if( item->Type() != PCB_MARKER_T && item->Type() != PCB_GROUP_T && item->Type() != PCB_GENERATOR_T )
                items.push_back( item );
        }

        clip->RemoveAll();
        clip->RemoveAll( { PCB_CONSTRAINT_T, PCB_POINT_T } ); // (not among its defaults: they would die with the clip)
    }
    else if( parsed->Type() == PCB_FOOTPRINT_T )
    {
        FOOTPRINT* fp = static_cast<FOOTPRINT*>( parsed.release() );

        for( PAD* pad : fp->Pads() )
            pad->SetNet( NETINFO_LIST::OrphanedItem() ); // a lone footprint carries no nets

        fp->ResolveComponentClassNames( board, fp->GetTransientComponentClassNames() );
        fp->ClearTransientComponentClassNames();
        items.push_back( fp );
    }
    else
    {
        return errorJson( "paste: nothing to place" ).dump();
    }

    if( items.empty() )
        return errorJson( "paste: nothing to place" ).dump();

    // New UUIDs (children too), then the copy's reference point (its origin) goes under the pointer
    // (PCB_CONTROL::placeBoardItems). A geometric constraint, on the clipboard when every item it names is,
    // names the copies, and is no item to select.
    VECTOR2I             offset( KiROUND( aX ), KiROUND( aY ) );
    json                 kiids = json::array();
    std::map<KIID, KIID> renamed;

    auto rename = [&]( BOARD_ITEM* aItem )
    {
        const KIID old = aItem->m_Uuid;
        aItem->ResetUuidDirect();
        renamed[old] = aItem->m_Uuid;
    };

    for( BOARD_ITEM* item : items )
    {
        item->SetParentGroup( nullptr );
        item->SetParent( board );
        rename( item );
        item->RunOnChildren( rename, RECURSE_MODE::RECURSE );
        item->Move( offset );

        if( item->Type() != PCB_CONSTRAINT_T )
            kiids.push_back( utf8( item->m_Uuid.AsString() ) );
    }

    for( BOARD_ITEM* item : items )
    {
        item->RemapKIIDs( renamed );
        item->RunOnChildren( [&]( BOARD_ITEM* c ) { c->RemapKIIDs( renamed ); }, RECURSE_MODE::RECURSE );
    }

    json r = SHAREDCOPPER::PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& c )
            {
                for( BOARD_ITEM* item : items )
                    c.Add( item );
            },
            wxS( "Paste" ) );

    r["kiids"] = kiids;
    return r.dump();
}
