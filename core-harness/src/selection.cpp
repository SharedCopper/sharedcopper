/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper selection (see selection.h): PCB_SELECTION_TOOL::Main()'s event dispatch, one UI event
 * per call; everything it decides is KiCad's PCB_SELECTION_TOOL (KiCad patch 0029). The client
 * filters of SelectionForAction() are EDIT_TOOL's (pcbnew/tools/edit_tool.cpp,
 * edit_tool_move_fct.cpp) and the clarification menu's item texts SELECTION_TOOL::doSelectionMenu()'s
 * (common/tool/selection_tool.cpp). Derived from KiCad sources (Copyright CERN and The KiCad
 * Developers, GPL-3.0-or-later).
 */

#include "selection.h"
#include "capture.h"
#include "drag_mods.h"
#include "harness.h"
#include "pcb_constraints.h"
#include "view_controls.h"
#include "viewer.h"

#include <base_units.h>
#include <board.h>
#include <netinfo.h>
#include <board_connected_item.h>
#include <collectors.h>
#include <footprint.h>
#include <layer_ids.h>
#include <pcb_generator.h>
#include <pcb_group.h>
#include <pcb_track.h>
#include <pcbnew_settings.h>
#include <preview_items/selection_area.h>
#include <tool/pointer_reach.h>
#include <tool/selection.h>
#include <tool/tool_manager.h>
#include <tools/align_distribute_ops.h>
#include <tools/array_ops.h>
#include <tools/move_exact_ops.h>
#include <tools/pcb_actions.h>
#include <tools/pcb_selection_tool.h>
#include <tools/position_relative_ops.h>
#include <units_provider.h>
#include <view/view.h>
#include <zone.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <map>
#include <optional>
#include <vector>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


std::string kiidStr( const KIID& aId )
{
    return utf8( aId.AsString() );
}


/// What the next clarification step answers when an event is replayed with the user's choice.
struct CHOICE
{
    std::string kiid; ///< the item picked, or "all"
    bool        more = false;
};


/// The clarification menu's entries, as doSelectionMenu() lists them.
struct PENDING
{
    json candidates = json::array();
    bool more = false;
};


struct STATE
{
    int                            board = 0;
    PCB_SELECTION_TOOL*            tool = nullptr;
    KIGFX::VIEW*                   view = nullptr;   ///< the view the tool's overlays are in
    std::vector<KIID>              kiids;            ///< the selection, kept across replaced items
    bool                           altSkipsHeuristics = true;
    std::string                    platform = "linux";
    MOUSE_DRAG_ACTION              dragAction = MOUSE_DRAG_ACTION::DRAG_SELECTED;
    std::optional<CHOICE>          choice;
    std::optional<PENDING>         pending;
    std::optional<PCB_SELECTION_FILTER_OPTIONS> rejected;
    KIGFX::PREVIEW::SELECTION_AREA area;
    VECTOR2I                       areaOrigin;       ///< where the drag started
    bool                           areaActive = false;
    SELECTION                      brightened;       ///< the menu's highlight group
    std::vector<KIID>              brightenedIds;
    std::vector<json>              groups;           ///< what the tool's own commits captured (Unroute)
    std::vector<BOARD_ITEM*>       orphans;
};

std::map<int, std::unique_ptr<STATE>> g_states;


UNITS_PROVIDER& unitsProvider()
{
    static UNITS_PROVIDER units( pcbIUScale, EDA_UNITS::MM );
    return units;
}


/// SELECTION_TOOL::doSelectionMenu()'s entries: the item's description, disambiguated for
/// footprints that describe the same.
PENDING menuOf( GENERAL_COLLECTOR& aCollector )
{
    PENDING p;
    int     limit = std::min( 100, aCollector.GetCount() );

    auto describe = [&]( EDA_ITEM* aItem, int aIndex )
    {
        wxString desc = aItem->GetItemDescription( &unitsProvider(), false );

        if( aItem->Type() == PCB_FOOTPRINT_T )
        {
            for( int i = 0; i < limit; ++i )
            {
                if( i != aIndex && aCollector[i]->GetItemDescription( &unitsProvider(), false ) == desc )
                    return aItem->DisambiguateItemDescription( &unitsProvider(), false );
            }
        }

        return desc;
    };

    for( int i = 0; i < limit; ++i )
    {
        BOARD_ITEM* item = aCollector[i];
        p.candidates.push_back( { { "kiid", kiidStr( item->m_Uuid ) },
                                  { "text", utf8( describe( item, i ) ) },
                                  { "class", utf8( item->GetClass() ) } } );
    }

    p.more = aCollector.HasAdditionalItems();
    return p;
}


json filterJson( const PCB_SELECTION_FILTER_OPTIONS& f )
{
    return { { "lockedItems", f.lockedItems }, { "footprints", f.footprints }, { "text", f.text },
             { "tracks", f.tracks },           { "vias", f.vias },             { "pads", f.pads },
             { "graphics", f.graphics },       { "zones", f.zones },           { "keepouts", f.keepouts },
             { "dimensions", f.dimensions },   { "points", f.points },         { "otherItems", f.otherItems } };
}


json rejectedJson( const PCB_SELECTION_FILTER_OPTIONS& f )
{
    json out = json::array();
    json all = filterJson( f ); // items() refers into it: it must outlive the loop

    for( const auto& [name, on] : all.items() )
    {
        if( on.get<bool>() )
            out.push_back( name );
    }

    return out;
}


const char* dragActionName( MOUSE_DRAG_ACTION a )
{
    switch( a )
    {
    case MOUSE_DRAG_ACTION::SELECT: return "select";
    case MOUSE_DRAG_ACTION::DRAG_ANY: return "dragAny";
    default: return "dragSelected";
    }
}


void detachOverlays( STATE& s )
{
    if( s.view )
    {
        s.brightened.Clear();
        s.view->Remove( &s.brightened );
    }

    s.brightenedIds.clear();
}


