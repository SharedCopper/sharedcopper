/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper zone tools (see zones.h). Outline drawing follows pcbnew's zone tool
 * (DRAWING_TOOL::DrawZone + ZONE_CREATE_HELPER::OnComplete), fills follow
 * ZONE_FILLER_TOOL::FillAllZones, the Zone Manager's order follows ZONE_SETTINGS_BAG and
 * MODEL_ZONES_OVERVIEW, the settings' limits follow PANEL_ZONE_PROPERTIES and
 * DIALOG_RULE_AREA_PROPERTIES; priorities, merging and placement areas are pcbnew's own functions
 * (zone_edits.h, zone_utils.h, placement_area_generator.h). Derived from KiCad sources (Copyright
 * The KiCad Developers, GPL-3.0-or-later).
 */

#include "zones.h"
#include "board_commands.h"
#include "capture.h"
#include "harness.h"
#include "viewer.h"

#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <component_classes/component_class.h>
#include <component_classes/component_class_manager.h>
#include <footprint.h>
#include <gal/graphics_abstraction_layer.h>
#include <lset.h>
#include <netinfo.h>
#include <netclass.h>
#include <pcb_group.h>
#include <preview_items/polygon_geom_manager.h>
#include <tool/tool_manager.h>
#include <tools/convert_ops.h>
#include <tools/multichannel_tool.h>
#include <tools/placement_area_generator.h>
#include <view/view.h>
#include <zone.h>
#include <zone_edits.h>
#include <zone_filler.h>
#include <zone_settings.h>
#include <zone_utils.h>
#include <zones.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <chrono>
#include <climits>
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


const char* placementSourceName( PLACEMENT_SOURCE_T aType )
{
    switch( aType )
    {
    case PLACEMENT_SOURCE_T::COMPONENT_CLASS: return "class";
    case PLACEMENT_SOURCE_T::GROUP_PLACEMENT: return "group";
    case PLACEMENT_SOURCE_T::DESIGN_BLOCK: return "block";
    default: return "sheet";
    }
}


std::optional<PLACEMENT_SOURCE_T> placementSource( const std::string& aName )
{
    if( aName == "sheet" )
        return PLACEMENT_SOURCE_T::SHEETNAME;
    else if( aName == "class" )
        return PLACEMENT_SOURCE_T::COMPONENT_CLASS;
    else if( aName == "group" )
        return PLACEMENT_SOURCE_T::GROUP_PLACEMENT;
    else if( aName == "block" )
        return PLACEMENT_SOURCE_T::DESIGN_BLOCK;

    return std::nullopt;
}


const char* fillModeName( ZONE_FILL_MODE aMode )
{
    switch( aMode )
    {
    case ZONE_FILL_MODE::HATCH_PATTERN: return "hatch";
    case ZONE_FILL_MODE::COPPER_THIEVING: return "thieving";
    default: return "solid";
    }
}


/// What the Zone Manager's rows tell apart: only "copper" zones have a place in its order.
const char* kindName( const ZONE* aZone )
{
    if( aZone->GetIsRuleArea() )
        return "rule";
    else if( aZone->IsTeardropArea() )
        return "teardrop";
    else if( aZone->IsCopperThieving() )
        return "thieving";
    else if( !aZone->IsOnCopperLayer() )
        return "graphic";

    return "copper";
}


/// The zones the Zone Manager orders (ZONE_SETTINGS_BAG), highest priority first.
std::vector<ZONE*> orderedZones( BOARD* aBoard )
{
    std::vector<ZONE*> zones;

    for( ZONE* zone : aBoard->Zones() )
    {
        if( std::string( "copper" ) == kindName( zone ) )
            zones.push_back( zone );
    }

    std::sort( zones.begin(), zones.end(),
               []( const ZONE* l, const ZONE* r )
               {
                   return l->HigherPriority( r );
               } );

    return zones;
}


/// The footprint shown has "Inner layers", whatever number the board it goes on has: In1 stands for all of them
/// (DIALOG_RULE_AREA_PROPERTIES' LAYER_LIST_ROW_ALL_INNER_LAYERS)
bool expandsInnerLayers( BOARD* aBoard )
{
    const FOOTPRINT* footprint = aBoard->IsFootprintHolder() ? aBoard->GetFirstFootprint() : nullptr;
    return footprint && footprint->GetStackupMode() == FOOTPRINT_STACKUP::EXPAND_INNER_LAYERS;
}


