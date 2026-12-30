/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper Gerber viewer: the canvas (see gerber_viewer.h). The set-up follows GERBVIEW_DRAW_PANEL_GAL's (layer
 * targets, order, and active layer), GERBVIEW_FRAME's (UpdateXORLayers(), SetElementVisibility()), and
 * GERBVIEW_CONTROL's (highlights); comparing uses gerbview's own gerber_to_polyset.cpp and gerber_diff.cpp.
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "gerber_viewer.h"
#include "buffer_gal.h"
#include "color_themes.h"
#include "gerber_doc.h"
#include "gpu_canvas.h"

#include <base_units.h>
#include <gerber_diff.h>
#include <gerber_draw_item.h>
#include <gerber_file_image.h>
#include <gerber_to_png.h>
#include <gerber_to_polyset.h>
#include <gerbview_painter.h>
#include <gerbview_settings.h>
#include <layer_ids.h>
#include <pgm_base.h>
#include <preview_items/ruler_item.h>
#include <preview_items/two_point_geom_manager.h>
#include <settings/color_settings.h>
#include <settings/settings_manager.h>
#include <tool/pointer_reach.h>
#include <view/view.h>
#include <zoom_defines.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <memory>
#include <optional>
#include <set>
#include <vector>

using namespace KIGFX;
using json = nlohmann::json;
using SHAREDCOPPER::OPEN_LAYER;
using SHAREDCOPPER::GERBER_NM_PER_IU;

namespace
{
using CLOCK = std::chrono::steady_clock;

double msSince( CLOCK::time_point aStart )
{
    return std::chrono::duration<double, std::milli>( CLOCK::now() - aStart ).count();
}

/// GERBVIEW_DRAW_PANEL_GAL's: the canvas's unit (10 nm) in inches
constexpr double GERBER_WORLD_UNIT = 1.0 / 1e5 / 25.4;

/// How far from the pointer an item is still pointed at, and a point still snapped to
constexpr double PICK_PIXELS = 4;
constexpr double SNAP_PIXELS = 10;

/// A center counts as this much of its distance: pointing at a pad or a hole means its center, also when a line's end
/// is a little nearer to the pointer.
constexpr double CENTER_WEIGHT = 0.6;

/// What differs between two layers: a layer that a Gerber viewer has no other use for, behind the overlays
constexpr int COMPARE_LAYER = LAYER_DRAWINGSHEET;

GERBVIEW_SETTINGS* config()
{
    return Pgm().GetSettingsManager().GetAppSettings<GERBVIEW_SETTINGS>( "gerbview" );
}


/// The colors GERBVIEW_RENDER_SETTINGS works out itself, which its update() writes over: a highlighted item keeps its
/// layer's color, and the others fade into the canvas.
struct SETTINGS_COLORS : public GERBVIEW_RENDER_SETTINGS
{
    using MAP = std::map<int, COLOR4D> RENDER_SETTINGS::*;

    static MAP Normal() { return &SETTINGS_COLORS::m_layerColors; }
    static MAP Selected() { return &SETTINGS_COLORS::m_layerColorsSel; }
    static MAP Dark() { return &SETTINGS_COLORS::m_layerColorsDark; }
    static MAP Inactive() { return &SETTINGS_COLORS::m_hiContrastColor; }

    static void Update( GERBVIEW_RENDER_SETTINGS& aSettings ) { ( aSettings.*( &SETTINGS_COLORS::update ) )(); }
};


COLOR4D faded( const COLOR4D& aColor, const COLOR4D& aBackground, double aKeep )
{
    // (COLOR4D::Mix() keeps the color's alpha)
    return COLOR4D( aColor.r * aKeep + aBackground.r * ( 1 - aKeep ), aColor.g * aKeep + aBackground.g * ( 1 - aKeep ),
                    aColor.b * aKeep + aBackground.b * ( 1 - aKeep ), aColor.a );
}


/// The outline of the item someone chose, a few pixels wide at any zoom
class OUTLINE_ITEM : public VIEW_ITEM
{
public:
    OUTLINE_ITEM( SHAPE_POLY_SET aShape, const COLOR4D& aColor ) :
            m_shape( std::move( aShape ) ),
            m_color( aColor )
    {
    }

    wxString         GetClass() const override { return wxT( "OUTLINE_ITEM" ); }
    std::vector<int> ViewGetLayers() const override { return { LAYER_SELECT_OVERLAY }; }

    const BOX2I ViewBBox() const override
    {
        BOX2I all;
        all.SetMaximum();
        return all;
    }

    void ViewDraw( int, VIEW* aView ) const override
    {
        GAL* gal = aView->GetGAL();

        gal->SetIsFill( false );
        gal->SetIsStroke( true );
        gal->SetStrokeColor( m_color );
        gal->SetLineWidth( aView->ToWorld( 2.0 ) );

        for( int i = 0; i < m_shape.OutlineCount(); ++i )
        {
            gal->DrawPolyline( m_shape.COutline( i ) );

            for( int h = 0; h < m_shape.HoleCount( i ); ++h )
                gal->DrawPolyline( m_shape.CHole( i, h ) );
        }
    }

private:
    SHAPE_POLY_SET m_shape;
    COLOR4D        m_color;
};


/// What two layers share, and what only one of them has
class COMPARE_ITEM : public VIEW_ITEM
{
public:
    COMPARE_ITEM( GERBER_DIFF_RESULT aResult, bool aLight ) :
            m_result( std::move( aResult ) ),
            m_light( aLight )
    {
        for( SHAPE_POLY_SET* part : { &m_result.overlap, &m_result.additions, &m_result.removals } )
            part->CacheTriangulation( false );
    }

