/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper editing basics (plans/prototype.md, M4 increment 4): rotate and flip (pcbnew's EDIT_TOOL),
 * copy and paste in KiCad's own clipboard format (CLIPBOARD_IO, the s-expression pcbnew puts on the system clipboard, so a selection copied
 * in KiCad pastes here and back). Each edit is a capturing commit (collaboration ops). Derived from
 * KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "basics.h"
#include "board_setup.h"
#include "capture.h"
#include "constraint_solve.h"
#include "fp_pads.h"
#include "harness.h"
#include "viewer.h"

#include <board.h>
#include <board_commit.h>
#include <footprint.h>
#include <kicad_clipboard.h>
#include <lib_id.h>
#include <netinfo.h>
#include <pad.h>
#include <constraints/pcb_constraint.h>
#include <pcb_dimension.h>
#include <pcb_field.h>
#include <pcb_group.h>
#include <pcb_point.h>
#include <pcb_track.h>
#include <refdes_utils.h>
#include <string_utils.h>
#include <pcbnew_settings.h>
#include <tools/pcb_selection.h>
#include <gal/graphics_abstraction_layer.h>
#include <tool/tool_manager.h>
#include <tools/pad_tool.h>
#include <tools/shape_edit_ops.h>
#include <view/view.h>
#include <zone.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <functional>
#include <map>
#include <set>
#include <vector>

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
/// copy its pads too; in the footprint editor anything in the footprint. @a aAllowGroups: a group or a generator, which turns and flips with its members.
bool isEditable( const BOARD_ITEM* aItem, bool aAllowPads, bool aAllowGroups )
{
    if( !aItem )
        return false;

    if( aItem->GetParentFootprint() && !SHAREDCOPPER::InFootprintEditor( aItem ) )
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


/// An edit's result with pcbnew's warning when it left a constraint of @a aItems unsatisfied ("notice")
json& withNotice( json& aResult, BOARD* aBoard, const std::vector<BOARD_ITEM*>& aItems )
{
    if( std::string notice = SHAREDCOPPER::ConstraintNotice( aBoard, aItems ); !notice.empty() )
        aResult["notice"] = notice;

    return aResult;
}


/// PCB_CONTROL::Paste() in the footprint editor: what is on the clipboard, a board's items or a footprint's, goes into
/// the footprint being edited (pasteFootprintItemsToFootprintEditor(), then placeBoardItems()). @a aMode as
/// EditPaste()'s: EDIT_TOOL::Duplicate() leaves out every field, a paste the footprint's own.
json pasteIntoFootprint( int aBoard, BOARD& aHolder, BOARD_ITEM& aClip, const VECTOR2I& aAt, const std::string& aMode )
{
    FOOTPRINT*               target = aHolder.GetFirstFootprint();
    std::vector<BOARD_ITEM*> items;

    if( !target )
        return errorJson( "paste: no footprint is shown" );

    // An item that stays behind is no member of a group that doesn't
    auto leave = []( BOARD_ITEM* aItem )
    {
        if( EDA_GROUP* group = aItem->GetParentGroup() )
            group->RemoveItem( aItem );
    };

    auto takeAll = [&]( auto& aList )
    {
        for( BOARD_ITEM* item : aList )
        {
            item->SetParent( target );
            items.push_back( item );
        }

        aList.clear();
    };

    auto takeFootprint = [&]( FOOTPRINT& aFootprint )
    {
        aFootprint.SetParent( &aHolder );

        const EDA_ANGLE turn = target->GetOrientation() - aFootprint.GetOrientation();

        std::erase_if( aFootprint.GetFields(),
                       [&]( PCB_FIELD* aField )
                       {
                           // (KiCad pastes a second field of one name, and loses it when the file is read)
                           if( aField->IsMandatory() || !aMode.empty() || target->GetField( aField->GetName() ) )
                           {
                               leave( aField );
                               return false;
                           }

                           const VECTOR2I pos = aField->GetFPRelativePosition();
                           aField->SetTextAngle( aField->GetTextAngle() + turn );
                           aField->SetParent( target );
                           aField->SetFPRelativePosition( pos );
                           items.push_back( aField );
                           return true;
                       } );

        for( BOARD_ITEM* item : aFootprint.GraphicalItems() )
        {
            if( item->Type() == PCB_TEXT_T )
            {
                PCB_TEXT* text = static_cast<PCB_TEXT*>( item );
                text->SetTextAngle( text->GetTextAngle() + turn );
            }

            item->Rotate( item->GetPosition(), turn );

            const VECTOR2I pos = item->GetFPRelativePosition();
            item->SetParent( target );
            item->SetFPRelativePosition( pos );
            items.push_back( item );
        }

        aFootprint.GraphicalItems().clear();
        takeAll( aFootprint.Pads() );
        takeAll( aFootprint.Zones() );
        takeAll( aFootprint.Groups() );
        takeAll( aFootprint.Points() );
        takeAll( aFootprint.Constraints() );
    };

    if( aClip.Type() == PCB_FOOTPRINT_T )
    {
        FOOTPRINT& footprint = static_cast<FOOTPRINT&>( aClip );

        for( PAD* pad : footprint.Pads() )
            pad->SetNet( NETINFO_LIST::OrphanedItem() );

        takeFootprint( footprint );
    }
    else if( aClip.Type() == PCB_T )
    {
        BOARD&                   clip = static_cast<BOARD&>( aClip );
        std::vector<BOARD_ITEM*> drawings, left;

        for( BOARD_CONNECTED_ITEM* item : clip.AllConnectedItems() )
            item->SetNet( NETINFO_LIST::OrphanedItem() );

        for( FOOTPRINT* footprint : clip.Footprints() )
        {
            leave( footprint );
            takeFootprint( *footprint );
        }

        for( PCB_TRACK* track : clip.Tracks() )
            leave( track );

        for( ZONE* zone : clip.Zones() )
            leave( zone );

        for( BOARD_ITEM* item : clip.Drawings() )
        {
            switch( item->Type() )
            {
            case PCB_TEXT_T:
            case PCB_TEXTBOX_T:
            case PCB_TABLE_T:
            case PCB_SHAPE_T:
            case PCB_BARCODE_T:
            case PCB_DIM_ALIGNED_T:
            case PCB_DIM_CENTER_T:
            case PCB_DIM_LEADER_T:
            case PCB_DIM_ORTHOGONAL_T:
            case PCB_DIM_RADIAL_T: drawings.push_back( item ); break;
            default:
                leave( item );
                left.push_back( item );
            }
        }

        std::vector<BOARD_ITEM*> groups( clip.Groups().begin(), clip.Groups().end() );
        std::vector<BOARD_ITEM*> points( clip.Points().begin(), clip.Points().end() );
        std::vector<BOARD_ITEM*> constraints( clip.Constraints().begin(), clip.Constraints().end() );

        // (PCB_SHAPE_T: all of Drawings())
        clip.RemoveAll( { PCB_GROUP_T, PCB_SHAPE_T, PCB_POINT_T, PCB_CONSTRAINT_T } );

        for( BOARD_ITEM* item : left )
            delete item;

        takeAll( drawings );
        takeAll( groups );
        takeAll( points );
        takeAll( constraints );
    }

    if( items.empty() )
        return errorJson( "Nothing in it goes in this footprint, or the footprint already has it." );

    // New UUIDs, and what names another item by its UUID names the copy
    std::map<KIID, KIID>  renamed;
    std::set<BOARD_ITEM*> done;
    json                  kiids = json::array();

    auto rename = [&]( BOARD_ITEM* aItem )
    {
        if( !done.insert( aItem ).second )
            return;

        const KIID old = aItem->m_Uuid;
        aItem->ResetUuidDirect();
        renamed[old] = aItem->m_Uuid;
    };

    for( BOARD_ITEM* item : items )
    {
        rename( item );
        item->RunOnChildren( rename, RECURSE_MODE::RECURSE );
    }

    std::vector<PAD*> numbered;

    for( BOARD_ITEM* item : items )
    {
        item->RemapKIIDs( renamed );
        item->RunOnChildren( [&]( BOARD_ITEM* aChild ) { aChild->RemapKIIDs( renamed ); }, RECURSE_MODE::RECURSE );

        if( ZONE* zone = dynamic_cast<ZONE*>( item ); zone && !zone->GetZoneName().IsEmpty() )
            zone->SetZoneName( aHolder.GetUniqueZoneName( zone->GetZoneName() ) );
        else if( PCB_DIMENSION_BASE* dimension = dynamic_cast<PCB_DIMENSION_BASE*>( item ) )
            dimension->UpdateUnits();
        else if( PAD* pad = dynamic_cast<PAD*>( item ); pad && pad->CanHaveNumber() )
            numbered.push_back( pad );

        // (a group moves, and is selected, as one)
        if( item->GetParentGroup() )
            continue;

        item->Move( aAt );

        if( item->Type() != PCB_CONSTRAINT_T )
            kiids.push_back( utf8( item->m_Uuid.AsString() ) );
    }

    if( aMode == "increment" )
    {
        PAD_TOOL*          tool = SHAREDCOPPER::FpPadTool( aBoard );
        std::set<wxString> given;

        for( PAD* pad : numbered )
        {
            wxString number = target->GetNextPadNumber( tool->GetLastPadNumber() );

            // (KiCad's Duplicate gives several pads the same new number: none of them is in the footprint yet)
            while( !given.insert( number ).second )
            {
                number = target->GetNextPadNumber( wxString::Format( wxS( "%s%d" ), UTIL::GetRefDesPrefix( number ),
                                                                     GetTrailingInt( number ) + 1 ) );
            }

            tool->SetLastPadNumber( number );
            pad->SetNumber( number );
        }
    }

    json r = SHAREDCOPPER::PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& aCommit )
            {
                for( BOARD_ITEM* item : items )
                    aCommit.Add( item );
            },
            wxS( "Paste" ) );

    r["kiids"] = kiids;
    return r;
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
                    StageMoving( c, EditedItem( item ) );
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
                    StageMoving( c, EditedItem( item ) );
                    item->Flip( pivot, dir );
                }

                SolveAfterMove( board, items, c );
            },
            wxS( "Change Side / Flip" ) );

    return withNotice( r, board, items ).dump();
}