json settingsJson( BOARD* aBoard, const ZONE_SETTINGS& aZs )
{
    json j;
    NETINFO_ITEM* net = aBoard->FindNet( aZs.m_Netcode );
    j["net"] = net ? utf8( net->GetNetname() ) : "";
    j["netCode"] = aZs.m_Netcode;

    json layers = json::array();

    LSET shown = aZs.m_Layers;

    if( expandsInnerLayers( aBoard ) && ( shown & LSET::InternalCuMask() ).any() )
    {
        shown &= ~LSET::InternalCuMask();
        shown.set( In1_Cu );
    }

    for( PCB_LAYER_ID l : shown.Seq() )
        layers.push_back( (int) l );

    j["layers"] = layers;
    j["name"] = utf8( aZs.m_Name );
    j["priority"] = aZs.m_ZonePriority;
    j["clearance"] = aZs.m_ZoneClearance;
    j["minWidth"] = aZs.m_ZoneMinThickness;
    j["padConnection"] = padConnectionName( aZs.GetPadConnection() );
    j["thermalGap"] = aZs.m_ThermalReliefGap;
    j["thermalSpokeWidth"] = aZs.m_ThermalReliefSpokeWidth;
    j["fillMode"] = fillModeName( aZs.m_FillMode );
    j["locked"] = aZs.m_Locked;

    switch( aZs.GetCornerSmoothingType() )
    {
    case ZONE_SETTINGS::CORNER_SMOOTHING::CHAMFER: j["cornerSmoothing"] = "chamfer"; break;
    case ZONE_SETTINGS::CORNER_SMOOTHING::FILLET: j["cornerSmoothing"] = "fillet"; break;
    default: j["cornerSmoothing"] = "none"; break;
    }

    j["cornerRadius"] = aZs.GetCornerRadius();

    switch( aZs.m_ZoneBorderDisplayStyle )
    {
    case ZONE_BORDER_DISPLAY_STYLE::NO_HATCH: j["borderStyle"] = "none"; break;
    case ZONE_BORDER_DISPLAY_STYLE::DIAGONAL_FULL: j["borderStyle"] = "full"; break;
    case ZONE_BORDER_DISPLAY_STYLE::INVISIBLE_BORDER: j["borderStyle"] = "invisible"; break;
    default: j["borderStyle"] = "edge"; break;
    }

    j["borderPitch"] = aZs.m_BorderHatchPitch;

    j["hatchThickness"] = aZs.m_HatchThickness;
    j["hatchGap"] = aZs.m_HatchGap;
    j["hatchOrientation"] = aZs.m_HatchOrientation.AsDegrees();
    j["hatchSmoothingLevel"] = aZs.m_HatchSmoothingLevel;
    j["hatchSmoothingValue"] = aZs.m_HatchSmoothingValue;

    json offsets = json::array();

    for( const auto& [layer, props] : aZs.m_LayerProperties )
    {
        if( props.hatching_offset )
        {
            offsets.push_back( { { "layer", (int) layer },
                                 { "x", props.hatching_offset->x },
                                 { "y", props.hatching_offset->y } } );
        }
    }

    j["hatchOffsets"] = offsets;

    const THIEVING_SETTINGS& thieving = aZs.m_ThievingSettings;
    j["thieving"] = { { "pattern", thieving.pattern == THIEVING_PATTERN::SQUARES ? "squares"
                                   : thieving.pattern == THIEVING_PATTERN::HATCH ? "hatch"
                                                                                 : "dots" },
                      { "elementSize", thieving.element_size },
                      { "gap", thieving.gap },
                      { "lineWidth", thieving.line_width },
                      { "stagger", thieving.stagger },
                      { "orientation", thieving.orientation.GetAngle().AsDegrees() } };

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
    j["placement"] = { { "enabled", aZs.GetPlacementAreaEnabled() },
                       { "sourceType", placementSourceName( aZs.GetPlacementAreaSourceType() ) },
                       { "source", utf8( aZs.GetPlacementAreaSource() ) } };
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

        if( expandsInnerLayers( aBoard ) && layers.test( In1_Cu ) )
            layers |= LSET::InternalCuMask();

        aZs.m_Layers = layers;
    }

    // (what an error calls a setting: the page shows it)
    auto num = [&]( const char* aKey, const char* aName, auto& aField, long long aMin,
                    long long aMax ) -> std::string
    {
        if( !aJ.contains( aKey ) )
            return "";

        if( !aJ[aKey].is_number() )
            return std::string( aName ) + " must be a number";

        long long v = aJ[aKey].get<long long>();

        if( v < aMin || v > aMax )
            return std::string( aName ) + " is out of range";

        aField = static_cast<std::remove_reference_t<decltype( aField )>>( v );
        return "";
    };

    const int maxSize = pcbIUScale.mmToIU( ZONE_CLEARANCE_MAX_VALUE_MM );
    unsigned  cornerRadius = aZs.GetCornerRadius();

    for( std::string err : { num( "priority", "priority", aZs.m_ZonePriority, 0, 1000000 ),
                             num( "clearance", "clearance", aZs.m_ZoneClearance, 0, maxSize ),
                             num( "minWidth", "minimum width", aZs.m_ZoneMinThickness,
                                  pcbIUScale.mmToIU( ZONE_THICKNESS_MIN_VALUE_MM ), maxSize ),
                             num( "thermalGap", "thermal relief gap", aZs.m_ThermalReliefGap, 0, maxSize ),
                             num( "thermalSpokeWidth", "thermal spoke width", aZs.m_ThermalReliefSpokeWidth, 0,
                                  maxSize ),
                             num( "cornerRadius", "corner radius", cornerRadius, 0, maxSize ),
                             num( "borderPitch", "outline hatch pitch", aZs.m_BorderHatchPitch,
                                  pcbIUScale.mmToIU( ZONE_BORDER_HATCH_MINDIST_MM ),
                                  pcbIUScale.mmToIU( ZONE_BORDER_HATCH_MAXDIST_MM ) ),
                             num( "hatchThickness", "hatch width", aZs.m_HatchThickness, 1, maxSize ),
                             num( "hatchGap", "hatch gap", aZs.m_HatchGap, 1, maxSize ),
                             num( "hatchSmoothingLevel", "smoothing effort", aZs.m_HatchSmoothingLevel, 0, 3 ) } )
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
    {
        std::string m = aJ["fillMode"];

        if( m == "solid" )
            aZs.m_FillMode = ZONE_FILL_MODE::POLYGONS;
        else if( m == "hatch" )
            aZs.m_FillMode = ZONE_FILL_MODE::HATCH_PATTERN;
        else if( m == "thieving" )
            aZs.m_FillMode = ZONE_FILL_MODE::COPPER_THIEVING;
        else
            return "fillMode must be solid, hatch or thieving";
    }

    if( aJ.contains( "locked" ) && aJ["locked"].is_boolean() )
        aZs.m_Locked = aJ["locked"].get<bool>();

    if( aJ.contains( "cornerSmoothing" ) && aJ["cornerSmoothing"].is_string() )
    {
        std::string c = aJ["cornerSmoothing"];

        if( c == "none" )
            aZs.SetCornerSmoothingType( ZONE_SETTINGS::CORNER_SMOOTHING::NO_SMOOTHING );
        else if( c == "chamfer" )
            aZs.SetCornerSmoothingType( ZONE_SETTINGS::CORNER_SMOOTHING::CHAMFER );
        else if( c == "fillet" )
            aZs.SetCornerSmoothingType( ZONE_SETTINGS::CORNER_SMOOTHING::FILLET );
        else
            return "cornerSmoothing must be none, chamfer or fillet";
    }

    if( aZs.GetCornerSmoothingType() == ZONE_SETTINGS::CORNER_SMOOTHING::NO_SMOOTHING )
        cornerRadius = 0;

    aZs.SetCornerRadius( (int) cornerRadius );

    if( aJ.contains( "borderStyle" ) && aJ["borderStyle"].is_string() )
    {
        std::string b = aJ["borderStyle"];

        if( b == "none" )
            aZs.m_ZoneBorderDisplayStyle = ZONE_BORDER_DISPLAY_STYLE::NO_HATCH;
        else if( b == "edge" )
            aZs.m_ZoneBorderDisplayStyle = ZONE_BORDER_DISPLAY_STYLE::DIAGONAL_EDGE;
        else if( b == "full" )
            aZs.m_ZoneBorderDisplayStyle = ZONE_BORDER_DISPLAY_STYLE::DIAGONAL_FULL;
        else if( b != "invisible" ) // kept as it is: the dialogs have no such choice
            return "borderStyle must be none, edge or full";
    }

    if( aJ.contains( "hatchOrientation" ) && aJ["hatchOrientation"].is_number() )
        aZs.m_HatchOrientation = EDA_ANGLE( aJ["hatchOrientation"].get<double>(), DEGREES_T ).Normalize180();

    if( aJ.contains( "hatchSmoothingValue" ) && aJ["hatchSmoothingValue"].is_number() )
    {
        double v = aJ["hatchSmoothingValue"];

        if( v < 0.0 || v > 1.0 )
            return "smoothing amount must be from 0 to 1";

        aZs.m_HatchSmoothingValue = v;
    }

    if( aJ.contains( "hatchOffsets" ) && aJ["hatchOffsets"].is_array() )
    {
        // As PANEL_ZONE_PROPERTIES: the overrides there were go, then those listed are set
        for( auto& [layer, props] : aZs.m_LayerProperties )
            props.hatching_offset = std::nullopt;

        for( const json& o : aJ["hatchOffsets"] )
        {
            const int layer = o.is_object() ? o.value( "layer", -1 ) : -1;

            if( layer < 0 || layer >= PCB_LAYER_ID_COUNT || !IsCopperLayer( layer ) )
                return "hatch offsets are for copper layers only";

            aZs.m_LayerProperties[ToLAYER_ID( layer )].hatching_offset =
                    VECTOR2I( KiROUND( o.value( "x", 0.0 ) ), KiROUND( o.value( "y", 0.0 ) ) );
        }
    }

    if( aJ.contains( "thieving" ) && aJ["thieving"].is_object() )
    {
        const json&        t = aJ["thieving"];
        THIEVING_SETTINGS& thieving = aZs.m_ThievingSettings;

        if( t.contains( "pattern" ) && t["pattern"].is_string() )
        {
            std::string pattern = t["pattern"];

            if( pattern == "dots" )
                thieving.pattern = THIEVING_PATTERN::DOTS;
            else if( pattern == "squares" )
                thieving.pattern = THIEVING_PATTERN::SQUARES;
            else if( pattern == "hatch" )
                thieving.pattern = THIEVING_PATTERN::HATCH;
            else
                return "thieving pattern must be dots, squares, or hatch";
        }

        for( auto& [key, name, field] : std::initializer_list<std::tuple<const char*, const char*, int*>>{
                     { "elementSize", "element size", &thieving.element_size },
                     { "gap", "gap", &thieving.gap },
                     { "lineWidth", "line width", &thieving.line_width } } )
        {
            if( !t.contains( key ) )
                continue;

            if( !t[key].is_number() || t[key].get<double>() < 1.0 || t[key].get<double>() > maxSize )
                return std::string( name ) + " is out of range";

            *field = KiROUND( t[key].get<double>() );
        }

        if( t.contains( "stagger" ) && t["stagger"].is_boolean() )
            thieving.stagger = t["stagger"].get<bool>();

        if( t.contains( "orientation" ) && t["orientation"].is_number() )
            thieving.orientation = EDA_ANGLE( t["orientation"].get<double>(), DEGREES_T );
    }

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

    if( aJ.contains( "placement" ) && aJ["placement"].is_object() )
    {
        const json& pl = aJ["placement"];

        if( pl.contains( "sourceType" ) && pl["sourceType"].is_string() )
        {
            std::optional<PLACEMENT_SOURCE_T> type = placementSource( pl["sourceType"].get<std::string>() );

            if( !type )
                return "placement sourceType must be sheet, class or group";

            aZs.SetPlacementAreaSourceType( *type );
        }

        if( pl.contains( "source" ) && pl["source"].is_string() )
            aZs.SetPlacementAreaSource( wxString::FromUTF8( pl["source"].get<std::string>() ) );

        if( pl.contains( "enabled" ) && pl["enabled"].is_boolean() )
            aZs.SetPlacementAreaEnabled( pl["enabled"].get<bool>() );
    }

    if( aZs.GetIsRuleArea() )
    {
        aZs.m_Netcode = 0;
        aZs.m_ZonePriority = 0;
        return "";
    }

    if( aZs.m_FillMode == ZONE_FILL_MODE::COPPER_THIEVING )
    {
        // ZONE_CREATE_HELPER::createNewZone: no net, no thermals, one layer (ZONE::SetFillMode)
        aZs.m_Netcode = 0;
        aZs.SetPadConnection( ZONE_CONNECTION::NONE );

        if( aZs.m_Layers.count() > 1 )
            return "a thieving zone has one layer";

        return "";
    }

    // Without a net every island would go (PANEL_ZONE_PROPERTIES turns the choice off)
    if( aZs.m_Netcode <= 0 )
        aZs.SetIslandRemovalMode( ISLAND_REMOVAL_MODE::NEVER );

    if( aZs.m_FillMode == ZONE_FILL_MODE::HATCH_PATTERN
        && ( aZs.m_HatchThickness < aZs.m_ZoneMinThickness || aZs.m_HatchGap < aZs.m_ZoneMinThickness ) )
    {
        return "the hatch width and gap can't be smaller than the minimum width";
    }

    if( aZs.m_ThermalReliefSpokeWidth < aZs.m_ZoneMinThickness )
        return "the thermal spoke width can't be smaller than the minimum width";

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
    /// A new zone gets the first unused priority, unless its settings or the zone it copies have one
    bool                 ownPriority = false;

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
        j["mode"] = SHAREDCOPPER::LeaderModeName( aDraw->mgr.GetLeaderMode() );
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

    // ZONE_CREATE_HELPER::createNewZone, createZoneFromExisting
    if( !aDraw.ownPriority && !aDraw.settings.GetIsRuleArea() )
        aDraw.settings.m_ZonePriority = FirstUnusedZonePriority( board );

    aDraw.settings.m_Name = board->GetUniqueZoneName( aDraw.settings.m_Name );

    // (in the footprint editor it is the footprint's)
    BOARD_ITEM_CONTAINER* parent = board;

    if( board->IsFootprintHolder() )
    {
        parent = board->GetFirstFootprint();

        if( !parent )
            return errorJson( "no footprint is shown" );
    }

    auto zone = std::make_unique<ZONE>( parent );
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