    void SetLight( bool aLight ) { m_light = aLight; }

    wxString         GetClass() const override { return wxT( "COMPARE_ITEM" ); }
    std::vector<int> ViewGetLayers() const override { return { COMPARE_LAYER }; }

    const BOX2I ViewBBox() const override
    {
        BOX2I bbox;

        for( const SHAPE_POLY_SET* part : { &m_result.overlap, &m_result.additions, &m_result.removals } )
        {
            if( part->OutlineCount() )
                bbox.Merge( part->BBox() );
        }

        return bbox;
    }

    void ViewDraw( int, VIEW* aView ) const override
    {
        GAL* gal = aView->GetGAL();

        auto fill = [&]( const SHAPE_POLY_SET& aPart, const COLOR4D& aColor )
        {
            if( !aPart.OutlineCount() )
                return;

            gal->SetIsFill( true );
            gal->SetIsStroke( false );
            gal->SetFillColor( aColor );
            gal->SetStrokeColor( aColor );
            gal->DrawPolygon( aPart );
        };

        fill( m_result.overlap, m_light ? COLOR4D( 0.72, 0.72, 0.70, 1 ) : COLOR4D( 0.36, 0.39, 0.43, 1 ) );
        fill( m_result.removals, m_light ? COLOR4D( 0.83, 0.18, 0.18, 1 ) : COLOR4D( 1.0, 0.36, 0.36, 1 ) );
        fill( m_result.additions, m_light ? COLOR4D( 0.10, 0.56, 0.24, 1 ) : COLOR4D( 0.29, 0.87, 0.47, 1 ) );
    }

private:
    GERBER_DIFF_RESULT m_result;
    bool               m_light;
};


struct GERBER_VIEWER : public SHAREDCOPPER::GERBER_OBSERVER
{
    int                 handle = 0;
    GAL_DISPLAY_OPTIONS options;

    // Declared before the view and painter, which use the GAL until they go
    std::unique_ptr<SHAREDCOPPER::GPU_CANVAS>       gpu;
    std::unique_ptr<SHAREDCOPPER::CAIRO_BUFFER_GAL> cairo;
    GAL*                                            gal = nullptr;

    std::unique_ptr<GERBVIEW_PAINTER> painter;
    std::unique_ptr<VIEW>             view;

    // On the overlay, and what differs
    PREVIEW::TWO_POINT_GEOMETRY_MANAGER   rulerPoints;
    std::unique_ptr<PREVIEW::RULER_ITEM>  ruler;
    std::unique_ptr<OUTLINE_ITEM>         outline;
    int                                   outlineLayer = 0;
    int                                   outlineIndex = 0;
    std::unique_ptr<COMPARE_ITEM>         compare;
    int                                   compareFrom = 0;
    int                                   compareTo = 0;

    std::string            theme = "dark";
    bool                   light = false;             ///< whether the theme is
    std::optional<COLOR4D> background;
    double                 opacity = 1;
    bool                   dcodes = false;
    bool                   xorMode = false;
    int                    active = 0;                ///< a layer's id, or 0
    std::string            inactive = "normal";
    json                   highlight;

    double updateMs = 0;
    double drawMs = 0;
    double totalMs = 0;
    int    frames = 0;

    ~GERBER_VIEWER() override
    {
        SHAREDCOPPER::SetGerberObserver( nullptr );

        // The items belong to the files, which outlive the view
        if( view )
            view->Clear();
    }

    int target() const { return gpu ? TARGET_CACHED : TARGET_NONCACHED; }

    bool overlayShown() const { return ruler || outline; }

    COLOR4D canvasColor() const
    {
        return background ? *background : SHAREDCOPPER::PcbColorSettings( theme )->GetColor( LAYER_PCB_BACKGROUND );
    }

    OPEN_LAYER* activeLayer() const { return active ? SHAREDCOPPER::GerberLayer( active ) : nullptr; }

    /// Every layer's color, and the colors made from it
    void applyColors()
    {
        GERBVIEW_RENDER_SETTINGS& settings = *painter->GetSettings();
        const COLOR4D             canvas = canvasColor();

        settings.LoadColors( SHAREDCOPPER::PcbColorSettings( theme ) );

        std::map<int, COLOR4D>& normal = settings.*SETTINGS_COLORS::Normal();

        normal[LAYER_PCB_BACKGROUND] = canvas;
        normal[LAYER_GERBVIEW_BACKGROUND] = canvas;
        normal[LAYER_DCODES] = light ? COLOR4D( 0.1, 0.1, 0.1, 1 ) : COLOR4D( 1, 1, 1, 1 );
        normal[LAYER_NEGATIVE_OBJECTS] = light ? COLOR4D( 0.55, 0.45, 0.75, 1 ) : COLOR4D( 0.62, 0.52, 0.85, 1 );
        normal[LAYER_AUX_ITEMS] = light ? COLOR4D( 0.08, 0.08, 0.08, 1 ) : COLOR4D( 1, 1, 1, 1 );

        for( const auto& layer : SHAREDCOPPER::GerberLayers() )
        {
            COLOR4D color = SHAREDCOPPER::GerberLayerColor( *layer, theme );
            color.a *= opacity;
            normal[GERBER_DRAW_LAYER( layer->slot )] = color;
        }

        SETTINGS_COLORS::Update( settings );

        for( const auto& layer : SHAREDCOPPER::GerberLayers() )
        {
            const int     id = GERBER_DRAW_LAYER( layer->slot );
            const COLOR4D color = normal[id];

            ( settings.*SETTINGS_COLORS::Selected() )[id] = color;
            ( settings.*SETTINGS_COLORS::Dark() )[id] = faded( color, canvas, 0.22 );
            ( settings.*SETTINGS_COLORS::Inactive() )[id] = faded( color, canvas, 0.28 );
        }

        gal->SetClearColor( canvas );
    }

