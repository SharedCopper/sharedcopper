/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper interactive router (see router.h). The routing, layer-switch, via and drag logic is
 * ROUTER_TOOL's (pcbnew/router/router_tool.cpp), one UI event per call instead of a coroutine
 * waiting for events. Derived from KiCad sources (Copyright CERN and The KiCad Developers,
 * GPL-3.0-or-later).
 */

#include "router.h"
#include "capture.h"
#include "harness.h"
#include "view_controls.h"
#include "viewer.h"

#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <drc/drc_engine.h>
#include <footprint.h>
#include <layer_ids.h>
#include <lset.h>
#include <pcb_track.h>
#include <pcbnew_settings.h>
#include <router/pns_arc.h>
#include <router/pns_drag_algo.h>
#include <router/pns_itemset.h>
#include <router/pns_kicad_iface.h>
#include <router/pns_line.h>
#include <router/pns_node.h>
#include <router/pns_placement_algo.h>
#include <router/pns_router.h>
#include <router/pns_routing_settings.h>
#include <router/pns_segment.h>
#include <router/pns_sizes_settings.h>
#include <router/pns_tool_base.h>
#include <router/pns_via.h>
#include <tool/tool_event.h>
#include <tool/tool_manager.h>
#include <tools/pcb_grid_helper.h>
#include <view/view.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <map>
#include <memory>
#include <set>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


/// The router's interface to the board, committing through a capturing commit: every commit the
/// router makes (one per route or drag) becomes an op group.
class WEB_PNS_IFACE : public PNS_KICAD_IFACE
{
public:
    void SetHostTool( PCB_TOOL_BASE* aTool ) override
    {
        PNS_KICAD_IFACE::SetHostTool( aTool );
        newCommit();
    }

    void Commit() override
    {
        PNS_KICAD_IFACE::Commit(); // pushes our commit (captures), then makes a plain one
        newCommit();
    }

    /// The op groups committed since the last call, and the removed items to free.
    std::vector<json>        m_groups;
    std::vector<BOARD_ITEM*> m_orphans;

private:
    void newCommit() { m_commit = SHAREDCOPPER::MakeCaptureCommit( m_tool->GetManager(), &m_groups, &m_orphans ); }
};


/// Marks the router's world stale when the board changes behind its back (remote ops, other edits).
struct BOARD_WATCH : public BOARD_LISTENER
{
    bool* dirty = nullptr;
    bool* quiet = nullptr;

    void touch()
    {
        if( dirty && !( quiet && *quiet ) )
            *dirty = true;
    }

    void OnBoardItemAdded( BOARD&, BOARD_ITEM* ) override { touch(); }
    void OnBoardItemsAdded( BOARD&, std::vector<BOARD_ITEM*>& ) override { touch(); }
    void OnBoardItemRemoved( BOARD&, BOARD_ITEM* ) override { touch(); }
    void OnBoardItemsRemoved( BOARD&, std::vector<BOARD_ITEM*>& ) override { touch(); }
    void OnBoardItemChanged( BOARD&, BOARD_ITEM* ) override { touch(); }
    void OnBoardItemsChanged( BOARD&, std::vector<BOARD_ITEM*>& ) override { touch(); }
    void OnBoardNetSettingsChanged( BOARD& ) override { touch(); }
    void OnBoardCompositeUpdate( BOARD&, std::vector<BOARD_ITEM*>&, std::vector<BOARD_ITEM*>&,
                                 std::vector<BOARD_ITEM*>& ) override
    {
        touch();
    }
};


int kicadMods( int aMods )
{
    int m = 0;

    if( aMods & 1 )
        m |= MD_SHIFT;

    if( aMods & 2 )
        m |= MD_CTRL;

    if( aMods & 4 )
        m |= MD_ALT;

    return m;
}


class WEB_ROUTER_TOOL : public PNS::TOOL_BASE
{
public:
    WEB_ROUTER_TOOL() :
            TOOL_BASE( "sharedcopper.InteractiveRouter" )
    {
        SetIsBoardEditor( true ); // its commits update connectivity and the ratsnest
        m_watch.dirty = &m_dirty;
        m_watch.quiet = &m_inCall;
    }

    ~WEB_ROUTER_TOOL() override { unwatch(); }

    bool Init() override { return true; }

    PNS_KICAD_IFACE* createInterface() override { return new WEB_PNS_IFACE; }

    void Reset( RESET_REASON aReason ) override
    {
        if( m_router && m_router->RoutingInProgress() )
            m_router->StopRouting();

        unwatch();
        TOOL_BASE::Reset( aReason );
        freeOrphans();

        m_ready = aReason != RESET_REASON::SHUTDOWN && m_router;

        if( m_ready )
        {
            m_router->SetMode( m_routeMode );
            m_watched = board();
            m_watched->AddListener( &m_watch );
            m_dirty = false;
        }
    }

    /// Before each call: a router on the current board and view, its world in sync with the board.
    bool Prepare( double aX, double aY )
    {
        if( !getView() || !controls() )
            return false;

        if( !m_ready || m_watched != board() )
        {
            Reset( RESET_REASON::MODEL_RELOAD );

            if( !m_ready )
                return false;
        }
        else if( m_dirty && !m_router->RoutingInProgress() )
        {
            m_iface->SetBoard( board() );
            m_router->SyncWorld();
            m_dirty = false;
        }

        static_cast<SHAREDCOPPER::WEB_VIEW_CONTROLS*>( controls() )->SetMouse( VECTOR2D( aX, aY ) );
        return true;
    }

    void Shutdown()
    {
        if( m_router )
            Reset( RESET_REASON::SHUTDOWN );

        m_ready = false;
    }

    TOOL_EVENT Motion( double aX, double aY, int aMods ) const
    {
        TOOL_EVENT evt( TC_MOUSE, TA_MOUSE_MOTION, BUT_NONE | kicadMods( aMods ) );
        evt.SetMousePosition( VECTOR2D( aX, aY ) );
        return evt;
    }

