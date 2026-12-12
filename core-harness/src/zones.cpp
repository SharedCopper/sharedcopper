/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper zone tools (see zones.h). Outline drawing follows pcbnew's zone tool
 * (DRAWING_TOOL::DrawZone + ZONE_CREATE_HELPER::OnComplete), fills follow
 * ZONE_FILLER_TOOL::FillAllZones. Derived from KiCad sources (Copyright The KiCad Developers,
 * GPL-3.0-or-later).
 */

#include "zones.h"
#include "capture.h"
#include "harness.h"
#include "viewer.h"

#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <gal/graphics_abstraction_layer.h>
#include <lset.h>
#include <netinfo.h>
#include <netclass.h>
#include <preview_items/polygon_geom_manager.h>
#include <tool/tool_manager.h>
#include <view/view.h>
#include <zone.h>
#include <zone_filler.h>
#include <zone_settings.h>

#include <nlohmann/json.hpp>

#include <chrono>
#include <map>
#include <set>
#include <memory>
#include <optional>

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


ZONE* zoneOf( BOARD* aBoard, const std::string& aKiid )
{
    BOARD_ITEM* item = aBoard ? aBoard->ResolveItem( KIID( wxString::FromUTF8( aKiid ) ), true ) : nullptr;
    return item && item->Type() == PCB_ZONE_T ? static_cast<ZONE*>( item ) : nullptr;
}


const char* padConnectionName( ZONE_CONNECTION aConn )
{
    switch( aConn )
    {
    case ZONE_CONNECTION::FULL: return "solid";
    case ZONE_CONNECTION::NONE: return "none";
    case ZONE_CONNECTION::THT_THERMAL: return "pth";
    case ZONE_CONNECTION::INHERITED: return "inherited";
    default: return "thermal";
    }
}


json settingsJson( BOARD* aBoard, const ZONE_SETTINGS& aZs )
{
    json j;
    NETINFO_ITEM* net = aBoard->FindNet( aZs.m_Netcode );
    j["net"] = net ? utf8( net->GetNetname() ) : "";
    j["netCode"] = aZs.m_Netcode;

    json layers = json::array();

    for( PCB_LAYER_ID l : aZs.m_Layers.Seq() )
        layers.push_back( (int) l );

    j["layers"] = layers;
    j["name"] = utf8( aZs.m_Name );
    j["priority"] = aZs.m_ZonePriority;
    j["clearance"] = aZs.m_ZoneClearance;
    j["minWidth"] = aZs.m_ZoneMinThickness;
    j["padConnection"] = padConnectionName( aZs.GetPadConnection() );
    j["thermalGap"] = aZs.m_ThermalReliefGap;
    j["thermalSpokeWidth"] = aZs.m_ThermalReliefSpokeWidth;
    j["fillMode"] = aZs.m_FillMode == ZONE_FILL_MODE::HATCH_PATTERN ? "hatch" : "solid";

    switch( aZs.GetIslandRemovalMode() )
    {
    case ISLAND_REMOVAL_MODE::NEVER: j["islandRemoval"] = "never"; break;
    case ISLAND_REMOVAL_MODE::AREA: j["islandRemoval"] = "area"; break;
    default: j["islandRemoval"] = "always"; break;
    }

    j["minIslandArea"] = aZs.GetMinIslandArea();
    j["ruleArea"] = aZs.GetIsRuleArea();
    j["keepout"] = { { "tracks", aZs.GetDoNotAllowTracks() },
                     { "vias", aZs.GetDoNotAllowVias() },
                     { "pads", aZs.GetDoNotAllowPads() },
                     { "zoneFills", aZs.GetDoNotAllowZoneFills() },
                     { "footprints", aZs.GetDoNotAllowFootprints() } };
    return j;
}