    /// Which layers are drawn, and as what
    void applyLayers()
    {
        GERBVIEW_RENDER_SETTINGS& settings = *painter->GetSettings();
        const OPEN_LAYER*       top = activeLayer();
        const bool                only = top && inactive == "hidden";
        int                       last = -1;

        for( const auto& layer : SHAREDCOPPER::GerberLayers() )
        {
            if( !layer->image )     // (being closed)
                continue;

            const int  id = GERBER_DRAW_LAYER( layer->slot );
            const bool shown = !compare && layer->visible && ( !only || layer.get() == top );

            view->SetLayerVisible( id, shown );
            view->SetLayerVisible( GERBER_DCODE_LAYER( id ), shown && dcodes );
            view->SetLayerHasNegatives( id, layer->image->HasNegativeItems() );

            // The one at the bottom isn't taken from the canvas (UpdateXORLayers())
            if( shown && ( last < 0 || layer.get() != top ) )
                last = id;
        }

        for( const auto& layer : SHAREDCOPPER::GerberLayers() )
        {
            const int id = GERBER_DRAW_LAYER( layer->slot );
            view->SetLayerDiff( id, xorMode && id != last );
        }

        view->SetLayerVisible( COMPARE_LAYER, compare != nullptr );

        settings.ClearHighContrastLayers();

        if( top )
        {
            settings.SetLayerIsHighContrast( GERBER_DRAW_LAYER( top->slot ) );
            settings.SetLayerIsHighContrast( GERBER_DCODE_LAYER( GERBER_DRAW_LAYER( top->slot ) ) );
        }

        settings.SetContrastMode( top && inactive == "dimmed" ? GBR_INACTIVE_LAYER_MODE::DIMMED
                                                             : GBR_INACTIVE_LAYER_MODE::NORMAL );
        settings.SetHighlight( highlight.is_object() );
    }

    /// GERBVIEW_DRAW_PANEL_GAL::SetTopLayer(), with our order of the layers
    void applyOrder()
    {
        const auto& layers = SHAREDCOPPER::GerberLayers();

        view->ClearTopLayers();

        for( size_t i = 0; i < layers.size(); ++i )
        {
            const int id = GERBER_DRAW_LAYER( layers[i]->slot );
            view->SetLayerOrder( GERBER_DCODE_LAYER( id ), GERBER_DRAW_LAYER( int( 2 * i ) ), false );
            view->SetLayerOrder( id, GERBER_DRAW_LAYER( int( 2 * i ) + 1 ), false );
        }

        if( const OPEN_LAYER* top = activeLayer() )
        {
            view->SetTopLayer( GERBER_DRAW_LAYER( top->slot ) );
            view->SetTopLayer( GERBER_DCODE_LAYER( GERBER_DRAW_LAYER( top->slot ) ) );
        }

        view->SetTopLayer( LAYER_SELECT_OVERLAY );
        view->SetTopLayer( LAYER_GP_OVERLAY );
        view->UpdateAllLayersOrder();
    }

    /// Layers that cancel out are drawn anew each frame (UpdateXORLayers())
    void applyTargets()
    {
        for( int i = 0; i < GERBER_DRAWLAYERS_COUNT; ++i )
        {
            view->SetLayerTarget( GERBER_DRAW_LAYER( i ),
                                  static_cast<RENDER_TARGET>( xorMode ? int( TARGET_NONCACHED ) : target() ) );
        }

        view->RecacheAllItems();
    }

    void setHighlighted( OPEN_LAYER& aLayer )
    {
        for( GERBER_DRAW_ITEM* item : aLayer.image->GetItems() )
        {
            if( SHAREDCOPPER::GerberItemMatches( aLayer, item, highlight ) )
                item->SetSelected();
            else
                item->ClearSelected();
        }
    }

    void recolor()
    {
        view->UpdateAllItems( KIGFX::COLOR );
        view->MarkDirty();
    }

    void redraw()
    {
        view->UpdateAllItems( KIGFX::ALL );
        view->MarkDirty();
        view->MarkGeometryDirty();
    }

    void dropOutline()
    {
        if( outline )
            view->Remove( outline.get() );

        outline.reset();
        outlineLayer = 0;
        view->MarkTargetDirty( TARGET_OVERLAY );
    }

    void dropCompare()
    {
        if( !compare )
            return;

        view->Remove( compare.get() );
        compare.reset();
        compareFrom = compareTo = 0;
    }