    // -----------------------------------------------------------------------------------------
    // Routing (ROUTER_TOOL::performRouting / prepareInteractive / finishInteractive)

    json Start( double aX, double aY, int aLayer, int aMods )
    {
        if( m_router->RoutingInProgress() )
            return error( "already routing" );

        if( aLayer >= 0 && IsCopperLayer( aLayer ) )
            setActiveLayer( ToLAYER_ID( aLayer ) );

        m_router->ClearViewDecorations();

        TOOL_EVENT evt = Motion( aX, aY, aMods );
        updateStartItem( evt );

        PCB_LAYER_ID pcbLayer = startLayer();

        if( !IsCopperLayer( pcbLayer ) )
            return error( "Tracks on Copper layers only." );

        setActiveLayer( pcbLayer );

        PNS::SIZES_SETTINGS sizes( m_router->Sizes() );
        m_iface->SetStartLayerFromPCBNew( pcbLayer );
        board()->GetDesignSettings().m_TempOverrideTrackWidth = false;
        m_iface->ImportSizes( sizes, m_startItem, nullptr, VECTOR2D( aX, aY ) );
        sizes.AddLayerPair( pns( m_pairTop ), pns( m_pairBottom ) );
        m_router->UpdateSizes( sizes );

        m_router->SetMode( m_routeMode );

        if( m_startItem && m_startItem->Net() )
        {
            // (ROUTER_TOOL::prepareInteractive: a pair highlights both of its nets)
            if( m_routeMode == PNS::PNS_MODE_ROUTE_DIFF_PAIR )
            {
                if( PNS::NET_HANDLE coupled = m_router->GetRuleResolver()->DpCoupledNet( m_startItem->Net() ) )
                    highlightNets( true, { m_startItem->Net(), coupled } );
            }
            else
            {
                highlightNets( true, { m_startItem->Net() } );
            }
        }

        if( !m_router->StartRouting( m_startSnapPoint, m_startItem, pns( pcbLayer ) ) )
        {
            highlightNets( false );
            wxString why = m_router->FailureReason();
            m_router->ClearViewDecorations();
            return error( why.IsEmpty() ? std::string( "cannot start routing here" ) : utf8( why ) );
        }

        m_endItem = nullptr;
        m_endSnapPoint = m_startSnapPoint;
        return result();
    }

    json Move( double aX, double aY, int aMods )
    {
        TOOL_EVENT evt = Motion( aX, aY, aMods );

        if( m_router->RoutingInProgress() )
        {
            updateEndItem( evt );
            m_router->Move( m_endSnapPoint, m_endItem );
        }
        else
        {
            updateStartItem( evt );
        }

        return result();
    }

    json Click( double aX, double aY, int aMods )
    {
        if( !m_router->RoutingInProgress() )
            return error( "not routing" );

        TOOL_EVENT evt = Motion( aX, aY, aMods );
        updateEndItem( evt );
        bool needLayerSwitch = m_router->IsPlacingVia();

        if( m_router->FixRoute( m_endSnapPoint, m_endItem, false, false ) )
            return finishRoute( true );

        if( needLayerSwitch )
            switchLayerOnViaPlacement();
        else
            updateSizesAfterRouterEvent( m_router->GetCurrentLayer(), m_endSnapPoint );

        setActiveLayer( m_iface->GetBoardLayerFromPNSLayer( m_router->GetCurrentLayer() ) );
        updateEndItem( evt );
        m_router->Move( m_endSnapPoint, m_endItem );
        m_startItem = nullptr;
        return result();
    }

    json Finish()
    {
        if( !m_router->RoutingInProgress() )
            return error( "not routing" );

        m_router->FixRoute( m_endSnapPoint, m_endItem, true, false );
        return finishRoute( true );
    }

    json Cancel()
    {
        if( m_router->RoutingInProgress() )
        {
            m_router->AbortPlacement();
            return finishRoute( true );
        }

        m_router->ClearViewDecorations();
        return result();
    }

    json UndoSegment()
    {
        if( !m_router->RoutingInProgress() )
            return error( "not routing" );

        TOOL_EVENT evt = Motion( m_endSnapPoint.x, m_endSnapPoint.y, 0 );

        if( std::optional<VECTOR2I> last = m_router->UndoLastSegment() )
        {
            static_cast<SHAREDCOPPER::WEB_VIEW_CONTROLS*>( controls() )->SetMouse( *last );
            evt.SetMousePosition( *last );
        }

        updateEndItem( evt );
        m_router->Move( m_endSnapPoint, m_endItem );
        return result();
    }

    json FlipPosture()
    {
        if( m_router->RoutingInProgress() )
        {
            m_router->FlipPosture();
            TOOL_EVENT evt = Motion( m_endSnapPoint.x, m_endSnapPoint.y, 0 );
            updateEndItem( evt );
            m_router->Move( m_endSnapPoint, m_endItem );
        }

        return result();
    }