/// The board's selection tool, registered on first use; nullptr without a viewer.
STATE* stateOf( int aBoard )
{
    TOOL_MANAGER* tools = SHAREDCOPPER::GetToolManager( aBoard );

    if( !tools || !tools->GetView() || !SHAREDCOPPER::GetSessionControls( aBoard ) )
        return nullptr;

    std::unique_ptr<STATE>& s = g_states[aBoard];

    if( !s )
        s = std::make_unique<STATE>();

    s->board = aBoard;

    if( !s->tool )
    {
        s->tool = tools->GetTool<PCB_SELECTION_TOOL>();

        if( !s->tool )
        {
            s->tool = new PCB_SELECTION_TOOL;
            tools->RegisterTool( s->tool );

            // pcbnew loads the project's selection filter over the tool's own defaults; a project
            // without a .kicad_prl gets PCB_SELECTION_FILTER_OPTIONS() (everything, locked too)
            s->tool->GetFilter() = PCB_SELECTION_FILTER_OPTIONS();
        }

        STATE* raw = s.get();

        s->tool->SetClarifyHandler(
                [raw]( GENERAL_COLLECTOR& aCollector ) -> bool
                {
                    if( !raw->choice )
                    {
                        raw->pending = menuOf( aCollector );
                        return false;
                    }

                    CHOICE choice = *raw->choice;

                    if( choice.more )
                        aCollector.Combine();

                    if( choice.kiid.empty() )
                    {
                        raw->pending = menuOf( aCollector );
                        return false;
                    }

                    if( choice.kiid == "all" )
                        return true;

                    for( int i = 0; i < aCollector.GetCount(); ++i )
                    {
                        if( kiidStr( aCollector[i]->m_Uuid ) == choice.kiid )
                        {
                            EDA_ITEM* current = aCollector[i];
                            aCollector.Empty();
                            aCollector.Append( current );
                            return true;
                        }
                    }

                    return false; // the item went meanwhile
                } );

        s->tool->SetHostCommitFactory(
                [tools, raw]()
                {
                    return SHAREDCOPPER::MakeCaptureCommit( tools, &raw->groups, &raw->orphans );
                } );

        s->tool->SetRejectedHandler(
                [raw]( const PCB_SELECTION_FILTER_OPTIONS& aRejected )
                {
                    raw->rejected = aRejected;
                } );
    }

    // The tool's overlays live in the board's current view (pcbnew: TOOL_BASE::REDRAW after a
    // canvas switch keeps the selection)
    if( s->view != tools->GetView() )
    {
        s->view = tools->GetView();
        s->tool->Reset( TOOL_BASE::REDRAW );

        BOARD* board = SHAREDCOPPER::GetBoard( aBoard );

        for( const KIID& id : s->kiids )
        {
            if( BOARD_ITEM* item = board->ResolveItem( id, true ) )
                s->tool->AddItemToSel( item, true );
        }

        s->brightened.SetLayer( LAYER_SELECT_OVERLAY );
    }

    return s.get();
}


void syncKiids( STATE& s )
{
    s.kiids.clear();

    for( EDA_ITEM* item : s.tool->GetSelection() )
        s.kiids.push_back( item->m_Uuid );

    // SELECTION keeps its items in pointer order; KIID order is the same in every build
    std::sort( s.kiids.begin(), s.kiids.end(), []( const KIID& a, const KIID& b ) { return a.AsString() < b.AsString(); } );
}


/// The common reply: the selection, and what the step left for the UI.
json reply( STATE& s )
{
    syncKiids( s );

    // A board selection supersedes a constraint badge's (CONSTRAINT_EDIT_TOOL::onSelectionChanged())
    json constraint = SHAREDCOPPER::ConstraintSelected( s.board, !s.kiids.empty() );

    // PCB_SELECTION_TOOL::updateSelection(): the selection's group is drawn again. The selection
    // hides its items in the board and draws them on the overlay; the GPU canvas keeps what its
    // overlay drew until that target is dirty, and selecting an item only on cached layers (a
    // track) leaves it clean, so the track was drawn nowhere until something else redrew it.
    if( s.view )
        s.view->Update( &s.tool->GetSelection() );

    json j;
    j["ok"] = true;
    j["selection"] = json::array();

    for( const KIID& id : s.kiids )
        j["selection"].push_back( kiidStr( id ) );

    // What pcbnew's message panel names for a lone item
    if( s.tool->GetSelection().GetSize() == 1 )
        j["description"] = utf8( s.tool->GetSelection().Front()->GetItemDescription( &unitsProvider(), true ) );

    if( !constraint.is_null() )
        j["constraint"] = constraint;

    if( PCB_GROUP* group = s.tool->GetEnteredGroup() )
        j["group"] = { { "kiid", kiidStr( group->m_Uuid ) }, { "name", utf8( group->GetName() ) } };

    for( EDA_ITEM* item : s.tool->GetSelection() )
    {
        if( EDA_GROUP* group = item->GetParentGroup(); group && group->AsEdaItem()->Type() == PCB_GROUP_T )
        {
            j["grouped"] = true;
            break;
        }
    }

    if( s.pending )
        j["pending"] = { { "candidates", s.pending->candidates }, { "more", s.pending->more } };

    if( s.rejected )
        j["rejected"] = rejectedJson( *s.rejected );

    s.pending.reset();
    s.rejected.reset();
    s.choice.reset();
    return j;
}


std::string noViewer()
{
    return R"({"ok":false,"error":"selection needs a viewer on the board","selection":[]})";
}


/// Latch the event's modifiers and put the pointer there, as the tool dispatcher does.
void startEvent( int aBoard, STATE& s, double aX, double aY, int aMods )
{
    s.pending.reset();
    s.rejected.reset();
    s.tool->SetModifierState( aMods & 1, aMods & 2, aMods & 4, s.altSkipsHeuristics );
    SHAREDCOPPER::GetSessionControls( aBoard )->SetMouse( VECTOR2D( aX, aY ) );
}


VECTOR2I pt( double aX, double aY )
{
    return VECTOR2I( KiROUND( aX ), KiROUND( aY ) );
}


template <typename FITS>
void keepIf( GENERAL_COLLECTOR& aCollector, FITS&& aFits )
{
    // (from the back, so removals don't matter)
    for( int i = aCollector.GetCount() - 1; i >= 0; --i )
    {
        BOARD_ITEM* item = aCollector[i];

        if( !aFits( item ) )
            aCollector.Remove( item );
    }
}


/// The filters most commands on the selection have: items of some types, with the locked ones or without.
template <KICAD_T... TYPES>
void onlyTypes( const VECTOR2I&, GENERAL_COLLECTOR& aCollector, PCB_SELECTION_TOOL* )
{
    keepIf( aCollector, []( BOARD_ITEM* aItem ) { return aItem->IsType( { TYPES... } ); } );
}


template <KICAD_T... TYPES>
void onlyUnlocked( const VECTOR2I& aPos, GENERAL_COLLECTOR& aCollector, PCB_SELECTION_TOOL* sTool )
{
    onlyTypes<TYPES...>( aPos, aCollector, sTool );
    sTool->FilterCollectorForLockedItems( aCollector );
}