std::string SHAREDCOPPER::ZonesFromItems( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   req = json::parse( aJson, nullptr, false );

    if( !board || !req.is_object() )
        return errorJson( "bad request" ).dump();

    std::vector<BOARD_ITEM*> items;
    CONVERT_SETTINGS         convert;
    ZONE_SETTINGS            zs = board->GetDesignSettings().GetDefaultZoneSettings();
    json                     settings = req.value( "settings", json::object() );

    for( const std::string& why : { ItemsOf( board, req, items ), ConvertSettingsOf( req, convert ),
                                    applySettings( board, settings, zs ) } )
    {
        if( !why.empty() )
            return errorJson( why ).dump();
    }

    BOARD_ITEM_CONTAINER* parent = board;

    if( board->IsFootprintHolder() )
    {
        parent = board->GetFirstFootprint();

        if( !parent )
            return errorJson( "no footprint is shown" ).dump();
    }

    const std::deque<EDA_ITEM*> all( items.begin(), items.end() );
    const bool                  ownPriority = settings.contains( "priority" );
    EDIT                        edit{ aBoard, GetToolManager( aBoard ) };
    std::vector<ZONE*>          made;
    json                        result = json::object();

    {
        std::unique_ptr<BOARD_COMMIT> commit = edit.commit();

        for( BOARD_ITEM* item :
             CreateZonesFromItems( all, convert, zs, board->GetDesignSettings().m_MaxError, parent, *commit ) )
        {
            made.push_back( static_cast<ZONE*>( item ) );
        }

        if( !made.empty() && convert.m_DeleteOriginals && RemoveOriginals( all, *commit, true ) )
            result["message"] = LOCKED_ORIGINALS_STAY;

        for( EDA_ITEM* item : all )
            item->ClearFlags( SKIP_STRUCT );

        if( made.empty() )
            return errorJson( NothingMade( convert ) ).dump();

        // Each has a name and a priority of its own, as one that is drawn
        std::set<wxString> names;
        unsigned           priority = FirstUnusedZonePriority( board );

        auto inUse = [&]()
        {
            return std::ranges::any_of( board->Zones(),
                                        [&]( const ZONE* zone )
                                        {
                                            return zone->GetAssignedPriority() == priority;
                                        } );
        };

        for( ZONE* zone : made )
        {
            wxString name = board->GetUniqueZoneName( zs.m_Name );

            for( int n = 1; !name.IsEmpty() && names.contains( name ); ++n )
                name = board->GetUniqueZoneName( wxString::Format( wxS( "%s_%d" ), zs.m_Name, n ) );

            names.insert( name );
            zone->SetZoneName( name );

            if( ownPriority || zs.GetIsRuleArea() )
                continue;

            while( zone != made.front() && inUse() )
                priority++;

            zone->SetAssignedPriority( priority++ );
        }

        commit->Push( convert.m_DeleteOriginals ? _( "Convert to Zone" ) : _( "Create Zone" ) );
    }

    std::string warning;

    if( !zs.GetIsRuleArea() )
        fillZones( edit, board, made, false, &warning );

    result["select"] = json::array();

    for( ZONE* zone : made )
        result["select"].push_back( utf8( zone->m_Uuid.AsString() ) );

    if( !zs.GetIsRuleArea() )
        result["filled"] = result["select"];

    if( !warning.empty() )
        result["message"] = warning;

    return edit.finish( result ).dump();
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
    else if( cfg.is_object() && cfg.contains( "similar" ) && cfg["similar"].is_string() )
    {
        // pcbnew's Add a Similar Zone (ZONE_MODE::SIMILAR): the zone's own settings
        ZONE* source = zoneOf( board, cfg["similar"].get<std::string>() );

        if( !source )
            return errorJson( "select a zone to copy the settings of" ).dump();

        draw->settings << *source;
        draw->ownPriority = true;
    }
    else if( std::string err = applySettings( board, cfg, draw->settings ); !err.empty() )
    {
        return errorJson( err ).dump();
    }

    if( draw->settings.m_Layers.none() )
        return errorJson( "a zone needs a layer" ).dump();

    if( cfg.is_object() && cfg.contains( "priority" ) )
        draw->ownPriority = true;

    draw->mgr.SetLeaderMode( LeaderMode( cfg.value( "mode", "45" ) ) );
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


LEADER_MODE SHAREDCOPPER::LeaderMode( const std::string& aName )
{
    return aName == "free" ? LEADER_MODE::DIRECT : aName == "90" ? LEADER_MODE::DEG90 : LEADER_MODE::DEG45;
}


const char* SHAREDCOPPER::LeaderModeName( LEADER_MODE aMode )
{
    return aMode == LEADER_MODE::DIRECT ? "free" : aMode == LEADER_MODE::DEG90 ? "90" : "45";
}


std::string SHAREDCOPPER::ZoneDrawMode( int aBoard, const std::string& aMode )
{
    auto it = g_draws.find( aBoard );

    if( it == g_draws.end() )
        return drawState( nullptr ).dump();

    it->second->mgr.SetLeaderMode( LeaderMode( aMode ) );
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

    // Only a name that changed is made unique (DIALOG_RULE_AREA_PROPERTIES)
    if( zs.m_Name != zone->GetZoneName() )
        zs.m_Name = board->GetUniqueZoneName( zs.m_Name, zone );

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


std::string SHAREDCOPPER::ZoneList( int aBoard )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errorJson( "bad board handle" ).dump();

    std::vector<ZONE*> zones = orderedZones( board );
    std::set<ZONE*>    ordered( zones.begin(), zones.end() );
    std::vector<ZONE*> others;

    for( ZONE* zone : board->Zones() )
    {
        if( !ordered.count( zone ) )
            others.push_back( zone );
    }

    std::sort( others.begin(), others.end(),
               []( const ZONE* l, const ZONE* r )
               {
                   return l->m_Uuid < r->m_Uuid;
               } );

    zones.insert( zones.end(), others.begin(), others.end() );

    json rows = json::array();

    for( ZONE* zone : zones )
    {
        json layers = json::array();

        for( PCB_LAYER_ID l : zone->GetLayerSet().Seq() )
            layers.push_back( (int) l );

        json row = { { "kiid", utf8( zone->m_Uuid.AsString() ) },
                     { "kind", kindName( zone ) },
                     { "name", utf8( zone->GetZoneName() ) },
                     { "net", utf8( zone->GetNetname() ) },
                     { "layers", layers },
                     { "priority", zone->GetAssignedPriority() },
                     { "filled", zone->IsFilled() },
                     { "locked", zone->IsLocked() } };

        if( zone->GetIsRuleArea() && zone->GetPlacementAreaEnabled() )
        {
            row["placement"] = { { "sourceType", placementSourceName( zone->GetPlacementAreaSourceType() ) },
                                 { "source", utf8( zone->GetPlacementAreaSource() ) } };
        }

        rows.push_back( row );
    }

    return json{ { "ok", true }, { "zones", rows } }.dump();
}


std::string SHAREDCOPPER::ZonePriority( int aBoard, const std::string& aKiid, const std::string& aMove )
{
    BOARD*        board = GetBoard( aBoard );
    TOOL_MANAGER* tools = GetToolManager( aBoard );
    ZONE*         zone = zoneOf( board, aKiid );

    if( !zone || !tools )
        return errorJson( "no zone " + aKiid ).dump();

    ZONE_PRIORITY_MOVE move;
    wxString           message;

    if( aMove == "top" )
    {
        move = ZONE_PRIORITY_MOVE::TOP;
        message = _( "Move Zone to Top Priority" );
    }
    else if( aMove == "raise" )
    {
        move = ZONE_PRIORITY_MOVE::RAISE;
        message = _( "Raise Zone Priority" );
    }
    else if( aMove == "lower" )
    {
        move = ZONE_PRIORITY_MOVE::LOWER;
        message = _( "Lower Zone Priority" );
    }
    else if( aMove == "bottom" )
    {
        move = ZONE_PRIORITY_MOVE::BOTTOM;
        message = _( "Move Zone to Bottom Priority" );
    }
    else
    {
        return errorJson( "a zone's priority moves to top, raise, lower or bottom" ).dump();
    }

    return PushEdit( aBoard,
                     [&]( BOARD_COMMIT& aCommit )
                     {
                         MoveZonePriority( board, zone, move, aCommit );
                     },
                     message )
            .dump();
}


std::string SHAREDCOPPER::ZoneReorder( int aBoard, const std::string& aKiid, const std::string& aMove,
                                       const std::string& aAmongJson )
{
    BOARD*        board = GetBoard( aBoard );
    TOOL_MANAGER* tools = GetToolManager( aBoard );
    ZONE*         zone = zoneOf( board, aKiid );

    if( !zone || !tools )
        return errorJson( "no zone " + aKiid ).dump();

    std::vector<ZONE*> zones = orderedZones( board );
    std::set<ZONE*>    shown;
    json               among = json::parse( aAmongJson, nullptr, false );

    if( among.is_array() )
    {
        for( const json& id : among )
        {
            if( ZONE* z = id.is_string() ? zoneOf( board, id.get<std::string>() ) : nullptr )
                shown.insert( z );
        }
    }

    // The rows the list shows, as places in the whole order: a move swaps the zone with the next row
    std::vector<size_t> rows;
    size_t              at = SIZE_MAX;

    for( size_t i = 0; i < zones.size(); i++ )
    {
        if( zones[i] == zone )
            at = rows.size();

        if( zones[i] == zone || shown.empty() || shown.count( zones[i] ) )
            rows.push_back( i );
    }

    if( at == SIZE_MAX )
        return errorJson( "only copper zones have an order" ).dump();

    const std::vector<ZONE*> before = zones;
    const bool               up = aMove == "up" || aMove == "top";
    const bool               far = aMove == "top" || aMove == "bottom";

    if( !up && aMove != "down" && aMove != "bottom" )
        return errorJson( "a zone moves up, down, top or bottom" ).dump();

    while( up ? at > 0 : at + 1 < rows.size() )
    {
        const size_t to = up ? at - 1 : at + 1;
        std::swap( zones[rows[at]], zones[rows[to]] );
        at = to;

        if( !far )
            break;
    }

    return PushEdit( aBoard,
                     [&]( BOARD_COMMIT& aCommit )
                     {
                         if( zones == before )
                             return;

                         // ZONE_SETTINGS_BAG numbers every zone, the last one 0
                         for( size_t i = 0; i < zones.size(); i++ )
                         {
                             const unsigned priority = zones.size() - 1 - i;

                             if( zones[i]->GetAssignedPriority() != priority )
                             {
                                 aCommit.Modify( zones[i] );
                                 zones[i]->SetAssignedPriority( priority );
                             }
                         }
                     },
                     _( "Modify Zones" ) )
            .dump();
}


std::string SHAREDCOPPER::ZoneAutoPriorities( int aBoard )
{
    BOARD* board = GetBoard( aBoard );

    if( !board || !GetToolManager( aBoard ) )
        return errorJson( "bad board handle" ).dump();

    // AutoAssignZonePriorities() sets the board's zones: take what it found, then set it in a commit
    std::map<ZONE*, unsigned> before;
    std::map<ZONE*, unsigned> after;

    for( ZONE* zone : board->Zones() )
        before[zone] = zone->GetAssignedPriority();

    AutoAssignZonePriorities( board );

    for( auto& [zone, priority] : before )
    {
        after[zone] = zone->GetAssignedPriority();
        zone->SetAssignedPriority( priority );
    }

    return PushEdit( aBoard,
                     [&]( BOARD_COMMIT& aCommit )
                     {
                         for( ZONE* zone : board->Zones() )
                         {
                             if( after[zone] != before[zone] )
                             {
                                 aCommit.Modify( zone );
                                 zone->SetAssignedPriority( after[zone] );
                             }
                         }
                     },
                     _( "Auto-assign Zone Priorities" ) )
            .dump();
}


std::string SHAREDCOPPER::ZoneMerge( int aBoard, const std::string& aKiidsJson )
{
    BOARD*        board = GetBoard( aBoard );
    TOOL_MANAGER* tools = GetToolManager( aBoard );

    if( !board || !tools )
        return errorJson( "bad board handle" ).dump();

    std::vector<ZONE*> zones;
    json               ids = json::parse( aKiidsJson, nullptr, false );

    if( ids.is_array() )
    {
        for( const json& id : ids )
        {
            if( ZONE* z = id.is_string() ? zoneOf( board, id.get<std::string>() ) : nullptr )
                zones.push_back( z );
        }
    }

    json               skipped = json::array();
    std::vector<ZONE*> merge;

    if( zones.size() > 1 )
    {
        merge = MergeableZones( board, zones,
                                [&]( const wxString& aWhy )
                                {
                                    skipped.push_back( utf8( aWhy ) );
                                } );
    }

    if( merge.size() < 2 )
    {
        json r = errorJson( "select two or more overlapping zones with the same net, layers, and kind" );
        r["skipped"] = skipped;
        return r.dump();
    }

    EDIT edit{ aBoard, tools };

    {
        std::unique_ptr<BOARD_COMMIT> commit = edit.commit();

        if( !MergeZones( merge, *commit ) )
        {
            commit->Revert();
            ViewerAfterCommit( aBoard );
            json r = errorJson( "the zones don't overlap enough to merge" );
            r["skipped"] = skipped;
            return r.dump();
        }

        commit->Push( _( "Merge Zones" ) );
    }

    json r = edit.finish();
    r["kiid"] = utf8( merge[0]->m_Uuid.AsString() );
    r["skipped"] = skipped;
    return r.dump();
}


std::string SHAREDCOPPER::ZoneDuplicate( int aBoard, const std::string& aKiid, const std::string& aSettingsJson )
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

    // BOARD_EDITOR_CONTROL::ZoneDuplicate()
    std::unique_ptr<ZONE> copy( static_cast<ZONE*>( zone->Duplicate( false ) ) );
    copy->ClearSelected();
    copy->UnFill();
    zs.m_Name = board->GetUniqueZoneName( zs.m_Name );
    zs.ExportSetting( *copy );

    // On the same layers, offset it a bit so it can be picked
    if( zone->GetLayerSet() == zs.m_Layers )
        copy->Move( VECTOR2I( pcbIUScale.IU_PER_MM, pcbIUScale.IU_PER_MM ) );

    copy->HatchBorder();

    const std::string kiid = utf8( copy->m_Uuid.AsString() );
    json              r = PushEdit( aBoard,
                                    [&]( BOARD_COMMIT& aCommit )
                                    {
                                        aCommit.Add( copy.release() );
                                    },
                                    _( "Duplicate Zone" ) );
    r["kiid"] = kiid;
    return r.dump();
}


