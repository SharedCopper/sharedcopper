/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper board viewer (see viewer.h). The canvas set-up follows pcbnew's PCB_DRAW_PANEL_GAL
 * (pcbnew/pcb_draw_panel_gal.cpp: DisplayBoard, setDefaultLayerDeps, UpdateColors) and the frame
 * follows EDA_DRAW_PANEL_GAL::DoRePaint, without the wx window. Two GALs:
 *
 * - Cairo: KiCad's CAIRO_GAL_BASE rendering into a pixel buffer (buffer_gal.h), converted to RGBA for
 *   the canvas.
 * - GPU: KiCad's GAL_MODERN on WebGPU, presenting straight into the page's canvas (gpu_canvas.h).
 */

#include "viewer.h"
#include "board_tables.h"
#include "buffer_gal.h"
#include "capture.h"
#include "color_themes.h"
#include "decoupling.h"
#include "gpu_canvas.h"
#include "harness.h"
#include "headless_app.h"
#include "pcb_constraints.h"
#include "pcb_drawing.h"
#include "point_edit.h"
#include "saved_views.h"
#include "selection.h"
#include "zones.h"

#include <board.h>
#include <board_design_settings.h>
#include <netinfo.h>
#include <connectivity/connectivity_data.h>
#include <diff_merge/diff_renderer_gal.h>
#include <diff_merge/diff_scene.h>
#include <drawing_sheet/ds_proxy_view_item.h>
#include <geometry/shape_poly_set.h>
#include <pad.h>
#include <view/view_overlay.h>
#include <zone.h>
#include <footprint.h>
#include <gal/gal_display_options.h>
#include <layer_ids.h>
#include <lset.h>
#include <pcb_board_outline.h>
#include <pcb_display_options.h>
#include <pcb_draw_panel_gal.h>
#include <pcb_grid_sources.h>
#include <pcb_painter.h>
#include <pcb_view.h>
#include <footprint_editor_settings.h>
#include <pcbnew_settings.h>
#include <project.h>
#include <project/net_settings.h>
#include <project/project_file.h>
#include <ratsnest/ratsnest_view_item.h>
#include <settings/color_settings.h>
#include <settings/settings_manager.h>
#include <string_utils.h>
#include <zoom_defines.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <bitset>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <vector>

using namespace KIGFX;

namespace
{
using CLOCK = std::chrono::steady_clock;

double msSince( CLOCK::time_point aStart )
{
    return std::chrono::duration<double, std::milli>( CLOCK::now() - aStart ).count();
}

/// Inches per board unit (1 nm), as PCB_DRAW_PANEL_GAL::SwitchBackend sets it.
constexpr double WORLD_UNIT_LENGTH = 1e-9 / 0.0254;


/// The object toggles offered next to the board layers (pcbnew's "Objects" tab, in part), with
/// their names there (LayerName() does not name all of them).
const std::vector<std::pair<GAL_LAYER_ID, const char*>> OBJECT_LAYERS = {
    { LAYER_TRACKS, "Tracks" },
    { LAYER_VIAS, "Vias" },
    { LAYER_PADS, "Pads" },
    { LAYER_ZONES, "Zones" },
    { LAYER_FOOTPRINTS_FR, "Footprints front" },
    { LAYER_FOOTPRINTS_BK, "Footprints back" },
    { LAYER_FP_VALUES, "Values" },
    { LAYER_FP_REFERENCES, "Reference designators" },
    { LAYER_FP_TEXT, "Footprint text" },
    { LAYER_RATSNEST, "Ratsnest" },
    { LAYER_SUBGRIDS, "Sub-grids" },
    { static_cast<GAL_LAYER_ID>( SHAREDCOPPER::DECOUPLING_LAYER ), "Placement links" },
    { LAYER_DRAWINGSHEET, "Drawing sheet" },
};


struct VIEWER
{
    int                                 boardHandle = 0;
    BOARD*                              board = nullptr;
    GAL_DISPLAY_OPTIONS                 options;

    // Declared before the view and painter, which use the GAL until they go
    std::unique_ptr<SHAREDCOPPER::GPU_CANVAS> gpu;      ///< GAL_MODERN on WebGPU, or
    std::unique_ptr<SHAREDCOPPER::CAIRO_BUFFER_GAL> cairo;    ///< the software canvas
    KIGFX::GAL*                           gal = nullptr;    ///< whichever of the two draws

    std::unique_ptr<PCB_PAINTER>        painter;
    std::unique_ptr<PCB_VIEW>           view;
    bool                                gridDrawn = false; ///< the last frame on the GPU had a grid
    std::unique_ptr<DS_PROXY_VIEW_ITEM> sheet;
    std::unique_ptr<RATSNEST_VIEW_ITEM> ratsnest;

    /// With a retained scene (GPU), the ratsnest of moving items, which changes every frame, is its
    /// own overlay item and `ratsnest` holds the cached board lines (PCB_DRAW_PANEL_GAL::addRatsnest)
    std::unique_ptr<RATSNEST_VIEW_ITEM> localRatsnest;

    /// Which part each bypass capacitor belongs to (decoupling.h), on its own overlay layer
    std::unique_ptr<SHAREDCOPPER::DECOUPLING_VIEW_ITEM> decoupling;

    /// The history's visual diff (ViewerShowDiff), or null
    std::shared_ptr<KIGFX::VIEW_OVERLAY> diff;
    COLOR_SETTINGS*                     colors = nullptr;
    std::string                         theme = "dark";
    COLOR4D                             background;
    bool                                customBackground = false;
    int                                 isolated = -1;
    std::map<int, bool>                 userVisibility; ///< toggles made through the API
    bool                                showSheet = true;
    bool                                showRatsnest = true;

    /// The items' own ratsnest flags are those of what is selected (syncSelectedRatsnest)
    bool                                selectedRatsnest = false;
    bool                                showDecoupling = true;
    double                              updateMs = 0;
    double                              drawMs = 0;
    double                              totalMs = 0;
    int                                 frames = 0;

    bool retained() const { return gpu != nullptr; }

    /// The isolation the retained scene's items were last drawn for (applyVisibility)
    int  cachedIsolated = -1;

    PCB_LAYER_ID                        activeLayer = F_Cu;

    /// pcbnew's display options as this viewer applies them (the item opacities among them)
    PCB_DISPLAY_OPTIONS                 displayOptions;

    /// A hidden layer drawn faintly while the pointer is over it in the layer list, or -1
    /// (ViewerPreviewLayer). The board's visibility, which the selection tool reads, stays as it is.
    int                                 previewLayer = -1;
    std::map<int, COLOR4D>              previewColours; ///< the colours the preview faded

    /// The net highlight from before a part drag highlighted the part's nets (ViewerMoveHighlight)
    struct HIGHLIGHT
    {
        bool          enabled = false;
        std::set<int> nets;
    };

    std::optional<HIGHLIGHT>            moveHighlight;

    /// Nets left out of the ratsnest, by name (pcbnew's Hide Net in Ratsnest; the project's
    /// .kicad_prl keeps them by name too). Codes are looked up again after every commit.
    std::set<wxString>                  hiddenNets;

