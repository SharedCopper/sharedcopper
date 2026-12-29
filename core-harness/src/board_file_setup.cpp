/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: Board Setup's board-file pages as pieces (board_file_setup.h): pcbnew's Board Editor Layers
 * (PANEL_SETUP_LAYERS), Physical Stackup (PANEL_SETUP_BOARD_STACKUP), Board Finish
 * (PANEL_SETUP_BOARD_FINISH), Solder Mask/Paste (PANEL_SETUP_MASK_AND_PASTE), Drill Chart
 * (PANEL_SETUP_DRILL_CHART), Formatting's dashed lines and Zones' hatch offsets
 * (PANEL_SETUP_ZONE_HATCH_OFFSETS). Derived from KiCad sources (Copyright The KiCad Developers,
 * GPL-3.0-or-later).
 */

#include "board_file_setup.h"

#include <base_units.h>
#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <board_stackup_manager/board_stackup.h>
#include <board_stackup_manager/board_stackup_reporter.h>
#include <board_stackup_manager/dielectric_material.h>
#include <board_stackup_manager/stackup_predefined_prms.h>
#include <collectors.h>
#include <drill/drill_symbol_assigner.h>
#include <drill/drill_symbol_profile.h>
#include <footprint.h>
#include <math/util.h>
#include <pad.h>
#include <pcb_plot_params.h>
#include <plotters/drill_markers.h>
#include <pcb_track.h>
#include <zone_settings.h>

#include <wx/filename.h>
#include <wx/string.h>

#include <algorithm>
#include <cmath>
#include <map>
#include <sstream>

using json = nlohmann::json;