std::string SHAREDCOPPER::ZonePlacementSources( int aBoard )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errorJson( "bad board handle" ).dump();

    // DIALOG_RULE_AREA_PROPERTIES::TransferDataToWindow()
    std::set<wxString> sheets;
    std::set<wxString> classes;
    std::set<wxString> groups;

    for( FOOTPRINT* fp : board->Footprints() )
    {
        sheets.insert( fp->GetSheetname() );

        for( EDA_GROUP* group = fp->GetParentGroup(); group; group = group->AsEdaItem()->GetParentGroup() )
        {
            if( !group->GetName().IsEmpty() )
                groups.insert( group->GetName() );
        }
    }

    for( const wxString& name : board->GetComponentClassManager().GetClassNames() )
        classes.insert( name );

    auto list = []( const std::set<wxString>& aNames )
    {
        json out = json::array();

        for( const wxString& name : aNames )
            out.push_back( utf8( name ) );

        return out;
    };

    return json{ { "ok", true }, { "sheets", list( sheets ) }, { "classes", list( classes ) },
                 { "groups", list( groups ) } }
            .dump();
}


namespace
{

/// A candidate area's source: what its zone's placement source will be.
wxString areaSource( const RULE_AREA& aArea )
{
    switch( aArea.m_sourceType )
    {
    case PLACEMENT_SOURCE_T::COMPONENT_CLASS: return aArea.m_componentClass;
    case PLACEMENT_SOURCE_T::GROUP_PLACEMENT: return aArea.m_groupName;
    default: return aArea.m_sheetPath;
    }
}

} // namespace