    ~VIEWER()
    {
        // Commits on the board stop updating this view
        SHAREDCOPPER::SetSessionView( boardHandle, nullptr );

        // Board items outlive the view; detach them so a later view can take them.
        if( view )
            view->Clear();
    }
};

std::map<int, std::unique_ptr<VIEWER>> g_viewers;
int                                    g_nextViewer = 1;


VIEWER* viewer( int aHandle )
{
    auto it = g_viewers.find( aHandle );
    return it == g_viewers.end() ? nullptr : it->second.get();
}


std::string colorHex( const COLOR4D& aColor )
{
    char buf[16];
    auto c = [&]( double v ) { return static_cast<int>( std::lround( std::clamp( v, 0.0, 1.0 ) * 255 ) ); };
    std::snprintf( buf, sizeof( buf ), "#%02x%02x%02x%02x", c( aColor.r ), c( aColor.g ), c( aColor.b ),
                   c( aColor.a ) );
    return buf;
}


/// PCB_DRAW_PANEL_GAL::setDefaultLayerDeps() for an accelerated canvas with a retained scene
/// (GAL_MODERN): board layers cached, the ratsnest and drawing sheet with them, overlays on top.
void setRetainedLayerTargets( PCB_VIEW& aView, KIGFX::GAL& aGal )
{
    for( int i = 0; i < VIEW::VIEW_MAX_LAYERS; i++ )
        aView.SetLayerTarget( i, TARGET_CACHED );

    // A map's offset changes while its hole owners do not
    for( int i = LAYER_DRILL_SYMBOL_START; i < LAYER_DRILL_SYMBOL_END; ++i )
        aView.SetLayerTarget( i, TARGET_NONCACHED );

    ApplyPcbGalLayerDeps( &aView );

    aView.SetLayerTarget( LAYER_CONFLICTS_SHADOW, TARGET_OVERLAY );
    aView.SetLayerDisplayOnly( LAYER_LOCKED_ITEM_SHADOW );
    aView.SetLayerDisplayOnly( LAYER_CONFLICTS_SHADOW );
    aView.SetLayerDisplayOnly( LAYER_CONSTRAINT_SHADOW );
    aView.SetLayerDisplayOnly( LAYER_BOARD_OUTLINE_AREA );
    aView.SetLayerTarget( LAYER_SELECT_OVERLAY, TARGET_OVERLAY );
    aView.SetLayerDisplayOnly( LAYER_SELECT_OVERLAY );
    aView.SetLayerTarget( LAYER_GP_OVERLAY, TARGET_OVERLAY );
    aView.SetLayerDisplayOnly( LAYER_GP_OVERLAY );
    aView.SetLayerTarget( LAYER_ROUTER_PREVIEW_SHADOW, TARGET_NONCACHED );
    aView.SetLayerDisplayOnly( LAYER_ROUTER_PREVIEW_SHADOW );
    aView.SetLayerTarget( LAYER_ROUTER_PREVIEW_COLLISION, TARGET_OVERLAY );
    aView.SetLayerDisplayOnly( LAYER_ROUTER_PREVIEW_COLLISION );

    // The retained scene caches the board's ratsnest; the moving part is the local item
    aView.SetLayerTarget( LAYER_RATSNEST, TARGET_CACHED );
    aView.SetLayerDisplayOnly( LAYER_RATSNEST );
    aView.SetRequired( RATSNEST_VIEW_ITEM::LOCAL_LAYER, LAYER_RATSNEST );
    aGal.SetSceneLayerOverlayAlpha( LAYER_RATSNEST );

    for( int layer : { (int) LAYER_DRC_ERROR, (int) LAYER_DRC_WARNING, (int) LAYER_DRC_EXCLUSION,
                       (int) LAYER_DRC_HIGHLIGHTED, (int) LAYER_MARKER_SHADOWS } )
    {
        aView.SetLayerTarget( layer, TARGET_OVERLAY );
    }

    aView.SetLayerDisplayOnly( LAYER_MARKER_SHADOWS );
    aView.SetLayerTarget( LAYER_DRAWINGSHEET, TARGET_CACHED );
    aView.SetLayerDisplayOnly( LAYER_DRAWINGSHEET );
    aView.SetLayerDisplayOnly( LAYER_GRID );

    for( int i = LAYER_UI_START; i < LAYER_UI_END; ++i )
    {
        aView.SetLayerTarget( i, TARGET_OVERLAY );
        aView.SetLayerDisplayOnly( i );
    }
}


/// PCB_DRAW_PANEL_GAL::updateCanvasFadedLayers(): with a retained scene, the cached board layers fade
/// as a whole (high contrast) instead of being recoloured element by element.
void setCanvasFadedLayers( VIEWER& aViewer )
{
    auto* settings = static_cast<PCB_RENDER_SETTINGS*>( aViewer.painter->GetSettings() );
    std::bitset<MAX_LAYERS_FOR_VIEW> layers;

    if( aViewer.retained() )
    {
        for( int layer = 0; layer < PCB_LAYER_ID_COUNT; ++layer )
        {
            for( int viewLayer : { layer, static_cast<int>( ZONE_LAYER_FOR( layer ) ),
                                   static_cast<int>( PAD_COPPER_LAYER_FOR( layer ) ),
                                   static_cast<int>( VIA_COPPER_LAYER_FOR( layer ) ),
                                   static_cast<int>( CLEARANCE_LAYER_FOR( layer ) ) } )
            {
                if( aViewer.view->IsCached( viewLayer ) )
                    layers.set( viewLayer );
            }
        }
    }

    settings->SetCanvasFadedLayers( layers );
}


/// PCB_DRAW_PANEL_GAL::setDefaultLayerDeps() for a Cairo canvas: nothing is cached (Cairo would
/// cache in screen coordinates), overlays on the overlay target.
void setLayerTargets( PCB_VIEW& aView )
{
    for( int i = 0; i < VIEW::VIEW_MAX_LAYERS; i++ )
        aView.SetLayerTarget( i, TARGET_NONCACHED );

    ApplyPcbGalLayerDeps( &aView );

    for( int layer : { (int) LAYER_CONFLICTS_SHADOW, (int) LAYER_SELECT_OVERLAY, (int) LAYER_GP_OVERLAY,
                       (int) LAYER_ROUTER_PREVIEW_COLLISION, (int) LAYER_RATSNEST, (int) LAYER_DRC_ERROR,
                       (int) LAYER_DRC_WARNING, (int) LAYER_DRC_EXCLUSION, (int) LAYER_DRC_HIGHLIGHTED,
                       (int) LAYER_MARKER_SHADOWS } )
    {
        aView.SetLayerTarget( layer, TARGET_OVERLAY );
    }

    for( int i = LAYER_UI_START; i < LAYER_UI_END; ++i )
        aView.SetLayerTarget( i, TARGET_OVERLAY );
}


/// The item and, for a footprint, what is in it.
void collectDrawable( BOARD_ITEM* aItem, std::vector<VIEW_ITEM*>& aItems )
{
    // An item without view layers must not be added: VIEW::Add() stamps the view into it, but
    // VIEW::Clear() only detaches the items it stored, so freeing the board after the view would
    // call into the dead view (seen on api_kitchen_sink: "null function" in VIEW::unlinkItem).
    // pcbnew skips constraints for the same reason.
    auto drawable = []( BOARD_ITEM* aChild )
    {
        return aChild->Type() != PCB_CONSTRAINT_T && !aChild->ViewGetLayers().empty();
    };

    if( drawable( aItem ) )
        aItems.push_back( aItem );

    if( aItem->Type() == PCB_FOOTPRINT_T )
    {
        static_cast<FOOTPRINT*>( aItem )->RunOnChildren(
                [&]( BOARD_ITEM* child )
                {
                    if( drawable( child ) )
                        aItems.push_back( child );
                },
                RECURSE_MODE::NO_RECURSE );
    }
}


/// The drawing sheet's ${VARIANT} and ${VARIANT_DESC}: the variant that is shown (PCB_EDIT_FRAME::SetCurrentVariant())
void nameVariant( VIEWER& aViewer )
{
    if( !aViewer.sheet )
        return;

    const wxString variant = aViewer.board->GetCurrentVariant();
    aViewer.sheet->SetVariantName( TO_UTF8( variant ) );
    aViewer.sheet->SetVariantDesc( TO_UTF8( aViewer.board->GetVariantDescription( variant ) ) );
}


/// PCB_DRAW_PANEL_GAL::DisplayBoard(): every board item, footprints expanded into their children.
void addBoard( VIEWER& aViewer )
{
    BOARD*                   board = aViewer.board;
    std::vector<VIEW_ITEM*> items;

    for( BOARD_ITEM* item : board->GetItemSet() )
        collectDrawable( item, items );

    // The retained scene draws zones from their cached triangulation, as DisplayBoard prepares it
    if( aViewer.retained() )
        board->CacheTriangulation();

    aViewer.view->AddBatch( items );

    board->UpdateBoardOutline();
    aViewer.view->Add( board->BoardOutline() );

    if( !board->IsFootprintHolder() && board->GetConnectivity() )
    {
        if( aViewer.retained() )
        {
            aViewer.ratsnest = std::make_unique<RATSNEST_VIEW_ITEM>( board->GetConnectivity(),
                                                                     RATSNEST_VIEW_ITEM::PART::BOARD );
            aViewer.localRatsnest = std::make_unique<RATSNEST_VIEW_ITEM>( board->GetConnectivity(),
                                                                          RATSNEST_VIEW_ITEM::PART::LOCAL );
            aViewer.view->Add( aViewer.localRatsnest.get() );
        }
        else
        {
            aViewer.ratsnest = std::make_unique<RATSNEST_VIEW_ITEM>( board->GetConnectivity() );
        }

        aViewer.view->Add( aViewer.ratsnest.get() );

        aViewer.decoupling = std::make_unique<SHAREDCOPPER::DECOUPLING_VIEW_ITEM>( board );
        aViewer.view->Add( aViewer.decoupling.get() );
    }

    // The footprint editor has no sheet: it draws the grid and the axes instead
    if( board->IsFootprintHolder() )
        return;

    DS_PROXY_VIEW_ITEM* sheet = new DS_PROXY_VIEW_ITEM( pcbIUScale, &board->GetPageSettings(),
                                                        board->GetProject(), &board->GetTitleBlock(),
                                                        &board->GetProperties() );
    sheet->SetSheetName( std::string() );
    sheet->SetSheetPath( std::string() );
    sheet->SetIsFirstPage( true );
    sheet->SetFileName( TO_UTF8( board->GetFileName() ) );
    aViewer.sheet.reset( sheet );
    nameVariant( aViewer );
    aViewer.view->Add( sheet );
}


void loadColors( VIEWER& aViewer );


/// The hidden nets as the ratsnest reads them (BOARD_INSPECTION_TOOL::doHideRatsnestNet): net codes
/// in the render settings. Nets that no longer exist are skipped.
void applyHiddenNets( VIEWER& aViewer )
{
    std::set<int>& codes = static_cast<PCB_RENDER_SETTINGS*>( aViewer.painter->GetSettings() )->GetHiddenNets();
    codes.clear();

    for( const wxString& name : aViewer.hiddenNets )
    {
        if( NETINFO_ITEM* net = aViewer.board->FindNet( name ) )
            codes.insert( net->GetNetCode() );
    }
}


/// The project's net colors as the painter and the ratsnest read them (PCB_EDIT_FRAME::ApplyProjectFileSettings()):
/// net codes in the render settings, a color for a name with no net on the board left out. A net class's color
/// needs nothing here: the painter takes it from the item's net class. @return whether the map changed.
bool applyNetColors( VIEWER& aViewer )
{
    std::map<int, COLOR4D>& colors = static_cast<PCB_RENDER_SETTINGS*>( aViewer.painter->GetSettings() )->GetNetColorMap();
    std::map<int, COLOR4D>  before;
    before.swap( colors );

    PROJECT* project = aViewer.board->GetProject();

    if( project && project->GetProjectFile().NetSettings() )
    {
        for( const auto& [name, color] : project->GetProjectFile().NetSettings()->GetNetColorAssignments() )
        {
            if( color == COLOR4D::UNSPECIFIED )
                continue;

            if( NETINFO_ITEM* net = aViewer.board->GetNetInfo().GetNetItem( name ) )
                colors[net->GetNetCode()] = color;
        }
    }

    return colors != before;
}


/// The ratsnest drawn again (its colors, the nets left out)
void updateRatsnest( VIEWER& aViewer )
{
    if( aViewer.ratsnest )
        aViewer.view->Update( aViewer.ratsnest.get() );

    if( aViewer.localRatsnest )
        aViewer.view->Update( aViewer.localRatsnest.get() );

    aViewer.view->MarkDirty();
}


/// "ratsnestMode": "selected" is pcbnew's local ratsnest (BOARD_INSPECTION_TOOL::LocalRatsnestTool) of whatever is
/// selected: with its global ratsnest off, RATSNEST_VIEW_ITEM draws the lines that end on an item with the flag.
/// True if a flag changed.
bool syncSelectedRatsnest( VIEWER& aViewer )
{
    PCBNEW_SETTINGS* cfg = GetAppSettings<PCBNEW_SETTINGS>( "pcbnew" );
    const bool       selected = cfg && !cfg->m_Display.m_ShowGlobalRatsnest;

    if( !aViewer.ratsnest || ( !selected && !aViewer.selectedRatsnest ) )
        return false;

    bool changed = false;

    for( BOARD_CONNECTED_ITEM* item : aViewer.board->AllConnectedItems() )
    {
        const bool show = !selected || item->IsSelected();

        if( item->GetLocalRatsnestVisible() != show )
        {
            item->SetLocalRatsnestVisible( show );
            changed = true;
        }
    }

    aViewer.selectedRatsnest = selected;
    return changed;
}


/// How much of its colour's alpha a previewed layer keeps
constexpr double PREVIEW_ALPHA = 0.3;


/// What the layer list can show faintly: every board layer, and the object toggles whose items have
/// an opacity of their own (pcbnew's appearance panel sliders) or a colour of their own (ratsnest).
/// The other toggles' items take their board layer's colour, so fading them would fade the layer.
bool previewable( int aLayer )
{
    if( aLayer >= 0 && aLayer < PCB_LAYER_ID_COUNT )
        return true;

    return aLayer == LAYER_TRACKS || aLayer == LAYER_VIAS || aLayer == LAYER_PADS || aLayer == LAYER_ZONES
           || aLayer == LAYER_RATSNEST;
}


/// Show the preview layer faintly, or (@a aOn false) hide it again with its own colours: a board
/// layer's colour (and its net names') at PREVIEW_ALPHA, which its zones and its pad and via copper
/// follow (PCB_RENDER_SETTINGS::GetColor); for an object toggle, its items' opacity.
void showPreview( VIEWER& aViewer, bool aOn )
{
    const int layer = aViewer.previewLayer;

    if( layer < 0 )
        return;

    PCB_VIEW& view = *aViewer.view;
    auto*     rs = static_cast<PCB_RENDER_SETTINGS*>( aViewer.painter->GetSettings() );

    if( layer < PCB_LAYER_ID_COUNT || layer == LAYER_RATSNEST )
    {
        std::vector<int> colours = { layer };
        std::vector<int> recolour = { layer };

        if( layer < PCB_LAYER_ID_COUNT )
        {
            recolour = { layer, ZONE_LAYER_FOR( layer ), PAD_COPPER_LAYER_FOR( layer ), VIA_COPPER_LAYER_FOR( layer ),
                         CLEARANCE_LAYER_FOR( layer ), BITMAP_LAYER_FOR( layer ) };

            if( IsCopperLayer( layer ) )
            {
                colours.push_back( GetNetnameLayer( layer ) );
                recolour.push_back( GetNetnameLayer( layer ) );
            }
        }

        for( int c : colours )
        {
            if( aOn )
            {
                const COLOR4D colour = rs->GetLayerColor( c );
                aViewer.previewColours[c] = colour;
                rs->SetLayerColor( c, colour.WithAlpha( colour.a * PREVIEW_ALPHA ) );
            }
            else if( auto it = aViewer.previewColours.find( c ); it != aViewer.previewColours.end() )
            {
                rs->SetLayerColor( c, it->second );
            }
        }

        if( !aOn )
            aViewer.previewColours.clear();

        view.SetLayerVisible( layer, aOn );

        // A retained scene keeps each item's colour in its cached geometry; Cairo reads it each frame
        for( int l : recolour )
            view.UpdateLayerColor( l );
    }
    else
    {
        PCB_DISPLAY_OPTIONS shown = aViewer.displayOptions;
        std::vector<KICAD_T> types;

        switch( layer )
        {
        case LAYER_TRACKS:
            shown.m_TrackOpacity *= PREVIEW_ALPHA;
            types = { PCB_TRACE_T, PCB_ARC_T, PCB_SHAPE_T, PCB_ZONE_T }; // copper shapes, teardrops
            break;
        case LAYER_VIAS:
            shown.m_ViaOpacity *= PREVIEW_ALPHA;
            types = { PCB_VIA_T };
            break;
        case LAYER_PADS:
            shown.m_PadOpacity *= PREVIEW_ALPHA;
            types = { PCB_PAD_T };
            break;
        case LAYER_ZONES:
            shown.m_ZoneOpacity *= PREVIEW_ALPHA;
            types = { PCB_ZONE_T };
            break;
        default:
            break;
        }

        rs->LoadDisplayOptions( aOn ? shown : aViewer.displayOptions );
        view.SetLayerVisible( layer, aOn );

        if( aViewer.retained() )
        {
            view.UpdateAllItemsConditionally( KIGFX::COLOR,
                                              [&]( KIGFX::VIEW_ITEM* aItem )
                                              {
                                                  auto* item = dynamic_cast<BOARD_ITEM*>( aItem );
                                                  return item
                                                         && std::find( types.begin(), types.end(), item->Type() )
                                                                    != types.end();
                                              } );
        }
    }

    view.MarkDirty();
}


void applyVisibility( VIEWER& aViewer )
{
    PCB_VIEW& view = *aViewer.view;
    auto*     rs = static_cast<PCB_RENDER_SETTINGS*>( aViewer.painter->GetSettings() );

    // The colours and visibility are loaded again below: the preview comes back on top of them
    const int preview = aViewer.previewLayer;
    showPreview( aViewer, false );
    aViewer.previewLayer = -1;

    // Isolation is for comparing with kicad-cli's plots: print mode (no zone outlines or other
    // editor decorations, as pcbnew's printout), the layer and the drawing sheet in opaque white.
    rs->SetIsPrinting( aViewer.isolated >= 0 );
    loadColors( aViewer );

    // The page outline is an editor aid (pcbnew's "show page limits"), not in plots
    if( PCBNEW_SETTINGS* cfg = GetAppSettings<PCBNEW_SETTINGS>( "pcbnew" ) )
        cfg->m_ShowPageLimits = aViewer.isolated < 0;

    if( aViewer.isolated >= 0 )
    {
        const int l = aViewer.isolated;

        // The painter's print path flashes pads and vias on the print layers only
        if( l < PCB_LAYER_ID_COUNT )
            rs->SetPrintLayers( LSET( { ToLAYER_ID( l ) } ) );

        for( int i = 0; i < VIEW::VIEW_MAX_LAYERS; ++i )
            view.SetLayerVisible( i, false );

        for( int i : { l, (int) ZONE_LAYER_FOR( l ), (int) PAD_COPPER_LAYER_FOR( l ),
                       (int) VIA_COPPER_LAYER_FOR( l ), (int) LAYER_DRAWINGSHEET } )
        {
            rs->SetLayerColor( i, COLOR4D::WHITE );
        }

        for( int i : { l, (int) ZONE_LAYER_FOR( l ), (int) PAD_COPPER_LAYER_FOR( l ),
                       (int) VIA_COPPER_LAYER_FOR( l ), (int) LAYER_DRAWINGSHEET, (int) LAYER_TRACKS, (int) LAYER_VIAS,
                       (int) LAYER_PADS, (int) LAYER_ZONES, (int) LAYER_FOOTPRINTS_FR,
                       (int) LAYER_FOOTPRINTS_BK, (int) LAYER_FP_VALUES, (int) LAYER_FP_REFERENCES,
                       (int) LAYER_FP_TEXT, (int) LAYER_VIA_THROUGH, (int) LAYER_VIA_BLIND,
                       (int) LAYER_VIA_BURIED, (int) LAYER_VIA_MICROVIA } )
        {
            view.SetLayerVisible( i, true );
        }

        view.UpdateAllLayersColor();
    }
    else
    {
        PCB_DRAW_PANEL_GAL::SyncLayersVisibility( view, aViewer.board, UNDEFINED_LAYER );

        for( const auto& [layer, visible] : aViewer.userVisibility )
            view.SetLayerVisible( layer, visible );

        if( !aViewer.showSheet )
            view.SetLayerVisible( LAYER_DRAWINGSHEET, false );

        if( !aViewer.showRatsnest )
            view.SetLayerVisible( LAYER_RATSNEST, false );

        view.SetLayerVisible( SHAREDCOPPER::DECOUPLING_LAYER, aViewer.showDecoupling );

        if( preview >= 0 && !view.IsLayerVisible( preview ) )
        {
            aViewer.previewLayer = preview;
            showPreview( aViewer, true );
        }
    }

    // A retained scene keeps what each item drew when it was cached, so a change of what items draw
    // (print mode, the page limits, the print layers) needs them drawn again. Cairo draws everything
    // each frame.
    if( aViewer.retained() && aViewer.isolated != aViewer.cachedIsolated )
    {
        view.UpdateAllItems( KIGFX::ALL );
        aViewer.cachedIsolated = aViewer.isolated;
    }

    view.MarkDirty();
}


/// The colour theme pcbnew's canvas would use without a frame (PCB_DRAW_PANEL_GAL::UpdateColors).
void loadColors( VIEWER& aViewer )
{
    aViewer.colors = SHAREDCOPPER::PcbColorSettings( aViewer.theme );

    auto* rs = static_cast<PCB_RENDER_SETTINGS*>( aViewer.painter->GetSettings() );
    rs->LoadColors( aViewer.colors );

    aViewer.gal->SetGridColor( aViewer.colors->GetColor( LAYER_GRID ) );
    aViewer.gal->SetAxesColor( aViewer.colors->GetColor( LAYER_GRID_AXES ) );
    aViewer.gal->SetCursorColor( aViewer.colors->GetColor( LAYER_CURSOR ) );
}


/// The board's dashed line ratios (Board Setup's Formatting; PCB_EDIT_FRAME::onBoardLoaded)
void loadDashRatios( VIEWER& aViewer )
{
    auto* rs = static_cast<PCB_RENDER_SETTINGS*>( aViewer.painter->GetSettings() );
    rs->SetDashLengthRatio( aViewer.board->GetPlotOptions().GetDashedLineDashRatio() );
    rs->SetGapLengthRatio( aViewer.board->GetPlotOptions().GetDashedLineGapRatio() );
}


double screenScaleFor( const VIEWER& aViewer, double aPixelsPerNm )
{
    return aPixelsPerNm / ( aViewer.gal->GetScreenDPI() * WORLD_UNIT_LENGTH );
}


double nmPerPixel( const VIEWER& aViewer )
{
    return 1.0 / ( aViewer.gal->GetScreenDPI() * WORLD_UNIT_LENGTH * aViewer.view->GetScale() );
}

} // namespace


