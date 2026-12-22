/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: Pad Properties (pad_properties.h): DIALOG_PAD_PROPERTIES' constructor, initValues(),
 * initPadstackLayerValues(), updatePadLayersList(), transferDataToPad(), padValuesOK() and
 * TransferDataFromWindow() with the dialog's controls as JSON, and PAD_TOOL's copy, paste and push of pad
 * properties. Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "pad_properties.h"
#include "capture.h"
#include "fp_pads.h"
#include "harness.h"

#include <api/board/board_types.pb.h>
#include <board.h>
#include <common.h>
#include <convert_basic_shapes_to_polygon.h>
#include <math/util.h>
#include <board_commit.h>
#include <drc/drc_item.h>
#include <footprint.h>
#include <geometry/eda_angle.h>
#include <netinfo.h>
#include <pad.h>
#include <pad_utils.h>
#include <padstack.h>
#include <tools/pad_tool.h>
#include <units_provider.h>

#include <google/protobuf/any.pb.h>
#include <google/protobuf/util/json_util.h>
#include <nlohmann/json.hpp>

#include <algorithm>
#include <iterator>
#include <map>
#include <memory>
#include <optional>
#include <vector>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


json err( const std::string& aMessage )
{
    return { { "ok", false }, { "error", aMessage }, { "ops", json::array() } };
}


UNITS_PROVIDER& mmUnits()
{
    static UNITS_PROVIDER units( pcbIUScale, EDA_UNITS::MM );
    return units;
}


// The dialog's choices, in its order (dialog_pad_properties.cpp)
const PAD_SHAPE code_shape[] = { PAD_SHAPE::CIRCLE,         PAD_SHAPE::OVAL,           PAD_SHAPE::RECTANGLE,
                                 PAD_SHAPE::TRAPEZOID,      PAD_SHAPE::ROUNDRECT,      PAD_SHAPE::CHAMFERED_RECT,
                                 PAD_SHAPE::CHAMFERED_RECT, PAD_SHAPE::CUSTOM,         PAD_SHAPE::CUSTOM };

enum CODE_CHOICE
{
    CHOICE_SHAPE_CIRCLE = 0,
    CHOICE_SHAPE_OVAL,
    CHOICE_SHAPE_RECT,
    CHOICE_SHAPE_TRAPEZOID,
    CHOICE_SHAPE_ROUNDRECT,
    CHOICE_SHAPE_CHAMFERED_RECT,
    CHOICE_SHAPE_CHAMFERED_ROUNDED_RECT,
    CHOICE_SHAPE_CUSTOM_CIRC_ANCHOR,
    CHOICE_SHAPE_CUSTOM_RECT_ANCHOR
};

const PAD_ATTRIB code_type[] = { PAD_ATTRIB::PTH, PAD_ATTRIB::SMD, PAD_ATTRIB::CONN,
                                 PAD_ATTRIB::NPTH, PAD_ATTRIB::SMD, PAD_ATTRIB::NON_COMPONENT };

constexpr int PTH_DLG_TYPE = 0;
constexpr int SMD_DLG_TYPE = 1;
constexpr int CONN_DLG_TYPE = 2;
constexpr int NPTH_DLG_TYPE = 3;
constexpr int APERTURE_DLG_TYPE = 4;
constexpr int NON_COMPONENT_DLG_TYPE = 5;
constexpr int DLG_TYPES = 6;

const PAD_PROP code_property[] = { PAD_PROP::NONE,        PAD_PROP::BGA,      PAD_PROP::FIDUCIAL_LOCAL,
                                   PAD_PROP::FIDUCIAL_GLBL, PAD_PROP::TESTPOINT, PAD_PROP::HEATSINK,
                                   PAD_PROP::MECHANICAL,  PAD_PROP::CASTELLATED, PAD_PROP::PRESSFIT };

// The technical layer switches, in the dialog's order
const PCB_LAYER_ID techLayerIds[] = { F_Adhes, B_Adhes, F_Paste, B_Paste, F_SilkS, B_SilkS,
                                      F_Mask,  B_Mask,  Dwgs_User, Eco1_User, Eco2_User };


/// The dialog's preview pad as its constructor and initValues() set it up: a copy of the pad, rounding ratios
/// that mean nothing cleared, a flipped footprint's pad seen from the front, in its footprint's frame.
std::unique_ptr<PAD> makePreview( PAD& aPad, BOARD& aBoard )
{
    std::unique_ptr<PAD> preview = std::make_unique<PAD>( (FOOTPRINT*) nullptr );

    *preview = aPad;
    preview->GetTeardropParams() = aPad.GetTeardropParams();
    preview->ClearFlags( SELECTED | BRIGHTENED );

    preview->Padstack().ForEachUniqueLayer(
            [&]( PCB_LAYER_ID aLayer )
            {
                if( !PAD_UTILS::PadHasMeaningfulRoundingRadius( *preview, aLayer ) )
                    preview->SetRoundRectRadiusRatio( aLayer, 0.0 );
            } );

    if( !preview->GetParent() )
        preview->SetParent( &aBoard );

    if( FOOTPRINT* footprint = aPad.GetParentFootprint() )
    {
        VECTOR2I relPos = aPad.GetFPRelativePosition();

        if( footprint->IsFlipped() )
        {
            preview->Flip( preview->GetPosition(), FLIP_DIRECTION::TOP_BOTTOM );
            relPos.y = -relPos.y;
        }

        preview->SetPosition( relPos );
        preview->SetOrientation( aPad.GetFPRelativeOrientation() );
    }

    return preview;
}


/// afterPadstackModeChanged(): the edit layer choices of a padstack mode
std::vector<PCB_LAYER_ID> editLayers( PADSTACK::MODE aMode, const BOARD& aBoard )
{
    switch( aMode )
    {
    case PADSTACK::MODE::NORMAL: return { F_Cu };
    case PADSTACK::MODE::FRONT_INNER_BACK: return { F_Cu, PADSTACK::INNER_LAYERS, B_Cu };
    case PADSTACK::MODE::CUSTOM:
    {
        std::vector<PCB_LAYER_ID> layers;

        for( PCB_LAYER_ID layer : LSET( LSET::AllCuMask() & aBoard.GetEnabledLayers() ).UIOrder() )
            layers.push_back( layer );

        return layers;
    }
    }

    return { F_Cu };
}


const char* modeName( PADSTACK::MODE aMode )
{
    switch( aMode )
    {
    case PADSTACK::MODE::FRONT_INNER_BACK: return "frontInnerBack";
    case PADSTACK::MODE::CUSTOM: return "custom";
    default: return "normal";
    }
}


