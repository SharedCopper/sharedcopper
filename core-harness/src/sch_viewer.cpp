/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper schematic viewer (see sch_viewer.h). The canvas set-up follows eeschema's SCH_DRAW_PANEL
 * (layer order and targets through KiCad patch 0045), the sheet display SCH_EDIT_FRAME::
 * DisplayCurrentSheet and the plotter's per-sheet set-up (SCH_PLOTTER::createSVGFiles), the render
 * settings SCH_EDIT_FRAME::LoadSettings / ApplyProjectFileSettings (and, in print mode, kicad-cli's
 * EESCHEMA_JOBS_HANDLER::InitRenderSettings), the net highlight SCH_EDITOR_CONTROL::
 * UpdateNetHighlighting, and hit testing SCH_SELECTION_TOOL::CollectHits / GuessSelectionCandidates
 * / GetNode (in part: the selection tool itself comes with schematic editing).
 *
 * A viewer can show a symbol of a library document instead (sym_viewer.h): it is set up as SYMBOL_EDIT_FRAME's
 * canvas, and has no schematic (SCH_VIEWER::sch is null).
 *
 * Compiled against eeschema's headers only (as schematic.cpp).
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "sch_viewer.h"
#include "buffer_gal.h"
#include "color_themes.h"
#include "sch_collab.h"
#include "sch_decoupling.h"
#include "sch_net_chains.h"
#include "sch_selection.h"
#include "gpu_canvas.h"
#include "schematic.h"
#include "sym_library.h"
#include "sym_tools.h"
#include "sym_viewer.h"

#include <connectivity/conn_navigation.h>
#include <connectivity/conn_netchain_manager.h>
#include <convert_basic_shapes_to_polygon.h>
#include <diff_merge/diff_renderer_gal.h>
#include <diff_merge/diff_scene.h>
#include <drawing_sheet/ds_proxy_view_item.h>
#include <eda_shape.h>
#include <eeschema_settings.h>
#include <font/font.h>
#include <font/kicad_font_name.h>
#include <geometry/shape_compound.h>
#include <geometry/shape_poly_set.h>
#include <geometry/shape_rect.h>
#include <lib_symbol.h>
#include <pgm_base.h>
#include <sch_collectors.h>
#include <sch_field.h>
#include <sch_junction.h>
#include <sch_label.h>
#include <sch_line.h>
#include <sch_netchain.h>
#include <sch_painter.h>
#include <sch_pin.h>
#include <sch_screen.h>
#include <sch_shape.h>
#include <sch_sheet.h>
#include <sch_sheet_path.h>
#include <sch_sheet_pin.h>
#include <sch_symbol.h>
#include <sch_table.h>
#include <sch_text.h>
#include <sch_view.h>
#include <view/view_overlay.h>
#include <schematic.h>
#include <schematic_settings.h>
#include <settings/color_settings.h>
#include <settings/settings_manager.h>
#include <string_utils.h>
#include <zoom_defines.h>

#include <tool/pointer_reach.h>
#include <wx/filename.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <chrono>
#include <climits>
#include <cmath>
#include <cstdio>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <unordered_set>
#include <vector>

using namespace KIGFX;

namespace
{
using CLOCK = std::chrono::steady_clock;

double msSince( CLOCK::time_point aStart )
{
    return std::chrono::duration<double, std::milli>( CLOCK::now() - aStart ).count();
}

/// The schematic's unit (schIUScale) in nanometres: the API speaks nm, as the board viewer does.
constexpr double NM_PER_IU = 100.0;

/// eeschema's default grid (50 mil), which its hit tests also allow for.
constexpr int DEFAULT_GRID_IU = 50 * 254;

/// SCH_SELECTION_TOOL's connectedTypes: what eeschema's net highlight picks under the cursor.
const std::vector<KICAD_T> CONNECTED_TYPES = { SCH_SYMBOL_LOCATE_POWER_T,
                                               SCH_PIN_T,
                                               SCH_ITEM_LOCATE_WIRE_T,
                                               SCH_ITEM_LOCATE_BUS_T,
                                               SCH_BUS_WIRE_ENTRY_T,
                                               SCH_BUS_BUS_ENTRY_T,
                                               SCH_LABEL_T,
                                               SCH_HIER_LABEL_T,
                                               SCH_GLOBAL_LABEL_T,
                                               SCH_SHEET_PIN_T,
                                               SCH_DIRECTIVE_LABEL_T,
                                               SCH_JUNCTION_T };


struct SCH_VIEWER
{
    int                 schHandle = 0;
    SCHEMATIC*          sch = nullptr;     ///< null when it shows a library's symbols (symLib)
    GAL_DISPLAY_OPTIONS options;

    // Declared before the view and painter, which use the GAL until they go
    std::unique_ptr<SHAREDCOPPER::GPU_CANVAS>       gpu;
    std::unique_ptr<SHAREDCOPPER::CAIRO_BUFFER_GAL> cairo;
    KIGFX::GAL*                                 gal = nullptr;

    std::unique_ptr<SCH_PAINTER> painter;
    std::unique_ptr<SCH_VIEW>    view;

    /// The decoupling links on the sheet shown (sch_decoupling.h), on their own overlay layer
    std::unique_ptr<SHAREDCOPPER::SCH_DECOUPLING_VIEW_ITEM> decoupling;
    bool                                                showDecoupling = true;

    /// History's changes (SchViewerShowDiff): the lists, and what is drawn of them on the sheet shown
    int                                  diffBefore = 0;
    nlohmann::json                       diff;
    std::shared_ptr<KIGFX::VIEW_OVERLAY> diffOverlay;
    int                                  diffShapes = 0;
    BOX2I                                diffBox;

    SCH_SHEET_PATH sheet;          ///< the sheet shown (eeschema's current sheet)
    wxString       highlightNet;   ///< eeschema's highlighted connection
    nlohmann::json highlightChain; ///< or the net chain, as SchNetChainOf() takes it (null: none)

    // The symbol editor's canvas (sym_viewer.h)
    int  symLib = 0;               ///< the library document (sym_library.h)
    KIID symbol = niluuid;         ///< the symbol shown, or niluuid
    int  unit = 1;
    int  bodyStyle = 1;
    int  suspended = 0;            ///< SymViewerSuspend()'s depth: the view is empty
    bool showPinTypes = true;      ///< SYMBOL_EDITOR_SETTINGS' defaults
    bool showHiddenPins = true;
    bool showHiddenFields = true;
    bool showPinAltIcons = false;
    bool dimDerived = true;

    bool    printing = false;
    std::string theme = "light";
    /// eeschema's "mark simulation exclusions" (an editor-only overlay), as it was before print mode
    std::optional<bool> markSimExclusions;
    bool    showSheet = true;
    COLOR4D background;
    bool    customBackground = false;

    double updateMs = 0;
    double drawMs = 0;
    double totalMs = 0;
    int    frames = 0;

    bool retained() const { return gpu != nullptr; }