namespace
{
std::string g_lastGpuError;


int createViewer( int aBoardHandle, int aWidth, int aHeight, int aCanvasKey )
{
    BOARD* board = SHAREDCOPPER::GetBoard( aBoardHandle );

    if( !board || aWidth <= 0 || aHeight <= 0 )
        return 0;

    auto v = std::make_unique<VIEWER>();
    v->boardHandle = aBoardHandle;
    v->board = board;
    v->options.antialiasing_mode = GAL_ANTIALIASING_MODE::AA_FAST;

    if( aCanvasKey > 0 )
    {
        g_lastGpuError.clear();

        // Board items belong to one view at a time, and the GPU canvas must exist before the view
        // takes them, so a failure leaves the board's current viewers alone
        v->gpu = SHAREDCOPPER::GPU_CANVAS::Create( v->options, aWidth, aHeight, aCanvasKey, g_lastGpuError );

        if( !v->gpu )
            return 0;

        v->gal = v->gpu->Gal();
    }
    else
    {
        v->cairo = std::make_unique<SHAREDCOPPER::CAIRO_BUFFER_GAL>( v->options, aWidth, aHeight );
        v->gal = v->cairo.get();
    }

    SHAREDCOPPER::ViewerFreeAllOf( aBoardHandle );

    v->gal->SetWorldUnitLength( WORLD_UNIT_LENGTH );
    v->gal->SetGridVisibility( false );

    v->painter = std::make_unique<PCB_PAINTER>( v->gal, board->IsFootprintHolder() ? FRAME_FOOTPRINT_EDITOR
                                                                                    : FRAME_PCB_EDITOR );

    v->view = std::make_unique<PCB_VIEW>();
    v->view->SetGAL( v->gal );
    v->view->SetPainter( v->painter.get() );
    v->view->SetScaleLimits( ZOOM_MAX_LIMIT_PCBNEW, ZOOM_MIN_LIMIT_PCBNEW );

    ApplyPcbGalLayerOrder( v->view.get() );

    if( v->retained() )
        setRetainedLayerTargets( *v->view, *v->gal );
    else
        setLayerTargets( *v->view );

    setCanvasFadedLayers( *v );

    v->view->UpdateDisplayOptions( v->displayOptions );
    static_cast<PCB_RENDER_SETTINGS*>( v->painter->GetSettings() )->LoadDisplayOptions( v->displayOptions );

    loadColors( *v );
    loadDashRatios( *v );
    addBoard( *v );
    applyNetColors( *v );
    applyVisibility( *v );

    // The footprint editor's axes, and its grid from the start: a footprint is placed by its origin
    if( board->IsFootprintHolder() )
    {
        v->options.m_axesEnabled = true;
        v->options.NotifyChanged();
        v->gal->SetGridVisibility( true );
    }

    // Commits on this board (local edits, remote ops) update this view, as pcbnew's canvas
    SHAREDCOPPER::SetSessionView( aBoardHandle, v->view.get() );

    int handle = g_nextViewer++;
    g_viewers[handle] = std::move( v );
    SHAREDCOPPER::BoardTablesAfterEdit( aBoardHandle );
    SHAREDCOPPER::ViewerZoomFit( handle );
    return handle;
}
} // namespace