    /// ROUTER_TOOL::handleLayerSwitch for an explicit target layer (layerNext/Prev/direct switch).
    json SwitchLayer( int aLayer )
    {
        BOARD* brd = board();
        LSET   enabled = LSET::AllCuMask( brd->GetDesignSettings().GetCopperLayerCount() );
        LSEQ   layers = enabled.UIOrder();

        PCB_LAYER_ID current = m_router->RoutingInProgress()
                                       ? m_iface->GetBoardLayerFromPNSLayer( m_router->GetCurrentLayer() )
                                       : m_activeLayer;
        PCB_LAYER_ID target = UNDEFINED_LAYER;

        if( aLayer == -2 || aLayer == -3 )
        {
            int n = (int) layers.size();
            int idx = 0;

            for( int i = 0; i < n; i++ )
            {
                if( layers[i] == current )
                    idx = i;
            }

            for( int step = 1; step < n; step++ )
            {
                int          t = aLayer == -2 ? ( idx + step ) % n : ( idx - step + n ) % n;
                PCB_LAYER_ID candidate = layers[t];

                if( brd->IsLayerVisible( candidate ) )
                {
                    target = candidate;
                    break;
                }
            }
        }
        else if( aLayer >= 0 && aLayer < PCB_LAYER_ID_COUNT && enabled.test( aLayer ) )
        {
            target = ToLAYER_ID( aLayer );
        }

        if( target == UNDEFINED_LAYER )
            return error( "no such copper layer" );

        if( !m_router->RoutingInProgress() )
        {
            setActiveLayer( target );
            m_router->SwitchLayer( pns( target ) );
            return result();
        }

        if( target == current )
            return result();

        if( m_router->SwitchLayer( pns( target ) ) )
        {
            TOOL_EVENT evt = Motion( m_endSnapPoint.x, m_endSnapPoint.y, 0 );
            updateEndItem( evt );
            updateSizesAfterRouterEvent( pns( target ), m_endSnapPoint );
            m_router->Move( m_endSnapPoint, m_endItem );
            setActiveLayer( target );
            return result();
        }

        // Routing has started on this layer: a via to the target layer
        return placeVia( VIATYPE::THROUGH, current, target );
    }

    /// The via commands (ROUTER_TOOL::onViaCommand -> handleLayerSwitch with no target layer).
    json PlaceVia( int aType )
    {
        VIATYPE viaType = aType == 1 ? VIATYPE::BLIND : aType == 2 ? VIATYPE::MICROVIA : VIATYPE::THROUGH;

        if( !m_router->RoutingInProgress() )
        {
            // Idle: as pcbnew's layerToggle, the other layer of the pair becomes active
            setActiveLayer( m_activeLayer == m_pairTop ? m_pairBottom : m_pairTop );
            return result();
        }

        PCB_LAYER_ID current = m_iface->GetBoardLayerFromPNSLayer( m_router->GetCurrentLayer() );
        return placeVia( viaType, current, UNDEFINED_LAYER );
    }

    json Configure( const json& aCfg )
    {
        PNS::ROUTING_SETTINGS& rs = m_router->Settings();
        BOARD_DESIGN_SETTINGS& bds = board()->GetDesignSettings();
        bool                   sizesChanged = false;

        if( aCfg.contains( "mode" ) && aCfg["mode"].is_string() )
        {
            std::string mode = aCfg["mode"];

            if( mode == "walkaround" )
                rs.SetMode( PNS::RM_Walkaround );
            else if( mode == "shove" )
                rs.SetMode( PNS::RM_Shove );
            else if( mode == "highlight" )
                rs.SetMode( PNS::RM_MarkObstacles );
            else
                return error( "mode must be walkaround, shove or highlight" );
        }

        if( aCfg.contains( "freeAngle" ) && aCfg["freeAngle"].is_boolean() )
            rs.SetFreeAngleMode( aCfg["freeAngle"].get<bool>() );

        // pcbnew's Route Single Track (X) / Route Differential Pair (6): what the next route is
        if( aCfg.contains( "routeType" ) && aCfg["routeType"].is_string() )
        {
            std::string      type = aCfg["routeType"];
            PNS::ROUTER_MODE mode;

            if( type == "single" )
                mode = PNS::PNS_MODE_ROUTE_SINGLE;
            else if( type == "diffPair" )
                mode = PNS::PNS_MODE_ROUTE_DIFF_PAIR;
            else
                return error( "routeType must be single or diffPair" );

            if( mode != m_routeMode && m_router->RoutingInProgress() )
                return error( "finish or abandon the route first" );

            m_routeMode = mode;
            m_router->SetMode( mode );
        }

        if( aCfg.contains( "diffPairIndex" ) && aCfg["diffPairIndex"].is_number_integer() )
        {
            int i = aCfg["diffPairIndex"];

            if( i < 0 || i >= (int) bds.m_DiffPairDimensionsList.size() )
                return error( "no such differential pair size" );

            bds.SetDiffPairIndex( i );
            bds.UseCustomDiffPairDimensions( false );
            sizesChanged = true;
        }

        if( aCfg.contains( "trackWidthIndex" ) && aCfg["trackWidthIndex"].is_number_integer() )
        {
            int i = aCfg["trackWidthIndex"];

            if( i < 0 || i >= (int) bds.m_TrackWidthList.size() )
                return error( "no such track width" );

            bds.SetTrackWidthIndex( i );
            bds.UseCustomTrackViaSize( false );
            sizesChanged = true;
        }

        if( aCfg.contains( "viaSizeIndex" ) && aCfg["viaSizeIndex"].is_number_integer() )
        {
            int i = aCfg["viaSizeIndex"];

            if( i < 0 || i >= (int) bds.m_ViasDimensionsList.size() )
                return error( "no such via size" );

            bds.SetViaSizeIndex( i );
            bds.UseCustomTrackViaSize( false );
            sizesChanged = true;
        }

        if( aCfg.contains( "layerPair" ) && aCfg["layerPair"].is_array() && aCfg["layerPair"].size() == 2 )
        {
            int top = aCfg["layerPair"][0], bottom = aCfg["layerPair"][1];

            if( IsCopperLayer( top ) && IsCopperLayer( bottom ) && top != bottom )
            {
                m_pairTop = ToLAYER_ID( top );
                m_pairBottom = ToLAYER_ID( bottom );
            }
        }

        if( aCfg.contains( "activeLayer" ) && aCfg["activeLayer"].is_number_integer()
            && !m_router->RoutingInProgress() )
        {
            int l = aCfg["activeLayer"];

            if( l >= 0 && l < PCB_LAYER_ID_COUNT )
                setActiveLayer( ToLAYER_ID( l ) );
        }

        // ROUTER_TOOL::onTrackViaSizeChanged: a route in progress takes the new sizes now
        if( sizesChanged && m_router->RoutingInProgress() )
        {
            PNS::SIZES_SETTINGS sizes( m_router->Sizes() );

            if( !m_router->GetCurrentNets().empty() )
                m_iface->ImportSizes( sizes, m_startItem, m_router->GetCurrentNets()[0], VECTOR2D() );

            m_router->UpdateSizes( sizes );
            TOOL_EVENT evt = Motion( m_endSnapPoint.x, m_endSnapPoint.y, 0 );
            updateEndItem( evt );
            m_router->Move( m_endSnapPoint, m_endItem );
        }

        return result();
    }