    ~SCH_VIEWER()
    {
        // The schematic's tools draw into this view: they let go of it first
        if( view && sch )
            SHAREDCOPPER::SchToolsViewDetached( schHandle );
        else if( view )
            SHAREDCOPPER::SymToolsViewDetached( symLib );

        if( EESCHEMA_SETTINGS* cfg = GetAppSettings<EESCHEMA_SETTINGS>( "eeschema" ); cfg && markSimExclusions )
            cfg->m_Appearance.mark_sim_exclusions = *markSimExclusions;

        // The view's text-variable listener and items belong to the schematic, which outlives us
        if( view )
        {
            view->DetachTextVarTracker();
            view->Clear();
        }
    }
};

std::map<int, std::unique_ptr<SCH_VIEWER>> g_viewers;
int                                        g_nextViewer = SHAREDCOPPER::SCH_VIEWER_FIRST_HANDLE;
std::string                                g_lastGpuError;


SCH_VIEWER* viewer( int aHandle )
{
    auto it = g_viewers.find( aHandle );
    return it == g_viewers.end() ? nullptr : it->second.get();
}


std::string utf8( const wxString& aText )
{
    return aText.ToStdString( wxConvUTF8 );
}


nlohmann::json bboxJson( const BOX2I& aBox )
{
    return { aBox.GetX() * NM_PER_IU, aBox.GetY() * NM_PER_IU, aBox.GetWidth() * NM_PER_IU,
             aBox.GetHeight() * NM_PER_IU };
}


double nmPerPixel( const SCH_VIEWER& aViewer )
{
    return NM_PER_IU / ( aViewer.gal->GetScreenDPI() * SCH_WORLD_UNIT * aViewer.view->GetScale() );
}


double screenScaleFor( const SCH_VIEWER& aViewer, double aNmPerPixel )
{
    return NM_PER_IU / ( aNmPerPixel * aViewer.gal->GetScreenDPI() * SCH_WORLD_UNIT );
}


/// The render settings as SYMBOL_EDIT_FRAME sets them (its constructor, LoadSettings() and RebuildView())
void applySymbolRenderSettings( SCH_VIEWER& aViewer )
{
    SCH_RENDER_SETTINGS* rs = aViewer.painter->GetSettings();
    LIB_SYMBOL*          symbol = SHAREDCOPPER::SymLibSymbol( aViewer.symLib, aViewer.symbol );

    rs->LoadColors( SHAREDCOPPER::SchColorSettings( aViewer.printing ? "light" : aViewer.theme ) );
    rs->m_IsSymbolEditor = true;
    rs->m_ShowUnit = aViewer.unit;
    rs->m_ShowBodyStyle = aViewer.bodyStyle;
    rs->m_ShowGraphicsDisabled = symbol && symbol->IsDerived() && aViewer.dimDerived && !aViewer.printing;
    rs->m_ShowPinsElectricalType = aViewer.showPinTypes && !aViewer.printing;
    rs->m_ShowHiddenPins = aViewer.showHiddenPins && !aViewer.printing;
    rs->m_ShowHiddenFields = aViewer.showHiddenFields && !aViewer.printing;
    rs->m_ShowPinAltIcons = aViewer.showPinAltIcons && !aViewer.printing;
    rs->SetDefaultFont( wxEmptyString );
    rs->SetIsPrinting( aViewer.printing );

    aViewer.gal->SetGridColor( rs->GetGridColor() );
    aViewer.gal->SetCursorColor( rs->GetCursorColor() );
    aViewer.gal->SetAxesColor( rs->GetLayerColor( LAYER_SCHEMATIC_GRID_AXES ) );
}


/// The symbol, as SYMBOL_EDIT_FRAME::RebuildView() shows it.
void displaySymbol( SCH_VIEWER& aViewer )
{
    LIB_SYMBOL* symbol = SHAREDCOPPER::SymLibSymbol( aViewer.symLib, aViewer.symbol );

    if( !symbol )
        aViewer.symbol = niluuid;

    applySymbolRenderSettings( aViewer );
    aViewer.view->Clear();
    aViewer.view->DisplaySymbol( symbol );
    aViewer.view->ClearHiddenFlags();
    aViewer.view->SetLayerVisible( LAYER_DRAWINGSHEET, false );
    SHAREDCOPPER::SymToolsRedrawn( aViewer.symLib );
    aViewer.view->UpdateAllItems( KIGFX::ALL );
    aViewer.view->MarkDirty();
}


/// SYMBOL_EDIT_FRAME::GetDocumentExtents()
BOX2I symbolExtents( const SCH_VIEWER& aViewer )
{
    if( LIB_SYMBOL* symbol = SHAREDCOPPER::SymLibSymbol( aViewer.symLib, aViewer.symbol ) )
    {
        std::unique_ptr<LIB_SYMBOL> flat = symbol->Flatten();

        // KiCad fits a symbol with nothing drawn yet to its fields' text, which leaves no room to draw: it gets the
        // drawing area below, too.
        for( const SCH_ITEM& item : flat->GetDrawItems() )
        {
            if( item.Type() != SCH_FIELD_T && ( !item.GetUnit() || item.GetUnit() == aViewer.unit )
                && ( !item.GetBodyStyle() || item.GetBodyStyle() == aViewer.bodyStyle ) )
                return flat->GetUnitBoundingBox( aViewer.unit, aViewer.bodyStyle );
        }
    }

    const int width = schIUScale.mmToIU( 50 );
    const int height = schIUScale.mmToIU( 30 );
    return BOX2I( VECTOR2I( -width / 2, -height / 2 ), VECTOR2I( width, height ) );
}


/// The render settings as eeschema's frame sets them (SCH_EDIT_FRAME::LoadSettings and
/// ApplyProjectFileSettings), or as kicad-cli's plot jobs do (InitRenderSettings) in print mode.
void applyRenderSettings( SCH_VIEWER& aViewer )
{
    if( !aViewer.sch )
    {
        applySymbolRenderSettings( aViewer );
        return;
    }

    SCH_RENDER_SETTINGS*      rs = aViewer.painter->GetSettings();
    const SCHEMATIC_SETTINGS& settings = aViewer.sch->Settings();
    EESCHEMA_SETTINGS*        cfg = GetAppSettings<EESCHEMA_SETTINGS>( "eeschema" );

    rs->LoadColors( SHAREDCOPPER::SchColorSettings( aViewer.printing ? "light" : aViewer.theme ) );

    rs->SetDefaultPenWidth( settings.m_DefaultLineWidth );
    rs->m_LabelSizeRatio = settings.m_LabelSizeRatio;
    rs->m_TextOffsetRatio = settings.m_TextOffsetRatio;
    rs->m_PinSymbolSize = settings.m_PinSymbolSize;
    rs->m_ShowDNPMarkers = settings.m_ShowDNPMarkers;
    rs->SetDashLengthRatio( settings.m_DashedLineDashRatio );
    rs->SetGapLengthRatio( settings.m_DashedLineGapRatio );

    rs->m_ShowPinsElectricalType = false;
    rs->m_ShowPinNumbers = false;
    rs->SetDefaultFont( cfg ? cfg->m_Appearance.default_font : wxString( KICAD_FONT_NAME ) );

    if( aViewer.printing )
    {
        rs->m_ShowHiddenPins = false;
        rs->m_ShowHiddenFields = false;
        rs->m_ShowPinAltIcons = false;

        // The painter greys symbols excluded from simulation, by an app setting (not a render
        // setting) that plots never follow
        if( cfg && !aViewer.markSimExclusions )
        {
            aViewer.markSimExclusions = cfg->m_Appearance.mark_sim_exclusions;
            cfg->m_Appearance.mark_sim_exclusions = false;
        }
    }
    else
    {
        if( cfg && aViewer.markSimExclusions )
        {
            cfg->m_Appearance.mark_sim_exclusions = *aViewer.markSimExclusions;
            aViewer.markSimExclusions.reset();
        }

        rs->m_SymbolLineWidth = settings.m_DefaultLineWidth;
        rs->m_ShowHiddenPins = cfg && cfg->m_Appearance.show_hidden_pins;
        rs->m_ShowHiddenFields = cfg && cfg->m_Appearance.show_hidden_fields;
        rs->m_ShowPinAltIcons = cfg && cfg->m_Appearance.show_pin_alt_icons;
        rs->m_ShowRemappedPinNumbers = cfg && cfg->m_Appearance.show_remapped_pin_numbers;
    }

    rs->SetIsPrinting( aViewer.printing );

    aViewer.gal->SetGridColor( rs->GetGridColor() );
    aViewer.gal->SetCursorColor( rs->GetCursorColor() );
}


/// The net highlight on the sheet shown (SCH_EDITOR_CONTROL::UpdateNetHighlighting).
void applyHighlight( SCH_VIEWER& aViewer )
{
    SCH_SCREEN* screen = aViewer.sheet.LastScreen();

    if( !screen )
        return;

    std::unordered_set<SCH_ITEM*> highlighted;

    if( !aViewer.highlightNet.IsEmpty() )
    {
        const SCH_CONNECTIVITY::NAVIGATION_QUERY query( *aViewer.sch );
        query.CollectNetItems( aViewer.highlightNet, aViewer.sheet, highlighted, true, false );
    }

    // (the painter rings the ends of the chain by this name, and gives its wires its color)
    wxString chainName;

    if( aViewer.highlightChain.is_object() )
    {
        if( const SCH_NETCHAIN* chain = SHAREDCOPPER::SchNetChainOf( *aViewer.sch, aViewer.highlightChain ) )
        {
            const SCH_CONNECTIVITY::NAVIGATION_QUERY query( *aViewer.sch );
            chainName = chain->GetName();

            for( const wxString& net : chain->GetNets() )
                query.CollectNetItems( net, aViewer.sheet, highlighted );
        }
    }

    aViewer.sch->SetHighlightedNetChain( chainName );

    auto set = []( SCH_ITEM* aItem, bool aOn )
    {
        if( aItem->IsNetHighlighted() == aOn )
            return false;

        aItem->SetNetHighlighted( aOn );
        return true;
    };

    for( SCH_ITEM* item : screen->Items() )
    {
        if( !item )
            continue;

        bool        redraw = set( item, highlighted.contains( item ) );
        SCH_SYMBOL* symbol = dynamic_cast<SCH_SYMBOL*>( item );
        bool        powerHighlight = false;

        if( symbol && symbol->IsPower() )
        {
            std::vector<SCH_PIN*> pins = symbol->GetPins( &aViewer.sheet );
            powerHighlight = !pins.empty() && highlighted.contains( pins.front() );
        }

        item->RunOnChildren(
                [&]( SCH_ITEM* child )
                {
                    bool on = highlighted.contains( child );

                    if( powerHighlight && child->Type() == SCH_FIELD_T )
                    {
                        const auto* field = static_cast<SCH_FIELD*>( child );
                        on = field->IsVisible()
                             && ( field->GetId() == FIELD_T::REFERENCE || field->GetId() == FIELD_T::VALUE );
                    }

                    redraw |= set( child, on );
                },
                RECURSE_MODE::NO_RECURSE );

        if( redraw )
            aViewer.view->Update( item, KIGFX::REPAINT );
    }

    aViewer.view->MarkDirty();
}


/// The kinds of ERC markers drawn, as eeschema's View menu has them (SCH_EDIT_FRAME::CommonSettingsChanged()).
void showMarkers( SCH_VIEWER& aViewer )
{
    if( EESCHEMA_SETTINGS* cfg = GetAppSettings<EESCHEMA_SETTINGS>( "eeschema" ) )
    {
        aViewer.view->SetLayerVisible( LAYER_ERC_ERR, cfg->m_Appearance.show_erc_errors );
        aViewer.view->SetLayerVisible( LAYER_ERC_WARN, cfg->m_Appearance.show_erc_warnings );
        aViewer.view->SetLayerVisible( LAYER_ERC_EXCLUSION, cfg->m_Appearance.show_erc_exclusions );
    }
}


/// Draw History's changes on the sheet shown (SchViewerShowDiff), in KiCad's diff colours.
void drawDiff( SCH_VIEWER& aViewer )
{
    aViewer.diffOverlay.reset();
    aViewer.diffShapes = 0;
    aViewer.diffBox = BOX2I();

    SCHEMATIC* before = aViewer.diffBefore ? SHAREDCOPPER::GetSchematic( aViewer.diffBefore ) : nullptr;

    if( !before || !aViewer.sheet.LastScreen() )
        return;

    const std::string                  file = SHAREDCOPPER::SchSheetFileOf( *aViewer.sch, aViewer.sheet.LastScreen() );
    const KICAD_DIFF::DIFF_COLOR_THEME theme;
    KICAD_DIFF::DIFF_SCENE             scene;

    // An item is in one view at a time: those of a schematic another canvas shows stay there
    const bool elsewhere = std::any_of( g_viewers.begin(), g_viewers.end(),
                                        [&]( const auto& kv )
                                        { return kv.second->sch == before && kv.second->view; } );

    auto each = [&]( const char* aKey, auto&& aDraw )
    {
        if( !aViewer.diff.contains( aKey ) || !aViewer.diff[aKey].is_array() )
            return;

        for( const nlohmann::json& k : aViewer.diff[aKey] )
        {
            if( k.is_string() )
                aDraw( SHAREDCOPPER::SchItemIn( *aViewer.sch, file, k.get<std::string>() ),
                       SHAREDCOPPER::SchItemIn( *before, file, k.get<std::string>() ) );
        }
    };

    // A little room around the item: a wire or a junction has no size of its own to see
    auto boxOf = []( SCH_ITEM* aItem )
    {
        BOX2I box = aItem->Type() == SCH_SYMBOL_T ? static_cast<SCH_SYMBOL*>( aItem )->GetBodyAndPinsBoundingBox()
                                                  : aItem->GetBoundingBox();
        box.Inflate( schIUScale.MilsToIU( 15 ) );
        return box;
    };

    auto shapeOf = [&]( SCH_ITEM* aItem, const COLOR4D& aColor )
    {
        KICAD_DIFF::SCENE_SHAPE s;
        s.bbox = boxOf( aItem );
        s.color = aColor;
        s.changeId.push_back( aItem->m_Uuid );

        // A wire's is a band along it: a diagonal's box would cover what is beside it
        if( SCH_LINE* line = dynamic_cast<SCH_LINE*>( aItem ) )
        {
            SHAPE_POLY_SET band;
            TransformOvalToPolygon( band, line->GetStartPoint(), line->GetEndPoint(), schIUScale.MilsToIU( 30 ),
                                    schIUScale.MilsToIU( 1 ), ERROR_INSIDE );

            for( int i = 0; i < band.OutlineCount(); ++i )
                s.polygons.push_back( { band.COutline( i ).CPoints() } );
        }

        if( aViewer.diffShapes++ )
            aViewer.diffBox.Merge( s.bbox );
        else
            aViewer.diffBox = s.bbox;

        return s;
    };

    // What is gone, drawn as it was
    auto ghost = [&]( SCH_ITEM* aItem )
    {
        if( !elsewhere )
            aViewer.view->Add( aItem );
    };

    auto outline = [&]( SCH_ITEM* aItem, const COLOR4D& aColor )
    {
        KICAD_DIFF::DOCUMENT_POLYGON old;
        const BOX2I                  box = boxOf( aItem );
        old.outline = { VECTOR2I( box.GetLeft(), box.GetTop() ), VECTOR2I( box.GetRight(), box.GetTop() ),
                        VECTOR2I( box.GetRight(), box.GetBottom() ), VECTOR2I( box.GetLeft(), box.GetBottom() ) };
        old.filled = false;
        old.color = aColor.WithAlpha( 0.7 );
        scene.referenceGeometry.polygons.push_back( std::move( old ) );
    };

    each( "added",
          [&]( SCH_ITEM* aNow, SCH_ITEM* )
          {
              if( aNow )
                  scene.addedShapes.push_back( shapeOf( aNow, theme.added ) );
          } );

    each( "changed",
          [&]( SCH_ITEM* aNow, SCH_ITEM* aWas )
          {
              if( aNow )
                  scene.modifiedShapes.push_back( shapeOf( aNow, theme.modified ) );

              // Where it was, if it moved
              if( aNow && aWas && boxOf( aNow ) != boxOf( aWas ) )
                  outline( aWas, theme.modified );
          } );

    each( "conflict",
          [&]( SCH_ITEM* aNow, SCH_ITEM* aWas )
          {
              if( aNow || aWas )
                  scene.conflictShapes.push_back( shapeOf( aNow ? aNow : aWas, theme.conflict ) );

              if( !aNow && aWas )
                  ghost( aWas );
          } );

    each( "removed",
          [&]( SCH_ITEM*, SCH_ITEM* aWas )
          {
              if( aWas )
              {
                  scene.removedShapes.push_back( shapeOf( aWas, theme.removed ) );
                  ghost( aWas );
              }
          } );

    if( !aViewer.diffShapes )
        return;

    aViewer.diffOverlay = aViewer.view->MakeOverlay();
    KICAD_DIFF::RenderSceneToOverlay( *aViewer.diffOverlay, scene );
    aViewer.view->Update( aViewer.diffOverlay.get() );
}


/// Show a sheet as eeschema's frame does (DisplayCurrentSheet) with the plotter's per-sheet set-up.
void displaySheet( SCH_VIEWER& aViewer, const SCH_SHEET_PATH& aPath )
{
    aViewer.sheet = aPath;
    aViewer.sch->SetCurrentSheet( aPath );
    aViewer.sch->CurrentSheet().UpdateAllScreenReferences();
    aViewer.sch->SetSheetNumberAndCount();

    SCH_SCREEN* screen = aPath.LastScreen();

    // Dangling ends can differ between instances (units with different pin positions)
    screen->TestDanglingEnds();

    aViewer.view->Clear();
    aViewer.view->DisplaySheet( screen );

    // The title block as eeschema's frame fills it (SCH_VIEW::syncDrawingSheetToCurrentSheet), which
    // is also what the plotter prints
    if( DS_PROXY_VIEW_ITEM* ds = aViewer.view->GetDrawingSheet() )
    {
        ds->SetPageNumber( TO_UTF8( screen->GetPageNumber() ) );
        ds->SetSheetCount( screen->GetPageCount() );
        ds->SetFileName( TO_UTF8( screen->GetFileName() ) );
        ds->SetIsFirstPage( aPath.GetVirtualPageNumber() == 1 );
        ds->SetSheetName( TO_UTF8( aPath.Last()->GetName() ) );
        ds->SetSheetPath( TO_UTF8( aPath.PathHumanReadable() ) );

        wxString variant = aViewer.sch->GetCurrentVariant();
        ds->SetVariantName( TO_UTF8( variant ) );
        ds->SetVariantDesc( TO_UTF8( aViewer.sch->GetVariantDescription( variant ) ) );
    }

    aViewer.view->SetLayerVisible( LAYER_DRAWINGSHEET, aViewer.showSheet );
    showMarkers( aViewer );

    if( aViewer.decoupling )
    {
        aViewer.decoupling->Invalidate();
        aViewer.view->Add( aViewer.decoupling.get() );
        aViewer.view->SetLayerVisible( SHAREDCOPPER::DECOUPLING_LAYER, aViewer.showDecoupling );
    }

    drawDiff( aViewer );

    // Items of a shared sheet were drawn for another instance: VIEW::Clear() dropped their cached
    // drawing (KiCad patch 0033), so they are drawn again with this instance's references
    applyHighlight( aViewer );
    aViewer.view->MarkDirty();
}


std::optional<SCH_SHEET_PATH> findSheet( SCHEMATIC& aSch, const std::string& aPath )
{
    for( const SCH_SHEET_PATH& path : aSch.BuildSheetListSortedByPageNumbers() )
    {
        if( utf8( path.Path().AsString() ) == aPath )
            return path;
    }

    return std::nullopt;
}


nlohmann::json sheetJson( const SCH_SHEET_PATH& aPath, SCHEMATIC& aSch )
{
    SCH_SHEET_PATH parent = aPath;

    if( parent.size() > 0 )
        parent.pop_back();

    wxString file = aPath.size() > 1 ? aPath.Last()->GetFileName()
                                     : wxFileName( aSch.RootScreen()->GetFileName() ).GetFullName();
    int    symbols = 0;
    double pageW = 0, pageH = 0;

    if( SCH_SCREEN* screen = aPath.LastScreen() )
    {
        pageW = screen->GetPageSettings().GetWidthMils();
        pageH = screen->GetPageSettings().GetHeightMils();

        for( SCH_ITEM* item : screen->Items().OfType( SCH_SYMBOL_T ) )
        {
            if( !static_cast<SCH_SYMBOL*>( item )->IsPower() )
                ++symbols;
        }
    }

    return { { "path", utf8( aPath.Path().AsString() ) },
             { "name", aPath.size() > 1 ? utf8( aPath.Last()->GetName() ) : std::string() },
             { "file", utf8( file ) },
             { "page", utf8( aPath.GetPageNumber() ) },
             { "depth", std::max<int>( 0, (int) aPath.size() - 1 ) },
             { "parent", aPath.size() > 1 ? utf8( parent.Path().AsString() ) : std::string() },
             { "symbols", symbols },
             { "pageMils", { pageW, pageH } } };
}


nlohmann::json symbolJson( SCH_SYMBOL* aSymbol, const SCH_SHEET_PATH& aPath )
{
    return { { "ref", utf8( aSymbol->GetRef( &aPath, true ) ) },
             { "reference", utf8( aSymbol->GetRef( &aPath, false ) ) },
             { "value", utf8( aSymbol->GetValue( &aPath, FOR_GUI ) ) },
             { "libId", std::string( aSymbol->GetLibId().Format().c_str() ) },
             { "footprint", utf8( aSymbol->GetFootprintFieldText( &aPath, FOR_GUI ) ) },
             { "uuid", utf8( aSymbol->m_Uuid.AsString() ) },
             { "unit", aSymbol->GetUnitSelection( &aPath ) },
             { "power", aSymbol->IsPower() } };
}


/// The best hit at aPos, as SCH_SELECTION_TOOL::CollectHits and GuessSelectionCandidates pick it for a
/// click (without the selection filter and disambiguation, which come with the selection tool).
SCH_ITEM* hitAt( SCH_VIEWER& aViewer, const VECTOR2I& aPos )
{
    SCH_SCREEN* screen = aViewer.sheet.LastScreen();

    if( !screen )
        return nullptr;

    SCH_COLLECTOR collector;
    const int     pixelThreshold = KiROUND( aViewer.view->ToWorld( PointerReach() ) );
    const int     gridThreshold = KiROUND( VECTOR2D( DEFAULT_GRID_IU, DEFAULT_GRID_IU ).EuclideanNorm() / 2.0 );
    collector.m_Threshold = std::max( pixelThreshold, gridThreshold );
    collector.Collect( screen, { SCH_LOCATE_ANY_T }, aPos );

    EESCHEMA_SETTINGS* cfg = GetAppSettings<EESCHEMA_SETTINGS>( "eeschema" );
    const bool         pinSelectsSymbol = cfg && cfg->m_Selection.select_pin_selects_symbol;

    if( pinSelectsSymbol )
    {
        int count = collector.GetCount();

        for( int i = 0; i < count; ++i )
        {
            if( collector[i]->Type() == SCH_PIN_T )
            {
                auto* pin = static_cast<SCH_PIN*>( collector[i] );

                if( pin->GetParentSymbol() && !collector.HasItem( pin->GetParentSymbol() ) )
                    collector.Append( pin->GetParentSymbol() );
            }
        }
    }

    if( collector.GetCount() == 0 )
        return nullptr;

    if( collector.GetCount() == 1 )
        return collector[0];

    // Prefer exact hits to sloppy ones
    std::set<EDA_ITEM*> exact;
    const int           lineSlop = KiROUND( aViewer.view->ToWorld( 6 * PixelDensity() ) );

    for( int i = collector.GetCount() - 1; i >= 0; --i )
    {
        SCH_ITEM*   item = collector[i];
        SCH_SHAPE*  shape = dynamic_cast<SCH_SHAPE*>( item );
        SCH_SYMBOL* symbol = dynamic_cast<SCH_SYMBOL*>( item );

        if( item->Type() == SCH_LINE_T
            || ( shape && ( shape->GetShape() == SHAPE_T::POLY || shape->GetShape() == SHAPE_T::ARC ) ) )
        {
            if( item->HitTest( aPos, lineSlop ) )
                exact.insert( item );
        }
        else if( symbol && pinSelectsSymbol )
        {
            if( symbol->GetBodyAndPinsBoundingBox().Contains( aPos ) )
                exact.insert( item );
        }
        else if( item->Type() == SCH_TABLE_T )
        {
            // Table cells are exact, the table itself is not
        }
        else if( item->HitTest( aPos, 0 ) )
        {
            exact.insert( item );
        }
    }

    std::vector<SCH_ITEM*> candidates;

    for( int i = 0; i < collector.GetCount(); ++i )
    {
        if( exact.empty() || exact.size() == (size_t) collector.GetCount() || exact.contains( collector[i] ) )
            candidates.push_back( collector[i] );
    }

    // The closest one (all candidates are now exact or all are not)
    SEG       poss( aPos, aPos );
    SCH_ITEM* closest = nullptr;
    int       closestDist = INT_MAX / 4;

    for( SCH_ITEM* item : candidates )
    {
        BOX2I bbox = item->GetBoundingBox();
        int   dist = INT_MAX / 4;
        bool  dominating = false;

        if( exact.contains( item ) )
        {
            if( item->Type() == SCH_PIN_T || item->Type() == SCH_JUNCTION_T )
                return item;

            if( auto* line = dynamic_cast<SCH_LINE*>( item ) )
            {
                dist = line->GetSeg().Distance( aPos );
            }
            else if( auto* text = dynamic_cast<EDA_TEXT*>( item ) )
            {
                text->GetEffectiveTextShape( false )->Collide( poss, INT_MAX / 4, &dist );
            }
            else if( auto* shape = dynamic_cast<EDA_SHAPE*>( item ) )
            {
                SHAPE_COMPOUND shapes( shape->MakeEffectiveShapesForHitTesting() );
                shapes.Collide( poss, INT_MAX / 4, &dist );

                // Filled shapes win hit tests anywhere inside them
                dominating = shape->IsFilledForHitTesting();
            }
            else if( auto* symbol = dynamic_cast<SCH_SYMBOL*>( item ) )
            {
                bbox = symbol->GetBodyBoundingBox();

                if( bbox.Contains( aPos ) )
                    dist = bbox.GetCenter().Distance( aPos );
                else
                    SHAPE_RECT( bbox.GetPosition(), bbox.GetWidth(), bbox.GetHeight() ).Collide( poss, closestDist,
                                                                                                &dist );
            }
            else
            {
                dist = bbox.GetCenter().Distance( aPos );
            }
        }
        else
        {
            SHAPE_RECT( bbox.GetPosition(), bbox.GetWidth(), bbox.GetHeight() )
                    .Collide( poss, collector.m_Threshold, &dist );
        }

        if( dominating )
            continue;

        if( dist == closestDist )
        {
            if( item->GetParent() == closest )
                closest = item;
        }
        else if( dist < closestDist )
        {
            closestDist = dist;
            closest = item;
        }
    }

    return closest ? closest : candidates.front();
}


/// The connection a net highlight at aPos takes (SCH_SELECTION_TOOL::GetNode and highlightNet).
wxString netAt( SCH_VIEWER& aViewer, const VECTOR2I& aPos )
{
    SCH_SCREEN* screen = aViewer.sheet.LastScreen();

    if( !screen )
        return wxEmptyString;

    SCH_COLLECTOR collector;
    const int     pixelThreshold = KiROUND( aViewer.view->ToWorld( PointerReach() ) );
    const int     gridThreshold = KiROUND( VECTOR2D( DEFAULT_GRID_IU, DEFAULT_GRID_IU ).EuclideanNorm() );
    const int     thresholdMax = std::max( pixelThreshold, gridThreshold );

    for( int threshold : { 0, thresholdMax / 4, thresholdMax / 2, thresholdMax } )
    {
        collector.m_Threshold = threshold;
        collector.Collect( screen, CONNECTED_TYPES, aPos );

        if( collector.GetCount() > 0 )
            break;
    }

    if( collector.GetCount() == 0 )
        return wxEmptyString;

    SCH_ITEM*               item = collector[0];
    SCH_SYMBOL*             symbol = dynamic_cast<SCH_SYMBOL*>( item );
    std::optional<wxString> name;

    if( item->Type() == SCH_FIELD_T )
        symbol = dynamic_cast<SCH_SYMBOL*>( item->GetParent() );

    if( symbol && symbol->GetLibSymbolRef() && symbol->GetLibSymbolRef()->IsPower() )
    {
        std::vector<SCH_PIN*> pins = symbol->GetPins( &aViewer.sheet );

        if( pins.size() == 1 )
            name = pins[0]->GetConnectionName( &aViewer.sheet );
    }
    else
    {
        name = item->GetConnectionName( &aViewer.sheet );
    }

    return name ? *name : wxString();
}


/// The canvas @a aViewer draws on; false if a WebGPU one can't be made.
bool createCanvas( SCH_VIEWER* v, int aWidth, int aHeight, int aCanvasKey )
{
    v->options.antialiasing_mode = GAL_ANTIALIASING_MODE::AA_FAST;

    // Snapping to the grid whether or not it is drawn, as eeschema's tools expect (moves, rotations
    // and the pointer the editing tools read snap to it)
    v->options.m_gridSnapping = KIGFX::GRID_SNAPPING::ALWAYS;

    if( aCanvasKey > 0 )
    {
        g_lastGpuError.clear();
        v->gpu = SHAREDCOPPER::GPU_CANVAS::Create( v->options, aWidth, aHeight, aCanvasKey, g_lastGpuError, true );

        if( !v->gpu )
            return false;

        v->gal = v->gpu->Gal();
    }
    else
    {
        v->cairo = std::make_unique<SHAREDCOPPER::CAIRO_BUFFER_GAL>( v->options, aWidth, aHeight );
        v->gal = v->cairo.get();
    }

    return true;
}


void createView( SCH_VIEWER* v )
{
    // SCH_DRAW_PANEL's constructor and SwitchBackend, without the wx canvas
    v->view = std::make_unique<SCH_VIEW>( nullptr );
    v->view->SetGAL( v->gal );
    v->gal->SetWorldUnitLength( SCH_WORLD_UNIT );
    v->gal->SetGridVisibility( false );

    // eeschema's default grid, 50 mil (APP_SETTINGS_BASE's schematic grid list, index 1)
    v->gal->SetGridSize( VECTOR2D( schIUScale.MilsToIU( 50 ), schIUScale.MilsToIU( 50 ) ) );

    v->painter = std::make_unique<SCH_PAINTER>( v->gal );
    v->painter->SetSchematic( v->sch );
    v->view->SetPainter( v->painter.get() );
    v->view->SetScaleLimits( ZOOM_MAX_LIMIT_EESCHEMA, ZOOM_MIN_LIMIT_EESCHEMA );
    v->view->SetMirror( false, false );

    ApplySchGalLayerOrder( v->view.get() );
    ApplySchGalLayerDeps( v->view.get(), v->retained(), v->retained() );
}


int createViewer( int aSchHandle, int aWidth, int aHeight, int aCanvasKey )
{
    SCHEMATIC* sch = SHAREDCOPPER::GetSchematic( aSchHandle );

    if( !sch || aWidth <= 0 || aHeight <= 0 )
        return 0;

    SCH_SHEET_LIST sheets = sch->BuildSheetListSortedByPageNumbers();

    if( sheets.empty() )
        return 0;

    auto v = std::make_unique<SCH_VIEWER>();
    v->schHandle = aSchHandle;
    v->sch = sch;

    if( !createCanvas( v.get(), aWidth, aHeight, aCanvasKey ) )
        return 0;

    // Items belong to one view at a time
    SHAREDCOPPER::SchViewerFreeAllOf( aSchHandle );
    createView( v.get() );

    // The decoupling links: an overlay over the sheet, as the selection's
    v->view->SetLayerOrder( SHAREDCOPPER::DECOUPLING_LAYER, 0 );
    v->view->SetLayerTarget( SHAREDCOPPER::DECOUPLING_LAYER, KIGFX::TARGET_OVERLAY );
    v->view->SetLayerDisplayOnly( SHAREDCOPPER::DECOUPLING_LAYER );
    v->view->UpdateAllLayersOrder();

    applyRenderSettings( *v );

    // As kicad-cli's plot jobs after setting the default font: text extents cached at load used
    // another font
    SCH_SCREENS screens( sch->Root() );

    for( SCH_SCREEN* screen = screens.GetFirst(); screen; screen = screens.GetNext() )
    {
        for( SCH_ITEM* item : screen->Items() )
            item->ClearCaches();

        for( const auto& [name, libSymbol] : screen->GetLibSymbols() )
            libSymbol->ClearCaches();
    }

    int handle = g_nextViewer++;
    SCH_VIEWER& ref = *v;
    ref.decoupling = std::make_unique<SHAREDCOPPER::SCH_DECOUPLING_VIEW_ITEM>( aSchHandle, &ref.sheet );
    g_viewers[handle] = std::move( v );

    displaySheet( ref, sheets[0] );
    SHAREDCOPPER::SchToolsViewAttached( aSchHandle, ref.view.get() );
    SHAREDCOPPER::SchViewerZoomFit( handle );
    return handle;
}

} // namespace