std::string SHAREDCOPPER::ZonePotentialAreas( int aBoard )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errorJson( "bad board handle" ).dump();

    RULE_AREAS_DATA data;
    FindPotentialPlacementAreas( board, data );

    json areas = json::array();

    for( const RULE_AREA& area : data.m_areas )
    {
        const wxString source = areaSource( area );
        bool           exists = false;

        for( const ZONE* zone : board->Zones() )
        {
            exists |= zone->GetIsRuleArea() && zone->GetPlacementAreaEnabled()
                      && zone->GetPlacementAreaSourceType() == area.m_sourceType
                      && zone->GetPlacementAreaSource() == source;
        }

        areas.push_back( { { "sourceType", placementSourceName( area.m_sourceType ) },
                           { "source", utf8( source ) },
                           { "sheetFile", utf8( area.m_sheetName ) },
                           { "footprints", area.m_components.size() },
                           { "exists", exists } } );
    }

    return json{ { "ok", true }, { "areas", areas } }.dump();
}


std::string SHAREDCOPPER::ZoneGenerateAreas( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board || !GetToolManager( aBoard ) )
        return errorJson( "bad board handle" ).dump();

    json req = json::parse( aJson, nullptr, false );

    if( !req.is_object() || !req.contains( "areas" ) || !req["areas"].is_array() )
        return errorJson( "areas: [{sourceType, source}]" ).dump();

    RULE_AREAS_DATA data;
    FindPotentialPlacementAreas( board, data );
    data.m_replaceExisting = req.value( "replaceExisting", false );
    data.m_options.m_groupItems = req.value( "groupItems", false );

    for( const json& a : req["areas"] )
    {
        const std::string type = a.is_object() ? a.value( "sourceType", "" ) : "";
        const std::string source = a.is_object() ? a.value( "source", "" ) : "";
        bool              found = false;

        for( RULE_AREA& area : data.m_areas )
        {
            if( type == placementSourceName( area.m_sourceType ) && source == utf8( areaSource( area ) ) )
            {
                area.m_generateEnabled = true;
                found = true;
            }
        }

        if( !found )
            return errorJson( "nothing on the board for '" + source + "'" ).dump();
    }

    json r = PushEdit( aBoard,
                       [&]( BOARD_COMMIT& aCommit )
                       {
                           GeneratePlacementAreas( board, data, aCommit );
                       },
                       _( "Auto-generate Placement Rule Areas" ) );

    json made = json::array();

    for( const RULE_AREA& area : data.m_areas )
    {
        if( area.m_generateEnabled && area.m_zone )
            made.push_back( utf8( area.m_zone->m_Uuid.AsString() ) );
    }

    r["kiids"] = made;
    return r.dump();
}