namespace
{

const char* const STACKUP = "board-stackup";
const char* const LAYERS = "board-layers";
const char* const FINISH = "board-finish";
const char* const MASK_PASTE = "board-mask-paste";
const char* const DRILL_CHART = "board-drill-chart";

/// Board Editor Layers' technical layers, in the panel's order
const PCB_LAYER_ID TECH_LAYERS[] = { F_CrtYd, F_Fab,   F_Adhes, F_Paste,   F_SilkS,   F_Mask,
                                     B_Mask,  B_SilkS, B_Paste, B_Adhes,   B_Fab,     B_CrtYd,
                                     Edge_Cuts, Margin, Eco1_User, Eco2_User, Cmts_User, Dwgs_User };

/// (BOARD_DESIGN_SETTINGS::SetEnabledLayers() keeps them on)
bool mandatory( PCB_LAYER_ID aLayer )
{
    return aLayer == F_CrtYd || aLayer == B_CrtYd || aLayer == Edge_Cuts || aLayer == Margin;
}


std::string utf8( const wxString& aText )
{
    return std::string( aText.utf8_str() );
}


wxString wx( const std::string& aText )
{
    return wxString::FromUTF8( aText.c_str() );
}


double toMm( int aIU )
{
    return aIU / pcbIUScale.IU_PER_MM;
}


int toIU( double aMm )
{
    return KiROUND( aMm * pcbIUScale.IU_PER_MM );
}


std::string layerName( PCB_LAYER_ID aLayer )
{
    return utf8( LSET::Name( aLayer ) );
}


/// The layer a canonical name ("F.Cu") names, or UNDEFINED_LAYER
PCB_LAYER_ID layerByName( const std::string& aName )
{
    for( PCB_LAYER_ID layer : LSET::AllLayersMask().Seq() )
    {
        if( layerName( layer ) == aName )
            return layer;
    }

    return UNDEFINED_LAYER;
}


std::vector<PCB_LAYER_ID> copperLayers( int aCount )
{
    std::vector<PCB_LAYER_ID> out;

    for( PCB_LAYER_ID layer : LSET::AllCuMask( aCount ).CuStack() )
        out.push_back( layer );

    return out;
}


const json* member( const json& aJson, const char* aKey )
{
    if( !aJson.is_object() )
        return nullptr;

    auto it = aJson.find( aKey );
    return it == aJson.end() ? nullptr : &*it;
}


double numberOr( const json& aJson, const char* aKey, double aMissing )
{
    const json* v = member( aJson, aKey );
    return v && v->is_number() ? v->get<double>() : aMissing;
}


bool boolOr( const json& aJson, const char* aKey, bool aMissing )
{
    const json* v = member( aJson, aKey );
    return v && v->is_boolean() ? v->get<bool>() : aMissing;
}


std::string textOr( const json& aJson, const char* aKey, const std::string& aMissing )
{
    const json* v = member( aJson, aKey );
    return v && v->is_string() ? v->get<std::string>() : aMissing;
}


std::string mm( double aValue )
{
    std::ostringstream out;
    out.precision( 6 );
    out << aValue << " mm";
    return out.str();
}


// ---- the stackup


std::string itemKey( const BOARD_STACKUP_ITEM& aItem )
{
    if( aItem.GetBrdLayerId() == UNDEFINED_LAYER )
        return "dielectric " + std::to_string( aItem.GetDielectricLayerId() );

    return layerName( aItem.GetBrdLayerId() );
}


const char* itemType( BOARD_STACKUP_ITEM_TYPE aType )
{
    switch( aType )
    {
    case BS_ITEM_TYPE_COPPER: return "copper";
    case BS_ITEM_TYPE_DIELECTRIC: return "dielectric";
    case BS_ITEM_TYPE_SOLDERPASTE: return "solderpaste";
    case BS_ITEM_TYPE_SOLDERMASK: return "soldermask";
    case BS_ITEM_TYPE_SILKSCREEN: return "silkscreen";
    default: return "undefined";
    }
}


json sublayerJson( const BOARD_STACKUP_ITEM& aItem, int aIndex )
{
    return json{ { "thickness", toMm( aItem.GetThickness( aIndex ) ) },
                 { "locked", aItem.IsThicknessLocked( aIndex ) },
                 { "material", utf8( aItem.GetMaterial( aIndex ) ) },
                 { "epsilon_r", aItem.GetEpsilonR( aIndex ) },
                 { "loss_tangent", aItem.GetLossTangent( aIndex ) },
                 { "spec_frequency", aItem.GetSpecFreq( aIndex ) },
                 { "model", aItem.GetDielectricModel( aIndex ) == DIELECTRIC_MODEL::DJORDJEVIC_SARKAR
                                    ? "djordjevic_sarkar"
                                    : "constant" },
                 { "color", utf8( aItem.GetColor( aIndex ) ) } };
}


json itemJson( const BOARD_STACKUP_ITEM& aItem )
{
    json j = { { "type", itemType( aItem.GetType() ) } };

    if( aItem.GetType() == BS_ITEM_TYPE_DIELECTRIC )
    {
        j["kind"] = aItem.GetTypeName() == KEY_PREPREG ? "prepreg" : "core";
        json sublayers = json::array();

        for( int i = 0; i < aItem.GetSublayersCount(); i++ )
            sublayers.push_back( sublayerJson( aItem, i ) );

        j["sublayers"] = sublayers;
        return j;
    }

    if( aItem.IsThicknessEditable() )
        j["thickness"] = toMm( aItem.GetThickness() );

    if( aItem.IsMaterialEditable() )
        j["material"] = utf8( aItem.GetMaterial() );

    if( aItem.IsColorEditable() )
        j["color"] = utf8( aItem.GetColor() );

    if( aItem.HasEpsilonRValue() )
    {
        j["epsilon_r"] = aItem.GetEpsilonR();
        j["loss_tangent"] = aItem.GetLossTangent();
    }

    return j;
}


void applySublayer( BOARD_STACKUP_ITEM& aItem, int aIndex, const json& aJson )
{
    if( const json* v = member( aJson, "thickness" ); v && v->is_number() && aItem.IsThicknessEditable() )
        aItem.SetThickness( toIU( v->get<double>() ), aIndex );

    if( aItem.GetType() == BS_ITEM_TYPE_DIELECTRIC )
        aItem.SetThicknessLocked( boolOr( aJson, "locked", aItem.IsThicknessLocked( aIndex ) ), aIndex );

    if( const json* v = member( aJson, "material" ); v && v->is_string() && aItem.IsMaterialEditable() )
        aItem.SetMaterial( wx( v->get<std::string>() ), aIndex );

    if( const json* v = member( aJson, "color" ); v && v->is_string() && aItem.IsColorEditable() )
        aItem.SetColor( wx( v->get<std::string>() ), aIndex );

    if( aItem.HasEpsilonRValue() )
    {
        aItem.SetEpsilonR( numberOr( aJson, "epsilon_r", aItem.GetEpsilonR( aIndex ) ), aIndex );
        aItem.SetLossTangent( numberOr( aJson, "loss_tangent", aItem.GetLossTangent( aIndex ) ), aIndex );
    }

    if( aItem.HasSpecFreqValue() )
    {
        aItem.SetSpecFreq( numberOr( aJson, "spec_frequency", aItem.GetSpecFreq( aIndex ) ), aIndex );
        std::string model = textOr( aJson, "model", "" );

        if( !model.empty() )
        {
            aItem.SetDielectricModel( model == "djordjevic_sarkar" ? DIELECTRIC_MODEL::DJORDJEVIC_SARKAR
                                                                   : DIELECTRIC_MODEL::CONSTANT,
                                      aIndex );
        }
    }
}


void applyItem( BOARD_STACKUP_ITEM& aItem, const json& aJson )
{
    if( !aJson.is_object() )
        return;

    if( aItem.GetType() != BS_ITEM_TYPE_DIELECTRIC )
    {
        applySublayer( aItem, 0, aJson );
        return;
    }

    if( const json* kind = member( aJson, "kind" ); kind && kind->is_string() )
        aItem.SetTypeName( *kind == "prepreg" ? KEY_PREPREG : KEY_CORE );

    const json* sublayers = member( aJson, "sublayers" );

    if( !sublayers || !sublayers->is_array() || sublayers->empty() )
        return;

    while( aItem.GetSublayersCount() < (int) sublayers->size() )
        aItem.AddDielectricPrms( aItem.GetSublayersCount() );

    while( aItem.GetSublayersCount() > (int) sublayers->size() )
        aItem.RemoveDielectricPrms( aItem.GetSublayersCount() - 1 );

    for( int i = 0; i < aItem.GetSublayersCount(); i++ )
        applySublayer( aItem, i, ( *sublayers )[i] );
}


/// The item as KiCad's save (FormatBoardStackup()) and load give it back: what the file leaves out
/// (an unspecified material's values, a colour not specified) takes the loader's values
void canonicalItem( BOARD_STACKUP_ITEM& aItem )
{
    BOARD_STACKUP_ITEM out( aItem.GetType() );
    out.SetBrdLayerId( aItem.GetBrdLayerId() );
    out.SetDielectricLayerId( aItem.GetDielectricLayerId() );
    out.SetTypeName( aItem.GetTypeName() );
    out.SetLayerName( aItem.GetLayerName() );
    out.SetEnabled( aItem.IsEnabled() );

    for( int i = 0; i < aItem.GetSublayersCount(); i++ )
    {
        if( i )
            out.AddDielectricPrms( i );

        if( aItem.IsColorEditable() && IsPrmSpecified( aItem.GetColor( i ) ) )
            out.SetColor( aItem.GetColor( i ), i );

        if( aItem.IsThicknessEditable() )
        {
            out.SetThickness( aItem.GetThickness( i ), i );

            if( aItem.GetType() == BS_ITEM_TYPE_DIELECTRIC && aItem.IsThicknessLocked( i ) )
                out.SetThicknessLocked( true, i );
        }

        if( !aItem.HasMaterialValue( i ) )
            continue;

        out.SetMaterial( aItem.GetMaterial( i ), i );

        if( aItem.HasEpsilonRValue() )
            out.SetEpsilonR( aItem.GetEpsilonR( i ), i );

        if( aItem.HasLossTangentValue() )
            out.SetLossTangent( aItem.GetLossTangent( i ), i );

        if( aItem.HasSpecFreqValue() )
        {
            out.SetSpecFreq( aItem.GetSpecFreq( i ), i );
            out.SetDielectricModel( aItem.GetDielectricModel( i ), i );
        }
    }

    aItem = out;
}


/// The board's stackup as the page shows it: the file's (else KiCad's default) with the enabled layers
BOARD_STACKUP shownStackup( BOARD& aBoard )
{
    BOARD_STACKUP stackup = aBoard.GetStackupOrDefault();
    stackup.SynchronizeWithBoard( &aBoard.GetDesignSettings() );
    return stackup;
}


json stackupLayersJson( BOARD_STACKUP& aStackup )
{
    json layers = json::object();

    for( const BOARD_STACKUP_ITEM* item : aStackup.GetList() )
        layers[itemKey( *item )] = itemJson( *item );

    return layers;
}


void applyLayerValues( BOARD_STACKUP& aStackup, const json& aState )
{
    const json* layers = member( aState, "layers" );

    if( !layers || !layers->is_object() )
        return;

    for( BOARD_STACKUP_ITEM* item : aStackup.GetList() )
    {
        if( const json* entry = member( *layers, itemKey( *item ).c_str() ) )
            applyItem( *item, *entry );
    }
}


json stackupJson( BOARD& aBoard )
{
    const BOARD_DESIGN_SETTINGS& bds = aBoard.GetDesignSettings();
    BOARD_STACKUP                stackup = shownStackup( aBoard );

    return json{ { "copper_layers", bds.GetCopperLayerCount() },
                 { "has_stackup", bds.m_HasStackup },
                 { "thickness", toMm( bds.GetBoardThickness() ) },
                 { "impedance_controlled", stackup.m_HasDielectricConstrains },
                 { "layers", stackupLayersJson( stackup ) } };
}


/// After a change of the enabled layers or the stackup: the file's stackup with the enabled layers and
/// canonical values, and the board thickness it adds up to; without one, KiCad's default as a load makes
void finishStackup( BOARD& aBoard, const json& aState )
{
    BOARD_DESIGN_SETTINGS& bds = aBoard.GetDesignSettings();
    BOARD_STACKUP&         descriptor = bds.GetStackupDescriptor();

    if( !bds.m_HasStackup )
    {
        BOARD_STACKUP fresh;
        fresh.BuildDefaultStackupList( &bds, aBoard.GetCopperLayerCount() );
        fresh.m_FinishType = wxT( "None" );
        fresh.m_HasDielectricConstrains = false;
        fresh.m_EdgeConnectorConstraints = BS_EDGE_CONNECTOR_NONE;
        fresh.m_EdgePlating = false;
        descriptor = fresh;
        return;
    }

    descriptor.SynchronizeWithBoard( &bds );
    applyLayerValues( descriptor, aState );

    for( BOARD_STACKUP_ITEM* item : descriptor.GetList() )
        canonicalItem( *item );

    // (written only when specified; a load without it is "None")
    if( !IsPrmSpecified( descriptor.m_FinishType ) )
        descriptor.m_FinishType = wxT( "None" );

    bds.SetBoardThickness( descriptor.BuildBoardThicknessFromStackup() );
}


/// The board's stackup is the file's from now on (KiCad's Board Setup writes it on OK)
void keepStackup( BOARD& aBoard )
{
    BOARD_DESIGN_SETTINGS& bds = aBoard.GetDesignSettings();

    if( bds.m_HasStackup )
        return;

    bds.GetStackupDescriptor() = shownStackup( aBoard );
    bds.m_HasStackup = true;
    finishStackup( aBoard, json::object() );
}


/// Disable layers, leaving nothing of their names and types behind (a copy that loads the file has none)
void setEnabled( BOARD& aBoard, const LSET& aEnabled )
{
    LSET before = aBoard.GetEnabledLayers();

    for( PCB_LAYER_ID layer : LSET( before & ~aEnabled ).Seq() )
    {
        aBoard.SetLayerName( layer, wxEmptyString );
        aBoard.SetLayerType( layer, IsCopperLayer( layer ) ? LT_SIGNAL : LT_UNDEFINED );
    }

    aBoard.SetEnabledLayers( aEnabled );
    aBoard.SetVisibleLayers( aBoard.GetVisibleLayers() | ( before ^ aBoard.GetEnabledLayers() ) );
}


LSET enabledWithCopper( BOARD& aBoard, int aCount )
{
    LSET enabled = aBoard.GetEnabledLayers();
    enabled.ClearCopperLayers();
    return enabled | LSET::AllCuMask( aCount );
}


int copperCountOf( BOARD& aBoard, const json& aState )
{
    double n = numberOr( aState, "copper_layers", aBoard.GetCopperLayerCount() );
    return n >= 2 && n <= 32 && std::fmod( n, 2.0 ) == 0 ? (int) n : aBoard.GetCopperLayerCount();
}


void setStackup( BOARD& aBoard, const json& aState )
{
    BOARD_DESIGN_SETTINGS& bds = aBoard.GetDesignSettings();
    int                    count = copperCountOf( aBoard, aState );
    BOARD_STACKUP          stackup = shownStackup( aBoard );

    if( count != aBoard.GetCopperLayerCount() )
    {
        setEnabled( aBoard, enabledWithCopper( aBoard, count ) );
        aBoard.SetCopperLayerCount( count );
    }

    stackup.m_HasDielectricConstrains = boolOr( aState, "impedance_controlled", stackup.m_HasDielectricConstrains );
    bds.GetStackupDescriptor() = stackup;
    bds.m_HasStackup = boolOr( aState, "has_stackup", bds.m_HasStackup );

    if( !bds.m_HasStackup )
    {
        if( const json* t = member( aState, "thickness" ); t && t->is_number() )
            bds.SetBoardThickness( toIU( t->get<double>() ) );
    }

    finishStackup( aBoard, aState );
    aBoard.BumpDrillModelGeneration();
}


// ---- Board Editor Layers


const char* userLayerType( LAYER_T aType )
{
    return aType == LT_FRONT ? "front" : aType == LT_BACK ? "back" : "auxiliary";
}


json layersJson( BOARD& aBoard )
{
    const LSET& enabled = aBoard.GetEnabledLayers();
    json        copper = json::object(), tech = json::object(), user = json::object();

    for( PCB_LAYER_ID layer : copperLayers( aBoard.GetCopperLayerCount() ) )
    {
        LAYER_T type = aBoard.GetLayerType( layer );

        if( type != LT_POWER && type != LT_MIXED && type != LT_JUMPER )
            type = LT_SIGNAL;

        copper[layerName( layer )] = { { "name", utf8( aBoard.GetLayerName( layer ) ) },
                                       { "type", LAYER::ShowType( type ) } };
    }

    for( PCB_LAYER_ID layer : TECH_LAYERS )
    {
        bool on = enabled.Contains( layer );
        tech[layerName( layer )] = { { "enabled", on },
                                     { "name", utf8( on ? aBoard.GetLayerName( layer )
                                                        : BOARD::GetStandardLayerName( layer ) ) } };
    }

    for( PCB_LAYER_ID layer : LSET( enabled & LSET::UserDefinedLayersMask() ).Seq() )
    {
        user[layerName( layer )] = { { "name", utf8( aBoard.GetLayerName( layer ) ) },
                                     { "type", userLayerType( aBoard.GetLayerType( layer ) ) } };
    }

    return json{ { "copper", copper }, { "tech", tech }, { "user", user } };
}


LSET layersAfter( BOARD& aBoard, const json& aState )
{
    LSET        enabled = aBoard.GetEnabledLayers();
    const json* tech = member( aState, "tech" );

    for( PCB_LAYER_ID layer : TECH_LAYERS )
    {
        bool on = enabled.Contains( layer );

        if( tech )
        {
            if( const json* entry = member( *tech, layerName( layer ).c_str() ) )
                on = boolOr( *entry, "enabled", on );
        }

        enabled.set( layer, on || mandatory( layer ) );
    }

    if( const json* user = member( aState, "user" ); user && user->is_object() )
    {
        for( PCB_LAYER_ID layer : LSET::UserDefinedLayersMask().Seq() )
        {
            if( !IsCopperLayer( layer ) )
                enabled.set( layer, user->contains( layerName( layer ) ) );
        }
    }

    return enabled;
}


void setName( BOARD& aBoard, PCB_LAYER_ID aLayer, const json& aEntry )
{
    const json* name = member( aEntry, "name" );

    if( !name || !name->is_string() || !aBoard.IsLayerEnabled( aLayer ) )
        return;

    wxString text = wx( name->get<std::string>() );

    if( text == aBoard.GetLayerName( aLayer ) )
        return;

    aBoard.SetLayerName( aLayer, text == BOARD::GetStandardLayerName( aLayer ) ? wxString() : text );
}


void setLayers( BOARD& aBoard, const json& aState )
{
    setEnabled( aBoard, layersAfter( aBoard, aState ) );

    for( const char* group : { "copper", "tech", "user" } )
    {
        const json* entries = member( aState, group );

        if( !entries || !entries->is_object() )
            continue;

        for( const auto& [key, entry] : entries->items() )
        {
            PCB_LAYER_ID layer = layerByName( key );

            if( layer == UNDEFINED_LAYER || !aBoard.IsLayerEnabled( layer ) )
                continue;

            setName( aBoard, layer, entry );
            std::string type = textOr( entry, "type", "" );

            if( type.empty() )
                continue;

            if( IsCopperLayer( layer ) )
            {
                LAYER_T t = type == "power" ? LT_POWER
                            : type == "mixed" ? LT_MIXED
                            : type == "jumper" ? LT_JUMPER : LT_SIGNAL;

                if( aBoard.GetLayerType( layer ) != t )
                    aBoard.SetLayerType( layer, t );
            }
            else if( std::string( group ) == "user" )
            {
                // (an auxiliary user layer is written as "user": a load gives it no type)
                LAYER_T t = type == "front" ? LT_FRONT : type == "back" ? LT_BACK : LT_UNDEFINED;

                if( aBoard.GetLayerType( layer ) != t )
                    aBoard.SetLayerType( layer, t );
            }
        }
    }

    finishStackup( aBoard, json::object() );
}


// ---- Board Finish


const char* const VIA_KEYS[] = { "fill_vias",        "cap_vias",        "plug_vias_front",  "plug_vias_back",
                                 "tent_vias_front",  "tent_vias_back",  "cover_vias_front", "cover_vias_back" };

bool BOARD_DESIGN_SETTINGS::*const VIA_FLAGS[] = {
    &BOARD_DESIGN_SETTINGS::m_FillVias,       &BOARD_DESIGN_SETTINGS::m_CapVias,
    &BOARD_DESIGN_SETTINGS::m_PlugViasFront,  &BOARD_DESIGN_SETTINGS::m_PlugViasBack,
    &BOARD_DESIGN_SETTINGS::m_TentViasFront,  &BOARD_DESIGN_SETTINGS::m_TentViasBack,
    &BOARD_DESIGN_SETTINGS::m_CoverViasFront, &BOARD_DESIGN_SETTINGS::m_CoverViasBack
};

const char* const EDGE_CONNECTOR[] = { "none", "yes", "bevelled" };


json finishJson( BOARD& aBoard )
{
    const BOARD_DESIGN_SETTINGS& bds = aBoard.GetDesignSettings();
    BOARD_STACKUP                stackup = shownStackup( aBoard );
    int edge = std::clamp( (int) stackup.m_EdgeConnectorConstraints, 0, 2 );

    json j = { { "finish_type", utf8( stackup.m_FinishType ) },
               { "edge_connector", EDGE_CONNECTOR[edge] },
               { "edge_plating", stackup.m_EdgePlating } };

    for( size_t i = 0; i < std::size( VIA_KEYS ); i++ )
        j[VIA_KEYS[i]] = bds.*VIA_FLAGS[i];

    return j;
}


void setFinish( BOARD& aBoard, const json& aState )
{
    BOARD_DESIGN_SETTINGS& bds = aBoard.GetDesignSettings();
    const json             now = finishJson( aBoard );
    const std::string      finishNow = now["finish_type"];
    const std::string      edgeNow = now["edge_connector"];
    const bool             platingNow = now["edge_plating"];
    const std::string      finish = textOr( aState, "finish_type", finishNow );
    const std::string      edge = textOr( aState, "edge_connector", edgeNow );
    const bool             plating = boolOr( aState, "edge_plating", platingNow );

    if( finish != finishNow || edge != edgeNow || plating != platingNow )
    {
        keepStackup( aBoard );
        BOARD_STACKUP& stackup = bds.GetStackupDescriptor();
        stackup.m_FinishType = wx( finish );
        stackup.m_EdgeConnectorConstraints = edge == "bevelled" ? BS_EDGE_CONNECTOR_BEVELLED
                                             : edge == "yes" ? BS_EDGE_CONNECTOR_IN_USE
                                                             : BS_EDGE_CONNECTOR_NONE;
        stackup.m_EdgePlating = plating;
        finishStackup( aBoard, json::object() );
    }

    for( size_t i = 0; i < std::size( VIA_KEYS ); i++ )
        bds.*VIA_FLAGS[i] = boolOr( aState, VIA_KEYS[i], bds.*VIA_FLAGS[i] );
}


// ---- Solder Mask/Paste


struct MASK_LENGTH
{
    const char* key;
    int BOARD_DESIGN_SETTINGS::*value;
    const char* label;
    double      min, max; ///< ValidateDesignRules()'s, mm
};

const MASK_LENGTH MASK_LENGTHS[] = {
    { "solder_mask_expansion", &BOARD_DESIGN_SETTINGS::m_SolderMaskExpansion, "Solder mask expansion", -25, 25 },
    { "solder_mask_min_width", &BOARD_DESIGN_SETTINGS::m_SolderMaskMinWidth, "Solder mask minimum web width", 0, 25 },
    { "solder_mask_to_copper_clearance", &BOARD_DESIGN_SETTINGS::m_SolderMaskToCopperClearance,
      "Solder mask to copper clearance", 0, 25 },
    { "solder_paste_margin", &BOARD_DESIGN_SETTINGS::m_SolderPasteMargin, "Solder paste clearance", -25, 25 },
};


json maskJson( const BOARD_DESIGN_SETTINGS& aSettings )
{
    json j = json::object();

    for( const MASK_LENGTH& length : MASK_LENGTHS )
        j[length.key] = toMm( aSettings.*length.value );

    j["solder_paste_margin_ratio"] = aSettings.m_SolderPasteMarginRatio;
    j["allow_soldermask_bridges_in_footprints"] = aSettings.m_AllowSoldermaskBridgesInFPs;
    return j;
}


void setMask( BOARD_DESIGN_SETTINGS& aSettings, const json& aState )
{
    for( const MASK_LENGTH& length : MASK_LENGTHS )
    {
        if( const json* v = member( aState, length.key ); v && v->is_number() )
            aSettings.*length.value = toIU( v->get<double>() );
    }

    aSettings.m_SolderPasteMarginRatio =
            numberOr( aState, "solder_paste_margin_ratio", aSettings.m_SolderPasteMarginRatio );
    aSettings.m_AllowSoldermaskBridgesInFPs = boolOr( aState, "allow_soldermask_bridges_in_footprints",
                                                      aSettings.m_AllowSoldermaskBridgesInFPs );
}


// ---- Drill Chart


const DRILL_GROUP_KEY GROUP_KEYS[] = { DRILL_GROUP_KEY::SIZE_GRP,      DRILL_GROUP_KEY::SLOT,
                                       DRILL_GROUP_KEY::PLATING,       DRILL_GROUP_KEY::SPAN,
                                       DRILL_GROUP_KEY::OPERATION,     DRILL_GROUP_KEY::HOLE_FUNCTION,
                                       DRILL_GROUP_KEY::PROTECTION,    DRILL_GROUP_KEY::POST_MACHINING };


json drillJson( const DRILL_SYMBOL_PROFILE& aProfile )
{
    json groups = json::array();

    for( DRILL_GROUP_KEY key : GROUP_KEYS )
    {
        if( aProfile.IsGroupedBy( key ) )
            groups.push_back( DrillGroupKeyToken( key ) );
    }

    json assignments = json::object();

    // (only those are used: the others are worked out from the holes each time, AssignDrillSymbols())
    if( aProfile.GetFreezeAssignments() )
    {
        for( const auto& [key, symbol] : aProfile.Assignments() )
        {
            assignments[key] = { { "mark", DrillMarkModeToken( symbol.m_MarkMode ) },
                                 { "shape", symbol.m_ShapeIndex },
                                 { "letter", utf8( symbol.m_Letter ) },
                                 { "description", utf8( symbol.m_Description ) } };
        }
    }

    return json{ { "group_by", groups },
                 { "mark_policy", DrillMarkPolicyToken( aProfile.GetMarkPolicy() ) },
                 { "symbol_size", toMm( aProfile.GetSymbolSize() ) },
                 { "symbol_width", toMm( aProfile.GetSymbolWidth() ) },
                 { "freeze_assignments", aProfile.GetFreezeAssignments() },
                 { "assignments", assignments } };
}


DRILL_SYMBOL_ASSIGNMENT symbolOf( const json& aJson )
{
    DRILL_SYMBOL_ASSIGNMENT symbol;
    DrillMarkModeFromToken( wx( textOr( aJson, "mark", "" ) ), symbol.m_MarkMode );
    symbol.m_ShapeIndex = (int) numberOr( aJson, "shape", 0 );
    symbol.m_Letter = wx( textOr( aJson, "letter", "" ) );
    symbol.m_Description = wx( textOr( aJson, "description", "" ) );
    return symbol;
}


void setDrill( BOARD& aBoard, const json& aState )
{
    DRILL_SYMBOL_PROFILE& profile = aBoard.GetDesignSettings().GetDrillSymbolProfile();

    if( const json* groups = member( aState, "group_by" ); groups && groups->is_array() )
    {
        for( DRILL_GROUP_KEY key : GROUP_KEYS )
        {
            profile.SetGroupedBy( key, std::any_of( groups->begin(), groups->end(),
                                                    [&]( const json& g )
                                                    {
                                                        return g == DrillGroupKeyToken( key );
                                                    } ) );
        }
    }

    DRILL_MARK_POLICY policy = profile.GetMarkPolicy();

    if( DrillMarkPolicyFromToken( wx( textOr( aState, "mark_policy", "" ) ), policy ) )
        profile.SetMarkPolicy( policy );

    if( const json* v = member( aState, "symbol_size" ); v && v->is_number() )
        profile.SetSymbolSize( toIU( v->get<double>() ) );

    if( const json* v = member( aState, "symbol_width" ); v && v->is_number() )
        profile.SetSymbolWidth( toIU( v->get<double>() ) );

    const bool  frozen = profile.GetFreezeAssignments();
    const bool  freeze = boolOr( aState, "freeze_assignments", frozen );
    const json* given = member( aState, "assignments" );

    profile.SetFreezeAssignments( freeze );

    if( freeze && given && given->is_object() && ( frozen || !given->empty() ) )
    {
        profile.ClearAssignments();

        for( const auto& [key, symbol] : given->items() )
            profile.SetAssignment( key, symbolOf( symbol ) );
    }
    else if( freeze && !frozen )
    {
        // Those that show now are the ones to keep
        profile.SetFreezeAssignments( false );
        const std::map<std::string, DRILL_SYMBOL_ASSIGNMENT> now = ResolveDrillSymbols( aBoard );
        profile.SetFreezeAssignments( true );
        profile.ClearAssignments();

        for( const auto& [key, symbol] : now )
            profile.SetAssignment( key, symbol );
    }
}


// ---- checks


std::string refuse( std::string* aInvalid, const std::string& aPointer, const std::string& aMessage )
{
    *aInvalid = aPointer;
    return aMessage;
}


std::string checkStackup( const json& aState, std::string* aInvalid )
{
    double count = numberOr( aState, "copper_layers", 2 );

    if( !( count >= 2 && count <= 32 && std::fmod( count, 2.0 ) == 0 ) )
        return refuse( aInvalid, "/copper_layers", "The number of copper layers must be an even number from 2 to 32." );

    const json* layers = member( aState, "layers" );

    if( !layers || !layers->is_object() )
        return refuse( aInvalid, "/layers", "The stackup is kept per layer." );

    for( const auto& [key, item] : layers->items() )
    {
        std::string at = "/layers/" + key;

        auto values = [&]( const json& aValues, const std::string& aRow ) -> std::string
        {
            struct LIMIT
            {
                const char* key;
                const char* message;
                double      max;
            };

            for( const LIMIT& limit : { LIMIT{ "thickness", "thickness must be from 0 mm to 100 mm.", 100 },
                                        LIMIT{ "epsilon_r", "Epsilon R must be from 0 to 1000.", 1000 },
                                        LIMIT{ "loss_tangent", "loss tangent must be from 0 to 1000.", 1000 },
                                        LIMIT{ "spec_frequency", "specified frequency must be from 0 to 1e15 Hz.",
                                               1e15 } } )
            {
                const json* v = member( aValues, limit.key );

                if( v && !( v->is_number() && v->get<double>() >= 0 && v->get<double>() <= limit.max ) )
                    return refuse( aInvalid, at, aRow + ": " + limit.message );
            }

            for( const char* text : { "material", "color" } )
            {
                const json* v = member( aValues, text );

                if( v && !( v->is_string() && v->get<std::string>().size() <= 100 ) )
                    return refuse( aInvalid, at, aRow + ": " + text + " is up to 100 characters." );
            }

            return "";
        };

        const json* sublayers = member( item, "sublayers" );

        if( !sublayers )
        {
            if( std::string problem = values( item, key ); !problem.empty() )
                return problem;

            continue;
        }

        if( !sublayers->is_array() || sublayers->empty() || sublayers->size() > 16 )
            return refuse( aInvalid, at, key + ": from 1 to 16 dielectric sublayers." );

        for( const json& sublayer : *sublayers )
        {
            if( std::string problem = values( sublayer, key ); !problem.empty() )
                return problem;
        }
    }

    return "";
}


/// PANEL_SETUP_LAYERS::testLayerNames() over the layers the state enables
std::string checkLayers( const json& aState, std::string* aInvalid )
{
    wxString bad = wxFileName::GetForbiddenChars( wxPATH_DOS );
    bad.Append( '%' );
    std::set<wxString> seen;

    for( const char* group : { "copper", "tech", "user" } )
    {
        const json* entries = member( aState, group );

        if( !entries || !entries->is_object() )
            return refuse( aInvalid, std::string( "/" ) + group, "The layers are kept by name." );

        for( const auto& [key, entry] : entries->items() )
        {
            PCB_LAYER_ID layer = layerByName( key );
            std::string  at = std::string( "/" ) + group + "/" + key;
            bool         isTech = std::string( group ) == "tech";
            bool         isUser = std::string( group ) == "user";

            if( layer == UNDEFINED_LAYER || ( std::string( group ) == "copper" && !IsCopperLayer( layer ) )
                || ( isUser && ( IsCopperLayer( layer ) || !( LSET::UserDefinedLayersMask().Contains( layer ) ) ) )
                || ( isTech && std::find( std::begin( TECH_LAYERS ), std::end( TECH_LAYERS ), layer )
                                       == std::end( TECH_LAYERS ) ) )
            {
                return refuse( aInvalid, at, key + " is not a layer of this group." );
            }

            if( isTech && !boolOr( entry, "enabled", true ) )
            {
                if( mandatory( layer ) )
                    return refuse( aInvalid, at + "/enabled", key + ": this layer is required and cannot be disabled." );

                continue;
            }

            std::string type = textOr( entry, "type", "" );

            if( !isTech
                && !( isUser ? type == "auxiliary" || type == "front" || type == "back"
                             : type == "signal" || type == "power" || type == "mixed" || type == "jumper" ) )
            {
                return refuse( aInvalid, at + "/type", key + ": unknown layer type." );
            }

            wxString name = wx( textOr( entry, "name", "" ) );

            if( name.IsEmpty() )
                return refuse( aInvalid, at + "/name", "Layer must have a name." );

            if( name.find_first_of( bad ) != wxString::npos )
                return refuse( aInvalid, at + "/name", utf8( bad ) + " are forbidden in layer names." );

            if( name == wxT( "signal" ) )
                return refuse( aInvalid, at + "/name", "Layer name \"signal\" is reserved." );

            if( !seen.insert( name ).second )
                return refuse( aInvalid, at + "/name", "Layer name '" + utf8( name ) + "' already in use." );
        }
    }

    return "";
}


std::string checkFinish( const json& aState, std::string* aInvalid )
{
    std::string finish = textOr( aState, "finish_type", "" );

    if( finish.empty() || finish.size() > 100 )
        return refuse( aInvalid, "/finish_type", "Copper finish must be 1 to 100 characters." );

    std::string edge = textOr( aState, "edge_connector", "" );

    if( edge != "none" && edge != "yes" && edge != "bevelled" )
        return refuse( aInvalid, "/edge_connector", "Edge connector is none, yes, or bevelled." );

    return "";
}


std::string checkMask( const json& aState, std::string* aInvalid )
{
    for( const MASK_LENGTH& length : MASK_LENGTHS )
    {
        const json* v = member( aState, length.key );

        if( v && !( v->is_number() && v->get<double>() >= length.min - 1e-9 && v->get<double>() <= length.max + 1e-9 ) )
        {
            return refuse( aInvalid, std::string( "/" ) + length.key,
                           std::string( length.label ) + ": Value must be between " + mm( length.min ) + " and "
                                   + mm( length.max ) + "." );
        }
    }

    const json* ratio = member( aState, "solder_paste_margin_ratio" );

    if( ratio && !( ratio->is_number() && std::fabs( ratio->get<double>() ) <= 1.0 + 1e-9 ) )
    {
        return refuse( aInvalid, "/solder_paste_margin_ratio",
                       "Solder paste relative clearance: Value must be between -100% and 100%." );
    }

    return "";
}


std::string checkDrill( const json& aState, std::string* aInvalid )
{
    for( const auto& [key, label] : { std::pair{ "symbol_size", "Symbol size" },
                                      std::pair{ "symbol_width", "Symbol line width" } } )
    {
        double v = numberOr( aState, key, -1 );

        if( !( v >= 0 && v <= 100 ) )
        {
            return refuse( aInvalid, std::string( "/" ) + key,
                           std::string( label ) + " must be from 0 mm to 100 mm." );
        }
    }

    DRILL_MARK_POLICY policy;

    if( !DrillMarkPolicyFromToken( wx( textOr( aState, "mark_policy", "" ) ), policy ) )
        return refuse( aInvalid, "/mark_policy", "Unknown mark style." );

    if( const json* assignments = member( aState, "assignments" ) )
    {
        if( !assignments->is_object() )
            return refuse( aInvalid, "/assignments", "The drill symbols are kept per group of holes." );

        for( const auto& [key, symbol] : assignments->items() )
        {
            DRILL_MARK_MODE mark;
            const double    shape = numberOr( symbol, "shape", 0 );

            if( !symbol.is_object() || !DrillMarkModeFromToken( wx( textOr( symbol, "mark", "" ) ), mark )
                || !( shape >= 0 && shape < DRILL_MARKERS::CuratedShapeCount() ) )
            {
                return refuse( aInvalid, "/assignments", "A drill symbol is a shape, a letter, or the hole's size." );
            }

            const std::string letter = textOr( symbol, "letter", "" );

            if( mark == DRILL_MARK_MODE::LETTER && ( letter.empty() || wx( letter ).length() > 3 ) )
                return refuse( aInvalid, "/assignments", "Enter one to three characters for the drill symbol." );

            if( wx( textOr( symbol, "description", "" ) ).length() > 200 )
                return refuse( aInvalid, "/assignments", "A drill symbol's description is up to 200 characters." );
        }
    }

    return "";
}


// ---- removals


/// Every item BOARD::RemoveAllItemsOnLayer() would find on one of @a aRemoved
std::vector<BOARD_ITEM*> itemsOn( BOARD& aBoard, const LSET& aRemoved )
{
    std::vector<BOARD_ITEM*> out;
    std::set<BOARD_ITEM*>    seen;
    PCB_LAYER_COLLECTOR      collector;

    for( PCB_LAYER_ID layer : aRemoved.Seq() )
    {
        collector.SetLayerId( layer );
        collector.Collect( &aBoard, GENERAL_COLLECTOR::BoardLevelItems );

        for( int i = 0; i < collector.GetCount(); i++ )
        {
            BOARD_ITEM* item = collector[i];

            // (footprints and what they own stay)
            if( item->GetParentFootprint() || item->Type() == PCB_FOOTPRINT_T )
                continue;

            if( seen.insert( item ).second )
                out.push_back( item );
        }
    }

    return out;
}


/// What happens to @a aItem when @a aRemoved go: removed, its layers trimmed, or nothing
enum class FATE
{
    KEPT,
    TRIMMED,
    REMOVED
};


FATE fate( const BOARD_ITEM& aItem, const LSET& aRemoved )
{
    if( aItem.Type() == PCB_VIA_T )
    {
        const PCB_VIA& via = static_cast<const PCB_VIA&>( aItem );

        if( via.GetViaType() == VIATYPE::THROUGH )
            return FATE::KEPT;

        PCB_LAYER_ID top, bottom;
        via.LayerPair( &top, &bottom );
        return aRemoved.Contains( top ) || aRemoved.Contains( bottom ) ? FATE::REMOVED : FATE::KEPT;
    }

    LSET layers = aItem.GetLayerSet();

    if( ( layers & aRemoved ).none() )
        return FATE::KEPT;

    return ( layers & ~aRemoved ).none() ? FATE::REMOVED : FATE::TRIMMED;
}

} // namespace