int SHAREDCOPPER::SchViewerCreate( int aSchHandle, int aWidth, int aHeight, int aCanvasKey )
{
    return createViewer( aSchHandle, aWidth, aHeight, aCanvasKey );
}


std::string SHAREDCOPPER::SchViewerGpuError()
{
    return g_lastGpuError;
}


std::string SHAREDCOPPER::SchViewerBackend( int aViewer )
{
    SCH_VIEWER* v = viewer( aViewer );

    if( !v )
        return "";

    if( !v->gpu )
        return "cairo";

    return v->gpu->IsLost() ? "webgpu-lost" : "webgpu";
}


void SHAREDCOPPER::SchViewerFree( int aViewer )
{
    g_viewers.erase( aViewer );
}


void SHAREDCOPPER::SchViewerFreeAllOf( int aSchHandle )
{
    std::erase_if( g_viewers, [&]( const auto& kv ) { return kv.second->schHandle == aSchHandle; } );
}


void SHAREDCOPPER::SchViewerForgetItem( int aSchHandle, SCH_ITEM* aItem )
{
    for( auto& [handle, v] : g_viewers )
    {
        if( v->schHandle == aSchHandle && v->view )
        {
            v->view->Remove( aItem );

            // The links point at items: worked out again without it
            if( v->decoupling )
                v->decoupling->Invalidate();
        }
    }
}