/// EDIT_TOOL's client filters for RequestSelection() (pcbnew defaults: not the footprint editor, no
/// free pads).
CLIENT_SELECTION_FILTER actionFilter( const std::string& aAction )
{
    if( aAction == "move" ) // EDIT_TOOL::doMoveSelection
    {
        return []( const VECTOR2I&, GENERAL_COLLECTOR& aCollector, PCB_SELECTION_TOOL* sTool )
        {
            sTool->FilterCollectorForMarkers( aCollector );
            sTool->FilterCollectorForHierarchy( aCollector, true );
            sTool->FilterCollectorForFreePads( aCollector );
            sTool->FilterCollectorForTableCells( aCollector );
            sTool->FilterCollectorForLockedItems( aCollector );
        };
    }

    if( aAction == "pack" ) // EDIT_TOOL::PackAndMoveFootprints
    {
        return []( const VECTOR2I&, GENERAL_COLLECTOR& aCollector, PCB_SELECTION_TOOL* sTool )
        {
            sTool->FilterCollectorForMarkers( aCollector );
            sTool->FilterCollectorForHierarchy( aCollector, true );
            sTool->FilterCollectorForFreePads( aCollector, true );
            keepIf( aCollector, []( BOARD_ITEM* aItem ) { return aItem->Type() == PCB_FOOTPRINT_T; } );
            sTool->FilterCollectorForLockedItems( aCollector );
        };
    }

    if( aAction == "rotate" || aAction == "flip" || aAction == "mirror" ) // EDIT_TOOL::Rotate (second request), Flip, Mirror
    {
        return []( const VECTOR2I&, GENERAL_COLLECTOR& aCollector, PCB_SELECTION_TOOL* sTool )
        {
            sTool->FilterCollectorForMarkers( aCollector );
            sTool->FilterCollectorForHierarchy( aCollector, true );
            sTool->FilterCollectorForFreePads( aCollector );
            sTool->FilterCollectorForTableCells( aCollector );
            sTool->FilterCollectorForLockedItems( aCollector );
        };
    }

    if( aAction == "duplicate" ) // EDIT_TOOL::Duplicate
    {
        return []( const VECTOR2I&, GENERAL_COLLECTOR& aCollector, PCB_SELECTION_TOOL* sTool )
        {
            sTool->FilterCollectorForMarkers( aCollector );
            sTool->FilterCollectorForHierarchy( aCollector, true );
            sTool->FilterCollectorForFreePads( aCollector, true );
            sTool->FilterCollectorForTableCells( aCollector );
        };
    }

    if( aAction == "copy" ) // EDIT_TOOL::copyToClipboard (not a cut)
    {
        return []( const VECTOR2I&, GENERAL_COLLECTOR& aCollector, PCB_SELECTION_TOOL* sTool )
        {
            sTool->FilterCollectorForHierarchy( aCollector, true );
            sTool->FilterCollectorForMarkers( aCollector );
        };
    }

    if( aAction == "align" ) // ALIGN_DISTRIBUTE_TOOL's align actions (KiCad patch 0034)
        return AlignSelectionFilter;

    if( aAction == "distribute" ) // ALIGN_DISTRIBUTE_TOOL::DistributeItems
        return DistributeSelectionFilter;

    if( aAction == "moveExact" ) // EDIT_TOOL::MoveExact (KiCad patch 0035)
        return MoveExactSelectionFilter;

    if( aAction == "positionRelative" ) // POSITION_RELATIVE_TOOL::PositionRelative
        return PositionRelativeSelectionFilter;

    if( aAction == "createArray" ) // ARRAY_TOOL::CreateArray
        return ArraySelectionFilter;

    if( aAction == "swap" ) // EDIT_TOOL::Swap
    {
        return []( const VECTOR2I&, GENERAL_COLLECTOR& aCollector, PCB_SELECTION_TOOL* sTool )
        {
            sTool->FilterCollectorForMarkers( aCollector );
            sTool->FilterCollectorForHierarchy( aCollector, true );
            sTool->FilterCollectorForFreePads( aCollector );
            keepIf( aCollector, []( BOARD_ITEM* aItem ) { return aItem->Type() != PCB_TRACE_T; } );
            sTool->FilterCollectorForLockedItems( aCollector );
        };
    }

    if( aAction == "generators" ) // GENERATOR_TOOL::RegenerateSelected
    {
        return []( const VECTOR2I&, GENERAL_COLLECTOR& aCollector, PCB_SELECTION_TOOL* )
        {
            keepIf( aCollector, []( BOARD_ITEM* aItem ) { return aItem->Type() == PCB_GENERATOR_T; } );
        };
    }

    if( aAction == "increment" ) // EDIT_TOOL::Increment
        return onlyUnlocked<PCB_PAD_T, PCB_TEXT_T>;

    if( aAction == "copyAsText" ) // EDIT_TOOL::copyToClipboardAsText, which passes over what has none
        return []( const VECTOR2I&, GENERAL_COLLECTOR&, PCB_SELECTION_TOOL* ) {};

    if( aAction == "tracks" ) // EDIT_TOOL::FilletTracks, ChangeTrackLayer
        return onlyUnlocked<PCB_TRACE_T, PCB_ARC_T, PCB_VIA_T>;

    if( aAction == "breakTrack" ) // ROUTER_TOOL::InlineBreakTrack, which asks about a locked track
        return onlyUnlocked<PCB_TRACE_T, PCB_ARC_T>;

    if( aAction == "lines" ) // EDIT_TOOL::ModifyLines
        return onlyUnlocked<PCB_SHAPE_LOCATE_SEGMENT_T, PCB_SHAPE_LOCATE_POLY_T, PCB_SHAPE_LOCATE_RECT_T>;

    if( aAction == "simplify" ) // EDIT_TOOL::SimplifyPolygons
    {
        return []( const VECTOR2I&, GENERAL_COLLECTOR& aCollector, PCB_SELECTION_TOOL* sTool )
        {
            keepIf( aCollector,
                    []( BOARD_ITEM* aItem )
                    {
                        if( aItem->Type() == PCB_ZONE_T )
                            return !static_cast<ZONE*>( aItem )->IsTeardropArea();

                        return aItem->IsType( { PCB_SHAPE_LOCATE_POLY_T } );
                    } );
            sTool->FilterCollectorForLockedItems( aCollector );
        };
    }

    if( aAction == "heal" ) // EDIT_TOOL::HealShapes
        return onlyUnlocked<PCB_SHAPE_LOCATE_SEGMENT_T, PCB_SHAPE_LOCATE_ARC_T, PCB_SHAPE_LOCATE_BEZIER_T>;

    if( aAction == "polygons" ) // EDIT_TOOL::BooleanPolygons
        return onlyUnlocked<PCB_SHAPE_LOCATE_POLY_T, PCB_SHAPE_LOCATE_RECT_T, PCB_SHAPE_LOCATE_CIRCLE_T>;

    if( aAction == "outset" ) // CONVERT_TOOL::OutsetItems
        return onlyUnlocked<PCB_PAD_T, PCB_SHAPE_T>;

    if( aAction == "toLines" ) // CONVERT_TOOL::CreateLines
    {
        return onlyTypes<PCB_SHAPE_LOCATE_SEGMENT_T, PCB_SHAPE_LOCATE_ARC_T, PCB_SHAPE_LOCATE_POLY_T,
                         PCB_SHAPE_LOCATE_RECT_T, PCB_ZONE_T>;
    }

    if( aAction == "toArc" ) // CONVERT_TOOL::SegmentToArc
        return onlyTypes<PCB_SHAPE_T, PCB_TRACE_T, PCB_ARC_T>;

    if( aAction == "drag" ) // EDIT_TOOL::Drag (the router's drag), for a hover selection
    {
        return []( const VECTOR2I& aPt, GENERAL_COLLECTOR& aCollector, PCB_SELECTION_TOOL* sTool )
        {
            sTool->FilterCollectorForFreePads( aCollector );
            sTool->FilterCollectorForHierarchy( aCollector, true );
            sTool->FilterCollectorForLockedItems( aCollector );
        };
    }

    return nullptr;
}