/// initPadstackLayerValues() for one edit layer
json layerControls( const PAD& aPad, PCB_LAYER_ID aLayer )
{
    json l = { { "layer", (int) aLayer } };

    l["sizeX"] = aPad.GetSize( aLayer ).x;
    l["sizeY"] = aPad.GetSize( aLayer ).y;
    l["offset"] = aPad.GetOffset( aLayer ) != VECTOR2I();
    l["offsetX"] = aPad.GetOffset( aLayer ).x;
    l["offsetY"] = aPad.GetOffset( aLayer ).y;

    if( aPad.GetDelta( aLayer ).x )
    {
        l["trapDelta"] = aPad.GetDelta( aLayer ).x;
        l["trapAxis"] = 0;
    }
    else
    {
        l["trapDelta"] = aPad.GetDelta( aLayer ).y;
        l["trapAxis"] = 1;
    }

    int shape = CHOICE_SHAPE_CIRCLE;

    switch( aPad.GetShape( aLayer ) )
    {
    default:
    case PAD_SHAPE::CIRCLE: shape = CHOICE_SHAPE_CIRCLE; break;
    case PAD_SHAPE::OVAL: shape = CHOICE_SHAPE_OVAL; break;
    case PAD_SHAPE::RECTANGLE: shape = CHOICE_SHAPE_RECT; break;
    case PAD_SHAPE::TRAPEZOID: shape = CHOICE_SHAPE_TRAPEZOID; break;
    case PAD_SHAPE::ROUNDRECT: shape = CHOICE_SHAPE_ROUNDRECT; break;

    case PAD_SHAPE::CHAMFERED_RECT:
        shape = aPad.GetRoundRectRadiusRatio( aLayer ) > 0.0 ? CHOICE_SHAPE_CHAMFERED_ROUNDED_RECT
                                                              : CHOICE_SHAPE_CHAMFERED_RECT;
        break;

    case PAD_SHAPE::CUSTOM:
        shape = aPad.GetAnchorPadShape( aLayer ) == PAD_SHAPE::RECTANGLE ? CHOICE_SHAPE_CUSTOM_RECT_ANCHOR
                                                                         : CHOICE_SHAPE_CUSTOM_CIRC_ANCHOR;
        break;
    }

    l["shape"] = shape;

    int chamfers = aPad.GetChamferPositions( aLayer );

    l["chamfers"] = { { "topLeft", ( chamfers & RECT_CHAMFER_TOP_LEFT ) != 0 },
                      { "topRight", ( chamfers & RECT_CHAMFER_TOP_RIGHT ) != 0 },
                      { "bottomLeft", ( chamfers & RECT_CHAMFER_BOTTOM_LEFT ) != 0 },
                      { "bottomRight", ( chamfers & RECT_CHAMFER_BOTTOM_RIGHT ) != 0 } };

    // updateRoundRectCornerValues()
    l["cornerRadius"] = aPad.GetRoundRectCornerRadius( aLayer );
    l["cornerRatio"] = aPad.GetRoundRectRadiusRatio( aLayer ) * 100.0;
    l["chamferRatio"] = aPad.GetChamferRectRatio( aLayer ) * 100.0;
    l["primitives"] = (int) aPad.GetPrimitives( aLayer ).size();
    return l;
}


/// UpdateLayersDropdown(): the copper layer choices of a pad type
json copperChoices( int aType, const BOARD& aBoard, std::vector<PCB_LAYER_ID>* aNonComponentLayers = nullptr )
{
    json c = json::array();

    switch( aType )
    {
    case PTH_DLG_TYPE:
        c.push_back( "All copper layers" );
        c.push_back( utf8( wxString::Format( wxS( "%s, %s and connected layers" ), aBoard.GetLayerName( F_Cu ),
                                             aBoard.GetLayerName( B_Cu ) ) ) );
        c.push_back( "Connected layers only" );
        c.push_back( "None" );
        break;

    case NPTH_DLG_TYPE:
        c.push_back( utf8( wxString::Format( wxS( "%s and %s" ), aBoard.GetLayerName( F_Cu ),
                                             aBoard.GetLayerName( B_Cu ) ) ) );
        c.push_back( utf8( aBoard.GetLayerName( F_Cu ) ) );
        c.push_back( utf8( aBoard.GetLayerName( B_Cu ) ) );
        c.push_back( "None" );
        break;

    case SMD_DLG_TYPE:
    case CONN_DLG_TYPE:
        c.push_back( utf8( aBoard.GetLayerName( F_Cu ) ) );
        c.push_back( utf8( aBoard.GetLayerName( B_Cu ) ) );
        break;

    case APERTURE_DLG_TYPE: c.push_back( "None" ); break;

    case NON_COMPONENT_DLG_TYPE:
        for( PCB_LAYER_ID layer : aBoard.GetEnabledLayers().CuStack() )
        {
            if( aNonComponentLayers )
                aNonComponentLayers->push_back( layer );

            c.push_back( utf8( aBoard.GetLayerName( layer ) ) );
        }

        break;
    }

    return c;
}


/// updatePadLayersList(): the copper choice and technical layers for a layer set (none: the type's defaults)
json layersList( int aType, std::optional<LSET> aMask, bool aRemoveUnconnected, bool aKeepTopBottom,
                 const BOARD& aBoard )
{
    LSET mask;
    int  copper = 0;

    switch( aType )
    {
    case PTH_DLG_TYPE:
        mask = aMask.value_or( PAD::PTHMask() );

        if( !( mask & LSET::AllCuMask() ).any() )
            copper = 3;
        else if( !aRemoveUnconnected )
            copper = 0;
        else if( aKeepTopBottom )
            copper = 1;
        else
            copper = 2;

        break;

    case SMD_DLG_TYPE:
        mask = aMask.value_or( PAD::SMDMask() );

        if( !( mask & LSET::AllCuMask() ).any() )
            mask = PAD::SMDMask();

        copper = mask.test( F_Cu ) ? 0 : 1;
        break;

    case CONN_DLG_TYPE:
        mask = aMask.value_or( PAD::ConnSMDMask() );

        if( !( mask & LSET::AllCuMask() ).any() )
            mask = PAD::ConnSMDMask();

        copper = mask.test( F_Cu ) ? 0 : 1;
        break;

    case NON_COMPONENT_DLG_TYPE:
    {
        std::vector<PCB_LAYER_ID> nonComponentLayers;
        copperChoices( aType, aBoard, &nonComponentLayers );
        mask = aMask.value_or( LSET( { F_Cu } ) );

        LSEQ cuLayers = mask.CuStack();

        if( cuLayers.empty() )
            cuLayers.push_back( F_Cu );

        auto it = std::find( nonComponentLayers.begin(), nonComponentLayers.end(), cuLayers.front() );
        copper = it != nonComponentLayers.end() ? (int) std::distance( nonComponentLayers.begin(), it ) : 0;
        break;
    }

    case NPTH_DLG_TYPE:
        mask = aMask.value_or( PAD::UnplatedHoleMask() );

        if( mask.test( F_Cu ) && mask.test( B_Cu ) )
            copper = 0;
        else if( mask.test( F_Cu ) )
            copper = 1;
        else if( mask.test( B_Cu ) )
            copper = 2;
        else
            copper = 3;

        break;

    case APERTURE_DLG_TYPE:
        mask = aMask.value_or( PAD::ApertureMask() );
        copper = 0;
        break;
    }

    json tech = json::array();

    for( PCB_LAYER_ID layer : techLayerIds )
    {
        if( mask[layer] )
            tech.push_back( (int) layer );
    }

    return { { "copperLayers", copper }, { "techLayers", tech } };
}