const std::vector<std::string>& SHAREDCOPPER::BoardFilePieceKiids()
{
    static const std::vector<std::string> all = { STACKUP, LAYERS, FINISH, MASK_PASTE, DRILL_CHART };
    return all;
}


bool SHAREDCOPPER::BoardFilePieceIs( const std::string& aKiid )
{
    const std::vector<std::string>& all = BoardFilePieceKiids();
    return std::find( all.begin(), all.end(), aKiid ) != all.end();
}


const char* SHAREDCOPPER::BoardFilePieceType( const std::string& aKiid )
{
    return aKiid == STACKUP      ? "BOARD_STACKUP"
           : aKiid == LAYERS     ? "BOARD_LAYERS"
           : aKiid == FINISH     ? "BOARD_FINISH"
           : aKiid == MASK_PASTE ? "SOLDER_MASK_PASTE"
                                 : "DRILL_CHART";
}


json SHAREDCOPPER::BoardFilePieceJson( BOARD& aBoard, const std::string& aKiid )
{
    if( aKiid == STACKUP )
        return stackupJson( aBoard );

    if( aKiid == LAYERS )
        return layersJson( aBoard );

    if( aKiid == FINISH )
        return finishJson( aBoard );

    if( aKiid == MASK_PASTE )
        return maskJson( aBoard.GetDesignSettings() );

    return drillJson( aBoard.GetDesignSettings().GetDrillSymbolProfile() );
}