/// Whether the tool behind an action stops when RequestSelection() filtered locked items out.
bool actionStopsOnLocked( const std::string& aAction )
{
    return aAction == "distribute" || aAction == "positionRelative" || aAction == "outset";
}


/// RequestSelection() for one EDIT_TOOL action; fills "items", "hover", "lockedFiltered" (and for
/// delete "promoted", EDIT_TOOL::Remove's two requests).
json forAction( int aBoard, STATE& s, const std::string& aAction, double aX, double aY )
{
    PCB_SELECTION_TOOL& tool = *s.tool;
    SHAREDCOPPER::GetSessionControls( aBoard )->SetMouse( VECTOR2D( aX, aY ) );

    json j;
    bool promoted = false;
    bool lockedFiltered = false;
    PCB_SELECTION* sel = nullptr;

    if( aAction == "delete" )
    {
        bool hadInitialSelection = !tool.GetSelection().Empty();

        sel = &tool.RequestSelection(
                []( const VECTOR2I&, GENERAL_COLLECTOR& aCollector, PCB_SELECTION_TOOL* sTool )
                {
                    sTool->FilterCollectorForHierarchy( aCollector, true );
                    sTool->FilterCollectorForLockedItems( aCollector );
                } );

        lockedFiltered = tool.ReportFilteredLockedItems();

        if( !( hadInitialSelection && sel->Empty() ) )
        {
            size_t beforeFPCount = sel->CountType( PCB_FOOTPRINT_T );

            sel = &tool.RequestSelection(
                    []( const VECTOR2I&, GENERAL_COLLECTOR& aCollector, PCB_SELECTION_TOOL* sTool )
                    {
                        sTool->FilterCollectorForHierarchy( aCollector, true );
                        sTool->FilterCollectorForFreePads( aCollector );
                        sTool->FilterCollectorForLockedItems( aCollector );
                    } );

            // Pads became their footprints: that is all this delete does (a second one deletes)
            if( !sel->IsHover() && tool.GetSelection().CountType( PCB_FOOTPRINT_T ) > beforeFPCount )
                promoted = true;
        }
    }
    else
    {
        CLIENT_SELECTION_FILTER filter = actionFilter( aAction );

        // (BOARD_EDITOR_CONTROL::modifyLockSelected() asks without a filter: locked items are what it is for. So does
        // CONVERT_TOOL::CreatePolys(), "convert")
        if( !filter && aAction != "lock" && aAction != "convert" )
            return { { "ok", false }, { "error", "unknown action " + aAction } };

        sel = &tool.RequestSelection( filter );
        lockedFiltered = tool.ReportFilteredLockedItems();
    }

    j["items"] = json::array();

    // Tools that give up when locked items were filtered out (DistributeItems, PositionRelative)
    // act on nothing; the others go on with what is left
    bool none = promoted || ( lockedFiltered && actionStopsOnLocked( aAction ) );

    if( !none )
    {
        // Swap goes by the order of selection; EDIT_TOOL::BooleanPolygons() starts from the last item selected
        std::vector<EDA_ITEM*> items = aAction == "swap" ? sel->GetItemsSortedBySelectionOrder()
                                                         : std::vector<EDA_ITEM*>( sel->begin(), sel->end() );

        if( aAction == "polygons" )
        {
            if( auto last = std::ranges::find( items, sel->GetLastAddedItem() ); last != items.end() )
                std::iter_swap( items.begin(), last );
        }

        for( EDA_ITEM* item : items )
            j["items"].push_back( kiidStr( item->m_Uuid ) );
    }

    j["hover"] = sel->IsHover();
    j["lockedFiltered"] = lockedFiltered;

    if( aAction == "delete" )
        j["promoted"] = promoted;

    return j;
}


/// One of the selection tool's commands; what Unroute changed is in "ops".
json command( int aBoard, STATE& s, const std::string& aName )
{
    static const std::map<std::string, const TOOL_ACTION*> actions = {
        { "selectConnection", &PCB_ACTIONS::selectConnection },   { "selectNet", &PCB_ACTIONS::selectNet },
        { "deselectNet", &PCB_ACTIONS::deselectNet },             { "selectNetChain", &PCB_ACTIONS::selectNetChain },
        { "selectUnconnected", &PCB_ACTIONS::selectUnconnected }, { "selectSameSheet", &PCB_ACTIONS::selectSameSheet },
        { "unrouteSelected", &PCB_ACTIONS::unrouteSelected },     { "unrouteSegment", &PCB_ACTIONS::unrouteSegment },
        { "grabUnconnected", &PCB_ACTIONS::grabUnconnected },
    };

    json j = { { "ops", json::array() } };
    auto it = actions.find( aName );

    if( it == actions.end() || !s.tool->HostRunAction( *it->second ) )
    {
        j["ok"] = false;
        j["error"] = "unknown command " + aName;
        return j;
    }

    if( s.groups.empty() )
        return j;

    j["ops"] = SHAREDCOPPER::MergeOpGroups( aBoard, s.groups );
    s.groups.clear();

    for( BOARD_ITEM* item : s.orphans )
        delete item;

    s.orphans.clear();

    // (the tool selected what comes next: what was selected before doesn't come back)
    syncKiids( s );
    SHAREDCOPPER::ViewerAfterCommit( aBoard );
    return j;
}