    json Info()
    {
        BOARD_DESIGN_SETTINGS& bds = board()->GetDesignSettings();
        json                   j = result();

        json widths = json::array();

        for( int w : bds.m_TrackWidthList )
            widths.push_back( w );

        json vias = json::array();

        for( const VIA_DIMENSION& v : bds.m_ViasDimensionsList )
            vias.push_back( { { "diameter", v.m_Diameter }, { "drill", v.m_Drill } } );

        json layers = json::array();

        for( PCB_LAYER_ID l : LSET::AllCuMask( bds.GetCopperLayerCount() ).UIOrder() )
            layers.push_back( { { "id", (int) l }, { "name", utf8( board()->GetLayerName( l ) ) } } );

        j["trackWidths"] = widths;
        j["trackWidthIndex"] = bds.GetTrackWidthIndex();
        j["viaSizes"] = vias;
        j["viaSizeIndex"] = bds.GetViaSizeIndex();
        json pairs = json::array();

        for( const DIFF_PAIR_DIMENSION& d : bds.m_DiffPairDimensionsList )
            pairs.push_back( { { "width", d.m_Width }, { "gap", d.m_Gap }, { "viaGap", d.m_ViaGap } } );

        j["diffPairs"] = pairs;
        j["diffPairIndex"] = bds.GetDiffPairIndex();
        j["layerPair"] = { (int) m_pairTop, (int) m_pairBottom };
        j["copperLayers"] = layers;
        j["activeLayer"] = (int) m_activeLayer;
        return j;
    }

    // -----------------------------------------------------------------------------------------
    // Dragging (ROUTER_TOOL::performDragging, drag 45 / free angle)

    json DragBegin( double aX, double aY, bool aFreeAngle, int aMods )
    {
        if( m_router->RoutingInProgress() )
            return error( "already routing" );

        m_router->ClearViewDecorations();
        TOOL_EVENT evt = Motion( aX, aY, aMods );
        updateStartItem( evt, true );

        if( !m_startItem || !m_startItem->OfKind( PNS::ITEM::SEGMENT_T | PNS::ITEM::ARC_T | PNS::ITEM::VIA_T ) )
        {
            m_startItem = nullptr;
            return error( "no track or via here" );
        }

        if( m_startItem->IsLocked() )
            return error( "The selected item is locked." );

        int mode = PNS::DM_ANY | ( aFreeAngle ? PNS::DM_FREE_ANGLE : 0 );

        if( !m_router->StartDragging( m_startSnapPoint, m_startItem, mode ) )
        {
            wxString why = m_router->FailureReason();
            return error( why.IsEmpty() ? std::string( "cannot drag this" ) : utf8( why ) );
        }

        if( m_startItem->Net() )
            highlightNets( true, { m_startItem->Net() } );

        m_gridHelper->SetAuxAxes( true, m_startSnapPoint );
        m_endSnapPoint = m_startSnapPoint;
        return result();
    }

    json DragMove( double aX, double aY, int aMods )
    {
        if( !m_router->RoutingInProgress() )
            return error( "not dragging" );

        TOOL_EVENT evt = Motion( aX, aY, aMods );
        updateEndItem( evt );
        m_router->Move( m_endSnapPoint, m_endItem );
        return result();
    }

    json DragEnd( double aX, double aY, int aMods )
    {
        if( !m_router->RoutingInProgress() )
            return error( "not dragging" );

        TOOL_EVENT evt = Motion( aX, aY, aMods );
        updateEndItem( evt );
        m_router->Move( m_endSnapPoint, m_endItem );

        bool forceCommit = aMods & 2;
        bool fixed = m_router->FixRoute( m_endSnapPoint, m_endItem, false, forceCommit );

        if( m_router->RoutingInProgress() )
            m_router->StopRouting();

        json r = endInteraction();

        if( !fixed )
            r["error"] = "the drag would break the rules (hold Ctrl to commit it anyway)";

        return r;
    }

    json DragCancel()
    {
        if( m_router->RoutingInProgress() )
            m_router->StopRouting();

        return endInteraction();
    }

    void SetActiveLayerFromUi( PCB_LAYER_ID aLayer ) { setActiveLayer( aLayer ); }

    bool m_inCall = false;

private:
    int pns( PCB_LAYER_ID aLayer ) const { return m_iface->GetPNSLayerFromBoardLayer( aLayer ); }

    PCB_LAYER_ID startLayer()
    {
        PCB_LAYER_ID tl = m_activeLayer;

        if( m_startItem && !m_startItem->Layers().Overlaps( pns( tl ) ) )
            return m_iface->GetBoardLayerFromPNSLayer( m_startItem->Layers().Start() );

        return tl;
    }

    void setActiveLayer( PCB_LAYER_ID aLayer )
    {
        m_activeLayer = aLayer;

        if( int v = SHAREDCOPPER::ViewerOfBoard( m_boardHandle ) )
            SHAREDCOPPER::ViewerSetActiveLayer( v, aLayer );
    }

    void switchLayerOnViaPlacement()
    {
        int activeLayer = pns( m_activeLayer );
        int currentLayer = m_router->GetCurrentLayer();

        if( currentLayer != activeLayer )
            m_router->SwitchLayer( activeLayer );

        std::optional<int> newLayer = m_router->Sizes().PairedLayer( currentLayer );

        if( !newLayer )
            newLayer = m_router->Sizes().GetLayerTop();

        m_router->SwitchLayer( *newLayer );
        updateSizesAfterRouterEvent( *newLayer, m_endSnapPoint );
    }