void SHAREDCOPPER::SchViewerRefresh( int aSchHandle )
{
    for( auto& [handle, v] : g_viewers )
    {
        if( v->schHandle == aSchHandle && v->view )
        {
            // The links follow items as they move
            if( v->decoupling )
            {
                v->decoupling->Invalidate();
                v->view->Update( v->decoupling.get() );
            }

            v->view->MarkDirty();
        }
    }
}


void SHAREDCOPPER::SchViewerSettingsChanged( int aSchHandle )
{
    for( auto& [handle, v] : g_viewers )
    {
        if( v->schHandle != aSchHandle || !v->view || !v->painter )
            continue;

        applyRenderSettings( *v );
        v->view->UpdateAllItems( KIGFX::LAYERS | KIGFX::GEOMETRY | KIGFX::REPAINT );
        v->view->MarkDirty();
    }
}


void SHAREDCOPPER::SchViewerDrawingSheetsChanged()
{
    for( auto& [handle, v] : g_viewers )
    {
        DS_PROXY_VIEW_ITEM* sheet = v->sch && v->view ? v->view->GetDrawingSheet() : nullptr;

        if( sheet )
        {
            v->view->Update( sheet, KIGFX::ALL );
            v->view->MarkDirty();
        }
    }
}


void SHAREDCOPPER::SchViewerDecouplingChanged( int aSchHandle )
{
    for( auto& [handle, v] : g_viewers )
    {
        if( v->schHandle == aSchHandle && v->view && v->decoupling )
        {
            v->decoupling->Invalidate();
            v->view->Update( v->decoupling.get() );
            v->view->MarkDirty();
        }
    }
}


