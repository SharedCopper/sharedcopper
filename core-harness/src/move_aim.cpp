/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: where the pointer takes something (see move_aim.h).
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "move_aim.h"
#include "harness.h"

#include <board.h>
#include <footprint.h>
#include <gal/graphics_abstraction_layer.h>
#include <geometry/geometry_utils.h>
#include <pad.h>
#include <pcb_grid_item.h>
#include <pcb_painter.h>
#include <pcbnew_settings.h>
#include <preview_items/construction_geom.h>
#include <settings/settings_manager.h>
#include <tool/tool_manager.h>
#include <tools/pcb_grid_helper.h>
#include <tools/pcb_selection_tool.h>
#include <view/view.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <map>

using json = nlohmann::json;

namespace
{
/// Shift: no snapping to items; Ctrl: off the grid.
void setSnapping( PCB_GRID_HELPER& aGrid, TOOL_MANAGER* aTools, int aMods )
{
    aGrid.SetSnap( !( aMods & 1 ) );
    aGrid.SetUseGrid( aTools->GetView()->GetGAL()->GetGridSnapping() && !( aMods & 2 ) );
}


MAGNETIC_SETTINGS* magneticSettings()
{
    static MAGNETIC_SETTINGS fallback;
    PCBNEW_SETTINGS*         cfg = GetAppSettings<PCBNEW_SETTINGS>( "pcbnew" );

    return cfg ? &cfg->m_MagneticItems : &fallback;
}


/// Picking a point: the grid helper with its marker, and the line to the point.
struct PICK
{
    PICK( TOOL_MANAGER* aTools ) :
            tools( aTools ),
            view( aTools->GetView() )
    {
        // The point is wanted for what is there: every pad, track, and shape that shows counts, whatever moves snap to
        magnetic.pads = MAGNETIC_OPTIONS::CAPTURE_ALWAYS;
        magnetic.tracks = MAGNETIC_OPTIONS::CAPTURE_ALWAYS;
        magnetic.graphics = true;
        magnetic.allLayers = true;
        grid = std::make_unique<PCB_GRID_HELPER>( tools, &magnetic );
        grid->SetConstructionGeometryEnabled( false );

        line.SetColor( view->GetPainter()->GetSettings()->GetLayerColor( LAYER_ANCHOR ) );
        view->Add( &line );
    }

    ~PICK()
    {
        view->Remove( &line );
    }

    TOOL_MANAGER*                    tools;
    KIGFX::VIEW*                     view;
    MAGNETIC_SETTINGS                magnetic;
    std::unique_ptr<PCB_GRID_HELPER> grid;
    KIGFX::CONSTRUCTION_GEOM         line;
};

std::map<int, std::unique_ptr<PICK>> g_picks;
} // namespace


SHAREDCOPPER::MOVE_AIM::MOVE_AIM( TOOL_MANAGER* aTools, const std::vector<BOARD_ITEM*>& aItems, const VECTOR2I& aFrom,
                                  const std::optional<VECTOR2I>& aOrigin ) :
        m_tools( aTools ),
        m_grid( std::make_unique<PCB_GRID_HELPER>( aTools, magneticSettings() ) ),
        m_layers( { aTools->GetView()->GetPainter()->GetSettings()->GetActiveLayer() } ),
        m_from( aFrom )
{
    // EDIT_TOOL's move at any angle: without this, the line of a shown alignment guide is itself a point to snap to
    m_grid->SetSnapLineDirections( {} );
    m_grid->ClearSnapLine();

    for( BOARD_ITEM* item : aItems )
    {
        m_skip.push_back( item );

        if( item->Type() == PCB_FOOTPRINT_T )
        {
            for( PAD* pad : static_cast<FOOTPRINT*>( item )->Pads() )
                m_skip.push_back( pad );
        }
    }

    // GRID_HELPER::GetSelectionGrid(): the coarsest of the items' own grids
    for( BOARD_ITEM* item : aItems )
    {
        const GRID_HELPER_GRIDS own = m_grid->GetItemGrid( item );

        if( item == aItems.front()
            || m_grid->GetGridSize( own ).SquaredEuclideanNorm() > m_grid->GetGridSize( m_gridOf ).SquaredEuclideanNorm() )
        {
            m_gridOf = own;
        }
    }

    if( aOrigin )
    {
        m_origin = *aOrigin;
        m_moved = true;
        // For which of their edges, middles, and pads alignment guides go by first
        m_grid->BestDragOrigin( m_origin, m_skip, m_gridOf );
    }
    else
    {
        PCB_SELECTION_TOOL* selection = aTools->GetTool<PCB_SELECTION_TOOL>();

        m_origin = m_grid->BestDragOrigin( aFrom, m_skip, m_gridOf, selection ? &selection->GetFilter() : nullptr );
        m_lead = m_origin - aFrom;
        m_grid->SetAuxAxes( true, m_origin );
    }

    m_at = m_origin;
}