    /// ROUTER_TOOL::updateSizesAfterRouterEvent: clearance and widths from the rules at a layer.
    void updateSizesAfterRouterEvent( int aTargetLayer, const VECTOR2I& aPos )
    {
        std::vector<PNS::NET_HANDLE> nets = m_router->GetCurrentNets();
        PNS::SIZES_SETTINGS          sizes = m_router->Sizes();
        BOARD_DESIGN_SETTINGS&       bds = board()->GetDesignSettings();
        std::shared_ptr<DRC_ENGINE>& drcEngine = bds.m_DRCEngine;
        DRC_CONSTRAINT               constraint;
        PCB_LAYER_ID                 targetLayer = m_iface->GetBoardLayerFromPNSLayer( aTargetLayer );

        PCB_TRACK dummyTrack( board() );
        dummyTrack.SetFlags( ROUTER_TRANSIENT );
        dummyTrack.SetLayer( targetLayer );
        dummyTrack.SetNet( nets.empty() ? nullptr : static_cast<NETINFO_ITEM*>( nets[0] ) );
        dummyTrack.SetStart( aPos );
        dummyTrack.SetEnd( dummyTrack.GetStart() );

        constraint = drcEngine->EvalRules( CLEARANCE_CONSTRAINT, &dummyTrack, nullptr, targetLayer );

        if( constraint.m_Value.Min() >= bds.m_MinClearance )
        {
            sizes.SetClearance( constraint.m_Value.Min() );
            sizes.SetClearanceSource( constraint.GetName() );
        }
        else
        {
            sizes.SetClearance( bds.m_MinClearance );
            sizes.SetClearanceSource( _( "board minimum clearance" ) );
        }

        if( bds.UseNetClassTrack() || !sizes.TrackWidthIsExplicit() )
        {
            constraint = drcEngine->EvalRules( TRACK_WIDTH_CONSTRAINT, &dummyTrack, nullptr, targetLayer );

            if( !constraint.IsNull() )
            {
                int width = sizes.TrackWidth();

                if( bds.UseNetClassTrack() || width < bds.m_TrackMinWidth || width < constraint.m_Value.Min()
                    || width > constraint.m_Value.Max() )
                {
                    sizes.SetTrackWidth( std::max( bds.m_TrackMinWidth, constraint.m_Value.PinnedOpt() ) );
                }

                if( sizes.TrackWidth() == constraint.m_Value.PinnedOpt() )
                    sizes.SetWidthSource( constraint.GetName() );
                else if( sizes.TrackWidth() == bds.m_TrackMinWidth )
                    sizes.SetWidthSource( _( "board minimum track width" ) );
                else
                    sizes.SetWidthSource( _( "existing track" ) );
            }
        }

        // A pair's width and gap from the rules for its two nets
        if( nets.size() >= 2 && ( bds.UseNetClassDiffPair() || !sizes.TrackWidthIsExplicit() ) )
        {
            PCB_TRACK dummyTrackB( board() );
            dummyTrackB.SetFlags( ROUTER_TRANSIENT );
            dummyTrackB.SetLayer( targetLayer );
            dummyTrackB.SetNet( static_cast<NETINFO_ITEM*>( nets[1] ) );
            dummyTrackB.SetStart( aPos );
            dummyTrackB.SetEnd( dummyTrackB.GetStart() );

            constraint = drcEngine->EvalRules( TRACK_WIDTH_CONSTRAINT, &dummyTrack, &dummyTrackB, targetLayer );

            if( !constraint.IsNull() )
            {
                if( bds.UseNetClassDiffPair() || sizes.DiffPairWidth() < bds.m_TrackMinWidth
                    || sizes.DiffPairWidth() < constraint.m_Value.Min() || sizes.DiffPairWidth() > constraint.m_Value.Max() )
                {
                    sizes.SetDiffPairWidth( std::max( bds.m_TrackMinWidth, constraint.m_Value.PinnedOpt() ) );
                }

                if( sizes.DiffPairWidth() == constraint.m_Value.PinnedOpt() )
                    sizes.SetDiffPairWidthSource( constraint.GetName() );
                else
                    sizes.SetDiffPairWidthSource( _( "board minimum track width" ) );
            }

            constraint = drcEngine->EvalRules( DIFF_PAIR_GAP_CONSTRAINT, &dummyTrack, &dummyTrackB, targetLayer );

            if( !constraint.IsNull() )
            {
                if( bds.UseNetClassDiffPair() || sizes.DiffPairGap() < bds.m_MinClearance
                    || sizes.DiffPairGap() < constraint.m_Value.Min() || sizes.DiffPairGap() > constraint.m_Value.Max() )
                {
                    sizes.SetDiffPairGap( std::max( bds.m_MinClearance, constraint.m_Value.PinnedOpt() ) );
                }

                if( sizes.DiffPairGap() == constraint.m_Value.PinnedOpt() )
                    sizes.SetDiffPairGapSource( constraint.GetName() );
                else
                    sizes.SetDiffPairGapSource( _( "board minimum clearance" ) );
            }
        }

        m_router->UpdateSizes( sizes );
    }