static void applyHighContrastLayers( VIEWER& aViewer );


int SHAREDCOPPER::ViewerCreate( int aBoardHandle, int aWidth, int aHeight )
{
    return createViewer( aBoardHandle, aWidth, aHeight, 0 );
}


int SHAREDCOPPER::ViewerCreateGpu( int aBoardHandle, int aWidth, int aHeight, int aCanvasKey )
{
    return aCanvasKey > 0 ? createViewer( aBoardHandle, aWidth, aHeight, aCanvasKey ) : 0;
}


std::string SHAREDCOPPER::ViewerGpuError()
{
    return g_lastGpuError;
}


std::string SHAREDCOPPER::ViewerBackend( int aViewer )
{
    VIEWER* v = viewer( aViewer );

    if( !v )
        return "";

    if( !v->gpu )
        return "cairo";

    return v->gpu->IsLost() ? "webgpu-lost" : "webgpu";
}


void SHAREDCOPPER::ViewerFree( int aViewer )
{
    g_viewers.erase( aViewer );
}


void SHAREDCOPPER::ViewerFreeAllOf( int aBoardHandle )
{
    std::erase_if( g_viewers, [&]( const auto& kv ) { return kv.second->boardHandle == aBoardHandle; } );
}


void SHAREDCOPPER::ViewerResize( int aViewer, int aWidth, int aHeight )
{
    VIEWER* v = viewer( aViewer );

    if( !v || aWidth <= 0 || aHeight <= 0 )
        return;

    VECTOR2D center = v->view->GetCenter();

    if( v->gpu )
        v->gpu->Resize( aWidth, aHeight );
    else
        v->gal->ResizeScreen( aWidth, aHeight );

    v->view->SetCenter( center );
    v->view->MarkDirty();

    // New target sizes need a fresh upload, which the camera fast path would skip
    if( v->gpu )
        v->view->MarkGeometryDirty();
}


/// FOOTPRINT_EDIT_FRAME::GetDocumentExtents(): a footprint of nothing but texts (a new one) gets room to draw in
static BOX2I footprintExtents( const FOOTPRINT* aFootprint )
{
    bool drawn = aFootprint && ( !aFootprint->Pads().empty() || !aFootprint->Zones().empty() );

    if( aFootprint )
    {
        for( const BOARD_ITEM* item : aFootprint->GraphicalItems() )
            drawn = drawn || ( item->Type() != PCB_TEXT_T && item->Type() != PCB_TEXTBOX_T );
    }

    if( drawn )
        return aFootprint->GetBoundingBox( false );

    BOX2I area( { 0, 0 }, { 0, 0 } );
    area.Inflate( pcbIUScale.mmToIU( 12 ) );
    return area;
}


void SHAREDCOPPER::ViewerZoomFit( int aViewer )
{
    VIEWER* v = viewer( aViewer );

    if( !v )
        return;

    BOX2I bbox = v->board->IsFootprintHolder() ? footprintExtents( v->board->GetFirstFootprint() )
                                               : v->board->ComputeBoundingBox( false );

    if( bbox.GetWidth() <= 0 || bbox.GetHeight() <= 0 )
    {
        VECTOR2D page = v->board->GetPageSettings().GetSizeIU( pcbIUScale.IU_PER_MILS );
        bbox = BOX2I( VECTOR2I( 0, 0 ), VECTOR2I( page ) );
    }

    VECTOR2I screen = v->gal->GetScreenPixelSize();
    // (COMMON_TOOLS::doZoomFit()'s margin in the footprint editor: the extents leave the texts out)
    double   fill = v->board->IsFootprintHolder() ? 1 / 1.48 : 0.95;
    double   pxPerNm = fill * std::min( screen.x / (double) bbox.GetWidth(),
                                        screen.y / (double) bbox.GetHeight() );

    v->view->SetScale( screenScaleFor( *v, pxPerNm ) );
    v->view->SetCenter( VECTOR2D( bbox.Centre() ) );
}


void SHAREDCOPPER::ViewerPan( int aViewer, double aDx, double aDy )
{
    VIEWER* v = viewer( aViewer );

    if( !v )
        return;

    VECTOR2D delta = v->view->ToWorld( VECTOR2D( aDx, aDy ), false );
    v->view->SetCenter( v->view->GetCenter() - delta );
}


void SHAREDCOPPER::ViewerZoom( int aViewer, double aFactor, double aSx, double aSy )
{
    VIEWER* v = viewer( aViewer );

    if( !v || !( aFactor > 0 ) )
        return;

    VECTOR2D anchor = v->view->ToWorld( VECTOR2D( aSx, aSy ) );
    v->view->SetScale( v->view->GetScale() * aFactor, anchor );
}


void SHAREDCOPPER::ViewerSetViewport( int aViewer, double aX0, double aY0, double aNmPerPixel )
{
    VIEWER* v = viewer( aViewer );

    if( !v || !( aNmPerPixel > 0 ) )
        return;

    VECTOR2I screen = v->gal->GetScreenPixelSize();
    v->view->SetScale( screenScaleFor( *v, 1.0 / aNmPerPixel ) );
    v->view->SetCenter( VECTOR2D( aX0 + screen.x * aNmPerPixel / 2.0, aY0 + screen.y * aNmPerPixel / 2.0 ) );
}


std::string SHAREDCOPPER::ViewerCamera( int aViewer )
{
    VIEWER* v = viewer( aViewer );

    if( !v )
        return "null";

    nlohmann::json j;
    j["centerX"] = v->view->GetCenter().x;
    j["centerY"] = v->view->GetCenter().y;
    j["scale"] = v->view->GetScale();
    j["nmPerPixel"] = nmPerPixel( *v );
    j["width"] = v->gal->GetScreenPixelSize().x;
    j["height"] = v->gal->GetScreenPixelSize().y;

    if( v->view->IsMirroredX() )
        j["mirrored"] = true;

    return j.dump();
}


/// The board's sub-grids and the one being placed for the canvas (PCB_DRAW_PANEL_GAL::prepareGridSources).
/// Returns whether there is a grid to draw.
static bool prepareGrid( VIEWER& aViewer )
{
    SetPcbGridSources( aViewer.gal, aViewer.isolated >= 0 ? nullptr : aViewer.board,
                       aViewer.painter->GetSettings()->GetLayerColor( LAYER_SUBGRIDS ),
                       SHAREDCOPPER::PcbDrawGrid( aViewer.boardHandle ) );

    // (the footprint editor's axes are the grid's to draw)
    return aViewer.gal->GetGridVisibility() || !aViewer.gal->GetGridSources().empty()
           || aViewer.board->IsFootprintHolder();
}


bool SHAREDCOPPER::ViewerRender( int aViewer, bool aForce )
{
    VIEWER* v = viewer( aViewer );

    if( !v )
        return false;

    if( !aForce && !v->view->IsDirty() && !v->view->HasPendingItemUpdates() )
        return false;

    // (looked up, the board's drawing sheet is KiCad's: drawing_sheets.h)
    GetBoard( v->boardHandle );

    // Nothing else updates the cached board lines when a move starts or ends or a highlight changes
    // (PCB_DRAW_PANEL_GAL::beforeRedraw), or the selection whose lines they are
    if( syncSelectedRatsnest( *v ) || ( v->localRatsnest && v->ratsnest->BoardInputsChanged( v->view.get() ) ) )
        v->view->Update( v->ratsnest.get() );

    const bool grid = prepareGrid( *v );

    if( v->gpu )
    {
        // (one frame more after the last grid went: it takes the grid off the canvas)
        v->gpu->SetDrawGrid( grid || v->gridDrawn );

        RENDER_SETTINGS* settings = v->painter->GetSettings();
        auto             start = CLOCK::now();
        bool             drew = v->gpu->Render( *v->view, v->customBackground ? v->background
                                                                              : settings->GetBackgroundColor(),
                                                settings->GetGridColor(), settings->GetCursorColor(), aForce );

        if( drew )
        {
            v->gridDrawn = grid;
            v->updateMs = v->gpu->UpdateMs();
            v->drawMs = v->gpu->DrawMs();
            v->totalMs = msSince( start );
            v->frames++;
        }

        return drew;
    }

    auto start = CLOCK::now();

    if( v->view->HasPendingItemUpdates() )
        v->view->UpdateItems();

    v->updateMs = msSince( start );

    RENDER_SETTINGS* settings = v->painter->GetSettings();
    v->gal->SetClearColor( v->customBackground ? v->background : settings->GetBackgroundColor() );
    v->gal->SetGridColor( settings->GetGridColor() );
    v->gal->SetCursorColor( settings->GetCursorColor() );

    // Cairo composites every target into one surface, so any change redraws the whole frame
    v->view->MarkDirty();

    auto drawStart = CLOCK::now();
    {
        GAL_DRAWING_CONTEXT ctx( v->gal );
        v->view->ClearTargets();

        if( grid )
            v->gal->DrawGrid();

        v->view->Redraw();
    }
    v->drawMs = msSince( drawStart ) - v->cairo->CompositeMs() - v->cairo->ConvertMs();
    v->totalMs = msSince( start );
    v->frames++;
    return true;
}


const uint8_t* SHAREDCOPPER::ViewerPixels( int aViewer )
{
    VIEWER* v = viewer( aViewer );
    return v && v->cairo ? v->cairo->Rgba() : nullptr;
}


int SHAREDCOPPER::ViewerWidth( int aViewer )
{
    VIEWER* v = viewer( aViewer );
    return v ? v->gal->GetScreenPixelSize().x : 0;
}


int SHAREDCOPPER::ViewerHeight( int aViewer )
{
    VIEWER* v = viewer( aViewer );
    return v ? v->gal->GetScreenPixelSize().y : 0;
}