    void drawOutline( int aLayer, int aIndex )
    {
        dropOutline();

        OPEN_LAYER* layer = SHAREDCOPPER::GerberLayer( aLayer );

        if( !layer || aIndex < 0 || aIndex >= layer->image->GetItemsCount() )
            return;

        outlineLayer = aLayer;
        outlineIndex = aIndex;

        // (A region with holes comes as one outline that runs in and out of them: the runs aren't edges)
        SHAPE_POLY_SET shape = SHAREDCOPPER::GerberItemPolygon( layer->image->GetItems()[aIndex] );
        shape.Simplify();

        outline = std::make_unique<OUTLINE_ITEM>( std::move( shape ),
                                                  light ? COLOR4D( 0.05, 0.05, 0.05, 1 ) : COLOR4D( 1, 1, 1, 1 ) );
        view->Add( outline.get() );
    }

    void addItems( OPEN_LAYER& aLayer )
    {
        setHighlighted( aLayer );

        std::vector<VIEW_ITEM*> items( aLayer.image->GetItems().begin(), aLayer.image->GetItems().end() );
        view->AddBatch( items );
    }

    // GERBER_OBSERVER

    void LayerAdded( OPEN_LAYER& aLayer ) override
    {
        applyColors();
        addItems( aLayer );
        applyOrder();
        applyLayers();
        view->MarkDirty();
    }

    void LayerRemoving( OPEN_LAYER& aLayer ) override
    {
        if( outlineLayer == aLayer.id )
            dropOutline();

        if( compareFrom == aLayer.id || compareTo == aLayer.id )
        {
            dropCompare();
            applyLayers();
        }

        // Back to front, as they are deleted
        for( auto it = aLayer.image->GetItems().rbegin(); it != aLayer.image->GetItems().rend(); ++it )
            view->Remove( *it );

        view->MarkDirty();
    }

    void LayerPlaced( OPEN_LAYER& aLayer ) override
    {
        for( GERBER_DRAW_ITEM* item : aLayer.image->GetItems() )
            view->Update( item, KIGFX::GEOMETRY );

        if( outlineLayer == aLayer.id )
            drawOutline( outlineLayer, outlineIndex );

        view->MarkDirty();
    }

    void LayerLooksChanged( OPEN_LAYER& ) override
    {
        applyColors();
        applyLayers();
        recolor();
    }

    void OrderChanged() override
    {
        // (A layer that was closed may have been the active one)
        applyOrder();
        applyLayers();
        view->MarkDirty();
        view->MarkGeometryDirty();
    }
};

std::unique_ptr<GERBER_VIEWER> g_viewer;
int                            g_nextViewer = 1;
std::string                    g_lastGpuError;


GERBER_VIEWER* viewer( int aHandle )
{
    return g_viewer && g_viewer->handle == aHandle ? g_viewer.get() : nullptr;
}


double nmPerPixel( const GERBER_VIEWER& aViewer )
{
    return GERBER_NM_PER_IU / ( aViewer.gal->GetScreenDPI() * GERBER_WORLD_UNIT * aViewer.view->GetScale() );
}


double screenScaleFor( const GERBER_VIEWER& aViewer, double aNmPerPixel )
{
    return GERBER_NM_PER_IU / ( aNmPerPixel * aViewer.gal->GetScreenDPI() * GERBER_WORLD_UNIT );
}


json point( const VECTOR2D& aAt )
{
    return { aAt.x * GERBER_NM_PER_IU, aAt.y * GERBER_NM_PER_IU };
}


std::optional<VECTOR2I> pointOf( const json& aValue )
{
    if( !aValue.is_array() || aValue.size() != 2 || !aValue[0].is_number() || !aValue[1].is_number() )
        return std::nullopt;

    return VECTOR2I( KiROUND( aValue[0].get<double>() / GERBER_NM_PER_IU ),
                     KiROUND( aValue[1].get<double>() / GERBER_NM_PER_IU ) );
}


/// The items drawn near a point, by layer: as they're drawn, top layer first
std::vector<std::pair<OPEN_LAYER*, std::vector<int>>> itemsNear( GERBER_VIEWER& aViewer, const VECTOR2I& aAt,
                                                                    int aRadius )
{
    // (What moved since the last frame is found where it is now)
    if( aViewer.view->HasPendingItemUpdates() )
        aViewer.view->UpdateItems();

    std::vector<VIEW::LAYER_ITEM_PAIR> found;
    aViewer.view->Query( BOX2I( aAt - VECTOR2I( aRadius, aRadius ), VECTOR2I( 2 * aRadius + 1, 2 * aRadius + 1 ) ),
                         found );

    std::vector<std::pair<OPEN_LAYER*, std::vector<int>>> out;
    std::map<int, std::set<GERBER_DRAW_ITEM*>>              bySlot;

    for( const auto& [item, layerId] : found )
    {
        const int slot = GERBER_DRAW_LAYER_INDEX( layerId );

        if( slot < 0 || slot >= GERBER_DRAWLAYERS_COUNT )
            continue;

        if( auto* drawn = dynamic_cast<GERBER_DRAW_ITEM*>( item ) )
            bySlot[slot].insert( drawn );
    }

    std::vector<OPEN_LAYER*> layers;

    for( const auto& layer : SHAREDCOPPER::GerberLayers() )
        layers.push_back( layer.get() );

    if( OPEN_LAYER* top = aViewer.activeLayer() )
        std::stable_partition( layers.begin(), layers.end(), [&]( OPEN_LAYER* l ) { return l == top; } );

    for( OPEN_LAYER* layer : layers )
    {
        auto it = bySlot.find( layer->slot );

        if( it == bySlot.end() )
            continue;

        std::vector<int>         indexes;
        const GERBER_DRAW_ITEMS& items = layer->image->GetItems();

        for( size_t i = 0; i < items.size() && indexes.size() < it->second.size(); ++i )
        {
            if( it->second.contains( items[i] ) )
                indexes.push_back( int( i ) );
        }

        out.emplace_back( layer, std::move( indexes ) );
    }

    return out;
}


bool createCanvas( GERBER_VIEWER& aViewer, int aWidth, int aHeight, int aCanvasKey )
{
    aViewer.options.antialiasing_mode = GAL_ANTIALIASING_MODE::AA_FAST;

    if( aCanvasKey > 0 )
    {
        g_lastGpuError.clear();
        aViewer.gpu = SHAREDCOPPER::GPU_CANVAS::Create( aViewer.options, aWidth, aHeight, aCanvasKey, g_lastGpuError );

        if( !aViewer.gpu )
            return false;

        aViewer.gal = aViewer.gpu->Gal();
    }
    else
    {
        aViewer.cairo = std::make_unique<SHAREDCOPPER::CAIRO_BUFFER_GAL>( aViewer.options, aWidth, aHeight );
        aViewer.gal = aViewer.cairo.get();
    }

    return true;
}


/// GERBVIEW_DRAW_PANEL_GAL's constructor and setDefaultLayerDeps(), without the wx canvas
void createView( GERBER_VIEWER& aViewer )
{
    aViewer.view = std::make_unique<VIEW>();
    VIEW& view = *aViewer.view;

    view.SetGAL( aViewer.gal );
    aViewer.gal->SetWorldUnitLength( GERBER_WORLD_UNIT );
    aViewer.gal->SetGridVisibility( false );

    aViewer.painter = std::make_unique<GERBVIEW_PAINTER>( aViewer.gal );
    view.SetPainter( aViewer.painter.get() );
    view.SetScaleLimits( ZOOM_MAX_LIMIT_GERBVIEW, ZOOM_MIN_LIMIT_GERBVIEW );
    view.SetMirror( false, false );

    for( int i = 0; i < VIEW::VIEW_MAX_LAYERS; ++i )
        view.SetLayerTarget( i, static_cast<RENDER_TARGET>( aViewer.target() ) );

    for( int layer : { int( LAYER_DCODES ), int( LAYER_NEGATIVE_OBJECTS ), int( LAYER_GERBVIEW_GRID ),
                       int( LAYER_GERBVIEW_AXES ), int( LAYER_GERBVIEW_BACKGROUND ), int( LAYER_DRAWINGSHEET ),
                       int( LAYER_SELECT_OVERLAY ), int( LAYER_GP_OVERLAY ) } )
        view.SetLayerDisplayOnly( layer );

    view.SetLayerTarget( LAYER_SELECT_OVERLAY, TARGET_OVERLAY );
    view.SetLayerTarget( LAYER_GP_OVERLAY, TARGET_OVERLAY );
}
} // namespace