json itemJson( BOARD* aBoard, BOARD_ITEM* aItem )
{
    // (a grid item has no layer)
    const PCB_LAYER_ID layer = aItem->Type() == PCB_GRID_ITEM_T ? UNDEFINED_LAYER : aItem->GetLayer();

    json j;
    j["type"] = SHAREDCOPPER::ItemTypeName( *aItem );
    j["uuid"] = kiidStr( aItem->m_Uuid );
    j["class"] = utf8( aItem->GetClass() );
    j["layer"] = (int) layer;
    j["layerName"] = layer >= 0 && layer < PCB_LAYER_ID_COUNT ? utf8( aBoard->GetLayerName( layer ) ) : std::string();
    j["text"] = aItem->Type() == PCB_GRID_ITEM_T ? SHAREDCOPPER::ItemTypeName( *aItem )
                                                 : utf8( aItem->GetItemDescription( &unitsProvider(), false ) );

    if( BOARD_CONNECTED_ITEM* conn = dynamic_cast<BOARD_CONNECTED_ITEM*>( aItem ) )
    {
        j["net"] = conn->GetNetCode();
        j["netName"] = utf8( conn->GetNetname() );
    }
    else
    {
        j["net"] = 0;
    }

    FOOTPRINT* fp = aItem->Type() == PCB_FOOTPRINT_T ? static_cast<FOOTPRINT*>( aItem ) : aItem->GetParentFootprint();

    if( fp )
        j["ref"] = utf8( fp->GetReference() );

    // The top-level board item: a footprint for its pads and fields, the item itself otherwise (and always in the
    // footprint editor)
    BOARD_ITEM* top = SHAREDCOPPER::EditedItem( aItem );
    j["top"] = kiidStr( top->m_Uuid );
    j["topType"] = SHAREDCOPPER::ItemTypeName( *top );
    j["topClass"] = utf8( top->GetClass() );

    BOX2I bb = aItem->GetBoundingBox();
    j["bbox"] = { bb.GetX(), bb.GetY(), bb.GetWidth(), bb.GetHeight() };
    return j;
}


MOUSE_DRAG_ACTION dragActionFrom( const std::string& aName, MOUSE_DRAG_ACTION aDefault )
{
    if( aName == "select" )
        return MOUSE_DRAG_ACTION::SELECT;

    if( aName == "dragSelected" )
        return MOUSE_DRAG_ACTION::DRAG_SELECTED;

    if( aName == "dragAny" )
        return MOUSE_DRAG_ACTION::DRAG_ANY;

    return aDefault;
}


TRACK_DRAG_ACTION trackDragAction( int aBoard )
{
    if( auto* cfg = dynamic_cast<PCBNEW_SETTINGS*>( SHAREDCOPPER::GetToolManager( aBoard )->GetSettings() ) )
        return cfg->m_TrackDragAction;

    return TRACK_DRAG_ACTION::DRAG;
}


/// What is selected is under @a aWhere only as the inside of a zone: a finger there moves the view, not the zone.
bool onlyInFill( const STATE& s, const VECTOR2I& aWhere )
{
    const int reach = KiROUND( s.view->ToWorld( PointerReach() ) );

    for( EDA_ITEM* item : s.tool->GetSelection() )
    {
        const ZONE* zone = dynamic_cast<const ZONE*>( item );

        if( !zone || zone->HitTestForEdge( aWhere, reach ) )
            return false;
    }

    return !s.tool->GetSelection().Empty();
}


/// One step of the selection tool, with a choice preset for its clarification step (a replay).
template <typename FN>
std::string run( int aBoard, double aX, double aY, int aMods, std::optional<CHOICE> aChoice, FN&& aStep )
{
    STATE* s = stateOf( aBoard );

    if( !s )
        return noViewer();

    startEvent( aBoard, *s, aX, aY, aMods );
    s->choice = aChoice;

    json extra = aStep( *s, pt( aX, aY ) );
    json j = reply( *s );

    if( extra.is_object() )
        j.update( extra );

    return j.dump();
}

} // namespace


std::string SHAREDCOPPER::ItemTypeName( const EDA_ITEM& aItem )
{
    return aItem.Type() == PCB_GRID_ITEM_T ? "Sub-grid" : utf8( aItem.GetFriendlyName() );
}


std::string SHAREDCOPPER::SelectionConfigure( int aBoard, const std::string& aJson )
{
    STATE* s = stateOf( aBoard );

    if( !s )
        return noViewer();

    json in = json::parse( aJson, nullptr, false );

    if( in.is_object() )
    {
        if( in.contains( "platform" ) && in["platform"].is_string() )
        {
            s->platform = in["platform"].get<std::string>();

            // SELECTION_TOOL::setModifiersState(): "ALT key cannot be used on MSW because of a
            // conflict with the system menu" (#ifndef __WINDOWS__)
            s->altSkipsHeuristics = s->platform != "windows";
        }

        if( in.contains( "dragAction" ) && in["dragAction"].is_string() )
            s->dragAction = dragActionFrom( in["dragAction"].get<std::string>(), s->dragAction );

        if( in.contains( "filter" ) && in["filter"].is_object() )
        {
            PCB_SELECTION_FILTER_OPTIONS& f = s->tool->GetFilter();
            const json&                   v = in["filter"];

            auto take = [&]( const char* aName, bool& aFlag )
            {
                if( v.contains( aName ) && v[aName].is_boolean() )
                    aFlag = v[aName].get<bool>();
            };

            take( "lockedItems", f.lockedItems );
            take( "footprints", f.footprints );
            take( "text", f.text );
            take( "tracks", f.tracks );
            take( "vias", f.vias );
            take( "pads", f.pads );
            take( "graphics", f.graphics );
            take( "zones", f.zones );
            take( "keepouts", f.keepouts );
            take( "dimensions", f.dimensions );
            take( "points", f.points );
            take( "otherItems", f.otherItems );
        }
    }

    json j = reply( *s );
    j["platform"] = s->platform;
    j["dragAction"] = dragActionName( s->dragAction );
    j["filter"] = filterJson( s->tool->GetFilter() );
    return j.dump();
}