void SHAREDCOPPER::SchViewerAfterEdit( int aSchHandle, const std::set<SCH_SCREEN*>& aTouched )
{
    // An edit of one sheet file can change what another shows (a sheet's pins and its hierarchical
    // labels, references, net names): the sheet shown is shown again, as after eeschema's commits.
    (void) aTouched;

    for( auto& [handle, v] : g_viewers )
    {
        if( v->schHandle != aSchHandle || !v->view )
            continue;

        std::optional<SCH_SHEET_PATH> still = findSheet( *v->sch, utf8( v->sheet.Path().AsString() ) );
        displaySheet( *v, still ? *still : v->sch->BuildSheetListSortedByPageNumbers()[0] );
        SchToolsRedrawn( aSchHandle );
    }
}


void SHAREDCOPPER::SchViewerResize( int aViewer, int aWidth, int aHeight )
{
    SCH_VIEWER* v = viewer( aViewer );

    if( !v || aWidth <= 0 || aHeight <= 0 )
        return;

    VECTOR2D center = v->view->GetCenter();

    if( v->gpu )
        v->gpu->Resize( aWidth, aHeight );
    else
        v->gal->ResizeScreen( aWidth, aHeight );

    v->view->SetCenter( center );
    v->view->MarkDirty();

    if( v->gpu )
        v->view->MarkGeometryDirty();
}