/// EDIT_TOOL::Mirror and MirrorInteractive, about @a aAxisOf the items
static std::string mirrorAbout( int aBoard, const std::string& aKiidsJson,
                                const std::function<SEG( const std::vector<BOARD_ITEM*>& )>& aAxisOf )
{
    BOARD* board = SHAREDCOPPER::GetBoard( aBoard );

    if( !board )
        return errorJson( "bad board handle" ).dump();

    std::vector<BOARD_ITEM*> items;

    if( std::string err = resolveAll( board, aKiidsJson, items, false, false, true ); !err.empty() )
        return errorJson( "mirror: " + err ).dump();

    const SEG    axis = aAxisOf( items );
    MIRROR_SKIPS skips;

    if( axis.A == axis.B )
        return errorJson( "mirror: the line's ends are the same point" ).dump();

    json r = SHAREDCOPPER::PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& c )
            {
                skips = MirrorItems( items, axis, c );
                SHAREDCOPPER::SolveAfterMove( board, items, c );
            },
            _( "Mirror" ) );

    if( skips.footprints > 0 )
    {
        r["message"] = utf8( _( "Footprints cannot be mirrored. Use Flip to move them to "
                                "the other side of the board." ) );
    }
    else if( skips.groups > 0 )
    {
        r["message"] = utf8( _( "Groups containing footprints or other items that cannot be "
                                "mirrored were skipped." ) );
    }
    else if( skips.items > 0 )
    {
        r["message"] = utf8( _( "Items that cannot be mirrored about an arbitrary axis were skipped." ) );
    }

    return withNotice( r, board, items ).dump();
}