std::string SHAREDCOPPER::SelectionClick( int aBoard, double aX, double aY, int aMods )
{
    // PCB_SELECTION_TOOL::Main(): a click on a constraint's badge selects the constraint
    if( ConstraintBadgeClick( aBoard, pt( aX, aY ) ) )
        return SelectionGet( aBoard );

    return run( aBoard, aX, aY, aMods, std::nullopt,
                []( STATE& s, const VECTOR2I& aWhere )
                {
                    s.tool->ClickAt( aWhere );
                    return json();
                } );
}


std::string SHAREDCOPPER::SelectionDisambiguate( int aBoard, double aX, double aY, int aMods )
{
    return run( aBoard, aX, aY, aMods, std::nullopt,
                []( STATE& s, const VECTOR2I& aWhere )
                {
                    // SELECTION_TOOL::onDisambiguationExpire(): a multiple selection without a
                    // modifier is more likely a paused drag than a long click
                    if( s.tool->GetSelection().GetSize() >= 2 && !s.tool->HasSelectionModifier() )
                        return json( { { "skipped", true } } );

                    s.tool->DisambiguateAt( aWhere );
                    return json();
                } );
}


std::string SHAREDCOPPER::SelectionChoose( int aBoard, const std::string& aJson )
{
    json in = json::parse( aJson, nullptr, false );

    if( !in.is_object() )
        return R"({"ok":false,"error":"bad choice","selection":[]})";

    double      x = in.value( "x", 0.0 );
    double      y = in.value( "y", 0.0 );
    int         mods = in.value( "mods", 0 );
    std::string kind = in.value( "kind", std::string( "click" ) );
    std::string action = in.value( "action", std::string() );
    CHOICE      choice{ in.value( "choice", std::string() ), in.value( "more", false ) };

    return run( aBoard, x, y, mods, choice,
                [&]( STATE& s, const VECTOR2I& aWhere ) -> json
                {
                    if( kind == "disambiguate" )
                    {
                        s.tool->DisambiguateAt( aWhere );
                    }
                    else if( kind == "double" )
                    {
                        return { { "properties", s.tool->DoubleClickAt( aWhere ) } };
                    }
                    else if( kind == "action" )
                    {
                        return forAction( aBoard, s, action, x, y );
                    }
                    else if( kind == "command" )
                    {
                        return command( aBoard, s, action );
                    }
                    else
                    {
                        // A click, or a drag that started on several candidates: the choice is
                        // taken as a click takes it (the drag itself is over by now)
                        s.tool->ClickAt( aWhere );
                    }

                    return json();
                } );
}


std::string SHAREDCOPPER::SelectionBrighten( int aBoard, const std::string& aKiidsJson )
{
    STATE* s = stateOf( aBoard );

    if( !s )
        return noViewer();

    // SELECTION_TOOL::doSelectionMenu(): the entry under the pointer is brightened in an overlay group
    BOARD* board = GetBoard( aBoard );

    for( const KIID& id : s->brightenedIds )
    {
        if( BOARD_ITEM* item = board->ResolveItem( id, true ) )
            s->tool->UnbrightenItem( item );
    }

    s->brightened.Clear();
    s->view->Remove( &s->brightened );
    s->brightenedIds.clear();

    json ids = json::parse( aKiidsJson, nullptr, false );

    if( ids.is_array() && !ids.empty() )
    {
        s->view->Add( &s->brightened );

        for( const json& id : ids )
        {
            if( !id.is_string() )
                continue;

            KIID kiid( wxString::FromUTF8( id.get<std::string>() ) );

            if( BOARD_ITEM* item = board->ResolveItem( kiid, true ) )
            {
                s->brightened.Add( item );
                s->tool->BrightenItem( item );
                s->brightenedIds.push_back( kiid );
            }
        }

        s->view->Update( &s->brightened );
    }

    s->view->UpdateItems();
    s->view->MarkDirty();
    return reply( *s ).dump();
}


std::string SHAREDCOPPER::SelectionDoubleClick( int aBoard, double aX, double aY, int aMods )
{
    // (Main(): a double-click on a badge edits its value, which the page asks for)
    if( ConstraintBadgeClick( aBoard, pt( aX, aY ) ) )
        return SelectionGet( aBoard );

    return run( aBoard, aX, aY, aMods, std::nullopt,
                []( STATE& s, const VECTOR2I& aWhere ) -> json
                {
                    return { { "properties", s.tool->DoubleClickAt( aWhere ) } };
                } );
}


std::string SHAREDCOPPER::SelectionDragStart( int aBoard, double aX, double aY, int aMods )
{
    return run( aBoard, aX, aY, aMods, std::nullopt,
                [&]( STATE& s, const VECTOR2I& aWhere ) -> json
                {
                    s.areaActive = false;

                    MOUSE_DRAG_ACTION action = aMods & DRAG_BOX    ? MOUSE_DRAG_ACTION::SELECT
                                               : aMods & DRAG_HELD ? MOUSE_DRAG_ACTION::DRAG_SELECTED
                                                                   : s.dragAction;

                    if( ( aMods & DRAG_HELD ) && onlyInFill( s, aWhere ) )
                        return { { "action", "area" } };

                    switch( s.tool->DragStartAction( aWhere, action, trackDragAction( aBoard ) ) )
                    {
                    case PCB_SELECTION_TOOL::DRAG_START::AREA:
                        s.area = KIGFX::PREVIEW::SELECTION_AREA();
                        s.areaOrigin = aWhere;
                        s.areaActive = true;
                        return { { "action", "area" } };

                    case PCB_SELECTION_TOOL::DRAG_START::DRAG_45:
                        return { { "action", "drag45" }, { "hover", s.tool->GetSelection().IsHover() } };

                    case PCB_SELECTION_TOOL::DRAG_START::DRAG_FREE_ANGLE:
                        return { { "action", "dragFree" }, { "hover", s.tool->GetSelection().IsHover() } };

                    case PCB_SELECTION_TOOL::DRAG_START::MOVE:
                    default:
                    {
                        json j = forAction( aBoard, s, "move", aWhere.x, aWhere.y );
                        j["action"] = "move";
                        return j;
                    }
                    }
                } );
}


std::string SHAREDCOPPER::SelectionAreaMove( int aBoard, double aX, double aY )
{
    STATE* s = stateOf( aBoard );

    if( !s )
        return noViewer();

    if( !s->areaActive )
        return R"({"ok":false,"error":"no selection area","selection":[]})";

    VECTOR2I origin = s->areaOrigin;

    GetSessionControls( aBoard )->SetMouse( VECTOR2D( aX, aY ) );

    // KiCad takes the direction (inside or touching) from where the previous drag event left the area. The page sends
    // the newest position only, so a fast drag may be one event: the area is there first
    s->area.SetOrigin( origin );
    s->area.SetEnd( pt( aX, aY ) );
    s->tool->UpdateSelectionArea( s->area, origin, pt( aX, aY ) );

    json j = reply( *s );
    bool inside = s->area.GetMode() == SELECTION_MODE::INSIDE_RECTANGLE;
    j["mode"] = inside ? "inside" : "touching";
    j["additive"] = s->area.IsAdditive();
    j["subtractive"] = s->area.IsSubtractive();
    j["origin"] = { origin.x, origin.y };
    return j.dump();
}