/// Apply the keys present in @a aJ to @a aZs; "" when fine, else why not.
std::string applySettings( BOARD* aBoard, const json& aJ, ZONE_SETTINGS& aZs )
{
    if( !aJ.is_object() )
        return "settings must be an object";

    if( aJ.contains( "net" ) && aJ["net"].is_string() )
    {
        std::string name = aJ["net"];

        if( name.empty() )
        {
            aZs.m_Netcode = 0;
        }
        else if( NETINFO_ITEM* net = aBoard->FindNet( wxString::FromUTF8( name ) ) )
        {
            aZs.m_Netcode = net->GetNetCode();
        }
        else
        {
            return "no net named '" + name + "'";
        }
    }

    if( aJ.contains( "layers" ) && aJ["layers"].is_array() )
    {
        LSET layers;
        LSET enabled = aBoard->GetEnabledLayers();

        for( const json& l : aJ["layers"] )
        {
            if( !l.is_number_integer() || l.get<int>() < 0 || l.get<int>() >= PCB_LAYER_ID_COUNT
                || !enabled.test( l.get<int>() ) )
            {
                return "not a layer of this board: " + l.dump();
            }

            layers.set( l.get<int>() );
        }

        if( layers.none() )
            return "a zone needs a layer";

        aZs.m_Layers = layers;
    }

    auto num = [&]( const char* aKey, auto& aField, long long aMin, long long aMax ) -> std::string
    {
        if( !aJ.contains( aKey ) )
            return "";

        if( !aJ[aKey].is_number() )
            return std::string( aKey ) + " must be a number";

        long long v = aJ[aKey].get<long long>();

        if( v < aMin || v > aMax )
            return std::string( aKey ) + " out of range";

        aField = static_cast<std::remove_reference_t<decltype( aField )>>( v );
        return "";
    };

    for( std::string err : { num( "priority", aZs.m_ZonePriority, 0, 1000000 ),
                             num( "clearance", aZs.m_ZoneClearance, 0, 100000000 ),
                             num( "minWidth", aZs.m_ZoneMinThickness, 1000, 100000000 ),
                             num( "thermalGap", aZs.m_ThermalReliefGap, 0, 100000000 ),
                             num( "thermalSpokeWidth", aZs.m_ThermalReliefSpokeWidth, 1000, 100000000 ) } )
    {
        if( !err.empty() )
            return err;
    }

    if( aJ.contains( "minIslandArea" ) && aJ["minIslandArea"].is_number() )
        aZs.SetMinIslandArea( aJ["minIslandArea"].get<long long>() );

    if( aJ.contains( "name" ) && aJ["name"].is_string() )
        aZs.m_Name = wxString::FromUTF8( aJ["name"].get<std::string>() );

    if( aJ.contains( "padConnection" ) && aJ["padConnection"].is_string() )
    {
        std::string c = aJ["padConnection"];

        if( c == "solid" )
            aZs.SetPadConnection( ZONE_CONNECTION::FULL );
        else if( c == "none" )
            aZs.SetPadConnection( ZONE_CONNECTION::NONE );
        else if( c == "pth" )
            aZs.SetPadConnection( ZONE_CONNECTION::THT_THERMAL );
        else if( c == "thermal" )
            aZs.SetPadConnection( ZONE_CONNECTION::THERMAL );
        else
            return "padConnection must be thermal, solid, none or pth";
    }

    if( aJ.contains( "fillMode" ) && aJ["fillMode"].is_string() )
        aZs.m_FillMode = aJ["fillMode"] == "hatch" ? ZONE_FILL_MODE::HATCH_PATTERN : ZONE_FILL_MODE::POLYGONS;

    if( aJ.contains( "islandRemoval" ) && aJ["islandRemoval"].is_string() )
    {
        std::string m = aJ["islandRemoval"];
        aZs.SetIslandRemovalMode( m == "never"  ? ISLAND_REMOVAL_MODE::NEVER
                                  : m == "area" ? ISLAND_REMOVAL_MODE::AREA
                                                : ISLAND_REMOVAL_MODE::ALWAYS );
    }

    // A rule area (pcbnew's Draw Rule Area): no net, what it keeps out (DIALOG_RULE_AREA_PROPERTIES)
    if( aJ.contains( "ruleArea" ) && aJ["ruleArea"].is_boolean() )
        aZs.SetIsRuleArea( aJ["ruleArea"].get<bool>() );

    if( aJ.contains( "keepout" ) && aJ["keepout"].is_object() )
    {
        const json& k = aJ["keepout"];
        auto flag = [&]( const char* aKey, void ( ZONE_SETTINGS::*aSet )( bool ) )
        {
            if( k.contains( aKey ) && k[aKey].is_boolean() )
                ( aZs.*aSet )( k[aKey].get<bool>() );
        };

        flag( "tracks", &ZONE_SETTINGS::SetDoNotAllowTracks );
        flag( "vias", &ZONE_SETTINGS::SetDoNotAllowVias );
        flag( "pads", &ZONE_SETTINGS::SetDoNotAllowPads );
        flag( "zoneFills", &ZONE_SETTINGS::SetDoNotAllowZoneFills );
        flag( "footprints", &ZONE_SETTINGS::SetDoNotAllowFootprints );
    }

    if( aZs.GetIsRuleArea() )
        aZs.m_Netcode = 0;

    return "";
}