int SHAREDCOPPER::GerberViewerCreate( int aWidth, int aHeight, int aCanvasKey )
{
    if( aWidth <= 0 || aHeight <= 0 )
        return 0;

    auto made = std::make_unique<GERBER_VIEWER>();

    if( !createCanvas( *made, aWidth, aHeight, aCanvasKey ) )
        return 0;

    // Items belong to one view at a time
    g_viewer.reset();
    createView( *made );

    made->handle = g_nextViewer++;
    g_viewer = std::move( made );

    GERBER_VIEWER& v = *g_viewer;
    v.applyColors();

    for( const auto& layer : GerberLayers() )
        v.addItems( *layer );

    v.applyOrder();
    v.applyLayers();
    SetGerberObserver( &v );
    GerberViewerZoomFit( v.handle );
    return v.handle;
}


std::string SHAREDCOPPER::GerberViewerGpuError()
{
    return g_lastGpuError;
}


std::string SHAREDCOPPER::GerberViewerBackend( int aViewer )
{
    GERBER_VIEWER* v = viewer( aViewer );

    if( !v )
        return "";

    if( !v->gpu )
        return "cairo";

    return v->gpu->IsLost() ? "webgpu-lost" : "webgpu";
}


void SHAREDCOPPER::GerberViewerFree( int aViewer )
{
    if( viewer( aViewer ) )
        g_viewer.reset();
}