json optionalInt( const std::optional<int>& aValue )
{
    return aValue ? json( *aValue ) : json( nullptr );
}


/// initValues(): the dialog's controls for a preview pad of @a aPad
json controlsOf( const PAD& aPad, const PAD& aPreview, const BOARD& aBoard )
{
    json c;

    c["number"] = utf8( aPreview.GetNumber() );
    c["net"] = utf8( aPreview.GetNetname() );
    c["posX"] = aPad.GetPosition().x;
    c["posY"] = aPad.GetPosition().y;
    c["orientation"] = aPreview.GetOrientation().AsDegrees();
    c["padstackMode"] = modeName( aPreview.Padstack().Mode() );

    json layers = json::array();

    for( PCB_LAYER_ID layer : editLayers( aPreview.Padstack().Mode(), aBoard ) )
        layers.push_back( layerControls( aPreview, layer ) );

    c["layers"] = layers;
    c["holeX"] = aPreview.GetDrillSize().x;
    c["holeY"] = aPreview.GetDrillSize().y;
    c["padToDie"] = aPreview.GetPadToDieLength() != 0 ? json( aPreview.GetPadToDieLength() ) : json( nullptr );
    c["padToDieDelay"] = aPreview.GetPadToDieDelay() != 0 ? json( aPreview.GetPadToDieDelay() ) : json( nullptr );
    c["clearance"] = optionalInt( aPreview.GetLocalClearance() );
    c["maskMargin"] = optionalInt( aPreview.GetLocalSolderMaskMargin() );
    c["pasteMargin"] = optionalInt( aPreview.GetLocalSolderPasteMargin() );

    if( std::optional<double> ratio = aPreview.GetLocalSolderPasteMarginRatio() )
        c["pasteRatio"] = *ratio * 100.0;
    else
        c["pasteRatio"] = nullptr;

    c["spokeWidth"] = optionalInt( aPreview.GetLocalThermalSpokeWidthOverride() );
    c["thermalGap"] = optionalInt( aPreview.GetLocalThermalGapOverride() );
    c["spokeAngle"] = aPreview.GetThermalSpokeAngle().AsDegrees();

    const TEARDROP_PARAMETERS& td = aPreview.GetTeardropParams();

    c["teardrops"] = { { "enabled", td.m_Enabled },
                       { "useNextTrack", td.m_AllowUseTwoTracks },
                       { "preferZoneConnection", !td.m_TdOnPadsInZones },
                       { "maxLength", td.m_TdMaxLen },
                       { "maxWidth", td.m_TdMaxWidth },
                       { "lengthPercent", td.m_BestLengthRatio * 100 },
                       { "widthPercent", td.m_BestWidthRatio * 100 },
                       { "trackWidthPercent", td.m_WidthtoSizeFilterRatio * 100 },
                       { "curvedEdges", td.m_CurvedEdges } };

    int zone = 0;

    switch( aPreview.GetLocalZoneConnection() )
    {
    default:
    case ZONE_CONNECTION::INHERITED: zone = 0; break;
    case ZONE_CONNECTION::FULL: zone = 1; break;
    case ZONE_CONNECTION::THERMAL: zone = 2; break;
    case ZONE_CONNECTION::NONE: zone = 3; break;
    }

    c["zoneConnection"] = zone;
    c["customShapeInZone"] = aPreview.GetCustomShapeInZoneOpt() == CUSTOM_SHAPE_ZONE_MODE::CONVEXHULL ? 1 : 0;

    int type = PTH_DLG_TYPE;

    if( aPreview.GetAttribute() == PAD_ATTRIB::SMD && aPreview.IsAperturePad() )
    {
        type = APERTURE_DLG_TYPE;
    }
    else
    {
        switch( aPreview.GetAttribute() )
        {
        case PAD_ATTRIB::PTH: type = PTH_DLG_TYPE; break;
        case PAD_ATTRIB::SMD: type = SMD_DLG_TYPE; break;
        case PAD_ATTRIB::CONN: type = CONN_DLG_TYPE; break;
        case PAD_ATTRIB::NPTH: type = NPTH_DLG_TYPE; break;
        case PAD_ATTRIB::NON_COMPONENT: type = NON_COMPONENT_DLG_TYPE; break;
        }
    }

    c["type"] = type;

    int property = 0;

    for( int i = 0; i < (int) std::size( code_property ); i++ )
    {
        if( code_property[i] == aPreview.GetProperty() )
            property = i;
    }

    c["fabProperty"] = property;
    c["holeShape"] = aPreview.GetDrillShape() != PAD_DRILL_SHAPE::OBLONG ? 0 : 1;

    const PADSTACK&    padstack = aPreview.Padstack();
    std::optional<int> top = padstack.GetBackdrillSize( true );
    std::optional<int> bottom = padstack.GetBackdrillSize( false );

    c["backdrill"] = top ? ( bottom ? 3 : 1 ) : ( bottom ? 2 : 0 );
    c["backdrillTop"] = { { "size", top.value_or( 0 ) },
                          { "layer", top ? (int) padstack.GetBackdrillEndLayer( true ) : (int) UNDEFINED_LAYER } };
    c["backdrillBottom"] = { { "size", bottom.value_or( 0 ) },
                             { "layer", bottom ? (int) padstack.GetBackdrillEndLayer( false ) : (int) UNDEFINED_LAYER } };

    auto postMachining = []( const PADSTACK::POST_MACHINING_PROPS& aProps )
    {
        int mode = 0;

        if( aProps.mode == PAD_DRILL_POST_MACHINING_MODE::COUNTERBORE )
            mode = 2;
        else if( aProps.mode == PAD_DRILL_POST_MACHINING_MODE::COUNTERSINK )
            mode = 1;

        json p = { { "mode", mode }, { "size", aProps.size } };

        // the second control: an angle for a countersink, else a depth
        if( mode == 1 )
            p["angle"] = aProps.angle / 10.0;
        else
            p["depth"] = aProps.depth;

        return p;
    };

    c["postMachiningTop"] = postMachining( padstack.FrontPostMachining() );
    c["postMachiningBottom"] = postMachining( padstack.BackPostMachining() );

    switch( aPreview.GetSimElectricalType() )
    {
    case PAD_SIM_ELECTRICAL_TYPE::NONE: c["simType"] = 0; break;
    case PAD_SIM_ELECTRICAL_TYPE::SOURCE: c["simType"] = 1; break;
    case PAD_SIM_ELECTRICAL_TYPE::SINK: c["simType"] = 2; break;
    }

    json l = layersList( type, aPreview.GetLayerSet(), aPreview.GetRemoveUnconnected(), aPreview.GetKeepTopBottom(),
                         aBoard );
    c["copperLayers"] = l["copperLayers"];
    c["techLayers"] = l["techLayers"];
    return c;
}