std::string SHAREDCOPPER::ViewerFrameStats( int aViewer )
{
    VIEWER* v = viewer( aViewer );

    if( !v )
        return "null";

    nlohmann::json j;
    j["total"] = v->totalMs;
    j["update"] = v->updateMs;
    j["draw"] = v->drawMs;
    j["frames"] = v->frames;

    if( v->gpu )
    {
        // GPU work runs after the call; the page measures when it finishes (onSubmittedWorkDone)
        j["backend"] = "webgpu";
        j["composite"] = 0;
        j["convert"] = 0;
        j["submit"] = v->gpu->SubmitMs();
        j["cameraOnly"] = v->gpu->LastWasCameraOnly();
    }
    else
    {
        j["backend"] = "cairo";
        j["composite"] = v->cairo->CompositeMs();
        j["convert"] = v->cairo->ConvertMs();
    }

    return j.dump();
}


std::string SHAREDCOPPER::ViewerLayers( int aViewer )
{
    VIEWER* v = viewer( aViewer );

    if( !v )
        return "[]";

    nlohmann::json out = nlohmann::json::array();

    for( PCB_LAYER_ID layer : v->board->GetEnabledLayers().UIOrder() )
    {
        nlohmann::json j;
        j["id"] = (int) layer;
        j["name"] = v->board->GetLayerName( layer ).ToStdString( wxConvUTF8 );
        j["canonical"] = BOARD::GetStandardLayerName( layer ).ToStdString( wxConvUTF8 );
        j["kind"] = IsCopperLayer( layer ) ? "copper" : IsUserLayer( layer ) ? "user" : "tech";
        j["color"] = colorHex( v->colors->GetColor( layer ) );
        j["visible"] = v->view->IsLayerVisible( layer ) && layer != v->previewLayer;
        j["preview"] = previewable( layer );
        out.push_back( j );
    }

    for( const auto& [layer, name] : OBJECT_LAYERS )
    {
        nlohmann::json j;
        j["id"] = (int) layer;
        j["name"] = name;
        j["kind"] = "object";

        if( const std::string object = SHAREDCOPPER::ObjectName( layer ); !object.empty() )
        {
            j["object"] = object;
            j["shownByDefault"] = SHAREDCOPPER::ObjectDefault( layer );
        }

        j["color"] = colorHex( layer == SHAREDCOPPER::DECOUPLING_LAYER ? SHAREDCOPPER::DECOUPLING_COLOR
                                                                   : v->colors->GetColor( layer ) );
        j["visible"] = v->view->IsLayerVisible( layer ) && layer != v->previewLayer;
        j["preview"] = previewable( layer );
        out.push_back( j );
    }

    return out.dump();
}


void SHAREDCOPPER::ViewerSetLayerVisible( int aViewer, int aLayer, bool aVisible )
{
    VIEWER* v = viewer( aViewer );

    if( !v || aLayer < 0 || aLayer >= VIEW::VIEW_MAX_LAYERS )
        return;

    // Toggling the previewed layer ends its preview: it is now shown or hidden for real
    if( aLayer == v->previewLayer )
    {
        showPreview( *v, false );
        v->previewLayer = -1;
    }

    v->userVisibility[aLayer] = aVisible;

    // As pcbnew's appearance panel: the board's visibility too, which the selection tool reads
    // (Selectable(), the collectors guide). It lives in the project's local settings, not the file.
    if( aLayer < PCB_LAYER_ID_COUNT )
    {
        LSET visible = v->board->GetVisibleLayers();
        visible.set( aLayer, aVisible );
        v->board->SetVisibleLayers( visible );
    }
    else if( aLayer >= GAL_LAYER_ID_START && aLayer < GAL_LAYER_ID_END && aLayer != LAYER_RATSNEST
             && aLayer != LAYER_DRAWINGSHEET && aLayer != SHAREDCOPPER::DECOUPLING_LAYER )
    {
        v->board->SetElementVisibility( static_cast<GAL_LAYER_ID>( aLayer ), aVisible );
    }

    if( aLayer == LAYER_DRAWINGSHEET )
        v->showSheet = aVisible;
    else if( aLayer == LAYER_RATSNEST )
        v->showRatsnest = aVisible;
    else if( aLayer == SHAREDCOPPER::DECOUPLING_LAYER )
        v->showDecoupling = aVisible;

    if( v->isolated < 0 )
    {
        v->view->SetLayerVisible( aLayer, aVisible );
        v->view->MarkDirty();
    }
}


void SHAREDCOPPER::ViewerPreviewLayer( int aViewer, int aLayer )
{
    VIEWER* v = viewer( aViewer );

    if( !v || aLayer == v->previewLayer )
        return;

    showPreview( *v, false );
    v->previewLayer = -1;

    // Only a hidden layer has anything to preview; an isolated layer shows alone
    if( aLayer >= 0 && aLayer < VIEW::VIEW_MAX_LAYERS && previewable( aLayer ) && v->isolated < 0
        && !v->view->IsLayerVisible( aLayer ) )
    {
        v->previewLayer = aLayer;
        showPreview( *v, true );
    }

    v->view->MarkDirty();
}


std::string SHAREDCOPPER::ViewerHitTest( int aViewer, double aSx, double aSy )
{
    VIEWER* v = viewer( aViewer );

    if( !v )
        return "null";

    // What a click there would take first: KiCad's selection tool (selection.h)
    VECTOR2D       world = v->view->ToWorld( VECTOR2D( aSx, aSy ) );
    nlohmann::json items = nlohmann::json::parse( SelectionCandidates( v->boardHandle, world.x, world.y ) );

    return items.empty() ? "null" : items[0].dump();
}


std::string SHAREDCOPPER::ViewerHighlightNet( int aViewer, const std::string& aJson )
{
    VIEWER*              v = viewer( aViewer );
    const nlohmann::json in = nlohmann::json::parse( aJson, nullptr, false );

    if( !v || !v->board || !in.is_object() )
        return "{}";

    // As BOARD_INSPECTION_TOOL::highlightNet() and HighlightNetChain() do for the canvas
    PCB_RENDER_SETTINGS* rs = static_cast<PCB_RENDER_SETTINGS*>( v->painter->GetSettings() );
    std::set<int>        codes;
    wxString             chain;

    for( const nlohmann::json& code : in.value( "nets", nlohmann::json::array() ) )
    {
        const NETINFO_ITEM* net = v->board->FindNet( code.get<int>() );

        if( !net || net->GetNetCode() <= 0 )
            continue;

        if( codes.empty() )
            chain = net->GetNetChain();

        codes.insert( net->GetNetCode() );
    }

    const bool all = in.value( "chain", false ) && !chain.IsEmpty();

    if( all )
    {
        for( const NETINFO_ITEM* net : v->board->GetNetInfo() )
        {
            if( net->GetNetChain() == chain )
                codes.insert( net->GetNetCode() );
        }

        // (the schematic's: the board file has none)
        if( const std::string color = in.value( "color", "" ); !color.empty() )
            v->board->SetNetChainColor( chain, KIGFX::COLOR4D( wxString::FromUTF8( color ) ) );
    }

    rs->SetHighlightedNetChain( all ? chain : wxString() );
    rs->SetHighlight( codes, !codes.empty() );
    v->view->UpdateAllLayersColor();
    v->view->MarkDirty();
    return nlohmann::json( { { "chain", chain.utf8_string() }, { "nets", codes } } ).dump();
}


std::string SHAREDCOPPER::ViewerHighlight( int aViewer )
{
    VIEWER*        v = viewer( aViewer );
    nlohmann::json j = { { "enabled", false }, { "nets", nlohmann::json::array() } };

    if( !v )
        return j.dump();

    KIGFX::RENDER_SETTINGS* rs = v->painter->GetSettings();
    j["enabled"] = rs->IsHighlightEnabled();

    for( int net : rs->GetHighlightNetCodes() )
        j["nets"].push_back( net );

    j["hidden"] = nlohmann::json::array();

    for( int net : static_cast<PCB_RENDER_SETTINGS*>( rs )->GetHiddenNets() )
        j["hidden"].push_back( net );

    return j.dump();
}