    /// The via part of ROUTER_TOOL::handleLayerSwitch.
    json placeVia( VIATYPE aViaType, PCB_LAYER_ID aCurrent, PCB_LAYER_ID aTarget )
    {
        BOARD_DESIGN_SETTINGS& bds = board()->GetDesignSettings();
        PNS::SIZES_SETTINGS    sizes = m_router->Sizes();
        PCB_LAYER_ID           currentLayer = aCurrent;
        PCB_LAYER_ID           targetLayer = aTarget;
        VIATYPE                viaType = aViaType;

        sizes.ClearLayerPairs();

        if( viaType != VIATYPE::THROUGH
            && ( ( targetLayer == B_Cu && currentLayer == F_Cu ) || ( targetLayer == F_Cu && currentLayer == B_Cu ) ) )
        {
            viaType = VIATYPE::THROUGH;
        }

        if( targetLayer == UNDEFINED_LAYER )
        {
            if( viaType == VIATYPE::THROUGH )
            {
                // The layer of the nearest unrouted connection, else the layer pair
                VECTOR2I        otherEnd;
                PNS_LAYER_RANGE otherEndLayers;
                PNS::ITEM*      otherEndItem = nullptr;

                if( !m_router->GetNearestRatnestAnchor( otherEnd, otherEndLayers, otherEndItem ) )
                {
                    currentLayer = m_pairTop;
                    targetLayer = m_pairBottom;
                }
                else
                {
                    PCB_LAYER_ID       otherEndLayer = m_iface->GetBoardLayerFromPNSLayer( otherEndLayers.Start() );
                    std::optional<int> paired = m_router->Sizes().PairedLayer( m_router->GetCurrentLayer() );
                    const PNS_LAYER_RANGE allCopper( pns( F_Cu ), pns( B_Cu ) );
                    const bool            otherEndIsThrough =
                            otherEndLayers == allCopper
                            || ( otherEndItem && otherEndItem->HasHole()
                                 && otherEndItem->Hole()->Layers() == allCopper );

                    if( otherEndIsThrough )
                    {
                        if( currentLayer == m_pairBottom )
                            targetLayer = m_pairTop;
                        else if( currentLayer == m_pairTop )
                            targetLayer = m_pairBottom;
                        else
                            targetLayer = m_pairTop;
                    }
                    else if( currentLayer == otherEndLayer && paired.has_value() )
                    {
                        targetLayer = m_iface->GetBoardLayerFromPNSLayer( *paired );
                    }
                    else
                    {
                        targetLayer = otherEndLayer;
                    }
                }
            }
            else
            {
                if( currentLayer == m_pairTop || currentLayer == m_pairBottom )
                {
                    currentLayer = m_pairTop;
                    targetLayer = m_pairBottom;
                }
                else
                {
                    targetLayer = m_pairTop;
                }

                if( currentLayer == targetLayer )
                    return error( "Via needs 2 different layers." );
            }
        }

        sizes.SetViaDiameter( bds.m_ViasMinSize );
        sizes.SetViaDrill( bds.m_MinThroughDrill );

        if( bds.UseNetClassVia() || viaType == VIATYPE::MICROVIA )
        {
            PCB_VIA dummyVia( board() );
            dummyVia.SetViaType( viaType );
            dummyVia.SetLayerPair( currentLayer, targetLayer );

            if( !m_router->GetCurrentNets().empty() )
                dummyVia.SetNet( static_cast<NETINFO_ITEM*>( m_router->GetCurrentNets()[0] ) );

            DRC_CONSTRAINT constraint =
                    bds.m_DRCEngine->EvalRules( VIA_DIAMETER_CONSTRAINT, &dummyVia, nullptr, currentLayer );

            if( !constraint.IsNull() )
                sizes.SetViaDiameter( constraint.m_Value.PinnedOpt() );

            constraint = bds.m_DRCEngine->EvalRules( HOLE_SIZE_CONSTRAINT, &dummyVia, nullptr, currentLayer );

            if( !constraint.IsNull() )
                sizes.SetViaDrill( constraint.m_Value.PinnedOpt() );
        }
        else
        {
            sizes.SetViaDiameter( bds.GetCurrentViaSize() );
            sizes.SetViaDrill( bds.GetCurrentViaDrill() );
        }

        sizes.SetViaType( viaType );
        sizes.AddLayerPair( pns( currentLayer ), pns( targetLayer ) );
        m_router->UpdateSizes( sizes );

        if( !m_router->IsPlacingVia() )
            m_router->ToggleViaPlacement();

        TOOL_EVENT evt = Motion( m_endSnapPoint.x, m_endSnapPoint.y, 0 );
        updateEndItem( evt );
        m_router->Move( m_endSnapPoint, m_endItem );
        return result();
    }

    /// After the loop of performRouting: commit what was fixed, tear down.
    json finishRoute( bool aCommit )
    {
        if( aCommit )
            m_router->CommitRouting();
        else if( m_router->RoutingInProgress() )
            m_router->StopRouting();

        m_iface->SetCommitFlags( 0 );
        return endInteraction();
    }

    json endInteraction()
    {
        m_router->StopRouting();
        m_router->ClearViewDecorations();
        m_startItem = nullptr;
        m_endItem = nullptr;
        m_gridHelper->SetAuxAxes( false );
        controls()->ForceCursorPosition( false );
        highlightNets( false );

        WEB_PNS_IFACE* iface = static_cast<WEB_PNS_IFACE*>( m_iface );
        json           ops = SHAREDCOPPER::MergeOpGroups( m_boardHandle, iface->m_groups );
        int            commits = (int) iface->m_groups.size();
        iface->m_groups.clear();
        freeOrphans();
        SHAREDCOPPER::ViewerAfterCommit( m_boardHandle );

        json r = result();
        r["ops"] = ops;
        r["commits"] = commits;
        return r;
    }

    void freeOrphans()
    {
        if( WEB_PNS_IFACE* iface = dynamic_cast<WEB_PNS_IFACE*>( m_iface ) )
        {
            for( BOARD_ITEM* item : iface->m_orphans )
                delete item;

            iface->m_orphans.clear();
        }
    }

    void unwatch()
    {
        if( m_watched )
            m_watched->RemoveListener( &m_watch );

        m_watched = nullptr;
    }

    json error( const std::string& aWhy )
    {
        json j = result();
        j["ok"] = false;
        j["error"] = aWhy;
        return j;
    }