std::string SHAREDCOPPER::EditMirror( int aBoard, const std::string& aKiidsJson, bool aVertical )
{
    return mirrorAbout( aBoard, aKiidsJson,
                        [&]( const std::vector<BOARD_ITEM*>& aItems )
                        {
                            return MIRROR_AXIS( pivotOf( aBoard, aItems ), aVertical ? FLIP_DIRECTION::TOP_BOTTOM
                                                                                     : FLIP_DIRECTION::LEFT_RIGHT );
                        } );
}


std::string SHAREDCOPPER::EditMirrorLine( int aBoard, const std::string& aKiidsJson, double aX1, double aY1, double aX2,
                                          double aY2 )
{
    const SEG axis( VECTOR2I( KiROUND( aX1 ), KiROUND( aY1 ) ), VECTOR2I( KiROUND( aX2 ), KiROUND( aY2 ) ) );

    return mirrorAbout( aBoard, aKiidsJson, [&]( const std::vector<BOARD_ITEM*>& ) { return axis; } );
}


/// The items as text, relative to @a aFrom or else their centre
static std::string copyItems( int aBoard, const std::string& aKiidsJson, const std::optional<VECTOR2I>& aFrom )
{
    BOARD* board = SHAREDCOPPER::GetBoard( aBoard );

    if( !board )
        return errorJson( "bad board handle" ).dump();

    std::vector<BOARD_ITEM*> items;

    if( std::string err = resolveAll( board, aKiidsJson, items, true, true, true ); !err.empty() )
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
    selection.SetReferencePoint( aFrom.value_or( bb.GetCenter() ) );

    wxString     text;
    CLIPBOARD_IO io;
    io.SetBoard( board );
    io.SetWriter( [&]( const wxString& aData ) { text = aData; } );
    io.SaveSelection( selection, board->IsFootprintHolder() );

    json j;
    j["ok"] = !text.IsEmpty();
    j["text"] = utf8( text );
    j["count"] = items.size();
    return j.dump();
}