namespace
{
/// The zones that @a aKiidsJson names (none: all of the board's), without rule areas in the second case.
bool zonesToFill( BOARD* aBoard, const std::string& aKiidsJson, std::vector<ZONE*>& aZones, std::string* aError )
{
    json ids = json::parse( aKiidsJson, nullptr, false );

    if( ids.is_array() && !ids.empty() )
    {
        for( const json& id : ids )
        {
            ZONE* z = id.is_string() ? zoneOf( aBoard, id.get<std::string>() ) : nullptr;

            if( !z )
            {
                *aError = "no zone " + id.dump();
                return false;
            }

            aZones.push_back( z );
        }

        return true;
    }

    for( ZONE* z : aBoard->Zones() )
    {
        if( !z->GetIsRuleArea() )
            aZones.push_back( z );
    }

    return true;
}
} // namespace


std::string SHAREDCOPPER::ZoneFill( int aBoard, const std::string& aKiidsJson, bool aUnfill )
{
    BOARD*        board = GetBoard( aBoard );
    TOOL_MANAGER* tools = GetToolManager( aBoard );

    if( !board || !tools )
        return errorJson( "bad board handle" ).dump();

    std::string        err;
    std::vector<ZONE*> zones;

    if( !zonesToFill( board, aKiidsJson, zones, &err ) )
        return errorJson( err ).dump();

    auto start = std::chrono::steady_clock::now();
    EDIT edit{ aBoard, tools };

    if( !fillZones( edit, board, zones, aUnfill, &err ) )
        return errorJson( err ).dump();

    json r;
    r["ms"] = std::chrono::duration<double, std::milli>( std::chrono::steady_clock::now() - start ).count();
    r["zones"] = zones.size();
    return edit.finish( r ).dump();
}