/// What the dialog shows besides its controls
json infoOf( const PAD& aPad, const PAD& aPreview, const BOARD& aBoard )
{
    json info;
    info["inFootprintEditor"] = aBoard.IsFootprintHolder();

    if( FOOTPRINT* footprint = aPad.GetParentFootprint() )
    {
        info["parent"] = utf8( wxString::Format( wxS( "Footprint %s (%s), %s, rotated %g deg" ),
                                                 footprint->Reference().GetShownText( FOR_GUI ),
                                                 footprint->Value().GetShownText( FOR_GUI ),
                                                 footprint->IsFlipped() ? wxS( "back side (mirrored)" )
                                                                        : wxS( "front side" ),
                                                 footprint->GetOrientation().AsDegrees() ) );
        info["flipped"] = footprint->IsFlipped();
    }

    json modes;

    for( PADSTACK::MODE mode : { PADSTACK::MODE::NORMAL, PADSTACK::MODE::FRONT_INNER_BACK, PADSTACK::MODE::CUSTOM } )
    {
        json layers = json::array();

        for( PCB_LAYER_ID layer : editLayers( mode, aBoard ) )
        {
            wxString name = mode == PADSTACK::MODE::FRONT_INNER_BACK && layer == PADSTACK::INNER_LAYERS
                                    ? wxString( wxS( "Inner Layers" ) )
                                    : aBoard.GetLayerName( layer );
            layers.push_back( { { "layer", (int) layer }, { "name", utf8( name ) } } );
        }

        modes[modeName( mode )] = layers;
    }

    info["editLayers"] = modes;

    json choices = json::array(), defaults = json::array();

    for( int type = 0; type < DLG_TYPES; type++ )
    {
        choices.push_back( copperChoices( type, aBoard ) );
        defaults.push_back( layersList( type, std::nullopt, aPreview.GetRemoveUnconnected(),
                                        aPreview.GetKeepTopBottom(), aBoard ) );
    }

    info["copperChoices"] = choices;
    info["typeDefaults"] = defaults;

    json tech = json::array();

    for( PCB_LAYER_ID layer : techLayerIds )
        tech.push_back( { { "layer", (int) layer }, { "name", utf8( aBoard.GetLayerName( layer ) ) } } );

    info["techLayers"] = tech;

    json backdrillLayers = json::array();

    for( PCB_LAYER_ID layer : LSET( LSET::AllCuMask() & aBoard.GetEnabledLayers() ).UIOrder() )
        backdrillLayers.push_back( { { "layer", (int) layer }, { "name", utf8( aBoard.GetLayerName( layer ) ) } } );

    info["copperLayers"] = backdrillLayers;

    // NET_SELECTOR: the board's nets by name (the unconnected net is "")
    json nets = json::array();

    for( NETINFO_ITEM* net : aBoard.GetNetInfo() )
    {
        if( net->GetNetCode() > 0 )
            nets.push_back( utf8( net->GetNetname() ) );
    }

    std::sort( nets.begin(), nets.end() );
    info["nets"] = nets;
    info["legacyTeardrops"] = aBoard.LegacyTeardrops();

    // onPadShapeSelection()'s default rounding ratio for each edit layer (percent)
    json ipc;

    for( PCB_LAYER_ID layer : editLayers( aPreview.Padstack().Mode(), aBoard ) )
        ipc[std::to_string( (int) layer )] = PAD_UTILS::GetDefaultIpcRoundingRatio( aPreview, layer ) * 100;

    info["ipcRatio"] = ipc;
    return info;
}


int intOf( const json& aJson, const char* aKey, int aDefault = 0 )
{
    auto it = aJson.find( aKey );
    return it != aJson.end() && it->is_number() ? it->get<int>() : aDefault;
}


double doubleOf( const json& aJson, const char* aKey, double aDefault = 0.0 )
{
    auto it = aJson.find( aKey );
    return it != aJson.end() && it->is_number() ? it->get<double>() : aDefault;
}


bool boolOf( const json& aJson, const char* aKey )
{
    auto it = aJson.find( aKey );
    return it != aJson.end() && it->is_boolean() && it->get<bool>();
}


std::optional<int> optIntOf( const json& aJson, const char* aKey )
{
    auto it = aJson.find( aKey );

    if( it == aJson.end() || !it->is_number() )
        return std::nullopt;

    return it->get<int>();
}