void SHAREDCOPPER::ViewerConfigure( int aViewer, const std::string& aJson )
{
    VIEWER* v = viewer( aViewer );

    if( !v )
        return;

    nlohmann::json j = nlohmann::json::parse( aJson, nullptr, false );

    if( !j.is_object() )
        return;

    if( j.contains( "background" ) && j["background"].is_string() )
    {
        unsigned r = 0, g = 0, b = 0;

        if( std::sscanf( j["background"].get<std::string>().c_str(), "#%02x%02x%02x", &r, &g, &b ) == 3 )
        {
            v->background = COLOR4D( r / 255.0, g / 255.0, b / 255.0, 1.0 );
            v->customBackground = true;
        }
    }

    if( j.contains( "drawingSheet" ) )
        v->showSheet = j["drawingSheet"].get<bool>();

    if( j.contains( "ratsnest" ) )
        v->showRatsnest = j["ratsnest"].get<bool>();

    if( j.contains( "antialias" ) )
    {
        std::string           aa = j["antialias"].get<std::string>();
        GAL_ANTIALIASING_MODE mode = aa == "none"   ? GAL_ANTIALIASING_MODE::AA_NONE
                                     : aa == "good" ? GAL_ANTIALIASING_MODE::AA_HIGHQUALITY
                                                    : GAL_ANTIALIASING_MODE::AA_FAST;

        // The GPU canvas reads the mode at each frame (supersampled layer targets for "good")
        if( v->cairo )
            v->cairo->SetAntialiasing( mode );
        else
            v->options.antialiasing_mode = mode;
    }

    if( j.contains( "isolateLayer" ) )
        v->isolated = j["isolateLayer"].get<int>();

    // pcbnew's Appearance panel display options (what PCB_BASE_FRAME::SetDisplayOptions applies and
    // the project's .kicad_prl keeps): object opacities, inactive layers (high contrast), ratsnest
    bool recolour = false;
    bool themeChanged = false;
    bool ratsnestColours = false;

    if( j.contains( "theme" ) && j["theme"].is_string() )
    {
        const std::string theme = j["theme"].get<std::string>();

        if( theme != v->theme )
        {
            v->theme = theme;
            themeChanged = true;
            recolour = true;
            ratsnestColours = true;
        }
    }

    if( j.contains( "opacity" ) && j["opacity"].is_object() )
    {
        const nlohmann::json& o = j["opacity"];
        PCB_DISPLAY_OPTIONS&  d = v->displayOptions;
        auto                  clamp01 = []( double x ) { return std::min( 1.0, std::max( 0.0, x ) ); };

        d.m_TrackOpacity = clamp01( o.value( "tracks", d.m_TrackOpacity ) );
        d.m_ViaOpacity = clamp01( o.value( "vias", d.m_ViaOpacity ) );
        d.m_PadOpacity = clamp01( o.value( "pads", d.m_PadOpacity ) );
        d.m_ZoneOpacity = clamp01( o.value( "zones", d.m_ZoneOpacity ) );
        d.m_ImageOpacity = clamp01( o.value( "images", d.m_ImageOpacity ) );
        d.m_FilledShapeOpacity = clamp01( o.value( "shapes", d.m_FilledShapeOpacity ) );
        recolour = true;
    }

    // (whether it shows: ViewerSetGrid())
    if( j.contains( "gridStyle" ) && j["gridStyle"].is_string() )
    {
        const std::string style = j["gridStyle"].get<std::string>();
        KIGFX::GRID_STYLE want = v->options.m_gridStyle;

        if( style == "dots" )
            want = KIGFX::GRID_STYLE::DOTS;
        else if( style == "lines" )
            want = KIGFX::GRID_STYLE::LINES;
        else if( style == "crosses" )
            want = KIGFX::GRID_STYLE::SMALL_CROSS;
        else if( style == "off" )
            want = KIGFX::GRID_STYLE::LINES; // what sub-grids look like then

        // (told even when the options say so already: a GAL starts with lines, whatever they say)
        v->options.m_gridStyle = want;
        v->options.NotifyChanged();
    }

    if( j.contains( "highContrast" ) && j["highContrast"].is_string() )
    {
        std::string mode = j["highContrast"].get<std::string>();
        v->displayOptions.m_ContrastModeDisplay = mode == "dimmed"   ? HIGH_CONTRAST_MODE::DIMMED
                                                  : mode == "hidden" ? HIGH_CONTRAST_MODE::HIDDEN
                                                                     : HIGH_CONTRAST_MODE::NORMAL;
        recolour = true;
    }

    if( j.contains( "hiddenNets" ) && j["hiddenNets"].is_array() )
    {
        v->hiddenNets.clear();

        for( const nlohmann::json& name : j["hiddenNets"] )
        {
            if( name.is_string() )
                v->hiddenNets.insert( wxString::FromUTF8( name.get<std::string>() ) );
        }

        applyHiddenNets( *v );
        updateRatsnest( *v );
    }

    // pcbnew's Appearance panel's Net colors (Nets tab): where the nets' and net classes' colors show
    // (PCB_DISPLAY_OPTIONS::m_NetColorMode; the project's .kicad_prl keeps it per person)
    if( j.contains( "netColorMode" ) && j["netColorMode"].is_string() )
    {
        const std::string mode = j["netColorMode"].get<std::string>();
        NET_COLOR_MODE    want = mode == "all" ? NET_COLOR_MODE::ALL
                                 : mode == "off" ? NET_COLOR_MODE::OFF
                                                 : NET_COLOR_MODE::RATSNEST;

        if( want != v->displayOptions.m_NetColorMode )
        {
            v->displayOptions.m_NetColorMode = want;
            recolour = true;
            ratsnestColours = true;
        }
    }

    if( j.contains( "ratsnestMode" ) && j["ratsnestMode"].is_string() )
    {
        // RATSNEST_VIEW_ITEM reads it from the app settings, as in pcbnew
        if( PCBNEW_SETTINGS* cfg = GetAppSettings<PCBNEW_SETTINGS>( "pcbnew" ) )
        {
            const std::string mode = j["ratsnestMode"].get<std::string>();
            cfg->m_Display.m_RatsnestMode = mode == "visible" ? RATSNEST_MODE::VISIBLE : RATSNEST_MODE::ALL;
            cfg->m_Display.m_ShowGlobalRatsnest = mode != "selected";
        }

        updateRatsnest( *v );
    }

    if( j.contains( "lineAngles" ) && j["lineAngles"].is_string() )
    {
        // Both editors' own: the tools read the one of the editor they are in (PCB_TOOL_BASE::GetAngleSnapMode())
        const LEADER_MODE mode = LeaderMode( j["lineAngles"].get<std::string>() );

        if( PCBNEW_SETTINGS* cfg = GetAppSettings<PCBNEW_SETTINGS>( "pcbnew" ) )
            cfg->m_AngleSnapMode = mode;

        if( FOOTPRINT_EDITOR_SETTINGS* cfg = GetAppSettings<FOOTPRINT_EDITOR_SETTINGS>( "fpedit" ) )
            cfg->m_AngleSnapMode = mode;
    }

    if( j.contains( "snap" ) && j["snap"].is_object() )
    {
        // The magnetic toolbar options and Preferences > PCB Editor > Editing Options: the tools' grid helpers read
        // them from the app settings
        if( PCBNEW_SETTINGS* cfg = GetAppSettings<PCBNEW_SETTINGS>( "pcbnew" ) )
        {
            const nlohmann::json& s = j["snap"];
            const auto            magnetic = [&]( const char* aKey )
            {
                return s.value( aKey, false ) ? MAGNETIC_OPTIONS::CAPTURE_ALWAYS
                                              : MAGNETIC_OPTIONS::CAPTURE_CURSOR_IN_TRACK_TOOL;
            };

            cfg->m_MagneticItems.pads = magnetic( "pads" );
            cfg->m_MagneticItems.tracks = magnetic( "tracks" );
            cfg->m_MagneticItems.graphics = s.value( "graphics", false );
            cfg->m_MagneticItems.allLayers = s.value( "allLayers", false );
            cfg->m_SnapInference.alignmentDistribution = s.value( "guides", false );
        }
    }

    // What changes how the items are drawn, not only their colors (PCB_BASE_FRAME::displayOptionsRequireRecache())
    bool redraw = false;

    // Flip Board View
    if( j.contains( "flip" ) && j["flip"].is_boolean() && j["flip"].get<bool>() != v->view->IsMirroredX() )
    {
        const VECTOR2D center = v->view->GetCenter();
        v->displayOptions.m_FlipBoardView = j["flip"].get<bool>();
        v->view->SetMirror( v->displayOptions.m_FlipBoardView, false );
        v->view->SetCenter( center );
        redraw = true;
    }

    // Draw Zone Fills / Draw Zone Outlines
    if( j.contains( "zoneFills" ) && j["zoneFills"].is_boolean() )
    {
        const ZONE_DISPLAY_MODE mode = j["zoneFills"].get<bool>() ? ZONE_DISPLAY_MODE::SHOW_FILLED
                                                                  : ZONE_DISPLAY_MODE::SHOW_ZONE_OUTLINE;

        if( mode != v->displayOptions.m_ZoneDisplayMode )
        {
            v->displayOptions.m_ZoneDisplayMode = mode;
            recolour = redraw = true;
        }
    }

    // Sketch Tracks, Vias, Pads, Graphic Items, and Text Items. The painter reads them from its editor's settings
    if( j.contains( "outlines" ) && j["outlines"].is_object() )
    {
        const nlohmann::json& o = j["outlines"];
        const auto            fill = [&]( const char* aKey, bool& aFill )
        {
            if( o.contains( aKey ) && o[aKey].is_boolean() && aFill == o[aKey].get<bool>() )
            {
                aFill = !aFill;
                redraw = true;
            }
        };
        const auto shapes = [&]( PCB_VIEWERS_SETTINGS_BASE& aSettings )
        {
            fill( "pads", aSettings.m_ViewersDisplay.m_DisplayPadFill );
            fill( "graphics", aSettings.m_ViewersDisplay.m_DisplayGraphicsFill );
            fill( "text", aSettings.m_ViewersDisplay.m_DisplayTextFill );
        };

        if( PCBNEW_SETTINGS* cfg = GetAppSettings<PCBNEW_SETTINGS>( "pcbnew" ) )
        {
            fill( "tracks", cfg->m_Display.m_DisplayPcbTrackFill );
            fill( "vias", cfg->m_Display.m_DisplayViaFill );
            shapes( *cfg );
        }

        if( FOOTPRINT_EDITOR_SETTINGS* cfg = GetAppSettings<FOOTPRINT_EDITOR_SETTINGS>( "fpedit" ) )
            shapes( *cfg );
    }

    // What is written on the copper: pads' numbers, and nets' names (KiCad: on pads 1, on tracks 2, on both 3)
    if( j.contains( "labels" ) && j["labels"].is_object() )
    {
        const nlohmann::json& l = j["labels"];
        const auto            numbers = [&]( PCB_VIEWERS_SETTINGS_BASE& aSettings )
        {
            const bool now = l.value( "padNumbers", aSettings.m_ViewersDisplay.m_DisplayPadNumbers );

            redraw |= now != aSettings.m_ViewersDisplay.m_DisplayPadNumbers;
            aSettings.m_ViewersDisplay.m_DisplayPadNumbers = now;
        };

        if( PCBNEW_SETTINGS* cfg = GetAppSettings<PCBNEW_SETTINGS>( "pcbnew" ) )
        {
            const int was = cfg->m_Display.m_NetNames;
            const int now = ( l.value( "padNets", ( was & 1 ) != 0 ) ? 1 : 0 ) | ( l.value( "trackNets", ( was & 2 ) != 0 ) ? 2 : 0 );

            redraw |= now != was;
            cfg->m_Display.m_NetNames = now;
            numbers( *cfg );
        }

        if( FOOTPRINT_EDITOR_SETTINGS* cfg = GetAppSettings<FOOTPRINT_EDITOR_SETTINGS>( "fpedit" ) )
            numbers( *cfg );
    }

    if( recolour )
    {
        // A previewed layer's faded opacity is laid over these: take it off and put it back
        const int preview = v->previewLayer;
        showPreview( *v, false );

        if( themeChanged )
            loadColors( *v );

        static_cast<PCB_RENDER_SETTINGS*>( v->painter->GetSettings() )->LoadDisplayOptions( v->displayOptions );
        applyHighContrastLayers( *v );

        if( preview >= 0 )
            showPreview( *v, true );

        if( themeChanged || redraw )
        {
            v->view->UpdateAllItems( KIGFX::ALL );

            if( v->decoupling )
                v->view->Update( v->decoupling.get() );

            v->view->MarkGeometryDirty();
        }
        else
        {
            // Colour, opacity and contrast recolour only (PCB_BASE_FRAME::displayOptionsRequireRecache);
            // hidden inactive layers also change what is visible
            v->view->UpdateAllLayersColorAndVisibility();
        }
    }

    else if( redraw )
    {
        v->view->UpdateAllItems( KIGFX::ALL );
        v->view->MarkGeometryDirty();
    }

    // (the ratsnest is one item drawn in its own colors, which a recolour leaves as they were)
    if( ratsnestColours )
        updateRatsnest( *v );

    applyVisibility( *v );
}


void SHAREDCOPPER::ViewerProjectSettingsChanged( int aBoardHandle )
{
    // (a stackup table and a drill chart say what the settings do)
    SHAREDCOPPER::BoardTablesAfterEdit( aBoardHandle );

    // PCB_EDIT_FRAME after Board Setup: every item drawn again (text variables, net class colours, layers
    // enabled or disabled, dashed lines)
    for( auto& [handle, v] : g_viewers )
    {
        if( v->boardHandle != aBoardHandle )
            continue;

        loadDashRatios( *v );

        // (a net's color set or cleared: the project's net settings, PCB_EDIT_FRAME::ApplyProjectFileSettings())
        applyNetColors( *v );
        applyVisibility( *v );
        nameVariant( *v );
        v->view->UpdateAllItems( KIGFX::ALL );
        v->view->MarkDirty();
    }
}