SHAREDCOPPER::MOVE_AIM::~MOVE_AIM() = default;


VECTOR2I SHAREDCOPPER::MOVE_AIM::OffsetTo( const VECTOR2I& aPointer, int aMods )
{
    // Items that are off the grid stay there until the pointer moves
    if( !m_moved && aPointer == m_from )
        return VECTOR2I();

    m_moved = true;
    setSnapping( *m_grid, m_tools, aMods );
    m_at = m_grid->ResolveSnap( aPointer + m_lead, m_layers, m_gridOf, m_skip, m_at ).position;
    return m_at - m_origin;
}


std::string SHAREDCOPPER::EditPickPoint( int aBoard, const std::string& aJson )
{
    TOOL_MANAGER* tools = GetToolManager( aBoard );
    json          in = json::parse( aJson, nullptr, false );

    if( !tools || !tools->GetView() || !in.is_object() )
        return R"({"ok":false,"error":"no board is shown"})";

    std::unique_ptr<PICK>& pick = g_picks[aBoard];

    if( !pick || pick->view != tools->GetView() )
        pick = std::make_unique<PICK>( tools );

    VECTOR2I at( KiROUND( in.value( "x", 0.0 ) ), KiROUND( in.value( "y", 0.0 ) ) );

    setSnapping( *pick->grid, tools, in.value( "mods", 0 ) );
    at = pick->grid->ResolveSnap( at, static_cast<BOARD_ITEM*>( nullptr ) ).position;
    pick->line.ClearDrawables();

    if( in.contains( "from" ) && in["from"].is_array() && in["from"].size() == 2 )
    {
        const VECTOR2I from( KiROUND( in["from"][0].get<double>() ), KiROUND( in["from"][1].get<double>() ) );

        if( in.value( "angle45", false ) && ( in.value( "mods", 0 ) & 2 ) )
            at = from + GetVectorSnapped45( at - from );

        pick->line.AddDrawable( from, false, 2 );

        if( at != from )
            pick->line.AddDrawable( LINE( from, at ), false, 2 );
    }

    pick->view->Update( &pick->line );
    return json{ { "ok", true }, { "x", at.x }, { "y", at.y } }.dump();
}


std::string SHAREDCOPPER::EditGridPoint( int aBoard, const std::string& aJson )
{
    TOOL_MANAGER* tools = GetToolManager( aBoard );
    BOARD*        board = GetBoard( aBoard );
    json          in = json::parse( aJson, nullptr, false );

    if( !board || !tools || !tools->GetView() || !in.is_object() )
        return R"({"ok":false,"error":"no board is shown"})";

    KIGFX::GAL* gal = tools->GetView()->GetGAL();
    VECTOR2I    at( KiROUND( in.value( "x", 0.0 ) ), KiROUND( in.value( "y", 0.0 ) ) );

    if( gal->GetGridSnapping() && !( in.value( "mods", 0 ) & 2 ) )
        at = KiROUND( gal->GetGridPoint( at ) );

    const EDA_ANGLE from( in.value( "angle", 0.0 ), DEGREES_T );
    const EDA_ANGLE angle = GridFrameAngleAt( *board, at, PCB_GRID_ROLE::PLACEMENT );

    const bool      hasSubGrids = std::ranges::any_of( board->Drawings(),
                                                       []( BOARD_ITEM* aItem ) { return aItem->Type() == PCB_GRID_ITEM_T; } );

    return json{ { "ok", true },
                 { "x", at.x },
                 { "y", at.y },
                 { "angle", angle.AsDegrees() },
                 { "turn", GridFrameRotationDelta( from, angle, ANGLE_90 ).AsDegrees() },
                 { "subGrids", hasSubGrids } }
            .dump();
}


void SHAREDCOPPER::EditPickEnd( int aBoard )
{
    g_picks.erase( aBoard );
}
