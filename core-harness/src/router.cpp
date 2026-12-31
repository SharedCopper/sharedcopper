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
#include "courtyard_conflicts.h"
#include "harness.h"
#include "via_stack.h"
#include "view_controls.h"
#include "viewer.h"

#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <connectivity/connectivity_algo.h>
#include <connectivity/connectivity_data.h>
#include <drc/drc_engine.h>
#include <footprint.h>
#include <generators/pcb_via_stack.h>
#include <layer_ids.h>
#include <lset.h>
#include <pad.h>
#include <pcb_generator.h>
#include <pcb_track.h>
#include <pcbnew_settings.h>
#include <ratsnest/ratsnest_data.h>
#include <router/pns_arc.h>
#include <router/pns_drag_algo.h>
#include <router/pns_itemset.h>
#include <router/pns_kicad_iface.h>
#include <router/pns_line.h>
#include <router/pns_node.h>
#include <router/pns_optimizer.h>
#include <router/pns_placement_algo.h>
#include <router/pns_router.h>
#include <router/pns_routing_settings.h>
#include <router/pns_segment.h>
#include <router/pns_solid.h>
#include <router/pns_sizes_settings.h>
#include <router/pns_tool_base.h>
#include <router/pns_via.h>
#include <settings/settings_manager.h>
#include <tool/tool_event.h>
#include <tool/tool_manager.h>
#include <tools/pcb_grid_helper.h>
#include <tools/track_via_size_ops.h>
#include <view/view.h>
#include <zone.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cmath>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <tuple>
#include <utility>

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


/// The switches of pcbnew's Interactive Router Settings, as the page names them.
struct ROUTER_SWITCH
{
    const char* name;
    bool ( PNS::ROUTING_SETTINGS::*get )() const;
    void ( PNS::ROUTING_SETTINGS::*set )( bool );
};

using RS = PNS::ROUTING_SETTINGS;