void SHAREDCOPPER::ViewerDrawingSheetsChanged()
{
    for( auto& [handle, v] : g_viewers )
    {
        if( v->sheet )
        {
            v->view->Update( v->sheet.get(), KIGFX::ALL );
            v->view->MarkDirty();
        }
    }
}


void SHAREDCOPPER::ViewerAddFootprint( int aBoardHandle, FOOTPRINT* aFootprint )
{
    for( auto& [handle, v] : g_viewers )
    {
        if( v->boardHandle != aBoardHandle )
            continue;

        std::vector<VIEW_ITEM*> items;
        collectDrawable( aFootprint, items );

        if( v->retained() )
            v->board->CacheTriangulation();

        v->view->AddBatch( items );
    }
}


void SHAREDCOPPER::ViewerUpdateItems( int aBoardHandle, const std::vector<BOARD_ITEM*>& aItems, int aFlags )
{
    for( auto& [handle, v] : g_viewers )
    {
        if( v->boardHandle != aBoardHandle )
            continue;

        for( BOARD_ITEM* item : aItems )
            v->view->Update( item, aFlags );

        v->view->MarkDirty();
    }
}


void SHAREDCOPPER::ViewerAfterCommit( int aBoardHandle )
{
    // What reports the board follows it (board_tables.h)
    SHAREDCOPPER::BoardTablesAfterEdit( aBoardHandle );

    for( auto& [handle, v] : g_viewers )
    {
        if( v->boardHandle != aBoardHandle )
            continue;

        // A commit can add or remove nets (net codes are looked up by name again); a net that gains its
        // color colors its items, which the commit did not touch
        if( !v->hiddenNets.empty() )
            applyHiddenNets( *v );

        if( applyNetColors( *v ) )
            v->view->UpdateAllLayersColor();

        // pcbnew's frame does this after a commit (PCB_DRAW_PANEL_GAL::RedrawRatsnest)
        if( v->ratsnest )
            v->view->Update( v->ratsnest.get() );

        if( v->localRatsnest )
            v->view->Update( v->localRatsnest.get() );

        if( v->decoupling )
            v->view->Update( v->decoupling.get() );

        v->view->MarkDirty();
    }

    // Items replaced by a commit (a footprint is replaced as a whole) are selected again
    SelectionAfterCommit( aBoardHandle );

    // The handles of the selected shapes follow them (point_edit.h)
    PointEditAfterCommit( aBoardHandle );

    // The constraints' badges and what the solver thinks of them (pcb_constraints.h)
    ConstraintsAfterCommit( aBoardHandle );

    // The project's schematic draws the links the board resolves (sch_decoupling.h), in a core that
    // has the schematic
    if( auto changed = HeadlessFaces().schBoardChanged )
        changed( aBoardHandle );
}


void SHAREDCOPPER::ViewerLocalRatsnestChanged( int aBoardHandle )
{
    for( auto& [handle, v] : g_viewers )
    {
        if( v->boardHandle != aBoardHandle )
            continue;

        // The moving lines; ViewerRender re-caches the board's lines when a move starts or ends
        if( v->localRatsnest )
            v->view->Update( v->localRatsnest.get() );
        else if( v->ratsnest )
            v->view->Update( v->ratsnest.get() );
    }
}


void SHAREDCOPPER::ViewerItemsMoved( int aBoardHandle )
{
    for( auto& [handle, v] : g_viewers )
    {
        if( v->boardHandle == aBoardHandle && v->decoupling )
            v->view->Update( v->decoupling.get() );
    }
}


void SHAREDCOPPER::ViewerMoveHighlight( int aBoardHandle, const std::set<int>* aNets )
{
    for( auto& [handle, v] : g_viewers )
    {
        if( v->boardHandle != aBoardHandle )
            continue;

        KIGFX::RENDER_SETTINGS* rs = v->painter->GetSettings();

        if( aNets && !aNets->empty() )
        {
            if( !v->moveHighlight )
                v->moveHighlight = VIEWER::HIGHLIGHT{ rs->IsHighlightEnabled(), rs->GetHighlightNetCodes() };

            std::set<int> nets = *aNets;
            rs->SetHighlight( nets, true );
        }
        else if( !aNets && v->moveHighlight )
        {
            rs->SetHighlight( v->moveHighlight->nets, v->moveHighlight->enabled );
            v->moveHighlight.reset();
        }
        else
        {
            continue;
        }

        v->view->UpdateAllLayersColor();
        v->view->MarkDirty();
    }
}


void SHAREDCOPPER::ViewerSetGrid( int aViewer, double aSizeX, double aSizeY, double aOriginX, double aOriginY,
                                  bool aSnap, bool aVisible )
{
    VIEWER* v = viewer( aViewer );

    if( !v || aSizeX <= 0 || aSizeY <= 0 )
        return;

    v->gal->SetGridSize( VECTOR2D( aSizeX, aSizeY ) );
    v->gal->SetGridOrigin( VECTOR2D( aOriginX, aOriginY ) );
    v->options.m_gridSnapping = aSnap ? KIGFX::GRID_SNAPPING::ALWAYS : KIGFX::GRID_SNAPPING::NEVER;
    v->gal->SetGridVisibility( aVisible );
    v->view->MarkDirty();
}


void SHAREDCOPPER::ViewerSetGridOverrides( const std::string& aJson )
{
    PCBNEW_SETTINGS* cfg = GetAppSettings<PCBNEW_SETTINGS>( "pcbnew" );

    if( !cfg )
        return;

    const nlohmann::json in = nlohmann::json::parse( aJson );
    GRID_SETTINGS&       grid = cfg->m_Window.grid;

    // (KiCad's are places in its list of grids: here the list is the overrides)
    grid.grids.clear();
    grid.overrides_enabled = !in.empty();

    auto set = [&]( const char* aKind, bool& aOn, int& aIndex )
    {
        aOn = in.contains( aKind );

        if( !aOn )
            return;

        auto mm = [&]( int i )
        {
            return wxString::FromCDouble( in[aKind][i].get<double>() / 1e6, 6 ) + wxS( " mm" );
        };

        aIndex = (int) grid.grids.size();
        grid.grids.push_back( GRID{ wxEmptyString, mm( 0 ), mm( 1 ) } );
    };

    set( "connected", grid.override_connected, grid.override_connected_idx );
    set( "wires", grid.override_wires, grid.override_wires_idx );
    set( "vias", grid.override_vias, grid.override_vias_idx );
    set( "text", grid.override_text, grid.override_text_idx );
    set( "graphics", grid.override_graphics, grid.override_graphics_idx );
}


std::string SHAREDCOPPER::ViewerGrid( int aViewer )
{
    VIEWER* v = viewer( aViewer );

    if( !v )
        return "null";

    nlohmann::json j;
    j["size"] = { v->gal->GetGridSize().x, v->gal->GetGridSize().y };
    j["origin"] = { v->gal->GetGridOrigin().x, v->gal->GetGridOrigin().y };
    j["snap"] = v->gal->GetGridSnapping();
    j["visible"] = v->gal->GetGridVisibility();
    j["activeLayer"] = (int) v->activeLayer;
    return j.dump();
}


/// PCB_DRAW_PANEL_GAL::applyHighContrastLayer()'s layer set without the canvas: the active layer and
/// what goes with it (for a copper layer: its zones, pads, vias, net names, holes and the overlays)
/// stay bright when inactive layers are dimmed or hidden.
static void applyHighContrastLayers( VIEWER& aViewer )
{
    KIGFX::RENDER_SETTINGS* rs = aViewer.painter->GetSettings();
    const PCB_LAYER_ID      layer = aViewer.activeLayer;

    rs->SetActiveLayer( layer );
    rs->ClearHighContrastLayers();
    rs->SetLayerIsHighContrast( layer );

    if( IsCopperLayer( layer ) )
    {
        const int layers[] = { LAYER_CONFLICTS_SHADOW, GetNetnameLayer( layer ), LAYER_PAD_FR_NETNAMES,
                               LAYER_PAD_BK_NETNAMES, LAYER_PAD_NETNAMES, LAYER_VIA_NETNAMES,
                               PAD_COPPER_LAYER_FOR( layer ), VIA_COPPER_LAYER_FOR( layer ), ZONE_LAYER_FOR( layer ),
                               BITMAP_LAYER_FOR( layer ), POINT_LAYER_FOR( layer ), LAYER_PAD_PLATEDHOLES,
                               LAYER_PAD_HOLEWALLS, LAYER_NON_PLATEDHOLES, LAYER_VIA_THROUGH, LAYER_VIA_BLIND,
                               LAYER_VIA_BURIED, LAYER_VIA_MICROVIA, LAYER_VIA_HOLES, LAYER_VIA_HOLEWALLS,
                               LAYER_DRC_ERROR, LAYER_DRC_WARNING, LAYER_DRC_EXCLUSION, LAYER_MARKER_SHADOWS,
                               LAYER_SELECT_OVERLAY, LAYER_GP_OVERLAY, LAYER_ROUTER_PREVIEW_SHADOW,
                               LAYER_ROUTER_PREVIEW_COLLISION, LAYER_RATSNEST, LAYER_CURSOR, LAYER_ANCHOR,
                               LAYER_LOCKED_ITEM_SHADOW, LAYER_CONSTRAINT_SHADOW };

        for( int i : layers )
            rs->SetLayerIsHighContrast( i );

        for( int i = LAYER_UI_START; i < LAYER_UI_END; ++i )
            rs->SetLayerIsHighContrast( i );

        // Pads should be shown too
        if( layer == B_Cu )
            rs->SetLayerIsHighContrast( LAYER_FOOTPRINTS_BK );
        else if( layer == F_Cu )
            rs->SetLayerIsHighContrast( LAYER_FOOTPRINTS_FR );
    }
}