/// transferDataToPad() for one edit layer: the general controls, then that layer's. False when a value is out of
/// range (a trapezoid delta clamped, as the dialog's), with @a aError set.
bool transferDataToPad( PAD* aPad, const json& aC, const json& aLayer, PCB_LAYER_ID aEditLayer, const BOARD& aBoard,
                        std::string& aError )
{
    std::map<PCB_LAYER_ID, PCB_LAYER_ID> newLayerMap;

    auto setMode = [&]( PADSTACK::MODE mode )
    {
        PADSTACK oldStack = aPad->Padstack();

        aPad->Padstack().SetMode( mode );

        aPad->Padstack().ForEachUniqueLayer(
                [&]( PCB_LAYER_ID layer )
                {
                    if( !oldStack.HasExplicitDefinitionForLayer( layer ) )
                    {
                        if( IsInnerCopperLayer( layer ) && layer != PADSTACK::INNER_LAYERS )
                            newLayerMap[layer] = PADSTACK::INNER_LAYERS;
                        else
                            newLayerMap[layer] = F_Cu;
                    }
                } );
    };

    const std::string mode = aC.value( "padstackMode", "normal" );

    if( mode == "frontInnerBack" )
        setMode( PADSTACK::MODE::FRONT_INNER_BACK );
    else if( mode == "custom" )
        setMode( PADSTACK::MODE::CUSTOM );
    else
        setMode( PADSTACK::MODE::NORMAL );

    const int type = intOf( aC, "type" );
    const int shape = intOf( aLayer, "shape" );

    aPad->SetAttribute( code_type[type] );
    aPad->SetShape( aEditLayer, code_shape[shape] );

    if( shape == CHOICE_SHAPE_CUSTOM_RECT_ANCHOR )
        aPad->SetAnchorPadShape( aEditLayer, PAD_SHAPE::RECTANGLE );
    else
        aPad->SetAnchorPadShape( aEditLayer, PAD_SHAPE::CIRCLE );

    // ReplacePrimitives() with m_primitives: the layer's own (the dialog does not edit them)

    const json&          tdc = aC.value( "teardrops", json::object() );
    TEARDROP_PARAMETERS& td = aPad->GetTeardropParams();

    td.m_Enabled = boolOf( tdc, "enabled" );
    td.m_AllowUseTwoTracks = boolOf( tdc, "useNextTrack" );
    td.m_TdOnPadsInZones = !boolOf( tdc, "preferZoneConnection" );
    td.m_TdMaxLen = intOf( tdc, "maxLength" );
    td.m_TdMaxWidth = intOf( tdc, "maxWidth" );
    td.m_BestLengthRatio = doubleOf( tdc, "lengthPercent" ) / 100;
    td.m_BestWidthRatio = doubleOf( tdc, "widthPercent" ) / 100;
    td.m_CurvedEdges = boolOf( tdc, "curvedEdges" );
    td.m_WidthtoSizeFilterRatio = doubleOf( tdc, "trackWidthPercent" ) / 100;

    aPad->SetLocalClearance( optIntOf( aC, "clearance" ) );
    aPad->SetLocalSolderMaskMargin( optIntOf( aC, "maskMargin" ) );
    aPad->SetLocalSolderPasteMargin( optIntOf( aC, "pasteMargin" ) );

    // MARGIN_OFFSET_BINDER: a percentage as a ratio
    if( aC.contains( "pasteRatio" ) && aC["pasteRatio"].is_number() )
        aPad->SetLocalSolderPasteMarginRatio( aC["pasteRatio"].get<double>() / 100.0 );
    else
        aPad->SetLocalSolderPasteMarginRatio( std::nullopt );

    aPad->SetLocalThermalSpokeWidthOverride( optIntOf( aC, "spokeWidth" ) );
    aPad->SetLocalThermalGapOverride( optIntOf( aC, "thermalGap" ) );
    aPad->SetThermalSpokeAngle( EDA_ANGLE( doubleOf( aC, "spokeAngle" ), DEGREES_T ) );
    aPad->SetOrientation( EDA_ANGLE( doubleOf( aC, "orientation" ), DEGREES_T ) );

    switch( intOf( aC, "zoneConnection" ) )
    {
    default:
    case 0: aPad->SetLocalZoneConnection( ZONE_CONNECTION::INHERITED ); break;
    case 1: aPad->SetLocalZoneConnection( ZONE_CONNECTION::FULL ); break;
    case 2: aPad->SetLocalZoneConnection( ZONE_CONNECTION::THERMAL ); break;
    case 3: aPad->SetLocalZoneConnection( ZONE_CONNECTION::NONE ); break;
    }

    VECTOR2I pos( intOf( aC, "posX" ), intOf( aC, "posY" ) );

    if( FOOTPRINT* fp = aPad->GetParentFootprint() )
    {
        pos -= fp->GetPosition();
        RotatePoint( pos, -fp->GetOrientation() );
    }

    aPad->SetPosition( pos );

    if( intOf( aC, "holeShape" ) == 0 )
    {
        aPad->SetDrillShape( PAD_DRILL_SHAPE::CIRCLE );
        aPad->SetDrillSize( VECTOR2I( intOf( aC, "holeX" ), intOf( aC, "holeX" ) ) );
    }
    else
    {
        aPad->SetDrillShape( PAD_DRILL_SHAPE::OBLONG );
        aPad->SetDrillSize( VECTOR2I( intOf( aC, "holeX" ), intOf( aC, "holeY" ) ) );
    }

    const int sizeX = intOf( aLayer, "sizeX" );
    const int sizeY = intOf( aLayer, "sizeY" );

    if( aPad->GetShape( aEditLayer ) == PAD_SHAPE::CIRCLE )
        aPad->SetSize( aEditLayer, VECTOR2I( sizeX, sizeX ) );
    else
        aPad->SetSize( aEditLayer, VECTOR2I( sizeX, sizeY ) );

    // A trapezoid's delta must not be larger than the pad (DeltaSize.x is the Y size variation)
    bool     error = false;
    VECTOR2I delta( 0, 0 );

    if( aPad->GetShape( aEditLayer ) == PAD_SHAPE::TRAPEZOID )
    {
        if( intOf( aLayer, "trapAxis" ) == 0 )
            delta.x = intOf( aLayer, "trapDelta" );
        else
            delta.y = intOf( aLayer, "trapDelta" );

        const VECTOR2I size = aPad->GetSize( aEditLayer );

        if( delta.x < 0 && delta.x < -size.y )
        {
            delta.x = -size.y + 2;
            error = true;
        }

        if( delta.x > 0 && delta.x > size.y )
        {
            delta.x = size.y - 2;
            error = true;
        }

        if( delta.y < 0 && delta.y < -size.x )
        {
            delta.y = -size.x + 2;
            error = true;
        }

        if( delta.y > 0 && delta.y > size.x )
        {
            delta.y = size.x - 2;
            error = true;
        }
    }

    switch( intOf( aC, "simType" ) )
    {
    case 1: aPad->SetSimElectricalType( PAD_SIM_ELECTRICAL_TYPE::SOURCE ); break;
    case 2: aPad->SetSimElectricalType( PAD_SIM_ELECTRICAL_TYPE::SINK ); break;
    default: aPad->SetSimElectricalType( PAD_SIM_ELECTRICAL_TYPE::NONE ); break;
    }

    aPad->SetDelta( aEditLayer, delta );

    if( boolOf( aLayer, "offset" ) )
        aPad->SetOffset( aEditLayer, VECTOR2I( intOf( aLayer, "offsetX" ), intOf( aLayer, "offsetY" ) ) );
    else
        aPad->SetOffset( aEditLayer, VECTOR2I() );

    aPad->SetPadToDieLength( optIntOf( aC, "padToDie" ).value_or( 0 ) );
    aPad->SetPadToDieDelay( optIntOf( aC, "padToDieDelay" ).value_or( 0 ) );

    aPad->SetNumber( wxString::FromUTF8( aC.value( "number", "" ) ) );

    // NET_SELECTOR's net, by name
    const wxString netName = wxString::FromUTF8( aC.value( "net", "" ) );
    NETINFO_ITEM*  net = netName.IsEmpty() ? nullptr : aBoard.FindNet( netName );

    if( !netName.IsEmpty() && !net )
    {
        aError = "Net '" + utf8( netName ) + "' does not exist.";
        return false;
    }

    aPad->SetNetCode( net ? net->GetNetCode() : NETINFO_LIST::UNCONNECTED );

    int        chamfers = 0;
    const json corners = aLayer.value( "chamfers", json::object() );

    if( shape == CHOICE_SHAPE_CHAMFERED_RECT || shape == CHOICE_SHAPE_CHAMFERED_ROUNDED_RECT )
    {
        if( boolOf( corners, "topLeft" ) )
            chamfers |= RECT_CHAMFER_TOP_LEFT;

        if( boolOf( corners, "topRight" ) )
            chamfers |= RECT_CHAMFER_TOP_RIGHT;

        if( boolOf( corners, "bottomLeft" ) )
            chamfers |= RECT_CHAMFER_BOTTOM_LEFT;

        if( boolOf( corners, "bottomRight" ) )
            chamfers |= RECT_CHAMFER_BOTTOM_RIGHT;
    }

    aPad->SetChamferPositions( aEditLayer, chamfers );

    // A custom pad's anchor is round or rectangular: a round one is as wide as high
    if( aPad->GetShape( aEditLayer ) == PAD_SHAPE::CUSTOM
        && aPad->GetAnchorPadShape( aEditLayer ) == PAD_SHAPE::CIRCLE )
    {
        aPad->SetSize( aEditLayer, VECTOR2I( sizeX, sizeX ) );
    }

    aPad->SetCustomShapeInZoneOpt( intOf( aC, "customShapeInZone" ) == 0 ? CUSTOM_SHAPE_ZONE_MODE::OUTLINE
                                                                          : CUSTOM_SHAPE_ZONE_MODE::CONVEXHULL );

    if( aPad->GetAttribute() == PAD_ATTRIB::NPTH )
    {
        // Mechanical purpose only: no net name, no pad name allowed
        aPad->SetNumber( wxEmptyString );
        aPad->SetNetCode( NETINFO_LIST::UNCONNECTED );
    }

    if( aPad->GetShape( aEditLayer ) == PAD_SHAPE::ROUNDRECT )
    {
        aPad->SetRoundRectRadiusRatio( aEditLayer, doubleOf( aLayer, "cornerRatio" ) / 100.0 );
    }
    else if( aPad->GetShape( aEditLayer ) == PAD_SHAPE::CHAMFERED_RECT )
    {
        if( shape == CHOICE_SHAPE_CHAMFERED_ROUNDED_RECT )
        {
            aPad->SetChamferRectRatio( aEditLayer, doubleOf( aLayer, "chamferRatio" ) / 100.0 );
            aPad->SetRoundRectRadiusRatio( aEditLayer, doubleOf( aLayer, "cornerRatio" ) / 100.0 );
        }
        else
        {
            aPad->SetChamferRectRatio( aEditLayer, doubleOf( aLayer, "chamferRatio" ) / 100.0 );
            aPad->SetRoundRectRadiusRatio( aEditLayer, 0 );
        }
    }

    aPad->SetProperty( code_property[std::clamp( intOf( aC, "fabProperty" ), 0, (int) std::size( code_property ) - 1 )] );

    LSET padLayerMask;
    int  copperLayersChoice = intOf( aC, "copperLayers" );

    aPad->Padstack().SetUnconnectedLayerMode( UNCONNECTED_LAYER_MODE::KEEP_ALL );

    switch( type )
    {
    case PTH_DLG_TYPE:
        switch( copperLayersChoice )
        {
        case 0: padLayerMask |= LSET::AllCuMask(); break;

        case 1:
            padLayerMask |= LSET::AllCuMask();
            aPad->Padstack().SetUnconnectedLayerMode( UNCONNECTED_LAYER_MODE::REMOVE_EXCEPT_START_AND_END );
            break;

        case 2:
            padLayerMask |= LSET::AllCuMask();
            aPad->Padstack().SetUnconnectedLayerMode( UNCONNECTED_LAYER_MODE::REMOVE_ALL );
            break;

        case 3: break;
        }

        break;

    case NPTH_DLG_TYPE:
        switch( copperLayersChoice )
        {
        case 0: padLayerMask.set( F_Cu ).set( B_Cu ); break;
        case 1: padLayerMask.set( F_Cu ); break;
        case 2: padLayerMask.set( B_Cu ); break;
        default: break;
        }

        break;

    case SMD_DLG_TYPE:
    case CONN_DLG_TYPE:
        switch( copperLayersChoice )
        {
        case 0: padLayerMask.set( F_Cu ); break;
        case 1: padLayerMask.set( B_Cu ); break;
        }

        break;

    case NON_COMPONENT_DLG_TYPE:
    {
        std::vector<PCB_LAYER_ID> nonComponentLayers;
        copperChoices( type, aBoard, &nonComponentLayers );

        if( copperLayersChoice >= 0 && copperLayersChoice < (int) nonComponentLayers.size() )
            padLayerMask.set( nonComponentLayers[copperLayersChoice] );
        else
            padLayerMask.set( F_Cu );

        break;
    }

    case APERTURE_DLG_TYPE: break;
    }

    for( const json& layer : aC.value( "techLayers", json::array() ) )
    {
        if( layer.is_number_integer()
            && std::find( std::begin( techLayerIds ), std::end( techLayerIds ), layer.get<int>() )
                       != std::end( techLayerIds ) )
        {
            padLayerMask.set( layer.get<int>() );
        }
    }

    aPad->SetLayerSet( padLayerMask );

    PADSTACK&  padstack = aPad->Padstack();
    const bool canHaveDrills = aPad->GetAttribute() == PAD_ATTRIB::PTH || aPad->GetAttribute() == PAD_ATTRIB::NPTH;

    if( !canHaveDrills )
    {
        PAD_UTILS::RemoveAllDrillsFromPadstack( padstack );
    }
    else
    {
        const int  backDrillSel = intOf( aC, "backdrill" );
        const bool wantTop = backDrillSel == 1 || backDrillSel == 3;
        const bool wantBottom = backDrillSel == 2 || backDrillSel == 3;
        const json top = aC.value( "backdrillTop", json::object() );
        const json bottom = aC.value( "backdrillBottom", json::object() );

        auto layerOf = [&]( const json& aSide ) -> PCB_LAYER_ID
        {
            int layer = intOf( aSide, "layer", UNDEFINED_LAYER );

            if( layer < 0 || layer >= PCB_LAYER_ID_COUNT || !IsCopperLayer( layer ) )
                return UNDEFINED_LAYER;

            return ToLAYER_ID( layer );
        };

        if( wantTop )
        {
            padstack.SetBackdrillSize( true, intOf( top, "size" ) );
            padstack.SetBackdrillEndLayer( true, layerOf( top ) );
        }
        else
        {
            padstack.SetBackdrillSize( true, std::nullopt );
        }

        if( wantBottom )
        {
            padstack.SetBackdrillSize( false, intOf( bottom, "size" ) );
            padstack.SetBackdrillEndLayer( false, layerOf( bottom ) );
        }
        else
        {
            padstack.SetBackdrillSize( false, std::nullopt );
        }

        auto postMachining = []( const json& aSide )
        {
            PADSTACK::POST_MACHINING_PROPS props;

            switch( intOf( aSide, "mode" ) )
            {
            case 1: props.mode = PAD_DRILL_POST_MACHINING_MODE::COUNTERSINK; break;
            case 2: props.mode = PAD_DRILL_POST_MACHINING_MODE::COUNTERBORE; break;
            default: props.mode = PAD_DRILL_POST_MACHINING_MODE::NOT_POST_MACHINED; break;
            }

            props.size = intOf( aSide, "size" );

            if( props.mode == PAD_DRILL_POST_MACHINING_MODE::COUNTERSINK )
                props.angle = KiROUND( doubleOf( aSide, "angle" ) * 10.0 );
            else
                props.depth = intOf( aSide, "depth" );

            return props;
        };

        padstack.FrontPostMachining() = postMachining( aC.value( "postMachiningTop", json::object() ) );
        padstack.BackPostMachining() = postMachining( aC.value( "postMachiningBottom", json::object() ) );
    }

    // New layers of a new padstack mode start as the layer they were part of
    for( const auto& [newLayer, initFromLayer] : newLayerMap )
    {
        if( newLayer != aEditLayer && newLayer != initFromLayer )
            aPad->Padstack().CopperLayer( newLayer ) = aPad->Padstack().CopperLayer( initFromLayer );
    }

    if( error )
        aError = "Trapezoid delta exceeds the pad size.";

    return !error;
}