std::string SHAREDCOPPER::SelectionAreaEnd( int aBoard, double aX, double aY )
{
    STATE* s = stateOf( aBoard );

    if( !s )
        return noViewer();

    if( !s->areaActive )
        return R"({"ok":false,"error":"no selection area","selection":[]})";

    // The release normally lands where the last drag event was; if not, that event comes first
    if( s->area.GetEnd() != pt( aX, aY ) )
        SelectionAreaMove( aBoard, aX, aY );

    s->areaActive = false;
    s->tool->FinishSelectionArea( s->area );
    return reply( *s ).dump();
}


std::string SHAREDCOPPER::SelectionLasso( int aBoard, const std::string& aPoints, bool aEnd )
{
    STATE*     s = stateOf( aBoard );
    const json points = json::parse( aPoints, nullptr, false );

    if( !s )
        return noViewer();

    if( !s->areaActive || !points.is_array() )
        return R"({"ok":false,"error":"no selection area","selection":[]})";

    SHAPE_LINE_CHAIN outline;
    outline.SetClosed( true );

    for( size_t ii = 0; ii + 1 < points.size(); ii += 2 )
        outline.Append( pt( points[ii].get<double>(), points[ii + 1].get<double>() ) );

    if( aEnd )
        s->areaActive = false;

    // (A line takes nothing: it was a click that slipped)
    if( aEnd && outline.PointCount() < 3 )
        return reply( *s ).dump();

    // SelectPolyArea(): clockwise takes what is inside, counterclockwise what it touches
    const double size = outline.Area( false );
    const bool   inside = s->view->IsMirroredX() ? size < 0 : size > 0;

    // (its modifiers, and the selection before it cleared, as for a box)
    s->tool->UpdateSelectionArea( s->area, s->areaOrigin, s->areaOrigin );
    outline.GenerateBBoxCache();
    s->area.SetPoly( outline );
    s->area.SetMode( inside ? SELECTION_MODE::INSIDE_LASSO : SELECTION_MODE::TOUCHING_LASSO );

    if( aEnd )
        s->tool->FinishSelectionArea( s->area );

    json j = reply( *s );
    j["mode"] = inside ? "inside" : "touching";
    j["additive"] = s->area.IsAdditive();
    j["subtractive"] = s->area.IsSubtractive();
    return j.dump();
}


std::string SHAREDCOPPER::SelectionCancel( int aBoard )
{
    STATE* s = stateOf( aBoard );

    if( !s )
        return noViewer();

    // Main(), IsCancel(): the selection first, then an entered group, then the net highlight
    // (PCBNEW_SETTINGS::m_ESCClearsNetHighlight, on by default)
    std::string cleared;

    if( ConstraintBadgeClear( aBoard ) )
    {
        cleared = "constraint";
    }
    else if( !s->tool->GetSelection().Empty() )
    {
        s->tool->ClearSelection();
        cleared = "selection";
    }
    else if( s->tool->GetEnteredGroup() )
    {
        s->tool->ExitGroup();
        cleared = "group";
    }
    else if( auto* cfg = dynamic_cast<PCBNEW_SETTINGS*>( GetToolManager( aBoard )->GetSettings() );
             cfg && cfg->m_ESCClearsNetHighlight )
    {
        cleared = "highlight";
    }

    json j = reply( *s );
    j["cleared"] = cleared;
    return j.dump();
}


std::string SHAREDCOPPER::SelectionEnterGroup( int aBoard )
{
    STATE* s = stateOf( aBoard );

    if( !s )
        return noViewer();

    PCB_SELECTION& selection = s->tool->GetSelection();

    if( selection.GetSize() == 1 && selection.Front()->Type() == PCB_GROUP_T )
        s->tool->EnterGroup();

    return reply( *s ).dump();
}


std::string SHAREDCOPPER::SelectionLeaveGroup( int aBoard )
{
    STATE* s = stateOf( aBoard );

    if( !s )
        return noViewer();

    s->tool->ExitGroup( true );
    return reply( *s ).dump();
}


std::string SHAREDCOPPER::SelectionSet( int aBoard, const std::string& aKiidsJson )
{
    STATE* s = stateOf( aBoard );

    if( !s )
        return noViewer();

    BOARD* board = GetBoard( aBoard );
    s->tool->ClearSelection( true );

    json ids = json::parse( aKiidsJson, nullptr, false );

    if( ids.is_array() )
    {
        for( const json& id : ids )
        {
            if( !id.is_string() )
                continue;

            if( BOARD_ITEM* item = board->ResolveItem( KIID( wxString::FromUTF8( id.get<std::string>() ) ), true ) )
                s->tool->AddItemToSel( item, true );
        }
    }

    return reply( *s ).dump();
}


std::string SHAREDCOPPER::SelectionSelectNets( int aBoard, const std::string& aNamesJson )
{
    STATE* s = stateOf( aBoard );

    if( !s )
        return noViewer();

    BOARD* board = GetBoard( aBoard );
    s->tool->ClearSelection( true );

    json names = json::parse( aNamesJson, nullptr, false );

    if( names.is_array() )
    {
        for( const json& name : names )
        {
            if( !name.is_string() )
                continue;

            NETINFO_ITEM* net = board->FindNet( wxString::FromUTF8( name.get<std::string>() ) );

            if( net && net->GetNetCode() > 0 )
                s->tool->SelectAllItemsOnNet( net->GetNetCode(), true );
        }
    }

    return reply( *s ).dump();
}


std::string SHAREDCOPPER::SelectionGet( int aBoard )
{
    STATE* s = stateOf( aBoard );
    return s ? reply( *s ).dump() : noViewer();
}


std::string SHAREDCOPPER::SelectionExpandConnection( int aBoard )
{
    STATE* s = stateOf( aBoard );

    if( !s )
        return noViewer();

    bool grew = s->tool->ExpandConnectionByLayer();
    json j = reply( *s );
    j["grew"] = grew;
    return j.dump();
}