void SHAREDCOPPER::SchViewerZoomFit( int aViewer )
{
    SCH_VIEWER* v = viewer( aViewer );

    if( !v )
        return;

    BOX2I  bbox;
    double margin = 0.95;

    if( v->sch )
    {
        // eeschema's Zoom to Fit: the page (SCH_EDIT_FRAME::GetDocumentExtents), and anything drawn
        // outside it
        SCH_SCREEN* screen = v->sheet.LastScreen();
        const PAGE_INFO& page = screen->GetPageSettings();
        bbox = BOX2I( VECTOR2I( 0, 0 ), VECTOR2I( page.GetWidthIU( schIUScale.IU_PER_MILS ),
                                                  page.GetHeightIU( schIUScale.IU_PER_MILS ) ) );

        for( SCH_ITEM* item : screen->Items() )
            bbox.Merge( item->GetBoundingBox() );
    }
    else
    {
        // COMMON_TOOLS::doZoomFit()'s margin for the symbol editor
        bbox = symbolExtents( *v );
        margin = 1.0 / 1.48;
    }

    VECTOR2I screenSize = v->gal->GetScreenPixelSize();
    double   pxPerIu = margin * std::min( screenSize.x / (double) bbox.GetWidth(),
                                        screenSize.y / (double) bbox.GetHeight() );

    v->view->SetScale( screenScaleFor( *v, NM_PER_IU / pxPerIu ) );
    v->view->SetCenter( VECTOR2D( bbox.Centre() ) );
}


void SHAREDCOPPER::SchViewerPan( int aViewer, double aDx, double aDy )
{
    SCH_VIEWER* v = viewer( aViewer );

    if( !v )
        return;

    VECTOR2D delta = v->view->ToWorld( VECTOR2D( aDx, aDy ), false );
    v->view->SetCenter( v->view->GetCenter() - delta );
}


void SHAREDCOPPER::SchViewerZoom( int aViewer, double aFactor, double aSx, double aSy )
{
    SCH_VIEWER* v = viewer( aViewer );

    if( !v || !( aFactor > 0 ) )
        return;

    VECTOR2D anchor = v->view->ToWorld( VECTOR2D( aSx, aSy ) );
    v->view->SetScale( v->view->GetScale() * aFactor, anchor );
}


void SHAREDCOPPER::SchViewerSetViewport( int aViewer, double aX0, double aY0, double aNmPerPixel )
{
    SCH_VIEWER* v = viewer( aViewer );

    if( !v || !( aNmPerPixel > 0 ) )
        return;

    VECTOR2I screen = v->gal->GetScreenPixelSize();
    v->view->SetScale( screenScaleFor( *v, aNmPerPixel ) );
    v->view->SetCenter( VECTOR2D( ( aX0 + screen.x * aNmPerPixel / 2.0 ) / NM_PER_IU,
                                  ( aY0 + screen.y * aNmPerPixel / 2.0 ) / NM_PER_IU ) );
}


std::string SHAREDCOPPER::SchViewerCamera( int aViewer )
{
    SCH_VIEWER* v = viewer( aViewer );

    if( !v )
        return "null";

    nlohmann::json j;
    j["centerX"] = v->view->GetCenter().x * NM_PER_IU;
    j["centerY"] = v->view->GetCenter().y * NM_PER_IU;
    j["scale"] = v->view->GetScale();
    j["nmPerPixel"] = nmPerPixel( *v );
    j["width"] = v->gal->GetScreenPixelSize().x;
    j["height"] = v->gal->GetScreenPixelSize().y;
    return j.dump();
}