json chainJson( const SHAPE_LINE_CHAIN& aChain )
{
    json pts = json::array();

    for( int i = 0; i < aChain.PointCount(); i++ )
        pts.push_back( { aChain.CPoint( i ).x, aChain.CPoint( i ).y } );

    return pts;
}


/// A commit session: capturing commits, possibly several (add, then fill), merged into one op group.
struct EDIT
{
    int                      board;
    TOOL_MANAGER*            tools;
    std::vector<json>        groups;
    std::vector<BOARD_ITEM*> orphans;

    std::unique_ptr<BOARD_COMMIT> commit() { return SHAREDCOPPER::MakeCaptureCommit( tools, &groups, &orphans ); }

    json finish( json aResult = json::object() )
    {
        json ops = SHAREDCOPPER::MergeOpGroups( board, groups );

        for( BOARD_ITEM* item : orphans )
            delete item;

        SHAREDCOPPER::ViewerAfterCommit( board );
        aResult["ok"] = true;
        aResult["ops"] = ops;
        return aResult;
    }
};


/// Fill (or unfill) zones in their own commit, as ZONE_FILLER_TOOL::FillAllZones does.
bool fillZones( EDIT& aEdit, BOARD* aBoard, const std::vector<ZONE*>& aZones, bool aUnfill, std::string* aError )
{
    if( aZones.empty() )
        return true;

    std::unique_ptr<BOARD_COMMIT> commit = aEdit.commit();

    if( aUnfill )
    {
        for( ZONE* zone : aZones )
        {
            commit->Modify( zone );
            zone->UnFill();
        }

        commit->Push( _( "Unfill Zone" ), ZONE_FILL_OP );
        aBoard->BuildConnectivity();
        return true;
    }

    aBoard->IncrementTimeStamp(); // clear caches
    ZONE_FILLER filler( aBoard, commit.get() );

    // No progress reporter, as kicad-cli (a reporter's KeepRefreshing() would read as "cancelled")
    if( !filler.Fill( aZones ) )
    {
        commit->Revert();
        *aError = "the zone filler gave up";
        return false;
    }

    aBoard->OnZonesFilled( aZones );
    commit->Push( _( "Fill Zone(s)" ), SKIP_CONNECTIVITY | ZONE_FILL_OP );
    aBoard->BuildConnectivity();
    return true;
}


/// The outline drawing in progress (pcbnew: DRAWING_TOOL::DrawZone with ZONE_CREATE_HELPER).
struct ZONE_DRAW : public POLYGON_GEOM_MANAGER::CLIENT
{
    POLYGON_GEOM_MANAGER mgr{ *this };
    ZONE_SETTINGS        settings;
    bool                 complete = false;
    SHAPE_LINE_CHAIN     outline;
    /// pcbnew's Add Zone Cutout: the zone the outline is cut out of
    std::optional<KIID>  cutout;

    bool OnFirstPoint( POLYGON_GEOM_MANAGER& ) override { return true; }
    void OnGeometryChange( const POLYGON_GEOM_MANAGER& ) override {}