json SHAREDCOPPER::BoardFilePieceDefault( BOARD& aBoard, const std::string& aKiid )
{
    if( aKiid == STACKUP )
    {
        // KiCad's default stackup for these copper layers, 1.6 mm thick
        BOARD_DESIGN_SETTINGS settings( nullptr, "board_design_settings" );
        settings.SetCopperLayerCount( aBoard.GetCopperLayerCount() );
        settings.SetEnabledLayers( aBoard.GetEnabledLayers() );
        BOARD_STACKUP stackup;
        stackup.BuildDefaultStackupList( &settings, aBoard.GetCopperLayerCount() );
        // (the copper count and thickness stay: the panel resets the stackup's layers)
        json state = stackupJson( aBoard );
        state["impedance_controlled"] = false;
        state["layers"] = stackupLayersJson( stackup );
        return state;
    }

    if( aKiid == LAYERS )
    {
        json state = layersJson( aBoard );

        for( const char* group : { "copper", "tech", "user" } )
        {
            for( auto& [key, entry] : state[group].items() )
            {
                PCB_LAYER_ID layer = layerByName( key );
                entry["name"] = utf8( BOARD::GetStandardLayerName( layer ) );

                if( std::string( group ) == "copper" )
                    entry["type"] = "signal";
                else if( std::string( group ) == "user" )
                    entry["type"] = "auxiliary";
            }
        }

        return state;
    }

    BOARD_DESIGN_SETTINGS settings( nullptr, "board_design_settings" );

    if( aKiid == FINISH )
    {
        json j = { { "finish_type", "None" }, { "edge_connector", "none" }, { "edge_plating", false } };

        for( size_t i = 0; i < std::size( VIA_KEYS ); i++ )
            j[VIA_KEYS[i]] = settings.*VIA_FLAGS[i];

        return j;
    }

    if( aKiid == MASK_PASTE )
        return maskJson( settings );

    return drillJson( DRILL_SYMBOL_PROFILE() );
}