bool SHAREDCOPPER::SchViewerRender( int aViewer, bool aForce )
{
    SCH_VIEWER* v = viewer( aViewer );

    if( !v )
        return false;

    if( !aForce && !v->view->IsDirty() && !v->view->HasPendingItemUpdates() )
        return false;

    // (looked up, the schematic's drawing sheet is KiCad's: drawing_sheets.h)
    GetSchematic( v->schHandle );

    SCH_RENDER_SETTINGS* settings = v->painter->GetSettings();
    const COLOR4D        background = v->customBackground ? v->background : settings->GetBackgroundColor();

    if( v->gpu )
    {
        auto start = CLOCK::now();
        bool drew = v->gpu->Render( *v->view, background, settings->GetGridColor(), settings->GetCursorColor(),
                                    aForce );

        if( drew )
        {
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

    v->gal->SetClearColor( background );
    v->gal->SetGridColor( settings->GetGridColor() );
    v->gal->SetCursorColor( settings->GetCursorColor() );

    // Cairo composites every target into one surface, so any change redraws the whole frame
    v->view->MarkDirty();

    auto drawStart = CLOCK::now();
    {
        GAL_DRAWING_CONTEXT ctx( v->gal );
        v->view->ClearTargets();

        // The symbol editor's grid and axes: a symbol is placed by its origin, and its pins on the grid
        if( !v->sch )
            v->gal->DrawGrid();

        v->view->Redraw();
    }
    v->drawMs = msSince( drawStart ) - v->cairo->CompositeMs() - v->cairo->ConvertMs();
    v->totalMs = msSince( start );
    v->frames++;
    return true;
}


const uint8_t* SHAREDCOPPER::SchViewerPixels( int aViewer )
{
    SCH_VIEWER* v = viewer( aViewer );
    return v && v->cairo ? v->cairo->Rgba() : nullptr;
}


std::string SHAREDCOPPER::SchViewerFrameStats( int aViewer )
{
    SCH_VIEWER* v = viewer( aViewer );

    if( !v )
        return "null";

    nlohmann::json j;
    j["total"] = v->totalMs;
    j["update"] = v->updateMs;
    j["draw"] = v->drawMs;
    j["frames"] = v->frames;

    if( v->gpu )
    {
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


std::string SHAREDCOPPER::SchSheets( int aSchHandle )
{
    SCHEMATIC* sch = GetSchematic( aSchHandle );

    if( !sch )
        return "[]";

    nlohmann::json out = nlohmann::json::array();

    for( const SCH_SHEET_PATH& path : sch->BuildSheetListSortedByPageNumbers() )
        out.push_back( sheetJson( path, *sch ) );

    return out.dump();
}


void SHAREDCOPPER::SchViewerSetGrid( int aViewer, double aNm )
{
    SCH_VIEWER* v = viewer( aViewer );

    if( v && aNm > 0 )
        v->gal->SetGridSize( VECTOR2D( aNm / NM_PER_IU, aNm / NM_PER_IU ) );
}


bool SHAREDCOPPER::SchViewerShowSheet( int aViewer, const std::string& aPath )
{
    SCH_VIEWER* v = viewer( aViewer );

    if( !v || !v->sch )
        return false;

    std::optional<SCH_SHEET_PATH> path = findSheet( *v->sch, aPath );

    if( !path )
        return false;

    displaySheet( *v, *path );
    SchToolsSheetChanged( v->schHandle );
    SchViewerZoomFit( aViewer );
    return true;
}


std::string SHAREDCOPPER::SchViewerShowDiff( int aViewer, int aBefore, const std::string& aJson )
{
    SCH_VIEWER* v = viewer( aViewer );

    if( !v || !v->sch )
        return R"({"ok":false,"error":"bad viewer handle"})";

    if( aBefore && !GetSchematic( aBefore ) )
        return R"({"ok":false,"error":"bad schematic handle"})";

    nlohmann::json diff = nlohmann::json::parse( aJson, nullptr, false );
    const bool     was = v->diffBefore != 0;
    v->diffBefore = diff.is_object() ? aBefore : 0;
    v->diff = std::move( diff );

    // The sheet again: the view holds what was drawn of the schematic before
    if( was || v->diffBefore )
    {
        displaySheet( *v, SCH_SHEET_PATH( v->sheet ) );
        SchToolsRedrawn( v->schHandle );
    }

    nlohmann::json r = { { "ok", true }, { "shapes", v->diffShapes } };

    if( v->diffShapes )
        r["bbox"] = bboxJson( v->diffBox );

    return r.dump();
}


std::string SHAREDCOPPER::SchViewerSheet( int aViewer )
{
    SCH_VIEWER* v = viewer( aViewer );

    if( !v || !v->sch )
        return "null";

    return sheetJson( v->sheet, *v->sch ).dump();
}


std::string SHAREDCOPPER::SchViewerHitTest( int aViewer, double aSx, double aSy )
{
    SCH_VIEWER* v = viewer( aViewer );

    if( !v )
        return "null";

    VECTOR2D world = v->view->ToWorld( VECTOR2D( aSx, aSy ) );
    VECTOR2I pos( KiROUND( world.x ), KiROUND( world.y ) );
    SCH_ITEM* item = hitAt( *v, pos );
    wxString  net = netAt( *v, pos );

    if( !item )
    {
        if( net.IsEmpty() )
            return "null";

        return nlohmann::json( { { "type", "" }, { "net", utf8( net ) } } ).dump();
    }

    const SCH_SHEET_PATH& sheet = v->sheet;
    nlohmann::json        j;
    j["type"] = utf8( item->GetFriendlyName() );
    j["uuid"] = utf8( item->m_Uuid.AsString() );
    j["bbox"] = bboxJson( item->GetBoundingBox() );
    j["net"] = utf8( net );

    SCH_SYMBOL* symbol = dynamic_cast<SCH_SYMBOL*>( item );

    if( item->Type() == SCH_PIN_T || item->Type() == SCH_FIELD_T )
        symbol = dynamic_cast<SCH_SYMBOL*>( item->GetParentSymbol() );

    if( symbol )
        j["symbol"] = symbolJson( symbol, sheet );

    if( auto* pin = dynamic_cast<SCH_PIN*>( item ) )
    {
        j["pin"] = { { "number", utf8( pin->GetShownNumber() ) },
                     { "name", utf8( pin->GetShownName() ) },
                     { "type", utf8( pin->GetElectricalTypeName() ) } };

        if( std::optional<wxString> pinNet = pin->GetConnectionName( &sheet ) )
            j["net"] = utf8( *pinNet );
    }
    else if( auto* field = dynamic_cast<SCH_FIELD*>( item ) )
    {
        j["field"] = { { "name", utf8( field->GetName() ) },
                       { "text", utf8( field->GetShownText( &sheet, FOR_GUI ) ) } };
    }
    else if( auto* sheetItem = dynamic_cast<SCH_SHEET*>( item ) )
    {
        SCH_SHEET_PATH child = sheet;
        child.push_back( sheetItem );
        j["sheet"] = { { "path", utf8( child.Path().AsString() ) },
                       { "name", utf8( sheetItem->GetName() ) },
                       { "file", utf8( sheetItem->GetFileName() ) } };
    }
    else if( auto* text = dynamic_cast<SCH_TEXT*>( item ) )
    {
        j["text"] = utf8( text->GetShownText( &sheet, FOR_GUI ) );
    }

    return j.dump();
}


std::string SHAREDCOPPER::SchViewerHighlightNet( int aViewer, const std::string& aNet )
{
    SCH_VIEWER* v = viewer( aViewer );

    if( !v )
        return "{}";

    v->highlightNet = wxString::FromUTF8( aNet );
    v->highlightChain = nlohmann::json();
    applyHighlight( *v );

    const SCH_NETCHAIN* chain = aNet.empty() ? nullptr : v->sch->NetChains().GetNetChainForNet( v->highlightNet );
    return nlohmann::json( { { "chain", chain ? utf8( chain->GetName() ) : std::string() } } ).dump();
}


std::string SHAREDCOPPER::SchViewerHighlightChain( int aViewer, const std::string& aJson )
{
    SCH_VIEWER*          v = viewer( aViewer );
    const nlohmann::json in = nlohmann::json::parse( aJson, nullptr, false );
    const SCH_NETCHAIN*  chain = v && in.is_object() ? SchNetChainOf( *v->sch, in ) : nullptr;

    if( !chain )
        return R"({"ok":false,"error":"There is no such net chain anymore."})";

    v->highlightNet.clear();
    v->highlightChain = in;
    applyHighlight( *v );

    nlohmann::json nets = nlohmann::json::array(), ends = nlohmann::json::array();

    for( const wxString& net : chain->GetNets() )
    {
        if( SCH_NETCHAIN::IsPersistableNet( net ) )
            nets.push_back( utf8( net ) );
    }

    for( const auto& [i, uuid] : { std::pair( 0, chain->GetTerminalPinA() ), std::pair( 1, chain->GetTerminalPinB() ) } )
    {
        const std::optional<SCH_SHEET_PATH> path =
                v->sch->Hierarchy().GetSheetPathByKIIDPath( chain->GetTerminalPath( i ) );
        const SCH_ITEM* pin = path && path->LastScreen() ? path->LastScreen()->GetConnectivityItem( uuid ) : nullptr;

        if( pin )
            ends.push_back( { { "sheet", utf8( path->Path().AsString() ) }, { "bbox", bboxJson( pin->GetBoundingBox() ) } } );
    }

    nlohmann::json reply = { { "ok", true }, { "nets", nets }, { "ends", ends } };

    if( chain->GetColor() != KIGFX::COLOR4D::UNSPECIFIED )
        reply["color"] = utf8( chain->GetColor().ToCSSString() );

    return reply.dump();
}


std::string SHAREDCOPPER::SchViewerHighlight( int aViewer )
{
    SCH_VIEWER* v = viewer( aViewer );
    return nlohmann::json( { { "net", v ? utf8( v->highlightNet ) : std::string() } } ).dump();
}


std::string SHAREDCOPPER::SchFindSymbols( int aSchHandle, const std::string& aRefsJson )
{
    SCHEMATIC* sch = GetSchematic( aSchHandle );

    if( !sch )
        return "[]";

    nlohmann::json        refsJson = nlohmann::json::parse( aRefsJson, nullptr, false );
    std::set<std::string> refs;

    if( refsJson.is_array() )
    {
        for( const nlohmann::json& r : refsJson )
        {
            if( r.is_string() )
                refs.insert( r.get<std::string>() );
        }
    }

    nlohmann::json out = nlohmann::json::array();

    for( const SCH_SHEET_PATH& path : sch->BuildSheetListSortedByPageNumbers() )
    {
        std::vector<SCH_SYMBOL*> found;

        for( SCH_ITEM* item : path.LastScreen()->Items().OfType( SCH_SYMBOL_T ) )
        {
            auto* symbol = static_cast<SCH_SYMBOL*>( item );

            if( refs.contains( utf8( symbol->GetRef( &path, false ) ) ) )
                found.push_back( symbol );
        }

        // Stable order within a sheet (the item tree's order depends on its history)
        std::sort( found.begin(), found.end(),
                   [&]( SCH_SYMBOL* a, SCH_SYMBOL* b )
                   {
                       int ua = a->GetUnitSelection( &path ), ub = b->GetUnitSelection( &path );
                       return ua != ub ? ua < ub : a->m_Uuid < b->m_Uuid;
                   } );

        for( SCH_SYMBOL* symbol : found )
        {
            out.push_back( { { "ref", utf8( symbol->GetRef( &path, false ) ) },
                             { "uuid", utf8( symbol->m_Uuid.AsString() ) },
                             { "path", utf8( path.Path().AsString() ) },
                             { "unit", symbol->GetUnitSelection( &path ) },
                             { "bbox", bboxJson( symbol->GetBodyAndPinsBoundingBox() ) } } );
        }
    }

    return out.dump();
}


std::string SHAREDCOPPER::SchNetSheets( int aSchHandle, const std::string& aNet )
{
    SCHEMATIC* sch = GetSchematic( aSchHandle );
    nlohmann::json out = { { "net", aNet }, { "sheets", nlohmann::json::array() } };

    if( !sch || aNet.empty() )
        return out.dump();

    const SCH_CONNECTIVITY::NAVIGATION_QUERY query( *sch );
    std::set<KIID_PATH>                      paths = query.NetSheets( wxString::FromUTF8( aNet ) );

    // In hierarchy order
    for( const SCH_SHEET_PATH& path : sch->BuildSheetListSortedByPageNumbers() )
    {
        if( paths.contains( path.Path() ) )
            out["sheets"].push_back( utf8( path.Path().AsString() ) );
    }

    return out.dump();
}


void SHAREDCOPPER::SchViewerConfigure( int aViewer, const std::string& aJson )
{
    SCH_VIEWER* v = viewer( aViewer );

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

    if( j.contains( "antialias" ) && j["antialias"].is_string() )
    {
        std::string           aa = j["antialias"].get<std::string>();
        GAL_ANTIALIASING_MODE mode = aa == "none"   ? GAL_ANTIALIASING_MODE::AA_NONE
                                     : aa == "good" ? GAL_ANTIALIASING_MODE::AA_HIGHQUALITY
                                                    : GAL_ANTIALIASING_MODE::AA_FAST;

        if( v->cairo )
            v->cairo->SetAntialiasing( mode );
        else
            v->options.antialiasing_mode = mode;
    }

    bool redisplay = false;

    if( j.contains( "print" ) && j["print"].is_boolean() && j["print"].get<bool>() != v->printing )
    {
        v->printing = j["print"].get<bool>();
        applyRenderSettings( *v );
        redisplay = true;
    }

    if( j.contains( "theme" ) && j["theme"].is_string() )
    {
        const std::string theme = j["theme"].get<std::string>();

        if( theme != v->theme )
        {
            v->theme = theme;
            applyRenderSettings( *v );
            redisplay = true;
        }
    }

    // (SCH_EDITOR_CONTROL's toggles, from ToggleHiddenPins() to TogglePinAltIcons(): the painter and the selection read
    // the settings)
    if( EESCHEMA_SETTINGS* cfg = v->sch ? GetAppSettings<EESCHEMA_SETTINGS>( "eeschema" ) : nullptr )
    {
        auto show = [&]( const char* aKey, bool& aSetting )
        {
            if( !j.contains( aKey ) || !j[aKey].is_boolean() || j[aKey].get<bool>() == aSetting )
                return;

            aSetting = j[aKey].get<bool>();
            applyRenderSettings( *v );
            v->view->UpdateAllItems( KIGFX::ALL );
        };

        show( "hiddenPins", cfg->m_Appearance.show_hidden_pins );
        show( "hiddenFields", cfg->m_Appearance.show_hidden_fields );
        show( "directiveLabels", cfg->m_Appearance.show_directive_labels );
        show( "pinAltIcons", cfg->m_Appearance.show_pin_alt_icons );
        // (print mode keeps the setting aside)
        show( "simExclusions", v->markSimExclusions ? *v->markSimExclusions : cfg->m_Appearance.mark_sim_exclusions );

        cfg->m_Appearance.show_erc_errors = j.value( "ercErrors", cfg->m_Appearance.show_erc_errors );
        cfg->m_Appearance.show_erc_warnings = j.value( "ercWarnings", cfg->m_Appearance.show_erc_warnings );
        cfg->m_Appearance.show_erc_exclusions = j.value( "ercExclusions", cfg->m_Appearance.show_erc_exclusions );
        showMarkers( *v );
    }

    if( j.contains( "drawingSheet" ) && j["drawingSheet"].is_boolean() )
    {
        v->showSheet = j["drawingSheet"].get<bool>();
        v->view->SetLayerVisible( LAYER_DRAWINGSHEET, v->showSheet && v->sch );
    }

    if( j.contains( "decoupling" ) && j["decoupling"].is_boolean() )
    {
        v->showDecoupling = j["decoupling"].get<bool>();
        v->view->SetLayerVisible( SHAREDCOPPER::DECOUPLING_LAYER, v->showDecoupling );
    }

    // What items draw changed (print mode or theme): draw them again, keeping the camera
    if( redisplay )
    {
        VECTOR2D center = v->view->GetCenter();
        double   scale = v->view->GetScale();

        if( v->sch )
            displaySheet( *v, v->sheet );
        else if( !v->suspended )
            displaySymbol( *v );

        v->view->SetScale( scale );
        v->view->SetCenter( center );
        v->view->MarkGeometryDirty();
    }

    v->view->MarkDirty();
}


int SHAREDCOPPER::SymViewerCreate( int aLib, int aWidth, int aHeight, int aCanvasKey )
{
    if( !SymLibOpen( aLib ) || aWidth <= 0 || aHeight <= 0 )
        return 0;

    auto v = std::make_unique<SCH_VIEWER>();
    v->symLib = aLib;

    if( !createCanvas( v.get(), aWidth, aHeight, aCanvasKey ) )
        return 0;

    // Items belong to one view at a time
    SymViewerFreeAllOf( aLib );
    createView( v.get() );
    // The grid as eeschema draws it by default (dots), which the GAL has only once it is told of its options
    v->options.m_axesEnabled = true;
    v->options.NotifyChanged();
    v->gal->SetGridVisibility( true );

    if( v->gpu )
        v->gpu->SetDrawGrid( true );

    int         handle = g_nextViewer++;
    SCH_VIEWER& ref = *v;
    g_viewers[handle] = std::move( v );

    SymToolsViewAttached( aLib, ref.view.get() );
    displaySymbol( ref );
    SchViewerZoomFit( handle );
    return handle;
}


void SHAREDCOPPER::SymViewerFreeAllOf( int aLib )
{
    std::erase_if( g_viewers, [&]( const auto& kv ) { return kv.second->symLib == aLib && !kv.second->sch; } );
}


bool SHAREDCOPPER::SymViewerShow( int aViewer, const std::string& aKiid, int aUnit, int aBodyStyle )
{
    SCH_VIEWER* v = viewer( aViewer );

    if( !v || v->sch )
        return false;

    const KIID  id = aKiid.empty() ? niluuid : KIID( wxString::FromUTF8( aKiid ) );
    LIB_SYMBOL* symbol = SymLibSymbol( v->symLib, id );

    if( !symbol && !aKiid.empty() )
        return false;

    SymToolsLeave( v->symLib );

    const bool another = id != v->symbol;
    v->symbol = id;
    v->unit = std::clamp( aUnit, 1, symbol ? std::max( 1, symbol->GetUnitCount() ) : 1 );
    v->bodyStyle = std::clamp( aBodyStyle, 1, symbol ? std::max( 1, symbol->GetBodyStyleCount() ) : 1 );
    displaySymbol( *v );

    if( another )
        SchViewerZoomFit( aViewer );

    return true;
}


std::string SHAREDCOPPER::SymViewerShown( int aViewer )
{
    SCH_VIEWER* v = viewer( aViewer );

    if( !v || v->sch )
        return "null";

    return nlohmann::json( { { "kiid", v->symbol == niluuid ? std::string() : utf8( v->symbol.AsString() ) },
                             { "unit", v->unit },
                             { "bodyStyle", v->bodyStyle } } )
            .dump();
}


void SHAREDCOPPER::SymViewerSetDisplay( int aViewer, const std::string& aJson )
{
    SCH_VIEWER*    v = viewer( aViewer );
    nlohmann::json j = nlohmann::json::parse( aJson, nullptr, false );

    if( !v || v->sch || !j.is_object() )
        return;

    v->showPinTypes = j.value( "pinTypes", v->showPinTypes );
    v->showHiddenPins = j.value( "hiddenPins", v->showHiddenPins );
    v->showHiddenFields = j.value( "hiddenFields", v->showHiddenFields );
    v->showPinAltIcons = j.value( "pinAltIcons", v->showPinAltIcons );
    v->dimDerived = j.value( "dimDerived", v->dimDerived );

    if( !v->suspended )
        displaySymbol( *v );
}


void SHAREDCOPPER::SymViewerSuspend( int aLib )
{
    for( auto& [handle, v] : g_viewers )
    {
        if( !v->sch && v->symLib == aLib && v->suspended++ == 0 )
        {
            SymToolsSuspend( aLib );
            v->view->Clear();
        }
    }
}


void SHAREDCOPPER::SymViewerResume( int aLib )
{
    for( auto& [handle, v] : g_viewers )
    {
        if( v->sch || v->symLib != aLib || v->suspended == 0 || --v->suspended > 0 )
            continue;

        // An edit can take the unit or the body style shown away
        if( LIB_SYMBOL* symbol = SymLibSymbol( aLib, v->symbol ) )
        {
            v->unit = std::clamp( v->unit, 1, std::max( 1, symbol->GetUnitCount() ) );
            v->bodyStyle = std::clamp( v->bodyStyle, 1, std::max( 1, symbol->GetBodyStyleCount() ) );
        }

        displaySymbol( *v );
        SymToolsResume( aLib );
    }
}


SHAREDCOPPER::SYM_VIEW_STATE SHAREDCOPPER::SymViewerState( int aLib )
{
    for( auto& [handle, v] : g_viewers )
    {
        if( !v->sch && v->symLib == aLib )
        {
            return { SymLibSymbol( aLib, v->symbol ), v->unit, v->bodyStyle, v->showHiddenPins,
                     v->showHiddenFields };
        }
    }

    return {};
}


void SHAREDCOPPER::SymViewerRedraw( int aLib )
{
    for( auto& [handle, v] : g_viewers )
    {
        if( !v->sch && v->symLib == aLib && !v->suspended )
            displaySymbol( *v );
    }
}


void SHAREDCOPPER::SymViewerRefresh( int aLib )
{
    for( auto& [handle, v] : g_viewers )
    {
        if( !v->sch && v->symLib == aLib )
            v->view->MarkDirty();
    }
}