    void OnComplete( const POLYGON_GEOM_MANAGER& aMgr ) override
    {
        // ZONE_CREATE_HELPER::OnComplete: the locked points, then the 45° leader and loop corners
        outline = aMgr.GetLockedInPoints();

        if( aMgr.GetLeaderMode() != LEADER_MODE::DIRECT )
        {
            const SHAPE_LINE_CHAIN& leader = aMgr.GetLeaderLinePoints();

            for( int i = 1; i < leader.PointCount(); i++ )
                outline.Append( leader.CPoint( i ) );

            const SHAPE_LINE_CHAIN& loop = aMgr.GetLoopLinePoints();

            for( int i = 1; i < loop.PointCount() - 1; i++ )
                outline.Append( loop.CPoint( i ) );
        }

        outline.SetClosed( true );
        outline.Simplify( true );

        if( outline.PointCount() >= 3 )
        {
            SEG seg( outline.CLastPoint(), outline.CPoint( 1 ) );

            if( seg.LineDistance( outline.CPoint( 0 ) ) <= 1 )
                outline.Remove( 0 );
        }

        complete = true;
    }
};

std::map<int, std::unique_ptr<ZONE_DRAW>> g_draws;


VECTOR2I snap( int aBoard, double aX, double aY, int aMods )
{
    VECTOR2D      p( aX, aY );
    TOOL_MANAGER* tools = SHAREDCOPPER::GetToolManager( aBoard );

    // Ctrl disables grid snapping, as in pcbnew
    if( tools && tools->GetView() && !( aMods & 2 ) && tools->GetView()->GetGAL()->GetGridSnapping() )
        p = tools->GetView()->GetGAL()->GetGridPoint( p );

    return VECTOR2I( KiROUND( p.x ), KiROUND( p.y ) );
}


json drawState( ZONE_DRAW* aDraw )
{
    json j;
    j["ok"] = true;
    j["drawing"] = aDraw && aDraw->mgr.IsPolygonInProgress();

    if( aDraw )
    {
        j["points"] = chainJson( aDraw->mgr.GetLockedInPoints() );
        j["leader"] = chainJson( aDraw->mgr.GetLeaderLinePoints() );
        j["loop"] = chainJson( aDraw->mgr.GetLoopLinePoints() );
        j["mode"] = aDraw->mgr.GetLeaderMode() == LEADER_MODE::DIRECT ? "free" : "45";
    }

    return j;
}


/// ZONE_CREATE_HELPER::performZoneCutout: take the drawn outline out of the zone. A zone has one
/// outline, so each piece left is a zone of its own. The first piece keeps the zone (a modify for
/// the collaborators and for undo, where pcbnew removes the zone and adds copies of it); the others
/// are copies with new KIIDs and the zone's name. All are refilled, as pcbnew's automatic refill.
json cutoutZone( int aBoard, ZONE_DRAW& aDraw )
{
    BOARD*        board = SHAREDCOPPER::GetBoard( aBoard );
    TOOL_MANAGER* tools = SHAREDCOPPER::GetToolManager( aBoard );
    ZONE*         zone = dynamic_cast<ZONE*>( board->ResolveItem( *aDraw.cutout, true ) );

    if( !zone )
        return errorJson( "the zone to cut out of is gone" );

    if( aDraw.outline.PointCount() < 3 )
        return errorJson( "a cutout needs at least 3 corners" );

    SHAPE_POLY_SET original( *zone->Outline() );
    SHAPE_POLY_SET cutout;
    cutout.AddOutline( aDraw.outline );
    cutout.Outline( 0 ).SetClosed( true );

    // (Clipper2 can't carry arcs through this: strip them first, as pcbnew does)
    original.ClearArcs();
    cutout.ClearArcs();
    original.BooleanSubtract( cutout );

    EDIT               edit{ aBoard, tools };
    std::vector<ZONE*> pieces;

    {
        std::unique_ptr<BOARD_COMMIT> commit = edit.commit();

        for( int o = 0; o < original.OutlineCount(); o++ )
        {
            auto* outline = new SHAPE_POLY_SET;
            outline->AddOutline( original.Outline( o ) );

            for( int h = 0; h < original.HoleCount( o ); h++ )
                outline->AddHole( original.CHole( o, h ) );

            ZONE* piece = zone;

            if( o == 0 )
            {
                commit->Modify( zone );
            }
            else
            {
                piece = static_cast<ZONE*>( zone->Duplicate( false ) );
                piece->SetZoneName( zone->GetZoneName() );
                commit->Add( piece );
            }

            piece->SetOutline( outline ); // takes ownership
            piece->HatchBorder();
            piece->UnFill();
            pieces.push_back( piece );
        }

        if( pieces.empty() )
            commit->Remove( zone );

        commit->Push( _( "Add Zone Cutout" ) );
    }

    std::string err;

    if( !pieces.empty() && !pieces[0]->GetIsRuleArea() )
        fillZones( edit, board, pieces, false, &err );

    // pcbnew keeps cutting out of the first piece
    json state = drawState( nullptr );
    json filled = json::array();

    for( ZONE* piece : pieces )
        filled.push_back( utf8( piece->m_Uuid.AsString() ) );

    state["filled"] = filled;

    if( !pieces.empty() )
        state["kiid"] = utf8( pieces[0]->m_Uuid.AsString() );

    json r = edit.finish( state );

    if( !err.empty() )
        r["warning"] = err;

    return r;
}