void SHAREDCOPPER::BoardFilePieceSet( BOARD& aBoard, const std::string& aKiid, const json& aState )
{
    if( aKiid == STACKUP )
        setStackup( aBoard, aState );
    else if( aKiid == LAYERS )
        setLayers( aBoard, aState );
    else if( aKiid == FINISH )
        setFinish( aBoard, aState );
    else if( aKiid == MASK_PASTE )
        setMask( aBoard.GetDesignSettings(), aState );
    else if( aKiid == DRILL_CHART )
        setDrill( aBoard, aState );

    // (a drill chart shows layer names, the depth of holes, and how vias are finished)
    aBoard.BumpDrillModelGeneration();
}


std::vector<std::string> SHAREDCOPPER::BoardFilePiecePointers( const std::string& aKiid )
{
    if( aKiid == STACKUP )
        return { "/copper_layers", "/impedance_controlled", "/layers" };

    if( aKiid == LAYERS )
        return { "/copper", "/tech", "/user" };

    if( aKiid == FINISH )
    {
        std::vector<std::string> out = { "/finish_type", "/edge_connector", "/edge_plating" };

        for( const char* key : VIA_KEYS )
            out.push_back( std::string( "/" ) + key );

        return out;
    }

    if( aKiid == MASK_PASTE )
    {
        std::vector<std::string> out = { "/solder_paste_margin_ratio", "/allow_soldermask_bridges_in_footprints" };

        for( const MASK_LENGTH& length : MASK_LENGTHS )
            out.push_back( std::string( "/" ) + length.key );

        return out;
    }

    return { "/group_by", "/mark_policy", "/symbol_size", "/symbol_width", "/freeze_assignments",
             "/assignments" };
}