/// The preview pad after the controls: transferDataToPad() for each edit layer the request names
bool applyControls( PAD* aPreview, const json& aControls, const BOARD& aBoard, std::string& aError )
{
    json layers = aControls.value( "layers", json::array() );

    if( !layers.is_array() || layers.empty() )
    {
        aError = "controls.layers: the edit layers' controls";
        return false;
    }

    const std::string mode = aControls.value( "padstackMode", "normal" );
    PADSTACK::MODE    padstackMode = mode == "frontInnerBack" ? PADSTACK::MODE::FRONT_INNER_BACK
                                     : mode == "custom"       ? PADSTACK::MODE::CUSTOM
                                                              : PADSTACK::MODE::NORMAL;
    const std::vector<PCB_LAYER_ID> allowed = editLayers( padstackMode, aBoard );
    const int                       type = intOf( aControls, "type" );

    if( type < 0 || type >= DLG_TYPES )
    {
        aError = "controls.type: 0-5";
        return false;
    }

    for( const json& layer : layers )
    {
        int id = intOf( layer, "layer", -1 );
        int shape = intOf( layer, "shape", -1 );

        if( std::find( allowed.begin(), allowed.end(), id ) == allowed.end() )
        {
            aError = "controls.layers: layer " + std::to_string( id ) + " is not an edit layer of this padstack mode";
            return false;
        }

        if( shape < 0 || shape >= (int) std::size( code_shape ) )
        {
            aError = "controls.layers: shape 0-8";
            return false;
        }

        if( !transferDataToPad( aPreview, aControls, layer, ToLAYER_ID( id ), aBoard, aError ) )
            return false;
    }

    return true;
}