const ROUTER_SWITCH ROUTER_SWITCHES[] = {
    { "freeAngle", &RS::GetFreeAngleMode, &RS::SetFreeAngleMode },
    { "allowViolations", &RS::GetAllowDRCViolationsSetting, &RS::SetAllowDRCViolations },
    { "shoveVias", &RS::ShoveVias, &RS::SetShoveVias },
    { "jumpOverObstacles", &RS::JumpOverObstacles, &RS::SetJumpOverObstacles },
    { "removeLoops", &RS::RemoveLoops, &RS::SetRemoveLoops },
    { "smartPads", &RS::SmartPads, &RS::SetSmartPads },
    { "autoPosture", &RS::GetAutoPosture, &RS::SetAutoPosture },
    { "fixAllSegments", &RS::GetFixAllSegments, &RS::SetFixAllSegments },
    { "smoothDragged", &RS::SmoothDraggedSegments, &RS::SetSmoothDraggedSegments },
    { "optimizeDragged", &RS::GetOptimizeEntireDraggedTrack, &RS::SetOptimizeEntireDraggedTrack },
    { "restrictAngles", &RS::GetRestrictAngles, &RS::SetRestrictAngles },
    { "keepPairs", &RS::GetKeepDPCouplingWhenDragging, &RS::SetKeepDPCouplingWhenDragging },
};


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
        m_routeSelected.reset();
        m_spread.reset();

        if( m_router && m_router->RoutingInProgress() )
            m_router->StopRouting();

        m_stacks.clear();
        m_viasBefore.clear();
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

        if( m_spread )
            return beginSpread( evt );

        updateStartItem( evt );
        return beginRoute( VECTOR2D( aX, aY ) );
    }

    /// ROUTER_TOOL::prepareInteractive: start routing from m_startItem / m_startSnapPoint (@a aStartPos:
    /// where the sizes' rules are looked up).
    json beginRoute( const VECTOR2D& aStartPos )
    {
        PCB_LAYER_ID pcbLayer = startLayer();

        if( !IsCopperLayer( pcbLayer ) )
            return error( "Tracks on Copper layers only." );

        setActiveLayer( pcbLayer );

        PNS::SIZES_SETTINGS sizes( m_router->Sizes() );
        m_iface->SetStartLayerFromPCBNew( pcbLayer );
        board()->GetDesignSettings().m_TempOverrideTrackWidth = false;
        m_iface->ImportSizes( sizes, m_startItem, nullptr, aStartPos );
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

        if( m_spread )
        {
            if( m_router->RoutingInProgress() )
                spreadTo( VECTOR2I( evt.Position() ) );
        }
        else if( m_router->RoutingInProgress() )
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

        if( m_spread )
        {
            spreadTo( VECTOR2I( evt.Position() ) );

            // (a second click where the first was, or where there is no room, isn't the end yet)
            if( m_spreadBlocked || m_spreadRoot.NearestPoint( m_endSnapPoint ) == m_startSnapPoint )
                return result();

            return finishSpread( true );
        }

        updateEndItem( evt );
        bool needLayerSwitch = m_router->IsPlacingVia();
        recordStackVia();

        if( m_router->FixRoute( m_endSnapPoint, m_endItem, false, false ) )
            return finishRoute( true );

        if( !m_router->IsPlacingVia() )
            m_stackAwaitsVia = false;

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

        if( m_spread )
            return finishSpread( true );

        m_router->FixRoute( m_endSnapPoint, m_endItem, true, false );
        return finishRoute( true );
    }

    json Cancel()
    {
        m_routeSelected.reset();

        if( m_spread )
            return finishSpread( false );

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

    /// Ctrl+E (pcbnew's Route From Other End, ROUTER_TOOL's routerContinueFromEnd): commit what is
    /// placed, then route on from the net's nearest unrouted end back to where the route was. The
    /// commits join the route's one op group.
    json ContinueFromEnd()
    {
        if( !m_router->RoutingInProgress() )
            return error( "not routing" );

        PNS::ITEM* start = nullptr;

        if( m_router->ContinueFromEnd( &start ) )
        {
            m_startItem = start;
            setActiveLayer( m_iface->GetBoardLayerFromPNSLayer( m_router->GetCurrentLayer() ) );
            m_startSnapPoint = m_router->Placer()->CurrentStart();
            warpTo( m_router->Placer()->CurrentEnd() );
            return result();
        }

        wxString    why = m_router->FailureReason();
        std::string message = why.IsEmpty() ? std::string( "No unrouted end of this net to route from" ) : utf8( why );

        if( m_router->RoutingInProgress() )
            return error( message );

        // What was placed is committed, but routing could not start again from the other end
        json r = finishRoute( false );
        r["state"]["failure"] = message;
        return r;
    }

    /// F (pcbnew's Attempt Finish, ROUTER_TOOL's routerAttemptFinish): route on to the net's nearest
    /// unrouted end and finish there; if the router can't get there, the route stays as far as it got.
    json AttemptFinish()
    {
        if( !m_router->RoutingInProgress() )
            return error( "not routing" );

        if( m_router->Finish() )
            return finishRoute( true );

        if( m_router->Placer() )
            warpTo( m_router->Placer()->CurrentEnd() );

        json r = result();
        r["state"]["failure"] = "Could not finish the route to the nearest unrouted end";
        return r;
    }

    // -----------------------------------------------------------------------------------------
    // Route Selected (ROUTER_TOOL::RouteSelected): the selection's unrouted ratsnest anchors, one
    // after another. Shift+X routes each by hand, Shift+E each from its other end, Shift+F attempts
    // to finish each (the ones that can't be finished are left to the user). Esc ends the sequence;
    // a route finished or skipped goes on to the next anchor.

    /// Begin: @a aKind 0 route, 1 from the other end, 2 attempt finish (autoroute).
    json RouteSelected( const json& aKiids, int aKind )
    {
        if( m_router->RoutingInProgress() )
            return error( "already routing" );

        ROUTE_SELECTED rs;
        rs.kind = aKind;
        rs.layer = m_activeLayer;

        if( aKiids.is_array() )
        {
            for( const json& k : aKiids )
            {
                BOARD_ITEM* item = k.is_string() ? board()->ResolveItem( KIID( k.get<std::string>() ), true ) : nullptr;

                if( item && item->Type() == PCB_FOOTPRINT_T )
                {
                    for( PAD* pad : static_cast<FOOTPRINT*>( item )->Pads() )
                        rs.items.push_back( pad->m_Uuid );
                }
                else if( dynamic_cast<BOARD_CONNECTED_ITEM*>( item ) )
                {
                    rs.items.push_back( item->m_Uuid );
                }
            }
        }

        if( rs.items.empty() )
            return error( "Nothing to route: select pads, footprints, tracks or vias" );

        m_routeSelected = std::move( rs );
        return RouteSelectedNext();
    }

    /// The next unrouted anchor. Attempt-finish routes are committed as they succeed; the call
    /// returns when one needs the user (routing), or the auto-routed ones so far are ready as one
    /// change (ops, the sequence still on: the next call starts the user's), or nothing is left.
    json RouteSelectedNext()
    {
        if( !m_routeSelected )
            return error( "not routing selected items" );

        if( m_router->RoutingInProgress() )
            return error( "already routing" );

        WEB_PNS_IFACE*        iface = static_cast<WEB_PNS_IFACE*>( m_iface );
        BOARD_CONNECTED_ITEM* item = nullptr;
        VECTOR2I              pos;

        while( nextAnchor( item, pos ) )
        {
            setActiveLayer( m_routeSelected->layer );
            m_router->ClearViewDecorations();
            m_startItem = m_router->GetWorld()->FindItemByParent( item );
            m_startSnapPoint = pos;

            if( !beginRoute( m_startSnapPoint ).value( "ok", false ) )
            {
                m_routeSelected->visited.insert( anchorKey( item, pos ) );
                continue;
            }

            if( m_routeSelected->kind == 2 && m_router->Finish() )
            {
                m_router->CommitRouting();
                highlightNets( false );
                m_routeSelected->visited.insert( anchorKey( item, pos ) );
                continue;
            }

            if( !iface->m_groups.empty() )
            {
                // The routes finished so far are one change before the user's own (pcbnew's undo
                // grouping): this one starts again on the next call
                m_router->StopRouting();
                json r = endInteraction();
                r["state"]["routeSelected"] = true;
                return r;
            }

            m_routeSelected->visited.insert( anchorKey( item, pos ) );

            if( m_routeSelected->kind == 1 )
            {
                PNS::ITEM* start = nullptr;

                if( m_router->ContinueFromEnd( &start ) )
                {
                    m_startItem = start;
                    setActiveLayer( m_iface->GetBoardLayerFromPNSLayer( m_router->GetCurrentLayer() ) );
                    m_startSnapPoint = m_router->Placer()->CurrentStart();
                    warpTo( m_router->Placer()->CurrentEnd() );
                }
                else if( !m_router->RoutingInProgress() )
                {
                    continue;
                }
            }
            else if( m_routeSelected->kind == 2 && m_router->Placer() )
            {
                // As far as the router got: the user takes it from there
                warpTo( m_router->Placer()->CurrentEnd() );
            }

            return result();
        }

        m_routeSelected.reset();
        return endInteraction();
    }

    /// Cancel Current Item (pcbnew's, in Route Selected): this route ends as Esc would end it, the
    /// sequence goes on with the next anchor.
    json RouteSelectedSkip()
    {
        if( !m_routeSelected )
            return error( "not routing selected items" );

        if( !m_router->RoutingInProgress() )
            return result();

        m_router->AbortPlacement();
        return finishRoute( true );
    }

    // -----------------------------------------------------------------------------------------
    // The selected tracks, changed by the router

    /// Optimize Selected Track(s) (ROUTER_TOOL::OptimizeSelected): each track's whole line is made simpler, where that
    /// breaks no rule. One change. The answer has how many lines changed, and how many tracks were left out and why.
    json OptimizeSelected( const json& aKiids )
    {
        if( m_router->RoutingInProgress() )
            return error( "already routing" );

        m_router->SyncWorld();

        int lines = 0, pairs = 0, arcs = 0, locked = 0;

        for( const KIID& id : tracksOf( aKiids, locked ) )
        {
            // (a segment of a line that was simplified already may be gone)
            auto*                track = dynamic_cast<BOARD_CONNECTED_ITEM*>( board()->ResolveItem( id, true ) );
            PNS::NODE*           world = m_router->GetWorld();
            PNS::RULE_RESOLVER*  rules = world->GetRuleResolver();
            PNS::ITEM*           item = track ? world->FindItemByParent( track ) : nullptr;

            if( !item || !item->OfKind( PNS::ITEM::SEGMENT_T | PNS::ITEM::ARC_T ) )
                continue;

            // (as pcbnew: one line of a pair can't be simplified without the other)
            if( rules && rules->DpCoupledNet( track->GetNet() ) )
            {
                pairs++;
                continue;
            }

            PNS::LINE original = world->AssembleLine( static_cast<PNS::LINKED_ITEM*>( item ) );

            if( original.ArcCount() > 0 )
            {
                arcs++;
                continue;
            }

            if( lineLocked( original ) )
            {
                locked++;
                continue;
            }

            PNS::NODE* branch = world->Branch();
            branch->Remove( original );

            PNS::LINE optimized( original );
            optimized.ClearLinks();

            int effort = PNS::OPTIMIZER::MERGE_SEGMENTS | PNS::OPTIMIZER::MERGE_OBTUSE | PNS::OPTIMIZER::MERGE_COLINEAR
                         | PNS::OPTIMIZER::SMART_PADS | PNS::OPTIMIZER::FANOUT_CLEANUP;

            if( m_router->Settings().GetRestrictAngles() )
                effort |= PNS::OPTIMIZER::REQUIRE_OBTUSE_ANGLES;

            if( !PNS::OPTIMIZER::Optimize( &optimized, effort, branch ) || optimized.CompareGeometry( original )
                || branch->CheckColliding( &optimized ) )
            {
                delete branch;
                continue;
            }

            branch->Add( optimized );
            m_router->CommitRouting( branch );
            lines++;
        }

        m_iface->SetCommitFlags( 0 );

        json r = endInteraction();
        r["optimized"] = { { "lines", lines }, { "pairs", pairs }, { "arcs", arcs }, { "locked", locked } };
        return r;
    }

    /// Spread Tracks (ROUTER_TOOL::SpreadTracks): the next Start() is on the track the given ones are pushed away from,
    /// Move() goes along it, and Click() ends it.
    json SpreadTracks( const json& aKiids )
    {
        if( m_router->RoutingInProgress() )
            return error( "already routing" );

        int               locked = 0;
        std::vector<KIID> tracks = tracksOf( aKiids, locked );

        if( tracks.empty() )
            return error( locked ? "These tracks are locked. Unlock them to spread them." : "Select the tracks to spread." );

        m_spread = std::move( tracks );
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

    /// Place Microvia Stack at Track End (ROUTER_TOOL::onViaStackCommand), with the chosen preset (@a aPreset; -1: the
    /// current one). Vias on top of each other: one via for the router, which the end of the route makes a stack. A
    /// stepped stack: the track ends here, and the answer's "stack" is where Place Microvia Stack takes over.
    json PlaceViaStack( int aPreset )
    {
        BOARD_DESIGN_SETTINGS&               bds = board()->GetDesignSettings();
        const std::vector<VIA_STACK_PRESET>& presets = bds.m_ViaStackPresets;

        if( !m_router->RoutingInProgress() || !m_router->Placer() )
            return error( "not routing" );

        if( presets.empty() )
            return error( "There are no microvia stack presets. Add one in Board Setup, under Microvia Stacks." );

        if( m_routeMode == PNS::PNS_MODE_ROUTE_DIFF_PAIR )
            return error( "A microvia stack goes at the end of a single track, not of a differential pair." );

        if( aPreset >= 0 )
            bds.SetViaStackIndex( aPreset );

        // A copy: the board's list may change before the route ends
        const VIA_STACK_PRESET preset = presets[std::clamp( bds.GetViaStackIndex(), 0, (int) presets.size() - 1 )];
        const PCB_LAYER_ID     current = m_iface->GetBoardLayerFromPNSLayer( m_router->GetCurrentLayer() );

        if( !PCB_VIA_STACK::IsSpanValid( board(), preset.m_StartLayer, preset.m_EndLayer ) )
            return error( "The microvia stack preset's layers are not on this board." );

        // From the end layer the stack goes back the way it came
        const PCB_LAYER_ID target = current == preset.m_StartLayer ? preset.m_EndLayer
                                    : current == preset.m_EndLayer ? preset.m_StartLayer
                                                                   : UNDEFINED_LAYER;

        if( target == UNDEFINED_LAYER )
        {
            return error( "This microvia stack runs between " + utf8( board()->GetLayerName( preset.m_StartLayer ) )
                          + " and " + utf8( board()->GetLayerName( preset.m_EndLayer ) )
                          + ". Route on one of them to place it." );
        }

        if( preset.m_Staggered )
            return handOverStack( current, target );

        NETINFO_ITEM* net = m_router->GetCurrentNets().empty()
                                    ? nullptr
                                    : static_cast<NETINFO_ITEM*>( m_router->GetCurrentNets()[0] );
        const int     netCode = net ? net->GetNetCode() : (int) NETINFO_LIST::UNCONNECTED;
        int           size = preset.m_ViaSize > 0 ? preset.m_ViaSize : bds.GetCurrentViaSize();
        int           drill = preset.m_ViaDrill > 0 ? preset.m_ViaDrill : bds.GetCurrentViaDrill();

        if( preset.m_UseNetclass )
        {
            const NETCLASS* nc = net ? net->GetNetClass() : nullptr;

            // The size the stack's own vias will get from the rules
            PCB_VIA dummy( board() );
            dummy.SetFlags( ROUTER_TRANSIENT );
            dummy.SetViaType( VIATYPE::MICROVIA );
            dummy.SetLayerPair( current, target );
            dummy.SetNetCode( netCode );
            dummy.SetPosition( m_endSnapPoint );
            dummy.SetSizeFromRules( nc && nc->HasuViaDiameter() ? nc->GetuViaDiameter() : bds.GetCurrentViaSize(),
                                    nc && nc->HasuViaDrill() ? nc->GetuViaDrill() : bds.GetCurrentViaDrill() );
            size = dummy.GetWidth( PADSTACK::ALL_LAYERS );
            drill = dummy.GetDrillValue();
        }

        if( m_stacks.empty() )
            m_viasBefore = PCB_VIA_STACK::CollectExpandableMicrovias( board() );

        m_stacks.push_back( { current, target, netCode, preset, std::nullopt } );
        m_stackAwaitsVia = true;

        PNS::SIZES_SETTINGS sizes = m_router->Sizes();
        sizes.ClearLayerPairs();
        sizes.SetViaDiameter( size );
        sizes.SetViaDrill( drill );
        sizes.SetViaType( VIATYPE::MICROVIA );
        sizes.AddLayerPair( pns( current ), pns( target ) );
        m_router->UpdateSizes( sizes );

        if( !m_router->IsPlacingVia() )
            m_router->ToggleViaPlacement();

        TOOL_EVENT evt = Motion( m_endSnapPoint.x, m_endSnapPoint.y, 0 );
        updateEndItem( evt );
        m_router->Move( m_endSnapPoint, m_endItem );
        return result();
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

        // pcbnew's Interactive Router Settings (DIALOG_PNS_SETTINGS)
        if( aCfg.contains( "settings" ) && aCfg["settings"].is_object() )
        {
            for( const ROUTER_SWITCH& s : ROUTER_SWITCHES )
            {
                const json on = aCfg["settings"].value( s.name, json() );

                if( on.is_boolean() )
                    ( rs.*s.set )( on.get<bool>() );
            }
        }

        // Spread Tracks' distance; while spreading, the tracks follow
        if( aCfg.contains( "spreadDistance" ) && aCfg["spreadDistance"].is_number() )
        {
            rs.SetSpreadTracksDistance( std::clamp( aCfg["spreadDistance"].get<int>(), 0, 10000000 ) );

            if( m_spread && m_router->RoutingInProgress() )
                spreadTo( m_endSnapPoint );
        }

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

            // TRACK_WIDTH_MENU: a width of the list overrides Use Starting Track Width for this route
            bds.SetTrackWidthIndex( i );
            bds.UseCustomTrackViaSize( false );
            bds.m_TempOverrideTrackWidth = true;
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

        // DIALOG_TRACK_VIA_SIZE (Custom Track/Via Size..., Q): the custom values, checked as it does
        if( aCfg.contains( "custom" ) && aCfg["custom"].is_object() )
        {
            const json& c = aCfg["custom"];

            for( const char* key : { "track", "via", "drill" } )
            {
                if( !c.contains( key ) || !c[key].is_number() )
                    return error( "custom: {track, via, drill} in nm" );
            }

            const int minSize = (int) ( 0.01 * pcbIUScale.IU_PER_MM );
            const int track = (int) std::llround( c["track"].get<double>() );
            const int via = (int) std::llround( c["via"].get<double>() );
            const int drill = (int) std::llround( c["drill"].get<double>() );

            for( const auto& [label, value] : { std::pair{ "Track width", track }, std::pair{ "Via diameter", via },
                                                std::pair{ "Via hole", drill } } )
            {
                if( value < minSize )
                    return error( std::string( label ) + " must be at least 0.01 mm." );
            }

            if( std::optional<PCB_VIA::VIA_PARAMETER_ERROR> e = PCB_VIA::ValidateViaParameters( via, drill ) )
                return error( utf8( e->m_Message ) );

            bds.SetCustomTrackWidth( track );
            bds.SetCustomViaSize( via );
            bds.SetCustomViaDrill( drill );
            bds.m_TempOverrideTrackWidth = true;
            bds.UseCustomTrackViaSize( true );
            sizesChanged = true;
        }

        // TRACK_WIDTH_MENU's other choices (ROUTER_TOOL's Select Track/Via Width)
        if( aCfg.contains( "sizes" ) && aCfg["sizes"].is_string() )
        {
            std::string sizes = aCfg["sizes"];

            if( sizes == "connected" )
            {
                bds.UseCustomTrackViaSize( false );
                bds.m_UseConnectedTrackWidth = true;
                bds.m_TempOverrideTrackWidth = false;
            }
            else if( sizes == "netclass" )
            {
                bds.UseCustomTrackViaSize( false );
                bds.m_UseConnectedTrackWidth = false;
                bds.SetViaSizeIndex( 0 );
                bds.SetTrackWidthIndex( 0 );
            }
            else
            {
                return error( "sizes must be connected or netclass (custom: give custom)" );
            }

            sizesChanged = true;
        }

        // BOARD_EDITOR_CONTROL::AutoTrackWidth (the toolbar's Automatically select track width), to the state given
        if( aCfg.contains( "autoWidth" ) && aCfg["autoWidth"].is_boolean() )
        {
            bool on = aCfg["autoWidth"].get<bool>();
            bool now = bds.m_UseConnectedTrackWidth && !bds.UseCustomTrackViaSize();

            if( on != now )
            {
                if( bds.UseCustomTrackViaSize() )
                {
                    bds.UseCustomTrackViaSize( false );
                    bds.m_UseConnectedTrackWidth = true;
                }
                else
                {
                    bds.m_UseConnectedTrackWidth = !bds.m_UseConnectedTrackWidth;
                }

                sizesChanged = true;
            }
        }

        // BOARD_EDITOR_CONTROL's Switch Track Width to Next / Previous (W, Shift+W; a pair's size in
        // differential pair mode) and Increase / Decrease Via Size (', \) with nothing selected
        if( aCfg.contains( "step" ) && aCfg["step"].is_object() )
        {
            const json&       step = aCfg["step"];
            const std::string what = step.value( "what", "" );
            const bool        increase = step.value( "increase", true );

            if( what == "trackWidth" )
            {
                bool routing = m_router->RoutingInProgress();

                StepTrackWidthIndex( bds, increase, m_routeMode == PNS::PNS_MODE_ROUTE_DIFF_PAIR,
                                     routing && m_router->GetState() == PNS::ROUTER::ROUTE_TRACK );
            }
            else if( what == "viaSize" )
            {
                StepViaSizeIndex( bds, increase );
            }
            else
            {
                return error( "step.what must be trackWidth or viaSize" );
            }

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

        json settings = json::object();

        for( const ROUTER_SWITCH& s : ROUTER_SWITCHES )
            settings[s.name] = ( m_router->Settings().*s.get )();

        j["settings"] = settings;
        j["spreadDistance"] = m_router->Settings().GetSpreadTracksDistance();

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
        // TRACK_WIDTH_MENU's checks
        j["useConnectedWidth"] = bds.m_UseConnectedTrackWidth && !bds.UseCustomTrackViaSize();
        j["useCustom"] = bds.UseCustomTrackViaSize();
        j["custom"] = { { "track", bds.GetCustomTrackWidth() },
                        { "via", bds.GetCustomViaSize() },
                        { "drill", bds.GetCustomViaDrill() } };
        j["viaStacks"] = SHAREDCOPPER::ViaStackPresets( board() );
        j["layerPair"] = { (int) m_pairTop, (int) m_pairBottom };
        j["copperLayers"] = layers;
        j["activeLayer"] = (int) m_activeLayer;
        return j;
    }

    // -----------------------------------------------------------------------------------------
    // Dragging (ROUTER_TOOL::performDragging, drag 45 / free angle)

    /// @a aKiids: the items to drag (pcbnew's D on a selection, ROUTER_TOOL::InlineDrag); empty: what
    /// is under the pointer (a press on a track in the select tool).
    json DragBegin( double aX, double aY, bool aFreeAngle, int aMods, const json& aKiids )
    {
        if( m_router->RoutingInProgress() )
            return error( "already routing" );

        m_router->ClearViewDecorations();
        TOOL_EVENT evt = Motion( aX, aY, aMods );

        if( aKiids.is_array() && !aKiids.empty() )
            return dragItems( aKiids, VECTOR2I( KiROUND( aX ), KiROUND( aY ) ), aFreeAngle );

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

    /// ROUTER_TOOL::InlineBreakTrack() and breakTrack(): the track or arc in two, at the point of it nearest to the
    /// pointer.
    json BreakTrack( const std::string& aKiid, double aX, double aY, int aMods )
    {
        if( m_router->RoutingInProgress() )
            return error( "already routing" );

        BOARD_ITEM* item = board()->ResolveItem( KIID( aKiid ), true );

        if( !item || ( item->Type() != PCB_TRACE_T && item->Type() != PCB_ARC_T ) )
            return error( "Select one track." );

        // The stack manages its trace as a unit, and a fragment would drop out of the group
        if( PCB_GENERATOR* generator = dynamic_cast<PCB_GENERATOR*>( item->GetParentGroup() ) )
        {
            if( generator->GetGeneratorType() == PCB_VIA_STACK::GENERATOR_TYPE )
                return error( "The tracks of a via stack can't be broken." );
        }

        updateStartItem( Motion( aX, aY, aMods ) ); // (grid and snapping, as the modifiers have them)
        m_router->SyncWorld();

        PNS::ITEM* track = m_router->GetWorld()->FindItemByParent( item );

        if( !track || !track->OfKind( PNS::ITEM::SEGMENT_T | PNS::ITEM::ARC_T ) )
            return error( "Select one track." );

        m_router->BreakSegmentOrArc( track, snapToItem( track, VECTOR2I( KiROUND( aX ), KiROUND( aY ) ) ) );
        m_iface->SetCommitFlags( 0 );
        return endInteraction();
    }

    json DragMove( double aX, double aY, int aMods )
    {
        if( !m_router->RoutingInProgress() )
            return error( "not dragging" );

        TOOL_EVENT evt = Motion( aX, aY, aMods );
        updateEndItem( evt );
        m_router->Move( m_endSnapPoint, m_endItem );

        if( m_dragFootprint )
            footprintDragFeedback( m_endSnapPoint - m_dragOrigin );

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

    using ANCHOR_KEY = std::tuple<KIID, int, int>;

    static ANCHOR_KEY anchorKey( const BOARD_ITEM* aItem, const VECTOR2I& aPos ) { return { aItem->m_Uuid, aPos.x, aPos.y }; }

    /// The first ratsnest anchor on one of the selected items not yet routed or tried (RouteSelected's
    /// per-item anchors, read again each time: a route just committed takes its anchor away).
    bool nextAnchor( BOARD_CONNECTED_ITEM*& aItem, VECTOR2I& aPos )
    {
        std::shared_ptr<CONNECTIVITY_DATA> connectivity = board()->GetConnectivity();

        for( const KIID& id : m_routeSelected->items )
        {
            auto* item = dynamic_cast<BOARD_CONNECTED_ITEM*>( board()->ResolveItem( id, true ) );
            RN_NET* net = item ? connectivity->GetRatsnestForNet( item->GetNetCode() ) : nullptr;

            if( !net )
                continue;

            for( const CN_EDGE& edge : net->GetEdges() )
            {
                std::shared_ptr<const CN_ANCHOR> target = edge.GetTargetNode();
                std::shared_ptr<const CN_ANCHOR> source = edge.GetSourceNode();

                if( !source || source->Dirty() || !target || target->Dirty() )
                    continue;

                std::shared_ptr<const CN_ANCHOR> anchor = source->Parent() == item   ? source
                                                          : target->Parent() == item ? target
                                                                                     : nullptr;

                if( !anchor || !anchor->Valid() || m_routeSelected->visited.count( anchorKey( item, anchor->Pos() ) ) )
                    continue;

                aItem = item;
                aPos = anchor->Pos();
                return true;
            }
        }

        return false;
    }

    /// The pointer is where the route got to (pcbnew warps the mouse there); its next move takes it on.
    void warpTo( const VECTOR2I& aPos )
    {
        static_cast<SHAREDCOPPER::WEB_VIEW_CONTROLS*>( controls() )->SetMouse( aPos );
        TOOL_EVENT evt = Motion( aPos.x, aPos.y, 0 );
        updateEndItem( evt );
    }

    bool m_inCall = false;

private:
    /// ROUTER_TOOL::InlineDrag for given items: one footprint (the router's component drag: its
    /// pads, zones and copper or edge shapes as solids, the tracks on them following), or tracks
    /// and vias (the segment or multi-segment dragger). The drag starts on the dragged item
    /// nearest @a aPointer.
    json dragItems( const json& aKiids, const VECTOR2I& aPointer, bool aFreeAngle )
    {
        std::vector<BOARD_ITEM*> items;

        for( const json& id : aKiids )
        {
            BOARD_ITEM* item = id.is_string() ? board()->ResolveItem( KIID( id.get<std::string>() ), true ) : nullptr;

            if( !item )
                return error( "drag: no item " + id.dump() );

            if( item->IsLocked() )
                return error( "The selected item is locked." );

            items.push_back( item );
        }

        // The world may be stale after a move (InlineDrag syncs it too)
        m_router->SyncWorld();
        PNS::NODE*    world = m_router->GetWorld();
        PNS::ITEM_SET itemsToDrag;
        FOOTPRINT*    footprint = nullptr;

        if( items.size() == 1 && items[0]->Type() == PCB_FOOTPRINT_T )
        {
            footprint = static_cast<FOOTPRINT*>( items[0] );

            for( PAD* pad : footprint->Pads() )
            {
                // A padstack with per-layer geometry is more than one router solid
                for( PNS::ITEM* solid : world->FindItemsByParent( pad ) )
                    itemsToDrag.Add( solid );
            }

            // A footprint with no copper the router can see cannot be dragged
            if( !itemsToDrag.Count( PNS::ITEM::SOLID_T ) )
                return error( "this footprint has no pads the router can drag" );

            for( ZONE* zone : footprint->Zones() )
            {
                for( PNS::ITEM* solid : world->FindItemsByParent( zone ) )
                    itemsToDrag.Add( solid );
            }

            for( BOARD_ITEM* shape : footprint->GraphicalItems() )
            {
                if( shape->GetLayer() == Edge_Cuts || shape->GetLayer() == Margin || IsCopperLayer( shape->GetLayer() ) )
                {
                    for( PNS::ITEM* solid : world->FindItemsByParent( shape ) )
                        itemsToDrag.Add( solid );
                }
            }
        }
        else
        {
            for( BOARD_ITEM* item : items )
            {
                PNS::ITEM* pnsItem = world->FindItemByParent( item );

                if( !pnsItem || !pnsItem->OfKind( PNS::ITEM::SEGMENT_T | PNS::ITEM::ARC_T | PNS::ITEM::VIA_T ) )
                    return error( "the router drags tracks, vias and one footprint" );

                itemsToDrag.Add( pnsItem );
            }
        }

        // Start on the dragged item nearest the pointer
        int         layer = pns( m_activeLayer );
        PNS::ITEM*  closest = nullptr;
        SEG::ecoord closestDistSq = std::numeric_limits<SEG::ecoord>::max();

        for( PNS::ITEM* item : itemsToDrag.Items() )
        {
            const SHAPE* shape = item->Shape( layer );

            if( !shape )
                continue;

            SEG::ecoord distSq = shape->SquaredDistance( aPointer, 0 );

            if( distSq < closestDistSq )
            {
                closestDistSq = distSq;
                closest = item;
            }
        }

        VECTOR2I p = aPointer;
        m_startItem = closest;

        if( closest )
            p = snapToItem( closest, aPointer );

        // A footprint moves by whole grid steps from the pointer, as InlineDrag's cursor
        if( footprint )
            p = KiROUND( controls()->GetCursorPosition( true ) );

        int mode = PNS::DM_ANY | ( aFreeAngle && !footprint ? PNS::DM_FREE_ANGLE : 0 );

        if( !m_router->StartDragging( p, itemsToDrag, mode ) )
        {
            m_startItem = nullptr;
            wxString why = m_router->FailureReason();
            return error( why.IsEmpty() ? std::string( "cannot drag this" ) : utf8( why ) );
        }

        if( closest && closest->Net() )
            highlightNets( true, { closest->Net() } );

        m_gridHelper->SetAuxAxes( true, p );
        m_startSnapPoint = p;
        m_endSnapPoint = p;

        if( footprint )
        {
            m_dragFootprint = footprint;
            m_dragOrigin = p;
            m_dragOffset = VECTOR2I( 0, 0 );
            m_courtyards = std::make_unique<SHAREDCOPPER::COURTYARD_CONFLICTS>( board(), view(), items );
            startFootprintRatsnest();
            view()->ClearPreview();
            view()->InitPreview();
        }

        // Prime the collision detection (InlineDrag)
        m_router->Move( p, nullptr );

        if( m_dragFootprint )
            footprintDragFeedback( VECTOR2I( 0, 0 ) );

        return result();
    }

    /// The footprint's pads whose ratsnest follows it (InlineDrag's dynamicItems).
    void startFootprintRatsnest()
    {
        PCBNEW_SETTINGS*                   cfg = GetAppSettings<PCBNEW_SETTINGS>( "pcbnew" );
        const bool                         showAll = cfg && cfg->m_Display.m_ShowModuleRatsnest;
        std::shared_ptr<CONNECTIVITY_DATA> connectivity = board()->GetConnectivity();

        m_dragRatsnest.clear();

        for( PAD* pad : m_dragFootprint->Pads() )
        {
            if( ( pad->GetLocalRatsnestVisible() || showAll ) && !connectivity->GetRatsnestForPad( pad ).empty() )
                m_dragRatsnest.push_back( pad );
        }

        if( m_dragRatsnest.empty() )
            return;

        m_dragDynamic = std::make_unique<CONNECTIVITY_DATA>( connectivity, m_dragRatsnest, true );
        connectivity->BlockRatsnestItems( m_dragRatsnest );
    }

    /// What InlineDrag draws while a footprint follows the pointer: the router shows its pads (and
    /// the tracks it pushes), the preview the rest of the footprint moved by @a aOffset, the
    /// footprint itself hidden, its ratsnest from where it would land.
    void footprintDragFeedback( const VECTOR2I& aOffset )
    {
        FOOTPRINT* footprint = m_dragFootprint;
        view()->ClearPreview();

        auto preview = [&]( BOARD_ITEM* aItem )
        {
            BOARD_ITEM* copy = static_cast<BOARD_ITEM*>( aItem->Clone() );
            copy->Move( aOffset );
            view()->AddToPreview( copy );
        };

        for( BOARD_ITEM* drawing : footprint->GraphicalItems() )
        {
            preview( drawing );
            view()->Hide( drawing, true );
        }

        for( PAD* pad : footprint->Pads() )
        {
            // Pads with copper or holes are the router's
            if( ( pad->GetLayerSet() & LSET::AllCuMask() ).none() && pad->GetDrillSize().x == 0 )
                preview( pad );

            view()->Hide( pad, true );
        }

        preview( &footprint->Reference() );
        view()->Hide( &footprint->Reference(), true );
        preview( &footprint->Value() );
        view()->Hide( &footprint->Value(), true );

        // (Where it would land; it is drawn as the preview, so only the others are marked)
        footprint->Move( aOffset );
        m_courtyards->Update( false );
        footprint->Move( -aOffset );

        if( m_dragDynamic )
        {
            m_dragDynamic->Move( aOffset - m_dragOffset );
            board()->GetConnectivity()->ComputeLocalRatsnest( m_dragRatsnest, m_dragDynamic.get(), aOffset );
            SHAREDCOPPER::ViewerLocalRatsnestChanged( m_boardHandle );
        }

        m_dragOffset = aOffset;
    }

    /// The footprint drag is over: the footprint shown again, the preview and its ratsnest gone.
    void endFootprintDrag()
    {
        FOOTPRINT* footprint = m_dragFootprint;
        m_dragFootprint = nullptr;
        m_courtyards.reset();

        for( BOARD_ITEM* drawing : footprint->GraphicalItems() )
            view()->Hide( drawing, false );

        view()->Hide( &footprint->Reference(), false );
        view()->Hide( &footprint->Value(), false );

        for( PAD* pad : footprint->Pads() )
            view()->Hide( pad, false );

        view()->ClearPreview();
        view()->ShowPreview( false );

        if( m_dragDynamic )
        {
            board()->GetConnectivity()->ClearLocalRatsnest();
            m_dragDynamic.reset();
            SHAREDCOPPER::ViewerLocalRatsnestChanged( m_boardHandle );
        }

        m_dragRatsnest.clear();
    }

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

    /// ROUTER_TOOL::recordPendingStackViaPos: where the click now coming leaves the newest stack's via.
    void recordStackVia()
    {
        if( !m_stackAwaitsVia || m_stacks.empty() || !m_router->IsPlacingVia() )
            return;

        const PNS::ITEM_SET traces = m_router->Placer() ? m_router->Placer()->Traces() : PNS::ITEM_SET();

        if( PNS::LINE* line = traces.Size() > 0 ? dynamic_cast<PNS::LINE*>( traces[0] ) : nullptr; line && line->EndsWithVia() )
            m_stacks.back().at = line->Via().Pos();
    }

    /// A stepped stack: the track is fixed up to here and the route ends; the drawing tool places the vias, and the page
    /// starts the next route at the last one.
    json handOverStack( PCB_LAYER_ID aFrom, PCB_LAYER_ID aTo )
    {
        if( m_router->IsPlacingVia() )
            m_router->ToggleViaPlacement();

        VECTOR2I head = m_endSnapPoint;

        {
            const PNS::ITEM_SET traces = m_router->Placer()->Traces();

            if( PNS::LINE* line = traces.Size() > 0 ? dynamic_cast<PNS::LINE*>( traces[0] ) : nullptr; line && line->PointCount() > 0 )
                head = line->CLine().CLastPoint();
        }

        if( !m_router->FixRoute( head, m_endItem, true, false ) )
            return error( "There is no room for a microvia stack here. Move the end of the track, and try again." );

        m_routeSelected.reset();

        json r = finishRoute( true );
        r["stack"] = { { "x", head.x }, { "y", head.y }, { "from", (int) aFrom }, { "to", (int) aTo } };
        return r;
    }

    /// ROUTER_TOOL::finishInteractive's end: the vias this route placed for stacks become stacks of one-layer microvias.
    void expandStacks()
    {
        m_stackAwaitsVia = false;

        if( m_stacks.empty() )
            return;

        const std::vector<PENDING_STACK> stacks = std::exchange( m_stacks, {} );
        const std::set<KIID>             before = std::exchange( m_viasBefore, {} );

        auto presetOf = [&]( PCB_VIA* aVia ) -> const VIA_STACK_PRESET*
        {
            if( before.count( aVia->m_Uuid ) )
                return nullptr;

            for( const PENDING_STACK& s : stacks )
            {
                if( s.at && *s.at == aVia->GetPosition() && s.net == aVia->GetNetCode()
                    && ( ( aVia->TopLayer() == s.from && aVia->BottomLayer() == s.to )
                         || ( aVia->TopLayer() == s.to && aVia->BottomLayer() == s.from ) ) )
                {
                    return &s.preset;
                }
            }

            return nullptr;
        };

        WEB_PNS_IFACE*                iface = static_cast<WEB_PNS_IFACE*>( m_iface );
        std::unique_ptr<BOARD_COMMIT> commit =
                SHAREDCOPPER::MakeCaptureCommit( GetManager(), &iface->m_groups, &iface->m_orphans );

        if( PCB_VIA_STACK::ExpandMultiHopMicrovias( board(), commit.get(), presetOf ) > 0 )
        {
            commit->Push( wxS( "Expand Microvia Stacks" ), APPEND_UNDO );
            m_dirty = true; // the router's own world still has the one via
        }
    }

    /// The tracks and arcs of @a aKiids that aren't locked (@a aLocked: how many are).
    std::vector<KIID> tracksOf( const json& aKiids, int& aLocked )
    {
        std::vector<KIID> tracks;

        if( !aKiids.is_array() )
            return tracks;

        for( const json& k : aKiids )
        {
            BOARD_ITEM* item = k.is_string() ? board()->ResolveItem( KIID( k.get<std::string>() ), true ) : nullptr;

            if( !item || ( item->Type() != PCB_TRACE_T && item->Type() != PCB_ARC_T ) )
                continue;

            if( item->IsLocked() )
                aLocked++;
            else
                tracks.push_back( item->m_Uuid );
        }

        return tracks;
    }

    static bool lineLocked( const PNS::LINE& aLine )
    {
        for( const PNS::LINKED_ITEM* link : aLine.Links() )
        {
            if( link->Parent() && link->Parent()->IsLocked() )
                return true;
        }

        return false;
    }

    json beginSpread( const TOOL_EVENT& aEvent )
    {
        m_router->SyncWorld();

        PNS::NODE*     world = m_router->GetWorld();
        PNS::ITEM_SET  spreadable;
        const VECTOR2I at( aEvent.Position() );

        for( const KIID& id : *m_spread )
        {
            BOARD_ITEM* item = board()->ResolveItem( id, true );
            PNS::ITEM*  track = item ? world->FindItemByParent( item ) : nullptr;

            if( !track || !track->OfKind( PNS::ITEM::SEGMENT_T | PNS::ITEM::ARC_T ) )
                continue;

            if( !lineLocked( world->AssembleLine( static_cast<PNS::LINKED_ITEM*>( track ) ) ) )
                spreadable.Add( track );
        }

        if( spreadable.Empty() )
        {
            m_spread.reset();
            return error( "These tracks can't be spread, because they are locked or deleted." );
        }

        // The track under the pointer, on the layer the others are on
        m_startItem = nullptr;
        const PNS::ITEM_SET under = world->HitTest( at );

        for( const PNS::ITEM* item : under.CItems() )
        {
            if( item->OfKind( PNS::ITEM::SEGMENT_T | PNS::ITEM::ARC_T ) && item->Layer() == spreadable[0]->Layer() )
                m_startItem = const_cast<PNS::ITEM*>( item );
        }

        if( !m_startItem )
            return error( "Click the track to spread the others away from, on the same layer." );

        // (on the track itself: nothing here is on the grid)
        const PNS::LINE root = world->AssembleLine( static_cast<PNS::LINKED_ITEM*>( m_startItem ) );
        m_startSnapPoint = root.CLine().NearestPoint( at );
        m_endSnapPoint = m_startSnapPoint;
        m_endItem = nullptr;
        m_router->SetMode( PNS::PNS_MODE_SPREAD_TRACKS );

        if( !m_router->StartRouting( m_startSnapPoint, m_startItem, m_startItem->Layer(), spreadable ) )
        {
            m_router->SetMode( m_routeMode );
            m_startItem = nullptr;
            return error( "These tracks can't be spread away from this one. Click a track next to them." );
        }

        m_spreadRoot = root.CLine();
        spreadTo( m_startSnapPoint );
        return result();
    }

    void spreadTo( const VECTOR2I& aPoint )
    {
        m_endSnapPoint = aPoint;
        m_endItem = nullptr;

        // (at the start there is nothing to spread yet)
        const bool moved = m_spreadRoot.NearestPoint( aPoint ) != m_startSnapPoint;
        m_spreadBlocked = !m_router->Move( m_endSnapPoint, nullptr ) && moved;
    }

    json finishSpread( bool aCommit )
    {
        if( m_router->RoutingInProgress() )
        {
            if( aCommit )
                m_router->CommitRouting();
            else
                m_router->StopRouting();
        }

        m_spread.reset();
        m_router->SetMode( m_routeMode );
        m_iface->SetCommitFlags( 0 );
        return endInteraction();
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
        if( m_dragFootprint )
            endFootprintDrag();

        m_router->StopRouting();
        m_router->ClearViewDecorations();
        m_startItem = nullptr;
        m_endItem = nullptr;
        m_gridHelper->SetAuxAxes( false );
        controls()->ForceCursorPosition( false );
        highlightNets( false );
        expandStacks();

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
        s["dragging"] = busy && ( state == PNS::ROUTER::DRAG_SEGMENT || state == PNS::ROUTER::DRAG_COMPONENT );

        // A footprint the router drags: how far it has come (presence)
        if( busy && m_dragFootprint )
        {
            s["footprint"] = { { "kiid", m_dragFootprint->m_Uuid.AsStdString() },
                               { "dx", m_dragOffset.x },
                               { "dy", m_dragOffset.y } };
        }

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

        s["routeSelected"] = m_routeSelected.has_value();
        s["spread"] = m_spread.has_value();

        if( m_spread )
        {
            s["spreadCount"] = m_spread->size();
            s["spreadBlocked"] = busy && m_spreadBlocked;
        }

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
    /// A Route Selected sequence: the items (a footprint's pads), its kind, the layer it started on
    /// (each route starts there again), the anchors routed or tried
    struct ROUTE_SELECTED
    {
        std::vector<KIID>    items;
        int                  kind = 0;
        PCB_LAYER_ID         layer = F_Cu;
        std::set<ANCHOR_KEY> visited;
    };
    std::optional<ROUTE_SELECTED> m_routeSelected;
    /// A footprint the router drags (its component drag), the drag's start and its offset so far
    FOOTPRINT*       m_dragFootprint = nullptr;
    std::unique_ptr<SHAREDCOPPER::COURTYARD_CONFLICTS> m_courtyards;
    VECTOR2I         m_dragOrigin;
    VECTOR2I         m_dragOffset;
    std::vector<BOARD_ITEM*>           m_dragRatsnest;
    std::unique_ptr<CONNECTIVITY_DATA> m_dragDynamic;
    bool         m_ready = false;
    bool         m_dirty = false;

    /// A stack asked for during this route (PENDING_STACK_EXPANSION); "at" once its via is placed.
    struct PENDING_STACK
    {
        PCB_LAYER_ID            from;
        PCB_LAYER_ID            to;
        int                     net;
        VIA_STACK_PRESET        preset;
        std::optional<VECTOR2I> at;
    };

    std::optional<std::vector<KIID>> m_spread;      ///< Spread Tracks: the tracks that are pushed away
    SHAPE_LINE_CHAIN                 m_spreadRoot;  ///< the track they are pushed away from
    bool                             m_spreadBlocked = false; ///< there is no room for them
    std::vector<PENDING_STACK> m_stacks;
    std::set<KIID>             m_viasBefore; ///< microvias through more than one layer that were there before the route
    bool                       m_stackAwaitsVia = false;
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


std::string SHAREDCOPPER::RouterContinueFromEnd( int aBoard )
{
    return call( aBoard, 0, 0, [&]( WEB_ROUTER_TOOL& t ) { return t.ContinueFromEnd(); } );
}


std::string SHAREDCOPPER::RouterAttemptFinish( int aBoard )
{
    return call( aBoard, 0, 0, [&]( WEB_ROUTER_TOOL& t ) { return t.AttemptFinish(); } );
}


std::string SHAREDCOPPER::RouterRouteSelected( int aBoard, const std::string& aKiidsJson, int aKind )
{
    json kiids = json::parse( aKiidsJson, nullptr, false );
    return call( aBoard, 0, 0, [&]( WEB_ROUTER_TOOL& t ) { return t.RouteSelected( kiids, aKind ); } );
}


std::string SHAREDCOPPER::RouterRouteSelectedNext( int aBoard )
{
    return call( aBoard, 0, 0, [&]( WEB_ROUTER_TOOL& t ) { return t.RouteSelectedNext(); } );
}


std::string SHAREDCOPPER::RouterRouteSelectedSkip( int aBoard )
{
    return call( aBoard, 0, 0, [&]( WEB_ROUTER_TOOL& t ) { return t.RouteSelectedSkip(); } );
}


std::string SHAREDCOPPER::RouterOptimizeSelected( int aBoard, const std::string& aKiidsJson )
{
    json kiids = json::parse( aKiidsJson, nullptr, false );
    return call( aBoard, 0, 0, [&]( WEB_ROUTER_TOOL& t ) { return t.OptimizeSelected( kiids ); } );
}


std::string SHAREDCOPPER::RouterSpreadTracks( int aBoard, const std::string& aKiidsJson )
{
    json kiids = json::parse( aKiidsJson, nullptr, false );
    return call( aBoard, 0, 0, [&]( WEB_ROUTER_TOOL& t ) { return t.SpreadTracks( kiids ); } );
}


std::string SHAREDCOPPER::RouterSwitchLayer( int aBoard, int aLayer )
{
    return call( aBoard, 0, 0, [&]( WEB_ROUTER_TOOL& t ) { return t.SwitchLayer( aLayer ); } );
}


std::string SHAREDCOPPER::RouterPlaceVia( int aBoard, int aViaType )
{
    return call( aBoard, 0, 0, [&]( WEB_ROUTER_TOOL& t ) { return t.PlaceVia( aViaType ); } );
}


std::string SHAREDCOPPER::RouterPlaceViaStack( int aBoard, int aPreset )
{
    return call( aBoard, 0, 0, [&]( WEB_ROUTER_TOOL& t ) { return t.PlaceViaStack( aPreset ); } );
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


std::string SHAREDCOPPER::RouterDragBegin( int aBoard, double aX, double aY, bool aFreeAngle, int aMods,
                                           const std::string& aKiidsJson )
{
    json kiids = aKiidsJson.empty() ? json() : json::parse( aKiidsJson, nullptr, false );
    return call( aBoard, aX, aY, [&]( WEB_ROUTER_TOOL& t ) { return t.DragBegin( aX, aY, aFreeAngle, aMods, kiids ); } );
}


std::string SHAREDCOPPER::RouterBreakTrack( int aBoard, const std::string& aKiid, double aX, double aY, int aMods )
{
    return call( aBoard, aX, aY, [&]( WEB_ROUTER_TOOL& t ) { return t.BreakTrack( aKiid, aX, aY, aMods ); } );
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