std::string SHAREDCOPPER::BoardFilePieceCheck( const std::string& aKiid, const json& aState, std::string* aInvalid )
{
    if( aKiid == STACKUP )
        return checkStackup( aState, aInvalid );

    if( aKiid == LAYERS )
        return checkLayers( aState, aInvalid );

    if( aKiid == FINISH )
        return checkFinish( aState, aInvalid );

    if( aKiid == MASK_PASTE )
        return checkMask( aState, aInvalid );

    return checkDrill( aState, aInvalid );
}


void SHAREDCOPPER::BoardFileExtraJson( BOARD& aBoard, const std::string& aKiid, json& aState )
{
    if( aKiid == "board-formatting" )
    {
        const PCB_PLOT_PARAMS& plot = aBoard.GetPlotOptions();
        aState["plot"] = { { "dashed_line_dash_ratio", plot.GetDashedLineDashRatio() },
                           { "dashed_line_gap_ratio", plot.GetDashedLineGapRatio() } };
    }
    else if( aKiid == "board-zones" )
    {
        const BOARD_DESIGN_SETTINGS& bds = aBoard.GetDesignSettings();
        json                         offsets = json::object();

        for( const auto& [layer, properties] : bds.m_ZoneLayerProperties )
        {
            if( properties.hatching_offset && aBoard.IsLayerEnabled( layer ) )
            {
                offsets[layerName( layer )] = { { "x", toMm( properties.hatching_offset->x ) },
                                                { "y", toMm( properties.hatching_offset->y ) } };
            }
        }

        aState["zone_layer_offsets"] = offsets;
    }
    else if( aKiid == "board-teardrops" )
    {
        // Teardrops from KiCad 6/7 (zones), until Edit Teardrops replaces them
        aState["legacy_teardrops"] = aBoard.LegacyTeardrops();
    }
}