/**
 * The controls to apply to a pad that others may have changed since the dialog opened: what the person changed
 * (@a aMine against @a aOrig), and the pad's own for the rest (@a aNow).
 */
json mergeControls( const json& aMine, const json& aOrig, const json& aNow, const BOARD& aBoard )
{
    auto mergeKeys = []( const json& aM, const json& aO, const json& aN )
    {
        json out = aM;

        for( const auto& [key, now] : aN.items() )
        {
            if( aM.contains( key ) && aO.contains( key ) && aM[key] == aO[key] )
                out[key] = now;
        }

        return out;
    };

    auto layerOf = []( const json& aControls, const json& aId ) -> const json*
    {
        auto layers = aControls.find( "layers" );

        if( layers == aControls.end() || !layers->is_array() )
            return nullptr;

        for( const json& layer : *layers )
        {
            if( layer.is_object() && layer.contains( "layer" ) && layer["layer"] == aId )
                return &layer;
        }

        return nullptr;
    };

    json out = mergeKeys( aMine, aOrig, aNow );

    // (A group of controls: each of its own)
    for( const char* group : { "teardrops", "postMachiningTop", "postMachiningBottom", "backdrillTop", "backdrillBottom" } )
    {
        if( aMine.contains( group ) && aOrig.contains( group ) && aNow.contains( group ) && aMine[group].is_object()
            && aOrig[group].is_object() )
        {
            out[group] = mergeKeys( aMine[group], aOrig[group], aNow[group] );
        }
    }

    const std::string mode = out.value( "padstackMode", "normal" );
    const std::vector<PCB_LAYER_ID> allowed = editLayers( mode == "frontInnerBack" ? PADSTACK::MODE::FRONT_INNER_BACK
                                                          : mode == "custom"       ? PADSTACK::MODE::CUSTOM
                                                                                   : PADSTACK::MODE::NORMAL,
                                                          aBoard );
    json layers = json::array();

    if( aMine.contains( "layers" ) && aMine["layers"].is_array() )
    {
        for( const json& mine : aMine["layers"] )
        {
            if( !mine.is_object() || !mine.contains( "layer" ) )
                continue;

            // (Someone else's padstack mode may not have the layer any more)
            if( std::find( allowed.begin(), allowed.end(), intOf( mine, "layer", -1 ) ) == allowed.end() )
                continue;

            const json* orig = layerOf( aOrig, mine["layer"] );
            const json* now = layerOf( aNow, mine["layer"] );

            layers.push_back( orig && now ? mergeKeys( mine, *orig, *now ) : mine );
        }
    }

    out["layers"] = layers;
    return out;
}


/// padValuesOK(): PAD_UTILS::CheckPad() as the dialog reports it
void checkPad( const PAD& aPreview, json& aErrors, json& aWarnings )
{
    PAD_UTILS::CheckPad( aPreview, mmUnits(), true,
                         [&]( const PAD_UTILS::PAD_CHECK_RESULT& aResult )
                         {
                             int drcCode = ConvertPadCheckToDrcCode( aResult.code );

                             if( drcCode == DRCE_PADSTACK_INVALID )
                                 aErrors.push_back( utf8( wxS( "Error: " ) + aResult.message ) );
                             else if( drcCode == DRCE_PADSTACK )
                                 aWarnings.push_back( utf8( wxS( "Warning: " ) + aResult.message ) );
                             else if( drcCode == DRCE_PAD_TH_WITH_NO_HOLE )
                                 aErrors.push_back( "Error: Through hole pad has no hole." );
                         } );
}


PAD* resolvePad( BOARD& aBoard, const std::string& aKiid )
{
    BOARD_ITEM* item = aBoard.ResolveItem( KIID( wxString::FromUTF8( aKiid ) ), true );
    return item && item->Type() == PCB_PAD_T ? static_cast<PAD*>( item ) : nullptr;
}

} // namespace


std::string SHAREDCOPPER::BoardPadProperties( int aBoard, const std::string& aKiid )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "bad board handle" ).dump();

    PAD* pad = resolvePad( *board, aKiid );

    if( !pad )
        return err( "no pad " + aKiid ).dump();

    std::unique_ptr<PAD> preview = makePreview( *pad, *board );
    json                 errors = json::array(), warnings = json::array();

    checkPad( *preview, errors, warnings );

    return json{ { "ok", true },
                 { "controls", controlsOf( *pad, *preview, *board ) },
                 { "info", infoOf( *pad, *preview, *board ) },
                 { "errors", errors },
                 { "warnings", warnings } }
            .dump();
}