    void addPreview( json& aTracks, json& aVias, const PNS::ITEM* aItem, std::set<const PNS::ITEM*>& aSeen )
    {
        if( !aItem || aSeen.count( aItem ) || aTracks.size() + aVias.size() > 400 )
            return;

        aSeen.insert( aItem );

        auto pts = [&]( const SHAPE_LINE_CHAIN& aChain )
        {
            json p = json::array();

            for( int i = 0; i < aChain.PointCount(); i++ )
            {
                p.push_back( aChain.CPoint( i ).x );
                p.push_back( aChain.CPoint( i ).y );
            }

            return p;
        };

        auto via = [&]( const PNS::VIA& aVia )
        {
            aVias.push_back( { { "x", aVia.Pos().x },
                               { "y", aVia.Pos().y },
                               { "d", aVia.Diameter( aVia.Layers().Start() ) } } );
        };

        switch( aItem->Kind() )
        {
        case PNS::ITEM::LINE_T:
        {
            const PNS::LINE* line = static_cast<const PNS::LINE*>( aItem );

            if( line->PointCount() > 1 )
            {
                aTracks.push_back( { { "layer", (int) m_iface->GetBoardLayerFromPNSLayer( line->Layer() ) },
                                     { "width", line->Width() },
                                     { "pts", pts( line->CLine() ) } } );
            }

            if( line->EndsWithVia() )
                via( line->Via() );

            break;
        }

        case PNS::ITEM::SEGMENT_T:
        {
            const PNS::SEGMENT* seg = static_cast<const PNS::SEGMENT*>( aItem );
            aTracks.push_back( { { "layer", (int) m_iface->GetBoardLayerFromPNSLayer( seg->Layer() ) },
                                 { "width", seg->Width() },
                                 { "pts", { seg->Seg().A.x, seg->Seg().A.y, seg->Seg().B.x, seg->Seg().B.y } } } );
            break;
        }

        case PNS::ITEM::ARC_T:
        {
            const PNS::ARC* arc = static_cast<const PNS::ARC*>( aItem );
            aTracks.push_back( { { "layer", (int) m_iface->GetBoardLayerFromPNSLayer( arc->Layer() ) },
                                 { "width", arc->Width() },
                                 { "pts", pts( static_cast<const SHAPE_ARC*>( arc->Shape( -1 ) )->ConvertToPolyline() ) } } );
            break;
        }

        case PNS::ITEM::VIA_T: via( *static_cast<const PNS::VIA*>( aItem ) ); break;

        default: break;
        }
    }

    /// The state the UI shows, and what collaborators see of a route in progress.
    json result()
    {
        json                       j;
        const PNS::SIZES_SETTINGS& sizes = m_router->Sizes();
        bool                       busy = m_router->RoutingInProgress();
        PNS::ROUTER::RouterState   state = m_router->GetState();
        PCB_LAYER_ID layer = busy ? m_iface->GetBoardLayerFromPNSLayer( m_router->GetCurrentLayer() ) : m_activeLayer;

        j["ok"] = true;

        json s;
        s["routing"] = busy && state == PNS::ROUTER::ROUTE_TRACK;
        s["dragging"] = busy && state == PNS::ROUTER::DRAG_SEGMENT;

        switch( m_router->Settings().Mode() )
        {
        case PNS::RM_Shove: s["mode"] = "shove"; break;
        case PNS::RM_MarkObstacles: s["mode"] = "highlight"; break;
        default: s["mode"] = "walkaround"; break;
        }

        s["freeAngle"] = m_router->Settings().GetFreeAngleMode();
        s["layer"] = (int) layer;
        s["layerName"] = layer == UNDEFINED_LAYER ? "" : utf8( board()->GetLayerName( layer ) );
        s["width"] = sizes.TrackWidth();
        s["widthSource"] = utf8( sizes.GetWidthSource() );
        s["clearance"] = sizes.Clearance();
        s["via"] = { { "diameter", sizes.ViaDiameter() }, { "drill", sizes.ViaDrill() } };
        s["placingVia"] = busy && m_router->IsPlacingVia();
        s["end"] = { m_endSnapPoint.x, m_endSnapPoint.y };
        s["start"] = { m_startSnapPoint.x, m_startSnapPoint.y };

        std::vector<PNS::NET_HANDLE> nets = busy ? m_router->GetCurrentNets() : std::vector<PNS::NET_HANDLE>();
        s["net"] = nets.empty() || !nets[0] ? "" : utf8( m_iface->GetNetName( nets[0] ) );
        s["routeType"] = m_routeMode == PNS::PNS_MODE_ROUTE_DIFF_PAIR ? "diffPair" : "single";

        if( m_routeMode == PNS::PNS_MODE_ROUTE_DIFF_PAIR )
        {
            json pairNets = json::array();

            for( PNS::NET_HANDLE net : nets )
                pairNets.push_back( net ? utf8( m_iface->GetNetName( net ) ) : "" );

            s["nets"] = pairNets;
            s["diffPair"] = { { "width", sizes.DiffPairWidth() },
                              { "gap", sizes.DiffPairGap() },
                              { "viaGap", sizes.DiffPairViaGap() },
                              { "widthSource", utf8( sizes.GetDiffPairWidthSource() ) },
                              { "gapSource", utf8( sizes.GetDiffPairGapSource() ) } };
        }

        if( !m_router->FailureReason().IsEmpty() )
            s["failure"] = utf8( m_router->FailureReason() );

        if( busy )
        {
            std::vector<PNS::ITEM*> removed, added, heads;
            m_router->GetUpdatedItems( removed, added, heads );

            json                       tracks = json::array(), vias = json::array();
            std::set<const PNS::ITEM*> seen;

            for( PNS::ITEM* item : heads )
                addPreview( tracks, vias, item, seen );

            for( PNS::ITEM* item : added )
                addPreview( tracks, vias, item, seen );

            for( PNS::ITEM* item : heads )
                delete item;

            s["preview"] = { { "tracks", tracks }, { "vias", vias } };
        }

        j["state"] = s;
        return j;
    }

public:
    int          m_boardHandle = 0;

private:
    PCB_LAYER_ID m_activeLayer = F_Cu;
    PCB_LAYER_ID m_pairTop = F_Cu;
    PCB_LAYER_ID m_pairBottom = B_Cu;
    /// What the next route is: one track, or a differential pair (pcbnew's X and 6)
    PNS::ROUTER_MODE m_routeMode = PNS::PNS_MODE_ROUTE_SINGLE;
    bool         m_ready = false;
    bool         m_dirty = false;
    BOARD*       m_watched = nullptr;
    BOARD_WATCH  m_watch;
};