std::string SHAREDCOPPER::EditCopy( int aBoard, const std::string& aKiidsJson )
{
    return copyItems( aBoard, aKiidsJson, std::nullopt );
}


std::string SHAREDCOPPER::EditCopyFrom( int aBoard, const std::string& aKiidsJson, double aX, double aY )
{
    return copyItems( aBoard, aKiidsJson, VECTOR2I( KiROUND( aX ), KiROUND( aY ) ) );
}


namespace
{

/// A block's nets with an automatic name ("Net-(R1-Pad1)") belong to its parts. Where the board has a net of that name,
/// it is another part's: the block's gets a name of its own, or they would be joined. (A net that joins nothing is left
/// from an item that has gone.)
/// (MULTICHANNEL_TOOL::IsolateDesignBlockAutoNets() does so to apply a block's layout.)
void isolateAutoNets( BOARD& aClip, const BOARD& aBoard )
{
    std::vector<NETINFO_ITEM*> nets;
    std::set<wxString>         used;

    for( BOARD_CONNECTED_ITEM* item : const_cast<BOARD&>( aBoard ).AllConnectedItems() )
        used.insert( item->GetNetname() );

    for( NETINFO_ITEM* net : aClip.GetNetInfo() )
    {
        const wxString& name = net->GetNetname();

        if( ( name.StartsWith( wxS( "Net-(" ) ) || name.StartsWith( wxS( "unconnected-" ) )
              || net->HasAutoGeneratedNetname() )
            && used.count( name ) )
        {
            nets.push_back( net );
        }
    }

    for( NETINFO_ITEM* net : nets )
    {
        const wxString base = net->GetNetname();
        wxString       name;
        int            n = 2;

        do
        {
            name = base + wxString::Format( wxS( "_%d" ), n++ );
        } while( used.count( name ) || aClip.FindNet( name ) );

        net->SetNetname( name );
    }
}


/// The layers @a aItems of the board @a aFrom use, and its count of copper layers, on @a aTo too: PCB_CONTROL::AppendBoard()
/// enables all that are enabled there. A new layer has the name it has there, unless a layer here is called that.
void addLayersOf( BOARD& aFrom, const std::vector<BOARD_ITEM*>& aItems, BOARD& aTo )
{
    using namespace SHAREDCOPPER;
    const LSET enabled = aTo.GetEnabledLayers();
    LSET       used;

    for( BOARD_ITEM* item : aItems )
    {
        used |= item->GetLayerSet();
        item->RunOnChildren( [&]( BOARD_ITEM* aChild ) { used |= aChild->GetLayerSet(); }, RECURSE_MODE::RECURSE );
    }

    if( aFrom.GetCopperLayerCount() > aTo.GetCopperLayerCount() )
    {
        json stackup = BoardPieceJson( aTo, "board-stackup" );
        stackup["copper_layers"] = aFrom.GetCopperLayerCount();
        BoardPieceSet( aTo, "board-stackup", stackup );
    }

    // (the count has enabled the copper layers, with their standard names)
    const LSET         added = ( ( used & aFrom.GetEnabledLayers() ) | aTo.GetEnabledLayers() ) & ~enabled;
    const json         there = BoardPieceJson( aFrom, "board-layers" );
    const json         before = BoardPieceJson( aTo, "board-layers" );
    json               layers = before;
    std::set<wxString> names;

    for( PCB_LAYER_ID layer : enabled.Seq() )
        names.insert( aTo.GetLayerName( layer ) );

    for( const char* group : { "copper", "tech", "user" } )
    {
        for( const auto& [key, entry] : there[group].items() )
        {
            wxString           name = wxString::FromUTF8( key );
            const PCB_LAYER_ID layer = static_cast<PCB_LAYER_ID>( LSET::NameToLayer( name ) );

            if( !added.Contains( layer ) )
                continue;

            layers[group][key] = entry;

            if( names.count( wxString::FromUTF8( entry.value( "name", "" ) ) ) )
                layers[group][key]["name"] = utf8( BOARD::GetStandardLayerName( layer ) );
        }
    }

    if( layers != before )
        BoardPieceSet( aTo, "board-layers", layers );
}


std::string pasteItems( int aBoard, const std::string& aText, double aX, double aY, const std::string& aMode,
                        const SHAREDCOPPER::BLOCK_PLACE* aBlock )
{
    BOARD* board = SHAREDCOPPER::GetBoard( aBoard );

    if( !board || !SHAREDCOPPER::GetToolManager( aBoard ) )
        return errorJson( "bad board handle" ).dump();

    CLIPBOARD_IO io;
    io.SetReader( [&]() { return wxString::FromUTF8( aText ); } );
    std::unique_ptr<BOARD_ITEM> parsed( io.Parse() );

    if( !parsed )
        return errorJson( "paste: not KiCad board items" ).dump();

    if( board->IsFootprintHolder() )
        return pasteIntoFootprint( aBoard, *board, *parsed, VECTOR2I( KiROUND( aX ), KiROUND( aY ) ), aMode ).dump();

    // What to place: a whole board's items (pcbnew's clipboard), or a single footprint
    std::vector<BOARD_ITEM*> items;
    BOARD*                   clip = parsed->Type() == PCB_T ? static_cast<BOARD*>( parsed.get() ) : nullptr;

    // As PCB_CONTROL::Paste + placeBoardItems: nets mapped by name onto this board (every connected
    // item, footprint pads included; a net the board lacks is made), component classes
    // resolved against this board, then the items taken out of the clipboard board (which owns the
    // nets and classes they pointed at until now)
    if( clip )
    {
        if( aBlock )
            isolateAutoNets( *clip, *board );

        clip->MapNets( board );

        for( FOOTPRINT* fp : clip->Footprints() )
        {
            fp->ResolveComponentClassNames( board, fp->GetTransientComponentClassNames() );
            fp->ClearTransientComponentClassNames();
        }

        for( BOARD_ITEM* item : clip->GetItemSet() )
        {
            if( item->Type() != PCB_MARKER_T )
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

    json layerOps = json::array();

    if( aBlock && aBlock->board && clip && !items.empty() )
    {
        layerOps = SHAREDCOPPER::EditBoardFile( aBoard,
                                                [&]( BOARD& aTo )
                                                {
                                                    addLayersOf( *clip, items, aTo );
                                                } );
    }

    const bool pruned = SHAREDCOPPER::PruneItemLayers( *board, items );

    if( items.empty() )
    {
        return errorJson( pruned ? "Everything in it is on layers this board doesn't have." : "paste: nothing to place" )
                .dump();
    }

    // New UUIDs (children too), then the copy's reference point (its origin) goes under the pointer
    // (PCB_CONTROL::placeBoardItems). A geometric constraint, on the clipboard when every item it names is,
    // names the copies, and is no item to select.
    // What is in a group is in the list too, and moves, and is selected, with the group.
    VECTOR2I              offset( KiROUND( aX ), KiROUND( aY ) );
    PCB_GROUP*            blockGroup = nullptr;
    json                  kiids = json::array();
    std::map<KIID, KIID>  renamed;
    std::set<BOARD_ITEM*> done;
    std::set<wxString>    zoneNames;

    for( const ZONE* zone : board->Zones() )
        zoneNames.insert( zone->GetZoneName() );

    // A design block has the place it had on its own board: PCB_CONTROL::AppendBoard() moves it by its top left item.
    // What was locked there has yet to be put in its place here.
    if( aBlock )
    {
        PCB_SELECTION all;
        size_t        loose = 0;

        for( BOARD_ITEM* item : items )
        {
            item->SetLocked( false );

            if( item->Type() != PCB_CONSTRAINT_T && item->Type() != PCB_GROUP_T )
                all.Add( item );

            if( !item->GetParentGroup() && item->IsGroupableType() )
                loose++;
        }

        if( EDA_ITEM* anchor = all.GetTopLeftItem() )
            offset -= anchor->GetPosition();

        if( aBlock->group && loose > 0 )
        {
            blockGroup = new PCB_GROUP( board );
            blockGroup->SetName( wxString::FromUTF8( aBlock->ref.name ) );

            if( !aBlock->board )
            {
                blockGroup->SetDesignBlockLibId( LIB_ID( wxString::FromUTF8( aBlock->ref.lib ),
                                                         wxString::FromUTF8( aBlock->ref.name ) ) );
            }

            items.push_back( blockGroup );
        }
    }

    auto rename = [&]( BOARD_ITEM* aItem )
    {
        if( !done.insert( aItem ).second )
            return;

        const KIID old = aItem->m_Uuid;
        aItem->ResetUuidDirect();
        renamed[old] = aItem->m_Uuid;
    };

    for( BOARD_ITEM* item : items )
    {
        item->SetParent( board );
        rename( item );
        item->RunOnChildren( rename, RECURSE_MODE::RECURSE );

        // The copy is no symbol's footprint, and a zone's name is its own
        if( item->Type() == PCB_FOOTPRINT_T )
        {
            static_cast<FOOTPRINT*>( item )->SetPath( KIID_PATH() );
        }
        else if( item->Type() == PCB_ZONE_T )
        {
            ZONE* zone = static_cast<ZONE*>( item );

            if( !zone->GetZoneName().IsEmpty() )
            {
                zone->SetZoneName( BOARD::MakeUniqueZoneName( zone->GetZoneName(),
                                                              [&]( const wxString& aName )
                                                              {
                                                                  return zoneNames.contains( aName );
                                                              } ) );
                zoneNames.insert( zone->GetZoneName() );
            }
        }

        SHAREDCOPPER::TriangulateFills( *item );

        // (the block's own group is last: by then its members have moved)
        if( item->GetParentGroup() || item == blockGroup )
            continue;

        item->Move( offset );

        if( blockGroup && item->IsGroupableType() )
            blockGroup->AddItem( item );
        else if( item->Type() != PCB_CONSTRAINT_T )
            kiids.push_back( utf8( item->m_Uuid.AsString() ) );
    }

    for( BOARD_ITEM* item : items )
    {
        item->RemapKIIDs( renamed );
        item->RunOnChildren( [&]( BOARD_ITEM* c ) { c->RemapKIIDs( renamed ); }, RECURSE_MODE::RECURSE );
    }

    if( blockGroup )
        kiids.push_back( utf8( blockGroup->m_Uuid.AsString() ) );

    json r = SHAREDCOPPER::PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& c )
            {
                for( BOARD_ITEM* item : items )
                    c.Add( item );
            },
            !aBlock         ? wxS( "Paste" )
            : aBlock->board ? wxS( "Append Board" )
                            : wxS( "Place Design Block" ) );

    r["kiids"] = kiids;

    if( !layerOps.empty() )
        r["ops"] = SHAREDCOPPER::MergeOpGroups( aBoard, { layerOps, r["ops"] } );

    if( pruned )
        r["notice"] = "Some items were on layers this board doesn't have, and were left out.";

    return r.dump();
}

} // namespace