/// Create the drawn zone (filled), as ZONE_CREATE_HELPER::commitZone + automatic refill.
json createZone( int aBoard, ZONE_DRAW& aDraw )
{
    if( aDraw.cutout )
        return cutoutZone( aBoard, aDraw );

    BOARD*        board = SHAREDCOPPER::GetBoard( aBoard );
    TOOL_MANAGER* tools = SHAREDCOPPER::GetToolManager( aBoard );

    if( aDraw.outline.PointCount() < 3 )
        return errorJson( "a zone needs at least 3 corners" );

    auto zone = std::make_unique<ZONE>( board );
    aDraw.settings.ExportSetting( *zone );
    zone->Outline()->NewOutline();

    for( int i = 0; i < aDraw.outline.PointCount(); i++ )
        zone->Outline()->Append( aDraw.outline.CPoint( i ) );

    zone->Outline()->Outline( 0 ).SetClosed( true );
    zone->HatchBorder();

    EDIT  edit{ aBoard, tools };
    ZONE* added = zone.get();

    {
        std::unique_ptr<BOARD_COMMIT> commit = edit.commit();
        commit->Add( zone.release() );
        commit->Push( _( "Add Zone" ) );
    }

    std::string err;

    if( !added->GetIsRuleArea() )
        fillZones( edit, board, { added }, false, &err );

    json r = edit.finish( drawState( nullptr ) );
    r["kiid"] = utf8( added->m_Uuid.AsString() );

    if( !err.empty() )
        r["warning"] = err;

    return r;
}

} // namespace


std::string SHAREDCOPPER::ListNets( int aBoard )
{
    BOARD* board = GetBoard( aBoard );
    json   nets = json::array();

    if( !board )
        return nets.dump();

    for( NETINFO_ITEM* net : board->GetNetInfo() )
    {
        nets.push_back( { { "code", net->GetNetCode() },
                          { "name", utf8( net->GetNetname() ) },
                          { "netclass", net->GetNetClass() ? utf8( net->GetNetClass()->GetName() ) : "" } } );
    }

    return nets.dump();
}


std::string SHAREDCOPPER::ZoneDefaults( int aBoard, int aLayer )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return "null";

    ZONE_SETTINGS zs = board->GetDesignSettings().GetDefaultZoneSettings();

    if( aLayer >= 0 && aLayer < PCB_LAYER_ID_COUNT )
        zs.m_Layers = LSET( { ToLAYER_ID( aLayer ) } );

    return settingsJson( board, zs ).dump();
}