void SHAREDCOPPER::BoardFileExtraDefault( const std::string& aKiid, json& aState )
{
    if( aKiid == "board-formatting" )
    {
        PCB_PLOT_PARAMS plot;
        aState["plot"] = { { "dashed_line_dash_ratio", plot.GetDashedLineDashRatio() },
                           { "dashed_line_gap_ratio", plot.GetDashedLineGapRatio() } };
    }
    else if( aKiid == "board-zones" )
    {
        aState["zone_layer_offsets"] = json::object();
    }
    else if( aKiid == "board-teardrops" )
    {
        aState["legacy_teardrops"] = false;
    }
}


void SHAREDCOPPER::BoardFileExtraSet( BOARD& aBoard, const std::string& aKiid, const json& aState )
{
    if( aKiid == "board-formatting" )
    {
        if( const json* plot = member( aState, "plot" ) )
        {
            PCB_PLOT_PARAMS params = aBoard.GetPlotOptions();
            params.SetDashedLineDashRatio(
                    numberOr( *plot, "dashed_line_dash_ratio", params.GetDashedLineDashRatio() ) );
            params.SetDashedLineGapRatio( numberOr( *plot, "dashed_line_gap_ratio", params.GetDashedLineGapRatio() ) );
            aBoard.SetPlotOptions( params );
        }
    }
    else if( aKiid == "board-zones" )
    {
        const json* offsets = member( aState, "zone_layer_offsets" );

        if( !offsets || !offsets->is_object() )
            return;

        auto& properties = aBoard.GetDesignSettings().m_ZoneLayerProperties;

        for( PCB_LAYER_ID layer : copperLayers( aBoard.GetCopperLayerCount() ) )
        {
            if( const json* offset = member( *offsets, layerName( layer ).c_str() ) )
            {
                properties[layer].hatching_offset = VECTOR2I( toIU( numberOr( *offset, "x", 0 ) ),
                                                              toIU( numberOr( *offset, "y", 0 ) ) );
            }
            else if( auto it = properties.find( layer ); it != properties.end() && it->second.hatching_offset )
            {
                properties.erase( it );
            }
        }
    }
    else if( aKiid == "board-teardrops" )
    {
        if( const json* legacy = member( aState, "legacy_teardrops" ); legacy && legacy->is_boolean() )
            aBoard.SetLegacyTeardrops( legacy->get<bool>() );
    }
}


std::vector<std::string> SHAREDCOPPER::BoardFileExtraPointers( const std::string& aKiid )
{
    if( aKiid == "board-formatting" )
        return { "/plot/dashed_line_dash_ratio", "/plot/dashed_line_gap_ratio" };

    if( aKiid == "board-zones" )
        return { "/zone_layer_offsets" };

    if( aKiid == "board-teardrops" )
        return { "/legacy_teardrops" };

    return {};
}


std::string SHAREDCOPPER::BoardFileExtraCheck( const std::string& aKiid, const json& aState, std::string* aInvalid )
{
    if( aKiid == "board-formatting" )
    {
        const json* plot = member( aState, "plot" );

        for( const auto& [key, label] : { std::pair{ "dashed_line_dash_ratio", "Dash length" },
                                          std::pair{ "dashed_line_gap_ratio", "Gap length" } } )
        {
            const json* v = plot ? member( *plot, key ) : nullptr;

            if( v && !( v->is_number() && v->get<double>() >= 0 && v->get<double>() <= 1000 ) )
            {
                return refuse( aInvalid, std::string( "/plot/" ) + key,
                               std::string( label ) + " must be from 0 to 1000 line widths." );
            }
        }
    }
    else if( aKiid == "board-zones" )
    {
        if( const json* offsets = member( aState, "zone_layer_offsets" ) )
        {
            for( const auto& [key, offset] : offsets->items() )
            {
                PCB_LAYER_ID layer = layerByName( key );

                if( layer == UNDEFINED_LAYER || !IsCopperLayer( layer ) )
                {
                    return refuse( aInvalid, "/zone_layer_offsets/" + key,
                                   key + ": hatch offsets apply only to copper layers." );
                }

                if( !( std::fabs( numberOr( offset, "x", 1e9 ) ) <= 1000 )
                    || !( std::fabs( numberOr( offset, "y", 1e9 ) ) <= 1000 ) )
                {
                    return refuse( aInvalid, "/zone_layer_offsets/" + key,
                                   key + ": hatch offset must be from -1000 mm to 1000 mm." );
                }
            }
        }
    }

    return "";
}