std::string SHAREDCOPPER::SelectionForAction( int aBoard, const std::string& aAction, double aX, double aY )
{
    return run( aBoard, aX, aY, 0, std::nullopt,
                [&]( STATE& s, const VECTOR2I& ) -> json
                {
                    return forAction( aBoard, s, aAction, aX, aY );
                } );
}


std::string SHAREDCOPPER::SelectionCommand( int aBoard, const std::string& aCommand, double aX, double aY )
{
    return run( aBoard, aX, aY, 0, std::nullopt,
                [&]( STATE& s, const VECTOR2I& ) -> json
                {
                    return command( aBoard, s, aCommand );
                } );
}


const PCB_SELECTION* SHAREDCOPPER::CurrentSelection( int aBoard )
{
    STATE* s = stateOf( aBoard );
    return s ? &s->tool->GetSelection() : nullptr;
}


std::string SHAREDCOPPER::SelectionEndAction( int aBoard )
{
    STATE* s = stateOf( aBoard );

    if( !s )
        return noViewer();

    if( s->tool->GetSelection().IsHover() )
        s->tool->ClearSelection();

    return reply( *s ).dump();
}


std::string SHAREDCOPPER::SelectionCandidates( int aBoard, double aX, double aY )
{
    STATE* s = stateOf( aBoard );

    if( !s )
        return "[]";

    GetSessionControls( aBoard )->SetMouse( VECTOR2D( aX, aY ) );

    BOARD* board = GetBoard( aBoard );
    json   out = json::array();

    const bool footprintEditor = ForFootprintEditor( GetToolManager( aBoard ) );

    for( BOARD_ITEM* item : s->tool->CollectPoint( pt( aX, aY ) ) )
    {
        json j = itemJson( board, item );

        // What a click there selects in its place (FilterCollectorForHierarchy(): not for a stitching's vias)
        EDA_GROUP* parent = item->GetParentGroup();
        const bool itself = parent && parent->AsEdaItem()->Type() == PCB_GENERATOR_T
                            && static_cast<PCB_GENERATOR*>( parent->AsEdaItem() )->ChildrenAreIndividuallySelectable();

        if( EDA_GROUP* group = itself ? nullptr
                                      : PCB_GROUP::TopLevelGroup( *item, s->tool->GetEnteredGroup(), footprintEditor ) )
        {
            j["group"] = kiidStr( group->AsEdaItem()->m_Uuid );
        }

        out.push_back( j );
    }

    return out.dump();
}


std::string SHAREDCOPPER::SelectionDeletable( int aBoard, const std::string& aJson )
{
    STATE* s = stateOf( aBoard );

    if( !s )
        return noViewer();

    const json  in = json::parse( aJson, nullptr, false );
    json        out = { { "ok", true } };
    json        bright = json::array();

    if( in.is_object() && in.contains( "x" ) && in.contains( "y" ) )
    {
        const double x = in["x"].get<double>();
        const double y = in["y"].get<double>();
        const bool   footprintEditor = ForFootprintEditor( GetToolManager( aBoard ) );

        GetSessionControls( aBoard )->SetMouse( VECTOR2D( x, y ) );

        // A footprint goes as a whole: on a board none of its pads and texts is deleted by itself
        const std::vector<BOARD_ITEM*> found = s->tool->CollectPoint(
                pt( x, y ),
                [&]( const VECTOR2I&, GENERAL_COLLECTOR& aCollector, PCB_SELECTION_TOOL* )
                {
                    const std::vector<KICAD_T>& types = GENERAL_COLLECTOR::BoardLevelItems;

                    for( int i = aCollector.GetCount() - 1; i >= 0 && !footprintEditor; --i )
                    {
                        const bool own = std::find( types.begin(), types.end(), aCollector[i]->Type() ) != types.end();

                        if( !own || aCollector[i]->GetParentFootprint() )
                            aCollector.Remove( i );
                    }
                } );

        // (KiCad does nothing where it can't tell which of several is meant; the first one is bright here, so it's clear)
        if( !found.empty() )
        {
            out["kiid"] = kiidStr( found.front()->m_Uuid );
            out["locked"] = found.front()->IsLocked();
            bright.push_back( out["kiid"] );
        }
    }

    SelectionBrighten( aBoard, bright.dump() );
    return out.dump();
}


void SHAREDCOPPER::SelectionAfterCommit( int aBoard )
{
    auto it = g_states.find( aBoard );

    if( it == g_states.end() || !it->second->tool || !it->second->view )
        return;

    STATE& s = *it->second;
    BOARD* board = GetBoard( aBoard );

    // BOARD_COMMIT::Push() already dropped removed items from the selection; a replaced item (a
    // remote footprint edit is a remove and an add) comes back by its KIID
    for( const KIID& id : s.kiids )
    {
        BOARD_ITEM* item = board->ResolveItem( id, true );

        if( item && !item->IsSelected() )
            s.tool->AddItemToSel( item, true );
    }

    syncKiids( s );

    // The menu's highlight may hold items the commit replaced
    if( !s.brightenedIds.empty() )
    {
        s.brightened.Clear();

        for( const KIID& id : s.brightenedIds )
        {
            if( BOARD_ITEM* item = board->ResolveItem( id, true ) )
            {
                s.brightened.Add( item );

                if( !item->IsBrightened() )
                    s.tool->BrightenItem( item );
            }
        }

        s.view->Update( &s.brightened );
    }

    s.view->Update( &s.tool->GetSelection() );
}


void SHAREDCOPPER::SelectionReleaseGroup( int aBoard, EDA_GROUP* aGroup )
{
    auto it = g_states.find( aBoard );

    if( it == g_states.end() || !it->second->tool || !it->second->view )
        return;

    for( EDA_GROUP* group = aGroup; group; group = group->AsEdaItem()->GetParentGroup() )
    {
        if( group->AsEdaItem()->IsSelected() )
            it->second->tool->RemoveItemFromSel( group->AsEdaItem(), true );
    }
}


void SHAREDCOPPER::SelectionViewDetach( int aBoard )
{
    auto it = g_states.find( aBoard );

    if( it == g_states.end() || !it->second->tool || !it->second->view )
        return;

    STATE& s = *it->second;

    // Keep the KIIDs; the items are selected again in the next view (stateOf())
    syncKiids( s );
    std::vector<KIID> keep = s.kiids;
    detachOverlays( s );
    s.tool->ClearSelection( true );
    s.kiids = keep;
    s.view = nullptr;
}


void SHAREDCOPPER::SelectionViewAttach( int aBoard )
{
    if( g_states.count( aBoard ) )
        stateOf( aBoard );
}


void SHAREDCOPPER::SelectionForget( int aBoard )
{
    g_states.erase( aBoard );
}