std::string SHAREDCOPPER::ZoneInfo( int aBoard, const std::string& aKiid )
{
    BOARD* board = GetBoard( aBoard );
    ZONE*  zone = zoneOf( board, aKiid );

    if( !zone )
        return "null";

    ZONE_SETTINGS zs;
    zs << *zone;

    json j;
    j["kiid"] = aKiid;
    j["settings"] = settingsJson( board, zs );
    j["filled"] = zone->IsFilled();

    const SHAPE_POLY_SET* poly = zone->Outline();

    if( poly->OutlineCount() > 0 )
    {
        j["outline"] = chainJson( poly->COutline( 0 ) );
        json holes = json::array();

        for( int h = 0; h < poly->HoleCount( 0 ); h++ )
            holes.push_back( chainJson( poly->CHole( 0, h ) ) );

        j["holes"] = holes;
        j["outlines"] = poly->OutlineCount();
    }

    return j.dump();
}


std::string SHAREDCOPPER::ZoneDrawBegin( int aBoard, double aX, double aY, const std::string& aSettingsJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board || !GetToolManager( aBoard ) )
        return errorJson( "bad board handle" ).dump();

    json cfg = json::parse( aSettingsJson, nullptr, false );
    auto draw = std::make_unique<ZONE_DRAW>();
    draw->settings = board->GetDesignSettings().GetDefaultZoneSettings();

    if( cfg.is_object() && cfg.contains( "cutout" ) && cfg["cutout"].is_string() )
    {
        // A cutout is drawn on the zone's layers (DRAWING_TOOL::DrawZone, ZONE_MODE::CUTOUT)
        ZONE* source = zoneOf( board, cfg["cutout"].get<std::string>() );

        if( !source )
            return errorJson( "select a zone to cut out of" ).dump();

        draw->cutout = source->m_Uuid;
        draw->settings << *source;
    }
    else if( std::string err = applySettings( board, cfg, draw->settings ); !err.empty() )
    {
        return errorJson( err ).dump();
    }

    if( draw->settings.m_Layers.none() )
        return errorJson( "a zone needs a layer" ).dump();

    draw->mgr.SetLeaderMode( cfg.value( "mode", "45" ) == "free" ? LEADER_MODE::DIRECT : LEADER_MODE::DEG45 );
    draw->mgr.AddPoint( snap( aBoard, aX, aY, 0 ) );
    ZONE_DRAW* d = draw.get();
    g_draws[aBoard] = std::move( draw );
    return drawState( d ).dump();
}


std::string SHAREDCOPPER::ZoneDrawMove( int aBoard, double aX, double aY, int aMods )
{
    auto it = g_draws.find( aBoard );

    if( it == g_draws.end() )
        return errorJson( "not drawing" ).dump();

    it->second->mgr.SetCursorPosition( snap( aBoard, aX, aY, aMods ) );
    return drawState( it->second.get() ).dump();
}


std::string SHAREDCOPPER::ZoneDrawClick( int aBoard, double aX, double aY, int aMods )
{
    auto it = g_draws.find( aBoard );

    if( it == g_draws.end() )
        return errorJson( "not drawing" ).dump();

    ZONE_DRAW& d = *it->second;
    VECTOR2I   p = snap( aBoard, aX, aY, aMods );

    d.mgr.SetCursorPosition( p );

    if( d.mgr.IsPolygonInProgress() && d.mgr.NewPointClosesOutline( p ) )
    {
        d.mgr.SetFinished();
        std::unique_ptr<ZONE_DRAW> done = std::move( it->second );
        g_draws.erase( it );
        return createZone( aBoard, *done ).dump();
    }

    if( !d.mgr.AddPoint( p ) )
    {
        json j = drawState( &d );
        j["ok"] = false;
        j["error"] = "the outline would cross itself";
        return j.dump();
    }

    return drawState( &d ).dump();
}


std::string SHAREDCOPPER::ZoneDrawUndo( int aBoard )
{
    auto it = g_draws.find( aBoard );

    if( it == g_draws.end() )
        return errorJson( "not drawing" ).dump();

    it->second->mgr.DeleteLastCorner();

    if( !it->second->mgr.IsPolygonInProgress() )
    {
        g_draws.erase( it );
        return drawState( nullptr ).dump();
    }

    return drawState( it->second.get() ).dump();
}