LSET SHAREDCOPPER::BoardLayersAfter( BOARD& aBoard, const std::string& aKiid, const json& aState )
{
    if( aKiid == STACKUP )
        return enabledWithCopper( aBoard, copperCountOf( aBoard, aState ) );

    if( aKiid == LAYERS )
        return layersAfter( aBoard, aState );

    return aBoard.GetEnabledLayers();
}


json SHAREDCOPPER::BoardRemovals( BOARD& aBoard, const LSET& aRemoved )
{
    std::map<PCB_LAYER_ID, int> counts;
    std::set<PCB_LAYER_ID>      footprintLayers;
    int                         total = 0;

    for( BOARD_ITEM* item : itemsOn( aBoard, aRemoved ) )
    {
        if( fate( *item, aRemoved ) != FATE::REMOVED )
            continue;

        total++;

        // (counted once, on the first of its removed layers)
        for( PCB_LAYER_ID layer : aRemoved.Seq() )
        {
            if( item->IsOnLayer( layer ) )
            {
                counts[layer]++;
                break;
            }
        }
    }

    for( FOOTPRINT* footprint : aBoard.Footprints() )
    {
        footprint->RunOnChildren(
                [&]( BOARD_ITEM* aChild )
                {
                    if( aChild->Type() == PCB_PAD_T )
                        return;

                    for( PCB_LAYER_ID layer : aRemoved.Seq() )
                    {
                        if( !IsCopperLayer( layer ) && aChild->IsOnLayer( layer ) )
                            footprintLayers.insert( layer );
                    }
                },
                RECURSE_MODE::RECURSE );
    }

    json layers = json::array();

    for( const auto& [layer, count] : counts )
        layers.push_back( { { "layer", utf8( aBoard.GetLayerName( layer ) ) }, { "items", count } } );

    json kept = json::array();

    for( PCB_LAYER_ID layer : footprintLayers )
        kept.push_back( utf8( aBoard.GetLayerName( layer ) ) );

    return json{ { "layers", layers }, { "items", total }, { "footprintLayers", kept } };
}


void SHAREDCOPPER::RemoveItemsOffLayers( BOARD& aBoard, BOARD_COMMIT& aCommit, const LSET& aRemoved,
                                         const std::set<BOARD_ITEM*>& aSkip )
{
    if( aRemoved.none() )
        return;

    for( BOARD_ITEM* item : itemsOn( aBoard, aRemoved ) )
    {
        if( aSkip.count( item ) )
            continue;

        switch( fate( *item, aRemoved ) )
        {
        case FATE::REMOVED: aCommit.Remove( item ); break;

        case FATE::TRIMMED:
            aCommit.Modify( item );
            item->SetLayerSet( item->GetLayerSet() & ~aRemoved );
            break;

        case FATE::KEPT: break;
        }
    }
}


void SHAREDCOPPER::HolesOnInnerLayers( BOARD& aBoard, BOARD_COMMIT& aCommit )
{
    for( FOOTPRINT* footprint : aBoard.Footprints() )
    {
        bool staged = false;

        for( PAD* pad : footprint->Pads() )
        {
            if( !pad->HasHole() || !pad->IsOnCopperLayer() )
                continue;

            LSET layers = pad->GetLayerSet() | LSET::InternalCuMask();

            if( layers == pad->GetLayerSet() )
                continue;

            if( !staged )
                aCommit.Modify( footprint );

            staged = true;
            pad->SetLayerSet( layers );
        }
    }
}


bool SHAREDCOPPER::ItemOffBoardLayers( BOARD& aBoard, const BOARD_ITEM& aItem )
{
    const LSET& enabled = aBoard.GetEnabledLayers();

    if( aItem.Type() == PCB_VIA_T )
    {
        const PCB_VIA& via = static_cast<const PCB_VIA&>( aItem );

        if( via.GetViaType() == VIATYPE::THROUGH )
            return false;

        PCB_LAYER_ID top, bottom;
        via.LayerPair( &top, &bottom );
        return !enabled.Contains( top ) || !enabled.Contains( bottom );
    }

    if( aItem.Type() != PCB_TRACE_T && aItem.Type() != PCB_ARC_T )
        return false;

    return !enabled.Contains( aItem.GetLayer() );
}


json SHAREDCOPPER::BoardFileChoices()
{
    json finishes = json::array();

    for( const wxString& name : GetStandardCopperFinishes( false ) )
        finishes.push_back( utf8( name ) );

    json colors = json::object(), materials = json::object();

    for( const auto& [type, name] : { std::pair{ BS_ITEM_TYPE_SILKSCREEN, "silkscreen" },
                                      std::pair{ BS_ITEM_TYPE_SOLDERMASK, "soldermask" },
                                      std::pair{ BS_ITEM_TYPE_DIELECTRIC, "dielectric" } } )
    {
        json                                list = json::array();
        const std::vector<FAB_LAYER_COLOR>& standard = GetStandardColors( type );

        // (the last is "User defined": any "#rrggbbaa")
        for( size_t i = 0; i + 1 < standard.size(); i++ )
        {
            list.push_back( { { "name", utf8( standard[i].GetName() ) },
                              { "color", utf8( standard[i].GetColor( type ).ToCSSString() ) } } );
        }

        colors[name] = list;

        DIELECTRIC_SUBSTRATE_LIST substrates(
                type == BS_ITEM_TYPE_SILKSCREEN   ? DIELECTRIC_SUBSTRATE_LIST::DL_MATERIAL_SILKSCREEN
                : type == BS_ITEM_TYPE_SOLDERMASK ? DIELECTRIC_SUBSTRATE_LIST::DL_MATERIAL_SOLDERMASK
                                                  : DIELECTRIC_SUBSTRATE_LIST::DL_MATERIAL_DIELECTRIC );
        json mats = json::array();

        for( int i = 0; i < substrates.GetCount(); i++ )
        {
            const DIELECTRIC_SUBSTRATE* s = substrates.GetSubstrate( i );
            mats.push_back( { { "name", utf8( s->m_Name ) },
                              { "epsilon_r", s->m_EpsilonR },
                              { "loss_tangent", s->m_LossTangent } } );
        }

        materials[name] = mats;
    }

    json userLayers = json::array();

    for( PCB_LAYER_ID layer : LSET::UserDefinedLayersMask().Seq() )
    {
        if( !IsCopperLayer( layer ) )
        {
            userLayers.push_back( { { "layer", layerName( layer ) },
                                    { "name", utf8( BOARD::GetStandardLayerName( layer ) ) } } );
        }
    }

    return json{ { "finishes", finishes },
                 { "colors", colors },
                 { "materials", materials },
                 { "userLayers", userLayers } };
}


json SHAREDCOPPER::BoardStackupPreview( BOARD& aBoard, const json& aState, int aCopperLayers )
{
    BOARD_DESIGN_SETTINGS settings( nullptr, "board_design_settings" );
    settings.SetCopperLayerCount( aBoard.GetCopperLayerCount() );
    settings.SetEnabledLayers( aBoard.GetEnabledLayers() );
    settings.SetBoardThickness( aBoard.GetDesignSettings().GetBoardThickness() );

    BOARD_STACKUP stackup = shownStackup( aBoard );
    applyLayerValues( stackup, aState );

    LSET enabled = enabledWithCopper( aBoard, aCopperLayers );
    settings.SetCopperLayerCount( aCopperLayers );
    settings.SetEnabledLayers( enabled );
    stackup.SynchronizeWithBoard( &settings );
    applyLayerValues( stackup, aState );
    return json{ { "layers", stackupLayersJson( stackup ) } };
}


std::string SHAREDCOPPER::BoardStackupText( BOARD& aBoard )
{
    BOARD_STACKUP stackup = shownStackup( aBoard );
    return utf8( BuildStackupReport( stackup, EDA_UNITS::MM ) );
}