namespace
{

/// What KiCad's filler takes for each corner of a zone's fill, in ms: 0.01 to 0.035 on KiCad's demo boards (wasm).
constexpr double FILL_MS_PER_CORNER = 0.02;

/// About how long a fill of @a aZone takes: as long as the last one (@a aCosts), or going by the one it has.
double fillMs( ZONE* aZone, const json& aCosts )
{
    if( auto cost = aCosts.find( utf8( aZone->m_Uuid.AsString() ) ); cost != aCosts.end() && cost->is_number() )
        return cost->get<double>();

    int corners = 0;

    for( PCB_LAYER_ID layer : aZone->GetLayerSet() )
    {
        if( aZone->HasFilledPolysForLayer( layer ) )
            corners += aZone->GetFilledPolysList( layer )->TotalVertices();
    }

    return corners * FILL_MS_PER_CORNER;
}

} // namespace


std::string SHAREDCOPPER::ZoneFillCost( int aBoard, const std::string& aKiidsJson, const std::string& aCostsJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errorJson( "bad board handle" ).dump();

    json costs = json::parse( aCostsJson, nullptr, false );

    if( !costs.is_object() )
        return errorJson( "costs must be an object" ).dump();

    std::string        err;
    std::vector<ZONE*> zones;

    if( !zonesToFill( board, aKiidsJson, zones, &err ) )
        return errorJson( err ).dump();

    double ms = 0;

    for( ZONE* zone : zones )
        ms += fillMs( zone, costs );

    return json{ { "ok", true }, { "ms", ms } }.dump();
}