std::string SHAREDCOPPER::ZoneDrawFinish( int aBoard )
{
    auto it = g_draws.find( aBoard );

    if( it == g_draws.end() )
        return errorJson( "not drawing" ).dump();

    std::unique_ptr<ZONE_DRAW> d = std::move( it->second );
    g_draws.erase( it );
    d->mgr.SetFinished();
    return createZone( aBoard, *d ).dump();
}


std::string SHAREDCOPPER::ZoneDrawCancel( int aBoard )
{
    g_draws.erase( aBoard );
    return drawState( nullptr ).dump();
}


std::string SHAREDCOPPER::ZoneDrawMode( int aBoard, const std::string& aMode )
{
    auto it = g_draws.find( aBoard );

    if( it == g_draws.end() )
        return drawState( nullptr ).dump();

    it->second->mgr.SetLeaderMode( aMode == "free" ? LEADER_MODE::DIRECT : LEADER_MODE::DEG45 );
    return drawState( it->second.get() ).dump();
}


std::string SHAREDCOPPER::ZoneSetSettings( int aBoard, const std::string& aKiid, const std::string& aSettingsJson,
                                           bool aRefill )
{
    BOARD*        board = GetBoard( aBoard );
    TOOL_MANAGER* tools = GetToolManager( aBoard );
    ZONE*         zone = zoneOf( board, aKiid );

    if( !zone || !tools )
        return errorJson( "no zone " + aKiid ).dump();

    ZONE_SETTINGS zs;
    zs << *zone;

    if( std::string err = applySettings( board, json::parse( aSettingsJson, nullptr, false ), zs ); !err.empty() )
        return errorJson( err ).dump();

    EDIT edit{ aBoard, tools };

    {
        std::unique_ptr<BOARD_COMMIT> commit = edit.commit();
        commit->Modify( zone );
        zs.ExportSetting( *zone );
        zone->HatchBorder();
        commit->Push( _( "Modify Zone Properties" ) );
    }

    std::string err;

    if( aRefill && !zone->GetIsRuleArea() )
        fillZones( edit, board, { zone }, false, &err );

    return edit.finish().dump();
}


std::string SHAREDCOPPER::ZoneSetOutline( int aBoard, const std::string& aKiid, const std::string& aOutlineJson,
                                          bool aRefill )
{
    BOARD*        board = GetBoard( aBoard );
    TOOL_MANAGER* tools = GetToolManager( aBoard );
    ZONE*         zone = zoneOf( board, aKiid );

    if( !zone || !tools )
        return errorJson( "no zone " + aKiid ).dump();

    json j = json::parse( aOutlineJson, nullptr, false );

    auto chain = [&]( const json& aPts, SHAPE_LINE_CHAIN& aOut ) -> bool
    {
        if( !aPts.is_array() )
            return false;

        for( const json& p : aPts )
        {
            if( !p.is_array() || p.size() != 2 || !p[0].is_number() || !p[1].is_number() )
                return false;

            aOut.Append( VECTOR2I( KiROUND( p[0].get<double>() ), KiROUND( p[1].get<double>() ) ) );
        }

        aOut.SetClosed( true );
        return aOut.PointCount() >= 3;
    };

    SHAPE_LINE_CHAIN outline;

    if( !j.is_object() || !chain( j.value( "outline", json() ), outline ) )
        return errorJson( "outline: at least 3 points [[x, y], ...]" ).dump();

    SHAPE_POLY_SET poly;
    poly.AddOutline( outline );

    for( const json& h : j.value( "holes", json::array() ) )
    {
        SHAPE_LINE_CHAIN hole;

        if( !chain( h, hole ) )
            return errorJson( "holes: each at least 3 points" ).dump();

        poly.AddHole( hole );
    }

    if( poly.IsSelfIntersecting() )
        return errorJson( "the outline would cross itself" ).dump();

    EDIT edit{ aBoard, tools };

    {
        std::unique_ptr<BOARD_COMMIT> commit = edit.commit();
        commit->Modify( zone );

        // Only the first outline is edited; any further outlines of the zone stay
        SHAPE_POLY_SET* zp = zone->Outline();
        SHAPE_POLY_SET  rest;

        for( int i = 1; i < zp->OutlineCount(); i++ )
            rest.AddPolygon( zp->CPolygon( i ) );

        *zp = poly;

        for( int i = 0; i < rest.OutlineCount(); i++ )
            zp->AddPolygon( rest.CPolygon( i ) );

        zone->HatchBorder();
        commit->Push( _( "Edit Zone Outline" ) );
    }

    std::string err;

    if( aRefill && !zone->GetIsRuleArea() )
        fillZones( edit, board, { zone }, false, &err );

    return edit.finish().dump();
}