bool SHAREDCOPPER::PruneItemLayers( const BOARD& aBoard, std::vector<BOARD_ITEM*>& aItems )
{
    const LSET               enabled = aBoard.GetEnabledLayers();
    const int                copperLayers = aBoard.GetCopperLayerCount();
    std::vector<BOARD_ITEM*> kept;

    for( BOARD_ITEM* item : aItems )
    {
        if( !item->FitsEnabledLayers( enabled, copperLayers ) )
        {
            if( EDA_GROUP* group = item->GetParentGroup() )
                group->RemoveItem( item );

            delete item;
            continue;
        }

        // Confine a kept item to the layers this board has; a layer-agnostic one has none to confine
        if( !item->IsLayerAgnostic() )
            item->SetLayerSet( item->GetLayerSet() & enabled );

        kept.push_back( item );
    }

    const bool pruned = kept.size() < aItems.size();

    // (a group that lost everything goes too)
    if( pruned )
    {
        std::erase_if( kept,
                       []( BOARD_ITEM* aItem )
                       {
                           if( aItem->Type() != PCB_GROUP_T || !static_cast<PCB_GROUP*>( aItem )->GetItems().empty() )
                               return false;

                           if( EDA_GROUP* group = aItem->GetParentGroup() )
                               group->RemoveItem( aItem );

                           delete aItem;
                           return true;
                       } );
    }

    aItems = std::move( kept );
    return pruned;
}


std::string SHAREDCOPPER::EditPaste( int aBoard, const std::string& aText, double aX, double aY,
                                     const std::string& aMode )
{
    return pasteItems( aBoard, aText, aX, aY, aMode, nullptr );
}


std::string SHAREDCOPPER::EditPasteBlock( int aBoard, const std::string& aText, double aX, double aY,
                                          const BLOCK_PLACE& aBlock )
{
    return pasteItems( aBoard, aText, aX, aY, "", &aBlock );
}