std::string SHAREDCOPPER::ZoneRefillStale( int aBoard, const std::string& aOpsJson, const std::string& aOptionsJson )
{
    BOARD*        board = GetBoard( aBoard );
    TOOL_MANAGER* tools = GetToolManager( aBoard );

    if( !board || !tools )
        return errorJson( "bad board handle" ).dump();

    json ops = json::parse( aOpsJson, nullptr, false );
    json options = json::parse( aOptionsJson, nullptr, false );

    if( !ops.is_array() )
        return errorJson( "ops must be an array" ).dump();

    if( !options.is_object() )
        return errorJson( "options must be an object" ).dump();

    std::set<std::string> skip;

    for( const json& id : options.value( "except", json::array() ) )
    {
        if( id.is_string() )
            skip.insert( id.get<std::string>() );
    }

    const json         costs = options.value( "costs", json::object() );
    const double       limit = options.value( "limit", 0.0 );
    std::vector<ZONE*> zones;
    json               kiids = json::array();
    double             ms = 0;

    for( ZONE* zone : StaleZones( aBoard, ops ) )
    {
        const std::string kiid = utf8( zone->m_Uuid.AsString() );

        if( skip.count( kiid ) )
            continue;

        zones.push_back( zone );
        kiids.push_back( kiid );

        if( limit > 0 )
            ms += fillMs( zone, costs );
    }

    json r;
    r["ok"] = true;

    if( limit > 0 && ms > limit )
    {
        r["ops"] = ops;
        r["later"] = kiids;
        return r.dump();
    }

    r["refilled"] = zones.size();
    r["zones"] = kiids;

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