std::string SHAREDCOPPER::BoardSetPadProperties( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   in = json::parse( aJson, nullptr, false );

    if( !board || !in.is_object() || !in.contains( "controls" ) || !in["controls"].is_object() )
        return err( "{kiid, controls, orig?, check?}" ).dump();

    PAD* pad = resolvePad( *board, in.value( "kiid", "" ) );

    if( !pad )
        return err( "no pad " + in.value( "kiid", "" ) ).dump();

    std::unique_ptr<PAD> preview = makePreview( *pad, *board );
    json                 controls = in["controls"];

    // What the dialog opened with: someone else's change since then stays
    if( in.contains( "orig" ) && in["orig"].is_object() )
        controls = mergeControls( controls, in["orig"], controlsOf( *pad, *preview, *board ), *board );

    std::string          error;
    json                 errors = json::array(), warnings = json::array();

    bool transferred = applyControls( preview.get(), controls, *board, error );

    if( !error.empty() )
        errors.push_back( "Error: " + error );

    checkPad( *preview, errors, warnings );

    if( in.value( "check", false ) )
    {
        // What the dialog shows after the change (its corner radius from the ratio, the IPC default)
        json shown = controlsOf( *pad, *preview, *board );
        shown["posX"] = controls.value( "posX", 0 );
        shown["posY"] = controls.value( "posY", 0 );

        return json{ { "ok", errors.empty() },
                     { "ops", json::array() },
                     { "errors", errors },
                     { "warnings", warnings },
                     { "controls", shown },
                     { "info", infoOf( *pad, *preview, *board ) } }
                .dump();
    }

    if( !transferred || !errors.empty() )
    {
        json r = err( errors.empty() ? error : errors.front().get<std::string>() );
        r["errors"] = errors;
        r["warnings"] = warnings;
        return r.dump();
    }

    // TransferDataFromWindow(): the preview's settings onto the pad, one commit
    PAD*        current = pad;
    const json& c = controls;
    json r = PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& aCommit )
            {
                aCommit.Modify( current );

                // transferDataToPad() only handles one edit layer: the preview's padstack has them all
                current->SetPadstack( preview->Padstack() );

                current->SetAttribute( preview->GetAttribute() );
                current->SetSimElectricalType( preview->GetSimElectricalType() );
                current->SetFPRelativeOrientation( preview->GetOrientation() );
                current->SetPadToDieLength( preview->GetPadToDieLength() );
                current->SetPadToDieDelay( preview->GetPadToDieDelay() );
                current->SetLayerSet( preview->GetLayerSet() );
                current->SetNumber( preview->GetNumber() );

                int padNetcode = NETINFO_LIST::UNCONNECTED;

                if( preview->GetAttribute() != PAD_ATTRIB::NPTH )
                    padNetcode = preview->GetNetCode();

                current->SetNetCode( padNetcode );
                current->GetTeardropParams() = preview->GetTeardropParams();
                current->SetProperty( preview->GetProperty() );
                current->SetCustomShapeInZoneOpt( preview->GetCustomShapeInZoneOpt() );

                if( current->GetParentFootprint() && current->GetParentFootprint()->IsFlipped() )
                    current->Flip( current->GetPosition(), FLIP_DIRECTION::TOP_BOTTOM );

                // The dialog's position is the absolute one
                current->SetPosition( VECTOR2I( intOf( c, "posX" ), intOf( c, "posY" ) ) );
            },
            wxS( "Edit Pad Properties" ) );

    // (TransferDataFromWindow(): the next pad's number follows this one's)
    if( PAD_TOOL* tool = FpPadTool( aBoard ) )
        tool->SetLastPadNumber( preview->GetNumber() );

    r["errors"] = errors;
    r["warnings"] = warnings;
    return r.dump();
}


std::string SHAREDCOPPER::BoardPadSettings( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   in = json::parse( aJson, nullptr, false );

    if( !board || !in.is_object() )
        return err( "{action, ...}" ).dump();

    const std::string action = in.value( "action", "" );

    if( action == "copy" )
    {
        // copyPadSettings(): the pad's settings in a buffer pad (no footprint: its orientation is the pad's in
        // its footprint), as the pad's KiCad API message
        PAD* pad = resolvePad( *board, in.value( "kiid", "" ) );

        if( !pad )
            return err( "Copy Pad Properties: no pad " + in.value( "kiid", "" ) ).dump();

        PAD buffer( (FOOTPRINT*) nullptr );
        buffer.ImportSettingsFrom( *pad );

        google::protobuf::Any any;
        buffer.Serialize( any );
        kiapi::board::types::Pad message;
        any.UnpackTo( &message );

        std::string                              text;
        google::protobuf::util::JsonPrintOptions options;
        options.preserve_proto_field_names = true;
        std::ignore = google::protobuf::util::MessageToJsonString( message, &text, options );

        return json{ { "ok", true }, { "buffer", { { "pad", json::parse( text ) } } } }.dump();
    }

    if( action == "paste" )
    {
        // pastePadProperties(): the buffer's settings onto every selected pad
        const json buffer = in.value( "buffer", json::object() );
        kiapi::board::types::Pad message;

        if( !buffer.contains( "pad" )
            || !google::protobuf::util::JsonStringToMessage( buffer["pad"].dump(), &message ).ok() )
        {
            return err( "Paste Pad Properties: no pad properties copied" ).dump();
        }

        google::protobuf::Any any;
        any.PackFrom( message );

        PAD source( (FOOTPRINT*) nullptr );
        source.SetParent( board );

        if( !source.Deserialize( any ) )
            return err( "Paste Pad Properties: no pad properties copied" ).dump();

        source.SetParent( nullptr );

        std::vector<PAD*> pads;

        for( const json& kiid : in.value( "kiids", json::array() ) )
        {
            if( PAD* pad = kiid.is_string() ? resolvePad( *board, kiid.get<std::string>() ) : nullptr )
                pads.push_back( pad );
        }

        if( pads.empty() )
            return err( "Paste Pad Properties: no pad selected" ).dump();

        json r = PushEdit(
                aBoard,
                [&]( BOARD_COMMIT& aCommit )
                {
                    for( PAD* pad : pads )
                    {
                        aCommit.Modify( pad );
                        pad->ImportSettingsFrom( source );
                    }
                },
                wxS( "Paste Pad Properties" ) );

        r["count"] = (int) pads.size();
        return r.dump();
    }

    if( action == "push" )
    {
        // pushPadSettings(): DIALOG_PUSH_PAD_PROPERTIES' filters and its two buttons
        PAD* pad = resolvePad( *board, in.value( "kiid", "" ) );

        if( !pad || !pad->GetParentFootprint() )
            return err( "Push Pad Properties: no pad " + in.value( "kiid", "" ) ).dump();

        const json filters = in.value( "filters", json::object() );
        auto       filter = [&]( const char* aName )
        {
            return filters.value( aName, true );
        };

        int  count = 0;
        json r = PushEdit(
                aBoard,
                [&]( BOARD_COMMIT& aCommit )
                {
                    count = PAD_TOOL::PushPadProperties( *board, *pad, aCommit, in.value( "sameFootprints", false ),
                                                         filter( "shape" ), filter( "size" ), filter( "orientation" ),
                                                         filter( "layers" ), filter( "type" ) );
                },
                wxS( "Push Pad Settings" ) );

        r["count"] = count;
        return r.dump();
    }

    return err( "action: copy, paste or push" ).dump();
}
