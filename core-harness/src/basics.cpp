/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb editing basics (plans/prototype.md, M4 increment 4): rotate and flip (pcbnew's EDIT_TOOL),
 * box selection (the selection tool's window/crossing rules), copy and paste in KiCad's own clipboard
 * format (CLIPBOARD_IO, the s-expression pcbnew puts on the system clipboard, so a selection copied
 * in KiCad pastes here and back). Each edit is a capturing commit (collaboration ops). Derived from
 * KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "basics.h"
#include "capture.h"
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


bool isTopLevel( const BOARD_ITEM* aItem )
{
    if( !aItem || aItem->GetParentFootprint() )
        return false;

    switch( aItem->Type() )
    {
    case PCB_MARKER_T:
    case PCB_NETINFO_T:
    case PCB_GROUP_T:
    case PCB_GENERATOR_T:
    case PCB_T: return false;
    default: return true;
    }
}


/// Top-level items named by a JSON array of KIIDs; "" when all exist and are unlocked, else why not.
std::string resolveAll( BOARD* aBoard, const std::string& aKiidsJson, std::vector<BOARD_ITEM*>& aOut,
                        bool aAllowLocked )
{
    json ids = json::parse( aKiidsJson, nullptr, false );

    if( !ids.is_array() || ids.empty() )
        return "nothing selected";

    for( const json& id : ids )
    {
        BOARD_ITEM* item = id.is_string() ? aBoard->ResolveItem( KIID( wxString::FromUTF8( id.get<std::string>() ) ), true )
                                          : nullptr;

        if( !isTopLevel( item ) )
            return "no top-level item " + id.dump();

        if( item->IsLocked() && !aAllowLocked )
            return "locked: " + id.get<std::string>();

        aOut.push_back( item );
    }

    return "";
}


/// The point a selection turns or flips about (pcbnew: a lone footprint's anchor, else the centre
/// of the selection's bounding box, snapped to the grid when the view snaps).
VECTOR2I pivotOf( int aBoard, const std::vector<BOARD_ITEM*>& aItems )
{
    if( aItems.size() == 1 && aItems[0]->Type() == PCB_FOOTPRINT_T )
        return aItems[0]->GetPosition();

    if( aItems.size() == 1 && aItems[0]->Type() == PCB_VIA_T )
        return aItems[0]->GetPosition();

    BOX2I bb;

    for( BOARD_ITEM* item : aItems )
        bb.Merge( item->GetBoundingBox() );

    VECTOR2D      c = bb.GetCenter();
    TOOL_MANAGER* tools = KICADWEB::GetToolManager( aBoard );

    if( tools && tools->GetView() && tools->GetView()->GetGAL()->GetGridSnapping() )
        c = tools->GetView()->GetGAL()->GetGridPoint( c );

    return VECTOR2I( KiROUND( c.x ), KiROUND( c.y ) );
}


FLIP_DIRECTION flipDirection( int aBoard )
{
    if( PCBNEW_SETTINGS* cfg = dynamic_cast<PCBNEW_SETTINGS*>( KICADWEB::GetToolManager( aBoard )->GetSettings() ) )
        return cfg->m_FlipDirection;

    return FLIP_DIRECTION::LEFT_RIGHT;
}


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


std::string KICADWEB::EditRotate( int aBoard, const std::string& aKiidsJson, double aDegrees )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errorJson( "bad board handle" ).dump();

    std::vector<BOARD_ITEM*> items;

    if( std::string err = resolveAll( board, aKiidsJson, items, false ); !err.empty() )
        return errorJson( "rotate: " + err ).dump();

    VECTOR2I  pivot = pivotOf( aBoard, items );
    EDA_ANGLE angle( aDegrees, DEGREES_T );

    return pushEdit(
                   aBoard,
                   [&]( BOARD_COMMIT& c )
                   {
                       for( BOARD_ITEM* item : items )
                       {
                           c.Modify( item );
                           item->Rotate( pivot, angle );
                       }
                   },
                   wxS( "Rotate" ) )
            .dump();
}


std::string KICADWEB::EditFlip( int aBoard, const std::string& aKiidsJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errorJson( "bad board handle" ).dump();

    std::vector<BOARD_ITEM*> items;

    if( std::string err = resolveAll( board, aKiidsJson, items, false ); !err.empty() )
        return errorJson( "flip: " + err ).dump();

    VECTOR2I       pivot = pivotOf( aBoard, items );
    FLIP_DIRECTION dir = flipDirection( aBoard );

    return pushEdit(
                   aBoard,
                   [&]( BOARD_COMMIT& c )
                   {
                       for( BOARD_ITEM* item : items )
                       {
                           c.Modify( item );
                           item->Flip( pivot, dir );
                       }
                   },
                   wxS( "Change Side / Flip" ) )
            .dump();
}


std::string KICADWEB::ListInBox( int aBoard, double aX0, double aY0, double aX1, double aY1, bool aCrossing )
{
    BOARD* board = GetBoard( aBoard );
    json   out = json::array();

    if( !board )
        return out.dump();

    BOX2I box = BOX2I::ByCorners( VECTOR2I( KiROUND( aX0 ), KiROUND( aY0 ) ), VECTOR2I( KiROUND( aX1 ), KiROUND( aY1 ) ) );
    box.Normalize();

    auto test = [&]( BOARD_ITEM* aItem )
    {
        if( !isTopLevel( aItem ) )
            return;

        // pcbnew: a window (left to right) takes what is entirely inside, a crossing box (right to
        // left) what it touches
        if( aItem->HitTest( box, !aCrossing, 0 ) )
            out.push_back( utf8( aItem->m_Uuid.AsString() ) );
    };

    for( FOOTPRINT* fp : board->Footprints() )
        test( fp );

    for( PCB_TRACK* t : board->Tracks() )
        test( t );

    for( BOARD_ITEM* d : board->Drawings() )
        test( d );

    for( ZONE* z : board->Zones() )
        test( z );

    return out.dump();
}


std::string KICADWEB::EditCopy( int aBoard, const std::string& aKiidsJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errorJson( "bad board handle" ).dump();

    std::vector<BOARD_ITEM*> items;

    if( std::string err = resolveAll( board, aKiidsJson, items, true ); !err.empty() )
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


std::string KICADWEB::EditPaste( int aBoard, const std::string& aText, double aX, double aY )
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
    VECTOR2I offset( KiROUND( aX ), KiROUND( aY ) );
    json     kiids = json::array();

    for( BOARD_ITEM* item : items )
    {
        item->SetParentGroup( nullptr );
        item->SetParent( board );
        item->ResetUuidDirect();
        item->RunOnChildren( []( BOARD_ITEM* c ) { c->ResetUuidDirect(); }, RECURSE_MODE::RECURSE );
        item->Move( offset );
        kiids.push_back( utf8( item->m_Uuid.AsString() ) );
    }

    json r = pushEdit(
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