void SHAREDCOPPER::GerberViewerResize( int aViewer, int aWidth, int aHeight )
{
    GERBER_VIEWER* v = viewer( aViewer );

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


void SHAREDCOPPER::GerberViewerZoomFit( int aViewer )
{
    GERBER_VIEWER* v = viewer( aViewer );

    if( !v )
        return;

    BOX2I bbox;
    bool  any = false;

    auto merge = [&]( const BOX2I& aBox )
    {
        bbox = any ? BOX2I( bbox.Merge( aBox ) ) : aBox;
        any = true;
    };

    for( bool shown : { true, false } )
    {
        for( const auto& layer : GerberLayers() )
        {
            if( !any || shown )
            {
                if( layer->image->GetItemsCount() && ( !shown || layer->visible ) )
                    merge( CalculateGerberBoundingBox( layer->image ) );
            }
        }
    }

    // Nothing open, or nothing in it: about the size of a small board
    if( !any || ( bbox.GetWidth() <= 0 && bbox.GetHeight() <= 0 ) )
    {
        const VECTOR2I center = any ? bbox.Centre() : VECTOR2I( gerbIUScale.mmToIU( 50 ), -gerbIUScale.mmToIU( 40 ) );
        const VECTOR2I size( gerbIUScale.mmToIU( 100 ), gerbIUScale.mmToIU( 80 ) );
        bbox = BOX2I( center - size / 2, size );
    }

    const VECTOR2I screen = v->gal->GetScreenPixelSize();
    const double   pxPerIu = 0.95 * std::min( screen.x / std::max<double>( bbox.GetWidth(), 1 ),
                                             screen.y / std::max<double>( bbox.GetHeight(), 1 ) );

    v->view->SetScale( screenScaleFor( *v, GERBER_NM_PER_IU / pxPerIu ) );
    v->view->SetCenter( VECTOR2D( bbox.Centre() ) );
}


void SHAREDCOPPER::GerberViewerPan( int aViewer, double aDx, double aDy )
{
    if( GERBER_VIEWER* v = viewer( aViewer ) )
        v->view->SetCenter( v->view->GetCenter() - v->view->ToWorld( VECTOR2D( aDx, aDy ), false ) );
}


void SHAREDCOPPER::GerberViewerZoom( int aViewer, double aFactor, double aSx, double aSy )
{
    GERBER_VIEWER* v = viewer( aViewer );

    if( v && aFactor > 0 )
        v->view->SetScale( v->view->GetScale() * aFactor, v->view->ToWorld( VECTOR2D( aSx, aSy ) ) );
}


void SHAREDCOPPER::GerberViewerSetViewport( int aViewer, double aX0, double aY0, double aNmPerPixel )
{
    GERBER_VIEWER* v = viewer( aViewer );

    if( !v || !( aNmPerPixel > 0 ) )
        return;

    const VECTOR2I screen = v->gal->GetScreenPixelSize();
    v->view->SetScale( screenScaleFor( *v, aNmPerPixel ) );
    v->view->SetCenter( VECTOR2D( ( aX0 + screen.x * aNmPerPixel / 2.0 ) / GERBER_NM_PER_IU,
                                  ( aY0 + screen.y * aNmPerPixel / 2.0 ) / GERBER_NM_PER_IU ) );
}


std::string SHAREDCOPPER::GerberViewerCamera( int aViewer )
{
    GERBER_VIEWER* v = viewer( aViewer );

    if( !v )
        return "null";

    return json( { { "centerX", v->view->GetCenter().x * GERBER_NM_PER_IU },
                   { "centerY", v->view->GetCenter().y * GERBER_NM_PER_IU },
                   { "scale", v->view->GetScale() },
                   { "nmPerPixel", nmPerPixel( *v ) },
                   { "width", v->gal->GetScreenPixelSize().x },
                   { "height", v->gal->GetScreenPixelSize().y },
                   { "mirrored", v->view->IsMirroredX() } } )
            .dump();
}


bool SHAREDCOPPER::GerberViewerRender( int aViewer, bool aForce )
{
    GERBER_VIEWER* v = viewer( aViewer );

    if( !v || ( !aForce && !v->view->IsDirty() && !v->view->HasPendingItemUpdates() ) )
        return false;

    GERBVIEW_RENDER_SETTINGS* settings = v->painter->GetSettings();
    const COLOR4D             background = v->canvasColor();
    auto                      start = CLOCK::now();

    if( v->gpu )
    {
        // The ruler and the outline have widths in pixels
        if( v->overlayShown() )
            v->view->MarkTargetDirty( TARGET_OVERLAY );

        if( !v->gpu->Render( *v->view, background, settings->GetGridColor(), settings->GetCursorColor(), aForce ) )
            return false;

        v->updateMs = v->gpu->UpdateMs();
        v->drawMs = v->gpu->DrawMs();
        v->totalMs = msSince( start );
        v->frames++;
        return true;
    }

    if( v->view->HasPendingItemUpdates() )
        v->view->UpdateItems();

    v->updateMs = msSince( start );
    v->gal->SetClearColor( background );

    // Cairo composites every target into one surface, so any change redraws the whole frame
    v->view->MarkDirty();

    auto drawStart = CLOCK::now();
    {
        GAL_DRAWING_CONTEXT ctx( v->gal );
        v->view->ClearTargets();
        v->view->Redraw();
    }
    v->drawMs = msSince( drawStart ) - v->cairo->CompositeMs() - v->cairo->ConvertMs();
    v->totalMs = msSince( start );
    v->frames++;
    return true;
}


const uint8_t* SHAREDCOPPER::GerberViewerPixels( int aViewer )
{
    GERBER_VIEWER* v = viewer( aViewer );
    return v && v->cairo ? v->cairo->Rgba() : nullptr;
}


std::string SHAREDCOPPER::GerberViewerFrameStats( int aViewer )
{
    GERBER_VIEWER* v = viewer( aViewer );

    if( !v )
        return "null";

    json j = { { "total", v->totalMs }, { "update", v->updateMs }, { "draw", v->drawMs }, { "frames", v->frames } };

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


void SHAREDCOPPER::GerberViewerConfigure( int aViewer, const std::string& aJson )
{
    GERBER_VIEWER* v = viewer( aViewer );
    json           j = json::parse( aJson, nullptr, false );

    if( !v || !j.is_object() )
        return;

    bool colors = false;    // the same shapes in other colors
    bool shapes = false;    // drawn another way
    bool targets = false;
    bool order = false;

    auto flag = [&]( const char* aKey, bool& aValue )
    {
        if( !j.contains( aKey ) || !j[aKey].is_boolean() || j[aKey].get<bool>() == aValue )
            return false;

        aValue = j[aKey].get<bool>();
        return true;
    };

    if( j.contains( "theme" ) && j["theme"].is_string() )
    {
        v->theme = j["theme"].get<std::string>();
        v->light = SHAREDCOPPER::IsLightPcbTheme( v->theme );
        colors = true;

        if( v->compare )
        {
            v->compare->SetLight( v->light );
            shapes = true;
        }
    }

    if( j.contains( "background" ) )
    {
        unsigned r = 0, g = 0, b = 0;
        v->background.reset();
        colors = true;

        if( j["background"].is_string()
            && std::sscanf( j["background"].get<std::string>().c_str(), "#%02x%02x%02x", &r, &g, &b ) == 3 )
            v->background = COLOR4D( r / 255.0, g / 255.0, b / 255.0, 1.0 );
    }

    if( j.contains( "antialias" ) && j["antialias"].is_string() )
    {
        const std::string           aa = j["antialias"].get<std::string>();
        const GAL_ANTIALIASING_MODE mode = aa == "none"   ? GAL_ANTIALIASING_MODE::AA_NONE
                                           : aa == "good" ? GAL_ANTIALIASING_MODE::AA_HIGHQUALITY
                                                          : GAL_ANTIALIASING_MODE::AA_FAST;

        if( v->cairo )
            v->cairo->SetAntialiasing( mode );
        else
            v->options.antialiasing_mode = mode;
    }

    GERBVIEW_SETTINGS* cfg = config();

    shapes |= flag( "fillFlashes", cfg->m_Display.m_DisplayFlashedItemsFill );
    shapes |= flag( "fillLines", cfg->m_Display.m_DisplayLinesFill );
    shapes |= flag( "fillRegions", cfg->m_Display.m_DisplayPolygonsFill );
    shapes |= flag( "showClear", cfg->m_Appearance.show_negative_objects );
    flag( "dcodes", v->dcodes );
    targets |= flag( "xor", v->xorMode );

    if( j.contains( "opacity" ) && j["opacity"].is_number() )
    {
        v->opacity = std::clamp( j["opacity"].get<double>(), 0.05, 1.0 );
        colors = true;
    }

    if( j.contains( "active" ) )
    {
        v->active = j["active"].is_number_integer() ? j["active"].get<int>() : 0;
        order = colors = true;
    }

    if( j.contains( "inactive" ) && j["inactive"].is_string() )
    {
        v->inactive = j["inactive"].get<std::string>();
        colors = true;
    }

    if( j.contains( "highlight" ) )
    {
        v->highlight = j["highlight"];
        colors = true;

        for( const auto& layer : GerberLayers() )
            v->setHighlighted( *layer );
    }

    bool flip = v->view->IsMirroredX();

    if( flag( "flip", flip ) )
    {
        const VECTOR2D center = v->view->GetCenter();
        v->view->SetMirror( flip, false );
        v->view->SetCenter( center );
        v->view->RecacheAllItems();
        v->view->MarkGeometryDirty();
    }

    if( colors )
        v->applyColors();

    if( order )
        v->applyOrder();

    if( targets )
        v->applyTargets();

    v->applyLayers();

    if( shapes || targets )
        v->redraw();
    else if( colors )
        v->recolor();

    if( colors && v->outline )
        v->drawOutline( v->outlineLayer, v->outlineIndex );

    v->view->MarkDirty();
}


std::string SHAREDCOPPER::GerberViewerPick( int aViewer, double aSx, double aSy, int aMost )
{
    GERBER_VIEWER* v = viewer( aViewer );

    if( !v || v->compare )
        return "[]";

    struct HIT
    {
        int    index;
        double area;
    };

    const VECTOR2I at( v->view->ToWorld( VECTOR2D( aSx, aSy ) ) );
    const int      radius = KiROUND( PICK_PIXELS * PointerReach() / DEFAULT_POINTER_REACH * nmPerPixel( *v ) / GERBER_NM_PER_IU );
    json           out = json::array();

    for( const auto& [layer, indexes] : itemsNear( *v, at, radius ) )
    {
        std::vector<HIT> hits;

        // As it's drawn: what a clear item took away isn't there to point at
        for( int index : indexes )
        {
            GERBER_DRAW_ITEM* item = layer->image->GetItems()[index];
            const bool        clear = item->GetLayerPolarity();
            SHAPE_POLY_SET    shape = GerberItemPolygon( item );

            if( clear && shape.Collide( at ) )
                hits.clear();

            if( ( !clear || config()->m_Appearance.show_negative_objects ) && shape.Collide( at, radius ) )
                hits.push_back( { index, shape.Area() } );
        }

        // The last drawn of the same size is on top
        std::reverse( hits.begin(), hits.end() );
        std::stable_sort( hits.begin(), hits.end(), []( const HIT& a, const HIT& b ) { return a.area < b.area; } );

        for( const HIT& hit : hits )
        {
            if( int( out.size() ) >= aMost )
                return out.dump();

            out.push_back( GerberItemJson( *layer, hit.index ) );
        }
    }

    return out.dump();
}


void SHAREDCOPPER::GerberViewerSelect( int aViewer, int aLayer, int aIndex )
{
    GERBER_VIEWER* v = viewer( aViewer );

    if( !v )
        return;

    v->drawOutline( aLayer, aIndex );
    v->view->MarkDirty();
}


std::string SHAREDCOPPER::GerberViewerSnap( int aViewer, double aSx, double aSy )
{
    GERBER_VIEWER* v = viewer( aViewer );

    if( !v )
        return "null";

    const VECTOR2D exact = v->view->ToWorld( VECTOR2D( aSx, aSy ) );
    const VECTOR2I at( exact );
    const int      radius = KiROUND( std::max( SNAP_PIXELS * PixelDensity(), PointerReach() ) * nmPerPixel( *v ) / GERBER_NM_PER_IU );

    json   best = { { "at", point( exact ) }, { "kind", "free" } };
    double least = radius;

    for( const auto& [layer, indexes] : itemsNear( *v, at, radius ) )
    {
        for( int index : indexes )
        {
            GERBER_DRAW_ITEM* item = layer->image->GetItems()[index];

            if( item->GetLayerPolarity() && !config()->m_Appearance.show_negative_objects )
                continue;

            auto offer = [&]( const VECTOR2I& aPoint, const char* aKind )
            {
                const VECTOR2I placed = item->GetABPosition( aPoint );
                const double   distance = placed.Distance( at );
                const double   weighed = distance * ( strcmp( aKind, "center" ) == 0 ? CENTER_WEIGHT : 1 );

                // (Of points at the same place, the top layer's stays)
                if( distance < radius && weighed < least )
                {
                    least = weighed;
                    best = { { "at", point( placed ) }, { "kind", aKind }, { "layer", layer->id }, { "index", index } };
                }
            };

            switch( item->m_ShapeType )
            {
            case GBR_SEGMENT:
                offer( item->m_Start, "end" );
                offer( item->m_End, "end" );
                break;

            case GBR_ARC:
                offer( item->m_ArcCentre, "center" );
                offer( item->m_Start, "end" );
                offer( item->m_End, "end" );
                break;

            case GBR_POLYGON:
                for( int i = 0; i < item->m_ShapeAsPolygon.OutlineCount(); ++i )
                {
                    for( const VECTOR2I& corner : item->m_ShapeAsPolygon.COutline( i ).CPoints() )
                        offer( corner, "corner" );
                }
                break;

            default: offer( item->m_Start, "center" ); break;
            }
        }
    }

    return best.dump();
}


std::string SHAREDCOPPER::GerberViewerMeasure( int aViewer, const std::string& aJson )
{
    GERBER_VIEWER* v = viewer( aViewer );
    json           j = json::parse( aJson, nullptr, false );

    if( !v )
        return "null";

    std::optional<VECTOR2I> from = j.is_object() ? pointOf( j.value( "from", json() ) ) : std::nullopt;
    std::optional<VECTOR2I> to = j.is_object() ? pointOf( j.value( "to", json() ) ) : std::nullopt;

    if( v->ruler )
        v->view->Remove( v->ruler.get() );

    v->ruler.reset();
    v->view->MarkTargetDirty( TARGET_OVERLAY );

    if( !from || !to )
        return "null";

    const std::string units = j.value( "units", "mm" );

    v->rulerPoints.SetOrigin( *from );
    v->rulerPoints.SetEnd( *to );
    v->ruler = std::make_unique<PREVIEW::RULER_ITEM>( v->rulerPoints, gerbIUScale,
                                                      units == "in"     ? EDA_UNITS::INCH
                                                      : units == "mils" ? EDA_UNITS::MILS
                                                                        : EDA_UNITS::MM,
                                                      false, from->y != to->y ); // (Y up; 0 would read "-0")
    v->ruler->SetColor( v->painter->GetSettings()->GetLayerColor( LAYER_AUX_ITEMS ) );
    v->view->Add( v->ruler.get() );

    const VECTOR2D delta = VECTOR2D( *to - *from ) * GERBER_NM_PER_IU;

    return json( { { "dx", delta.x },
                   { "dy", -delta.y },
                   { "distance", delta.EuclideanNorm() },
                   { "angle", std::atan2( -delta.y, delta.x ) * 180 / M_PI } } )
            .dump();
}


std::string SHAREDCOPPER::GerberViewerCompare( int aViewer, const std::string& aJson )
{
    GERBER_VIEWER* v = viewer( aViewer );
    json           j = json::parse( aJson, nullptr, false );

    if( !v )
        return "null";

    v->dropCompare();

    OPEN_LAYER* from = j.is_object() ? GerberLayer( j.value( "from", 0 ) ) : nullptr;
    OPEN_LAYER* to = j.is_object() ? GerberLayer( j.value( "to", 0 ) ) : nullptr;
    json          out;

    if( from && to )
    {
        SHAPE_POLY_SET before = ConvertGerberToPolySet( from->image );
        SHAPE_POLY_SET after = ConvertGerberToPolySet( to->image );
        VECTOR2I       shift;

        if( j.value( "align", false ) )
        {
            shift = CalculateAlignment( before, after );
            after.Move( shift );
        }

        GERBER_DIFF_RESULT result = CalculateGerberDiff( before, after );

        out = { { "same", result.overlapArea },          { "added", result.additionsArea },
                { "removed", result.removalsArea },      { "addedPercent", result.additionsPercent },
                { "removedPercent", result.removalsPercent }, { "shift", point( shift ) } };

        v->compare = std::make_unique<COMPARE_ITEM>( std::move( result ), v->light );
        v->compareFrom = from->id;
        v->compareTo = to->id;
        v->view->Add( v->compare.get() );
        v->dropOutline();
    }

    v->applyLayers();
    v->view->MarkDirty();
    v->view->MarkGeometryDirty();
    return out.dump();
}