std::string SHAREDCOPPER::ZoneFill( int aBoard, const std::string& aKiidsJson, bool aUnfill )
{
    BOARD*        board = GetBoard( aBoard );
    TOOL_MANAGER* tools = GetToolManager( aBoard );

    if( !board || !tools )
        return errorJson( "bad board handle" ).dump();

    std::vector<ZONE*> zones;
    json               ids = json::parse( aKiidsJson, nullptr, false );

    if( ids.is_array() && !ids.empty() )
    {
        for( const json& id : ids )
        {
            ZONE* z = id.is_string() ? zoneOf( board, id.get<std::string>() ) : nullptr;

            if( !z )
                return errorJson( "no zone " + id.dump() ).dump();

            zones.push_back( z );
        }
    }
    else
    {
        for( ZONE* z : board->Zones() )
        {
            if( !z->GetIsRuleArea() )
                zones.push_back( z );
        }
    }

    auto        start = std::chrono::steady_clock::now();
    EDIT        edit{ aBoard, tools };
    std::string err;

    if( !fillZones( edit, board, zones, aUnfill, &err ) )
        return errorJson( err ).dump();

    json r;
    r["ms"] = std::chrono::duration<double, std::milli>( std::chrono::steady_clock::now() - start ).count();
    r["zones"] = zones.size();
    return edit.finish( r ).dump();
}


std::string SHAREDCOPPER::ZoneRefillStale( int aBoard, const std::string& aOpsJson, const std::string& aExceptJson )
{
    BOARD*        board = GetBoard( aBoard );
    TOOL_MANAGER* tools = GetToolManager( aBoard );

    if( !board || !tools )
        return errorJson( "bad board handle" ).dump();

    json ops = json::parse( aOpsJson, nullptr, false );
    json except = json::parse( aExceptJson, nullptr, false );

    if( !ops.is_array() )
        return errorJson( "ops must be an array" ).dump();

    std::set<std::string> skip;

    if( except.is_array() )
    {
        for( const json& id : except )
        {
            if( id.is_string() )
                skip.insert( id.get<std::string>() );
        }
    }

    std::vector<ZONE*> zones;

    for( ZONE* zone : StaleZones( aBoard, ops ) )
    {
        if( !skip.count( utf8( zone->m_Uuid.AsString() ) ) )
            zones.push_back( zone );
    }

    json r;
    r["ok"] = true;
    r["refilled"] = zones.size();

    if( zones.empty() )
    {
        r["ops"] = ops;
        return r.dump();
    }

    auto        start = std::chrono::steady_clock::now();
    EDIT        edit{ aBoard, tools };
    std::string err;

    if( !fillZones( edit, board, zones, false, &err ) )
        return errorJson( err ).dump();

    json fill = edit.finish();

    if( !fill.value( "ok", false ) )
        return fill.dump();

    // The edit and its fills: one op group, one undo step (pcbnew appends the fill to the edit's undo)
    r["ops"] = MergeOpGroups( aBoard, { ops, fill["ops"] } );
    r["ms"] = std::chrono::duration<double, std::milli>( std::chrono::steady_clock::now() - start ).count();
    return r.dump();
}