/// PCB_DRAW_PANEL_GAL::SetHighContrastLayer + SetTopLayer without the canvas: the active layer and
/// what belongs with it draw on top.
void SHAREDCOPPER::ViewerSetActiveLayer( int aViewer, int aLayer )
{
    VIEWER* v = viewer( aViewer );

    if( !v || aLayer < 0 || aLayer >= PCB_LAYER_ID_COUNT )
        return;

    PCB_LAYER_ID layer = ToLAYER_ID( aLayer );
    KIGFX::VIEW& view = *v->view;

    v->activeLayer = layer;
    applyHighContrastLayers( *v );

    view.ClearTopLayers();
    ApplyPcbGalLayerOrder( &view );
    view.SetTopLayer( layer );

    const std::vector<int> always = {
        LAYER_VIA_THROUGH,     LAYER_VIA_BLIND,             LAYER_VIA_BURIED,         LAYER_VIA_MICROVIA,
        LAYER_VIA_HOLES,       LAYER_VIA_HOLEWALLS,         LAYER_PAD_PLATEDHOLES,    LAYER_PAD_HOLEWALLS,
        LAYER_NON_PLATEDHOLES, LAYER_PAD_NETNAMES,          LAYER_VIA_NETNAMES,       LAYER_SELECT_OVERLAY,
        LAYER_GP_OVERLAY,      LAYER_ROUTER_PREVIEW_SHADOW, LAYER_ROUTER_PREVIEW_COLLISION,
        LAYER_RATSNEST,        LAYER_ANCHOR,                LAYER_DRC_HIGHLIGHTED,    LAYER_DRC_ERROR,
        LAYER_DRC_WARNING,     LAYER_DRC_EXCLUSION,         LAYER_MARKER_SHADOWS,     LAYER_CONFLICTS_SHADOW,
        LAYER_CONSTRAINT_SHADOW
    };

    for( int l : always )
        view.SetTopLayer( l );

    for( int i = LAYER_UI_START; i < LAYER_UI_END; i++ )
        view.SetTopLayer( i );

    const std::vector<int> front = { F_Cu,   F_Adhes, F_Paste,
                                     F_SilkS, F_Mask, F_Fab,
                                     F_CrtYd, LAYER_PAD_FR_NETNAMES, NETNAMES_LAYER_INDEX( F_Cu ) };
    const std::vector<int> back = { B_Cu,   B_Adhes, B_Paste,
                                    B_SilkS, B_Mask, B_Fab,
                                    B_CrtYd, LAYER_PAD_BK_NETNAMES, NETNAMES_LAYER_INDEX( B_Cu ) };
    std::vector<int>       extra;

    if( IsFrontLayer( layer ) )
        extra = front;
    else if( IsBackLayer( layer ) )
        extra = back;
    else if( IsCopperLayer( layer ) )
        extra = { layer, NETNAMES_LAYER_INDEX( layer ) };

    for( int l : extra )
    {
        view.SetTopLayer( l );

        if( l < PCB_LAYER_ID_COUNT )
        {
            view.SetTopLayer( ZONE_LAYER_FOR( l ) );
            view.SetTopLayer( PAD_COPPER_LAYER_FOR( l ) );
            view.SetTopLayer( VIA_COPPER_LAYER_FOR( l ) );
            view.SetTopLayer( CLEARANCE_LAYER_FOR( l ) );
            view.SetTopLayer( POINT_LAYER_FOR( l ) );
        }
    }

    view.UpdateAllLayersOrder();

    // With inactive layers dimmed or hidden, the active layer decides what is shown too
    if( v->displayOptions.m_ContrastModeDisplay != HIGH_CONTRAST_MODE::NORMAL )
        view.UpdateAllLayersColorAndVisibility();
    else
        view.UpdateAllLayersColor();

    view.MarkDirty();
}


int SHAREDCOPPER::ViewerOfBoard( int aBoardHandle )
{
    for( auto& [handle, v] : g_viewers )
    {
        if( v->boardHandle == aBoardHandle )
            return handle;
    }

    return 0;
}


namespace
{
/// A board's top-level item by KIID string, or null.
BOARD_ITEM* topItem( BOARD* aBoard, const std::string& aKiid )
{
    if( !aBoard )
        return nullptr;

    BOARD_ITEM* item = aBoard->ResolveItem( KIID( aKiid ), true );

    if( !item || item->Type() == PCB_NETINFO_T || item->Type() == PCB_T || SHAREDCOPPER::EditedItem( item ) != item )
        return nullptr;

    return item;
}


/// An item's outline as KiCad draws it, on the board's layers it is on (BOARD_ITEM::
/// TransformShapeToPolygon; a zone's outline; a footprint's pads and graphic shapes). Empty for kinds
/// that have no polygon (the diff then draws their bounding box).
SHAPE_POLY_SET itemShape( BOARD* aBoard, BOARD_ITEM* aItem )
{
    SHAPE_POLY_SET poly;
    const int      maxError = aBoard->GetDesignSettings().m_MaxError;
    const LSET     enabled = aBoard->GetEnabledLayers();

    auto add = [&]( BOARD_ITEM* aPart )
    {
        switch( aPart->Type() )
        {
        case PCB_ZONE_T: poly.Append( *static_cast<ZONE*>( aPart )->Outline() ); return;
        case PCB_TRACE_T:
        case PCB_ARC_T:
        case PCB_VIA_T:
        case PCB_PAD_T:
        case PCB_SHAPE_T:
        case PCB_TEXT_T:
        case PCB_TEXTBOX_T:
        case PCB_DIM_ALIGNED_T:
        case PCB_DIM_LEADER_T:
        case PCB_DIM_CENTER_T:
        case PCB_DIM_RADIAL_T:
        case PCB_DIM_ORTHOGONAL_T:
            for( PCB_LAYER_ID layer : aPart->GetLayerSet().Seq() )
            {
                if( enabled.Contains( layer ) )
                    aPart->TransformShapeToPolygon( poly, layer, 0, maxError, ERROR_INSIDE );
            }

            return;
        default: return;
        }
    };

    if( FOOTPRINT* fp = dynamic_cast<FOOTPRINT*>( aItem ) )
    {
        for( PAD* pad : fp->Pads() )
            add( pad );

        for( BOARD_ITEM* g : fp->GraphicalItems() )
        {
            if( g->Type() == PCB_SHAPE_T )
                add( g );
        }
    }
    else
    {
        add( aItem );
    }

    poly.Simplify();
    return poly;
}


KICAD_DIFF::SCENE_SHAPE::PolygonList polygonList( const SHAPE_POLY_SET& aPoly )
{
    KICAD_DIFF::SCENE_SHAPE::PolygonList out;

    for( int i = 0; i < aPoly.OutlineCount(); ++i )
    {
        std::vector<std::vector<VECTOR2I>> polygon;
        polygon.push_back( aPoly.COutline( i ).CPoints() );

        for( int h = 0; h < aPoly.HoleCount( i ); ++h )
            polygon.push_back( aPoly.CHole( i, h ).CPoints() );

        out.push_back( std::move( polygon ) );
    }

    return out;
}


/// A ghost: the item's shape filled faintly (@a aFill alpha, 0: not filled) and outlined, in @a aColor.
void addGhost( KICAD_DIFF::DOCUMENT_GEOMETRY& aGeometry, const SHAPE_POLY_SET& aShape, const COLOR4D& aColor,
               double aFill, double aStroke )
{
    for( int i = 0; i < aShape.OutlineCount(); ++i )
    {
        KICAD_DIFF::DOCUMENT_POLYGON fill;
        fill.outline = aShape.COutline( i ).CPoints();
        fill.filled = true;
        fill.color = aColor.WithAlpha( aFill );

        KICAD_DIFF::DOCUMENT_POLYGON outline = fill;
        outline.filled = false;
        outline.color = aColor.WithAlpha( aStroke );

        if( aFill > 0 )
            aGeometry.polygons.push_back( std::move( fill ) );

        aGeometry.polygons.push_back( std::move( outline ) );
    }
}
} // namespace


std::string SHAREDCOPPER::ViewerShowDiff( int aViewer, int aBefore, const std::string& aJson )
{
    VIEWER* v = viewer( aViewer );

    if( !v )
        return R"({"ok":false,"error":"bad viewer handle"})";

    if( v->diff )
    {
        v->view->Remove( v->diff.get() );
        v->diff.reset();
        v->view->MarkDirty();
    }

    nlohmann::json j = nlohmann::json::parse( aJson, nullptr, false );

    if( !aBefore || !j.is_object() )
        return R"({"ok":true,"shapes":0})";

    BOARD* before = GetBoard( aBefore );
    BOARD* after = v->board;

    if( !before )
        return R"({"ok":false,"error":"bad board handle"})";

    // KiCad's diff colours as its diff canvas draws them (DIFF_COLOR_THEME's defaults): over a board's
    // own colours the saturated ones read better than ForText's brightened ones (tried: those wash out
    // to grey over a filled zone)
    const KICAD_DIFF::DIFF_COLOR_THEME theme;

    KICAD_DIFF::DIFF_SCENE scene;
    int                    shapes = 0;
    bool                   first = true;

    auto list = [&]( const char* aKey )
    {
        std::vector<std::string> kiids;

        if( j.contains( aKey ) && j[aKey].is_array() )
        {
            for( const nlohmann::json& k : j[aKey] )
            {
                if( k.is_string() )
                    kiids.push_back( k.get<std::string>() );
            }
        }

        return kiids;
    };

    auto shapeOf = [&]( BOARD* aBoard, BOARD_ITEM* aItem, const COLOR4D& aColor )
    {
        KICAD_DIFF::SCENE_SHAPE s;
        s.bbox = aItem->GetBoundingBox();
        s.color = aColor;
        s.changeId.push_back( aItem->m_Uuid );

        // A footprint is its bounding box, as KiCad's diff viewer draws it; the rest their shapes
        if( aItem->Type() != PCB_FOOTPRINT_T )
            s.polygons = polygonList( itemShape( aBoard, aItem ) );

        if( first )
            scene.documentBBox = s.bbox;
        else
            scene.documentBBox.Merge( s.bbox );

        first = false;
        shapes++;
        return s;
    };

    for( const std::string& k : list( "added" ) )
    {
        if( BOARD_ITEM* item = topItem( after, k ) )
            scene.addedShapes.push_back( shapeOf( after, item, theme.added ) );
    }

    for( const std::string& k : list( "changed" ) )
    {
        if( BOARD_ITEM* item = topItem( after, k ) )
            scene.modifiedShapes.push_back( shapeOf( after, item, theme.modified ) );

        // Where it was: its old shape, outlined
        if( BOARD_ITEM* old = topItem( before, k ) )
            addGhost( scene.referenceGeometry, itemShape( before, old ), theme.modified, 0.0, 0.7 );
    }

    for( const std::string& k : list( "conflict" ) )
    {
        if( BOARD_ITEM* item = topItem( after, k ) )
            scene.conflictShapes.push_back( shapeOf( after, item, theme.conflict ) );
        else if( BOARD_ITEM* old = topItem( before, k ) )
            scene.conflictShapes.push_back( shapeOf( before, old, theme.conflict ) );
    }

    // Removed items are not on the board shown: their ghosts, from the board before
    for( const std::string& k : list( "removed" ) )
    {
        if( BOARD_ITEM* old = topItem( before, k ) )
        {
            scene.removedShapes.push_back( shapeOf( before, old, theme.removed ) );
            addGhost( scene.referenceGeometry, itemShape( before, old ), theme.removed, 0.3, 0.9 );
        }
    }

    v->diff = v->view->MakeOverlay();
    KICAD_DIFF::RenderSceneToOverlay( *v->diff, scene );
    v->view->Update( v->diff.get() );
    v->view->MarkDirty();

    nlohmann::json r = { { "ok", true }, { "shapes", shapes } };

    if( shapes )
    {
        const BOX2I& bb = scene.documentBBox;
        r["bbox"] = { bb.GetX(), bb.GetY(), bb.GetWidth(), bb.GetHeight() };
    }

    return r.dump();
}