/// The board's router tool, registered in its tool manager on first use.
WEB_ROUTER_TOOL* routerOf( int aBoard, bool aCreate = true )
{
    TOOL_MANAGER* tools = SHAREDCOPPER::GetToolManager( aBoard );

    if( !tools )
        return nullptr;

    auto* tool = static_cast<WEB_ROUTER_TOOL*>( tools->FindTool( "sharedcopper.InteractiveRouter" ) );

    if( !tool && aCreate )
    {
        tool = new WEB_ROUTER_TOOL;
        tools->RegisterTool( tool );
    }

    if( tool )
        tool->m_boardHandle = aBoard;

    return tool;
}


std::string failure( const std::string& aWhy )
{
    json j;
    j["ok"] = false;
    j["error"] = aWhy;
    return j.dump();
}


/// Run one router call: a router ready on the board's view, the pointer at (@a aX, @a aY).
template <typename FN>
std::string call( int aBoard, double aX, double aY, FN&& aFn )
{
    WEB_ROUTER_TOOL* tool = routerOf( aBoard );

    if( !tool )
        return failure( "bad board handle" );

    tool->m_inCall = true;

    if( !tool->Prepare( aX, aY ) )
    {
        tool->m_inCall = false;
        return failure( "the router needs a viewer on the board" );
    }

    std::string out;

    try
    {
        out = aFn( *tool ).dump();
    }
    catch( const std::exception& e )
    {
        out = failure( std::string( "router: " ) + e.what() );
    }

    tool->m_inCall = false;
    return out;
}

} // namespace


std::string SHAREDCOPPER::RouterStart( int aBoard, double aX, double aY, int aLayer, int aMods )
{
    return call( aBoard, aX, aY, [&]( WEB_ROUTER_TOOL& t ) { return t.Start( aX, aY, aLayer, aMods ); } );
}


std::string SHAREDCOPPER::RouterMove( int aBoard, double aX, double aY, int aMods )
{
    return call( aBoard, aX, aY, [&]( WEB_ROUTER_TOOL& t ) { return t.Move( aX, aY, aMods ); } );
}


std::string SHAREDCOPPER::RouterClick( int aBoard, double aX, double aY, int aMods )
{
    return call( aBoard, aX, aY, [&]( WEB_ROUTER_TOOL& t ) { return t.Click( aX, aY, aMods ); } );
}


std::string SHAREDCOPPER::RouterFinish( int aBoard )
{
    return call( aBoard, 0, 0, [&]( WEB_ROUTER_TOOL& t ) { return t.Finish(); } );
}


std::string SHAREDCOPPER::RouterCancel( int aBoard )
{
    return call( aBoard, 0, 0, [&]( WEB_ROUTER_TOOL& t ) { return t.Cancel(); } );
}


std::string SHAREDCOPPER::RouterUndoSegment( int aBoard )
{
    return call( aBoard, 0, 0, [&]( WEB_ROUTER_TOOL& t ) { return t.UndoSegment(); } );
}


std::string SHAREDCOPPER::RouterSwitchLayer( int aBoard, int aLayer )
{
    return call( aBoard, 0, 0, [&]( WEB_ROUTER_TOOL& t ) { return t.SwitchLayer( aLayer ); } );
}


std::string SHAREDCOPPER::RouterPlaceVia( int aBoard, int aViaType )
{
    return call( aBoard, 0, 0, [&]( WEB_ROUTER_TOOL& t ) { return t.PlaceVia( aViaType ); } );
}


std::string SHAREDCOPPER::RouterFlipPosture( int aBoard )
{
    return call( aBoard, 0, 0, [&]( WEB_ROUTER_TOOL& t ) { return t.FlipPosture(); } );
}


std::string SHAREDCOPPER::RouterConfigure( int aBoard, const std::string& aJson )
{
    json cfg = json::parse( aJson, nullptr, false );

    if( !cfg.is_object() )
        return failure( "configure: expected an object" );

    return call( aBoard, 0, 0, [&]( WEB_ROUTER_TOOL& t ) { return t.Configure( cfg ); } );
}


std::string SHAREDCOPPER::RouterInfo( int aBoard )
{
    return call( aBoard, 0, 0, [&]( WEB_ROUTER_TOOL& t ) { return t.Info(); } );
}


std::string SHAREDCOPPER::RouterDragBegin( int aBoard, double aX, double aY, bool aFreeAngle, int aMods )
{
    return call( aBoard, aX, aY, [&]( WEB_ROUTER_TOOL& t ) { return t.DragBegin( aX, aY, aFreeAngle, aMods ); } );
}


std::string SHAREDCOPPER::RouterDragMove( int aBoard, double aX, double aY, int aMods )
{
    return call( aBoard, aX, aY, [&]( WEB_ROUTER_TOOL& t ) { return t.DragMove( aX, aY, aMods ); } );
}


std::string SHAREDCOPPER::RouterDragEnd( int aBoard, double aX, double aY, int aMods )
{
    return call( aBoard, aX, aY, [&]( WEB_ROUTER_TOOL& t ) { return t.DragEnd( aX, aY, aMods ); } );
}


std::string SHAREDCOPPER::RouterDragCancel( int aBoard )
{
    return call( aBoard, 0, 0, [&]( WEB_ROUTER_TOOL& t ) { return t.DragCancel(); } );
}


void SHAREDCOPPER::RouterViewChanged( int aBoard )
{
    if( WEB_ROUTER_TOOL* tool = routerOf( aBoard, false ) )
    {
        tool->m_inCall = true;
        tool->Shutdown();
        tool->m_inCall = false;
    }
}
