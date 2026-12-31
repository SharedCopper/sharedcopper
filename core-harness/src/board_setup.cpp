/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: Board Setup's board-only pages as project-settings pieces (board_setup.h). The parameters
 * are KiCad's own PARAM objects of BOARD_DESIGN_SETTINGS; the checks are the panels'
 * (PANEL_SETUP_TRACKS_AND_VIAS::Validate(), PANEL_ZONE_PROPERTIES::AcceptOptions(),
 * PANEL_SETUP_TEXT_AND_GRAPHICS::TransferDataFromWindow(), BOARD_DESIGN_SETTINGS::ValidateDesignRules()
 * for the teardrop ratios and differential pairs). Derived from KiCad sources (Copyright The KiCad
 * Developers, GPL-3.0-or-later).
 */

#include "board_setup.h"
#include "board_file_setup.h"
#include "board_net_chains.h"
#include "board_origins.h"
#include "board_fields_table.h"
#include "board_variants.h"
#include "board_page.h"
#include "design_rules.h"
#include "embedded_piece.h"
#include "pcb_drc.h"
#include "project_pieces.h"
#include "saved_views.h"

#include <board.h>
#include <board_design_settings.h>
#include <board_design_settings_defaults.h>
#include <component_classes/component_class_manager.h>
#include <project/component_class_settings.h>
#include <project/tuning_profiles.h>
#include <project/project_file.h>
#include <drc/drc_exclusion.h>
#include <drc/drc_item.h>
#include <eda_text.h>
#include <pcb_track.h>
#include <project.h>
#include <settings/json_settings.h>
#include <teardrop/teardrop_parameters.h>
#include <zones.h>

#include <wx/string.h>

#include <algorithm>
#include <cmath>
#include <memory>
#include <sstream>
#include <tuple>

using json = nlohmann::json;

namespace
{

double number( const json& aJson, const char* aKey, double aMissing = 0.0 )
{
    return aJson.is_object() && aJson.contains( aKey ) && aJson[aKey].is_number() ? aJson[aKey].get<double>()
                                                                                  : aMissing;
}


/// A length in mm as a message shows it
std::string mm( double aValue )
{
    std::ostringstream out;
    out.precision( 6 );
    out << aValue << " mm";
    return out.str();
}


/// Custom Rules: the text, not one of BOARD_DESIGN_SETTINGS' parameters (design_rules.h)
const char* const RULES_KIID = "design-rules";
const char* const RULES_POINTER = "/sharedcopper/design_rules";

/// The project file's settings outside the board's design settings, and the board's embedded files
const char* const TUNING_KIID = "board-tuning-profiles";
const char* const CLASSES_KIID = "board-component-classes";
const char* const EMBEDDED_KIID = "board-embedded-files";
const char* const PAIRS_KIID = "board-layer-pairs";
using SHAREDCOPPER::BOARD_NET_CHAINS_KIID;
using SHAREDCOPPER::BOARD_ORIGINS_KIID;
using SHAREDCOPPER::BOARD_BOM_PRESETS_KIID;
using SHAREDCOPPER::BOARD_VARIANTS_KIID;
using SHAREDCOPPER::BOARD_PAGE_KIID;

/// The tuning profiles' parameter (TUNING_PROFILES)
const char* const TUNING_PARAM = "tuning_profiles_impedance_geometric";

/// The layer pair presets' parameter (PROJECT_FILE's PARAM_LAYER_PAIRS)
const char* const PAIRS_PATH = "board.layer_pairs";

const std::vector<std::string> CLASSES_PATHS = { "sheet_component_classes", "assignments" };


bool customIs( const std::string& aKiid )
{
    return aKiid == TUNING_KIID || aKiid == CLASSES_KIID || aKiid == EMBEDDED_KIID || aKiid == PAIRS_KIID
           || aKiid == BOARD_PAGE_KIID || aKiid == BOARD_NET_CHAINS_KIID || aKiid == BOARD_ORIGINS_KIID
           || aKiid == BOARD_VARIANTS_KIID || aKiid == BOARD_BOM_PRESETS_KIID || SHAREDCOPPER::SavedViewsIs( aKiid );
}


/// KiCad keeps the profiles as a list; the state keys them by name ("order" keeps the list's)
json profilesToState( const json& aParams )
{
    json profiles = json::object();
    int  order = 0;

    if( aParams.contains( TUNING_PARAM ) && aParams[TUNING_PARAM].is_array() )
    {
        for( const json& entry : aParams[TUNING_PARAM] )
        {
            if( !entry.is_object() || !entry.contains( "profile_name" ) || !entry["profile_name"].is_string() )
                continue;

            json profile = entry;
            profile.erase( "profile_name" );
            profile["order"] = order++;
            profiles[entry["profile_name"].get<std::string>()] = profile;
        }
    }

    return json{ { "profiles", profiles } };
}


json profilesFromState( const json& aState )
{
    std::vector<std::pair<double, json>> list;

    if( aState.contains( "profiles" ) && aState["profiles"].is_object() )
    {
        for( const auto& [name, profile] : aState["profiles"].items() )
        {
            json entry = profile;
            double order = entry.contains( "order" ) && entry["order"].is_number() ? entry["order"].get<double>() : 1e9;
            entry.erase( "order" );
            entry["profile_name"] = name;
            list.emplace_back( order, entry );
        }
    }

    std::stable_sort( list.begin(), list.end(), []( const auto& a, const auto& b ) { return a.first < b.first; } );
    json params = json::array();

    for( const auto& [order, entry] : list )
        params.push_back( entry );

    return json{ { TUNING_PARAM, params } };
}


json tuningJson( BOARD& aBoard )
{
    TUNING_PROFILES& profiles = *aBoard.GetProject()->GetProjectFile().TuningProfileParameters();
    return profilesToState( SHAREDCOPPER::SettingsParamsJson( profiles, { TUNING_PARAM } ) );
}


json classesJson( BOARD& aBoard )
{
    COMPONENT_CLASS_SETTINGS& settings = *aBoard.GetProject()->GetProjectFile().ComponentClassSettings();
    return SHAREDCOPPER::SettingsParamsJson( settings, CLASSES_PATHS );
}


/// The layer a canonical name is, or UNDEFINED_LAYER
int layerNamed( const json& aName )
{
    wxString name = wxString::FromUTF8( aName.get<std::string>() );
    return LSET::NameToLayer( name );
}


bool isLayer( const json& aEntry, const char* aKey, bool aAllowNone )
{
    if( !aEntry.contains( aKey ) || !aEntry[aKey].is_string() )
        return false;

    int layer = layerNamed( aEntry[aKey] );

    if( layer == UNDEFINED_LAYER )
        return aAllowNone;

    return layer >= 0 && IsCopperLayer( layer );
}


bool atLeastZero( const json& aEntry, const char* aKey )
{
    return aEntry.contains( aKey ) && aEntry[aKey].is_number() && aEntry[aKey].get<double>() >= 0
           && aEntry[aKey].get<double>() <= 2e9;
}


/// PANEL_SETUP_TUNING_PROFILE_INFO::ValidateProfile(), over the keyed profiles
std::string checkProfiles( const json& aState, std::string* aInvalid )
{
    const json::json_pointer ptr( "/profiles" );

    if( !aState.contains( ptr ) || !aState[ptr].is_object() )
    {
        *aInvalid = ptr.to_string();
        return "Tuning profiles are kept by name.";
    }

    for( const auto& [name, profile] : aState[ptr].items() )
    {
        *aInvalid = ( ptr / name ).to_string();

        if( name.empty() )
            return "Tuning profile must have a name";

        const std::string row = "Tuning profile \"" + name + "\": ";

        if( !profile.is_object() || !profile.contains( "type" ) || !profile["type"].is_number_integer()
            || profile["type"].get<int>() < 0 || profile["type"].get<int>() > 1 )
        {
            return row + "type is single or differential.";
        }

        for( const char* key : { "target_impedance", "frequency", "via_prop_delay", "net_chain_bridge_prop_delay" } )
        {
            if( !profile.contains( key ) || !profile[key].is_number() || profile[key].get<double>() < 0
                || profile[key].get<double>() > 1e15 )
            {
                return row + "target impedance, frequency, and delays must be 0 or greater.";
            }
        }

        if( !profile.contains( "enable_time_domain_tuning" ) || !profile["enable_time_domain_tuning"].is_boolean()
            || !profile.contains( "model_solder_mask" ) || !profile["model_solder_mask"].is_boolean()
            || !profile.contains( "layer_entries" ) || !profile["layer_entries"].is_array()
            || !profile.contains( "via_overrides" ) || !profile["via_overrides"].is_array() )
        {
            return row + "incomplete.";
        }

        std::set<std::string> seen;

        for( const json& layer : profile["layer_entries"] )
        {
            if( !layer.is_object() || !isLayer( layer, "signal_layer", false )
                || !isLayer( layer, "top_reference_layer", true ) || !isLayer( layer, "bottom_reference_layer", true ) )
            {
                return row + "signal and reference layers are copper layers.";
            }

            if( !atLeastZero( layer, "width" ) || !atLeastZero( layer, "diff_pair_gap" ) || !atLeastZero( layer, "delay" ) )
                return row + "track widths, diff pair gaps, and delays must be 0 or greater.";

            if( !seen.insert( layer["signal_layer"].get<std::string>() ).second )
                return row + "Duplicated signal layer configuration in tuning profile";
        }

        for( const json& via : profile["via_overrides"] )
        {
            if( !via.is_object() || !isLayer( via, "signal_layer_from", false ) || !isLayer( via, "signal_layer_to", false )
                || !isLayer( via, "via_layer_from", false ) || !isLayer( via, "via_layer_to", false )
                || !atLeastZero( via, "delay" ) )
            {
                return row + "via delay overrides name copper layers and a delay of 0 or greater.";
            }
        }
    }

    aInvalid->clear();
    return "";
}


/// PANEL_ASSIGN_COMPONENT_CLASSES::Validate(): each assignment compiles to a rule
std::string checkClasses( const json& aState, std::string* aInvalid )
{
    const json::json_pointer ptr( "/assignments" );

    if( !aState.contains( ptr ) )
        return "";

    *aInvalid = ptr.to_string();

    if( !aState[ptr].is_array() )
        return "Component class assignments are a list.";

    int number_ = 0;

    for( const json& entry : aState[ptr] )
    {
        number_++;

        if( !entry.is_object() || !entry.contains( "component_class" ) || !entry["component_class"].is_string()
            || !entry.contains( "conditions_operator" ) || !entry["conditions_operator"].is_string()
            || ( entry.contains( "conditions" ) && !entry["conditions"].is_object() && !entry["conditions"].is_null() ) )
        {
            return "Component class assignment " + std::to_string( number_ ) + " is incomplete.";
        }

        std::string             name = entry["component_class"].get<std::string>();
        COMPONENT_CLASS_ASSIGNMENT_DATA data;
        data.SetComponentClass( wxString::FromUTF8( name ) );
        data.SetConditionsOperation( entry["conditions_operator"] == "ALL"
                                             ? COMPONENT_CLASS_ASSIGNMENT_DATA::CONDITIONS_OPERATOR::ALL
                                             : COMPONENT_CLASS_ASSIGNMENT_DATA::CONDITIONS_OPERATOR::ANY );

        if( entry.contains( "conditions" ) && entry["conditions"].is_object() )
        {
            for( const auto& [key, condition] : entry["conditions"].items() )
            {
                // ("REFERENCE", "REFERENCE-1", ...)
                std::string type = key.substr( 0, key.find( '-' ) );
                auto text = [&condition]( const char* aKey )
                {
                    return condition.is_object() && condition.contains( aKey ) && condition[aKey].is_string()
                                   ? wxString::FromUTF8( condition[aKey].get<std::string>() )
                                   : wxString();
                };

                if( type != "REFERENCE" && type != "FOOTPRINT" && type != "SIDE" && type != "ROTATION"
                    && type != "FOOTPRINT_FIELD" && type != "CUSTOM" && type != "SHEET_NAME" )
                {
                    return "Unknown component class condition " + key + ".";
                }

                data.AddCondition( COMPONENT_CLASS_ASSIGNMENT_DATA::GetConditionType( wxString::FromUTF8( type ) ),
                                   text( "primary" ), text( "secondary" ) );
            }
        }

        if( name.empty() )
            return "Assignment " + std::to_string( number_ ) + " needs a component class.";

        if( !COMPONENT_CLASS_MANAGER::CompileAssignmentRule( data ) )
            return "Error with conditions for component class assignment " + name;
    }

    aInvalid->clear();
    return "";
}


/// A layer's canonical name ("In1.Cu")
std::string canonicalName( PCB_LAYER_ID aLayer )
{
    return std::string( LSET::Name( aLayer ).utf8_str() );
}


/// A layer pair preset's key: its layers' canonical names, the upper one in the stack (F.Cu, In1.Cu ..
/// In30.Cu, B.Cu) first, so either order of one pair is one key (LAYER_PAIR::HasSameLayers())
std::string pairKey( PCB_LAYER_ID aTop, PCB_LAYER_ID aBottom )
{
    if( IsCopperLayerLowerThan( aTop, aBottom ) )
        std::swap( aTop, aBottom );

    return canonicalName( aTop ) + "," + canonicalName( aBottom );
}


/// KiCad keeps the presets as a list (PARAM_LAYER_PAIRS: layer ids); the state keys them by pair, with
/// canonical layer names ("order" keeps the list's). A copper pair named twice keeps its first entry.
json pairsToState( const json& aParams )
{
    json                     pairs = json::object();
    int                      order = 0;
    const json::json_pointer ptr = SHAREDCOPPER::SettingsPointer( PAIRS_PATH );

    if( aParams.contains( ptr ) && aParams[ptr].is_array() )
    {
        for( const json& entry : aParams[ptr] )
        {
            if( !entry.is_object() || !entry.contains( "topLayer" ) || !entry["topLayer"].is_number_integer()
                || !entry.contains( "bottomLayer" ) || !entry["bottomLayer"].is_number_integer() )
            {
                continue;
            }

            int top = entry["topLayer"], bottom = entry["bottomLayer"];

            if( !IsCopperLayer( top ) || !IsCopperLayer( bottom ) )
                continue;

            std::string key = pairKey( ToLAYER_ID( top ), ToLAYER_ID( bottom ) );

            if( pairs.contains( key ) )
                continue;

            json pair = { { "top", canonicalName( ToLAYER_ID( top ) ) },
                          { "bottom", canonicalName( ToLAYER_ID( bottom ) ) },
                          { "enabled", !entry.contains( "enabled" ) || entry["enabled"] == true },
                          { "order", order++ } };

            if( entry.contains( "name" ) && entry["name"].is_string() )
                pair["name"] = entry["name"];

            pairs[key] = pair;
        }
    }

    return json{ { "pairs", pairs } };
}


/// The state as PARAM_LAYER_PAIRS stores it: the list in "order" (ties in key order); what is not a pair
/// of copper layers, or a pair already listed, left out
json pairsFromState( const json& aState )
{
    std::vector<std::pair<double, json>> list;
    std::set<std::string>                listed;

    if( aState.contains( "pairs" ) && aState["pairs"].is_object() )
    {
        for( const auto& [key, pair] : aState["pairs"].items() )
        {
            if( !pair.is_object() || !pair.contains( "top" ) || !pair["top"].is_string() || !pair.contains( "bottom" )
                || !pair["bottom"].is_string() )
            {
                continue;
            }

            int top = layerNamed( pair["top"] ), bottom = layerNamed( pair["bottom"] );

            if( !IsCopperLayer( top ) || !IsCopperLayer( bottom )
                || !listed.insert( pairKey( ToLAYER_ID( top ), ToLAYER_ID( bottom ) ) ).second )
            {
                continue;
            }

            json entry = { { "topLayer", top },
                           { "bottomLayer", bottom },
                           { "enabled", !pair.contains( "enabled" ) || pair["enabled"] == true } };

            if( pair.contains( "name" ) && pair["name"].is_string() )
                entry["name"] = pair["name"];

            list.emplace_back( pair.contains( "order" ) && pair["order"].is_number() ? pair["order"].get<double>() : 1e9,
                               entry );
        }
    }

    std::stable_sort( list.begin(), list.end(), []( const auto& a, const auto& b ) { return a.first < b.first; } );
    json params = json::array();

    for( const auto& [order, entry] : list )
        params.push_back( entry );

    return params;
}


json pairsJson( BOARD& aBoard )
{
    return pairsToState( SHAREDCOPPER::SettingsParamsJson( aBoard.GetProject()->GetProjectFile(), { PAIRS_PATH } ) );
}


std::set<std::string> pairsSet( BOARD& aBoard, const json& aState )
{
    PROJECT_FILE& file = aBoard.GetProject()->GetProjectFile();
    json          params = pairsFromState( aState );

    // (PARAM_LAYER_PAIRS' load leaves the presets as they are for an empty list: the last one deleted)
    if( params.empty() )
    {
        if( file.m_LayerPairInfos.empty() )
            return {};

        file.m_LayerPairInfos.clear();
        return { PAIRS_PATH };
    }

    json state = json::object();
    state[SHAREDCOPPER::SettingsPointer( PAIRS_PATH )] = params;
    return SHAREDCOPPER::SettingsParamsSet( file, { PAIRS_PATH }, state );
}


/// The duplicate's message: LAYER_PAIR_SETTINGS::AddLayerPair() keeps one preset of a pair, in either order
std::string pairExists( const json& aPair )
{
    return "The layer pair " + aPair.value( "top", "" ) + " / " + aPair.value( "bottom", "" )
           + " is already a preset.";
}


/// LAYER_PAIR_SETTINGS' rules (copper layers, two of them, one preset of a pair) and the Set Layer Pair
/// dialog's (the board's copper layers), for the presets that differ from the board's now (@a aNow): a
/// preset KiCad wrote that breaks them (its dialog adds a pair of one layer) stays as it is
std::string checkPairs( BOARD* aBoard, const json& aState, const json& aNow, std::string* aInvalid )
{
    const json::json_pointer ptr( "/pairs" );

    if( !aState.contains( ptr ) || !aState[ptr].is_object() )
    {
        *aInvalid = ptr.to_string();
        return "Layer pair presets are kept by pair.";
    }

    const json& pairs = aState[ptr];

    for( const auto& [key, pair] : pairs.items() )
    {
        *aInvalid = ( ptr / key ).to_string();

        if( aNow.is_object() && aNow.contains( ptr / key ) && aNow[ptr / key] == pair )
            continue;

        if( !pair.is_object() || !pair.contains( "top" ) || !pair["top"].is_string() || !pair.contains( "bottom" )
            || !pair["bottom"].is_string() || !pair.contains( "enabled" ) || !pair["enabled"].is_boolean()
            || !pair.contains( "order" ) || !pair["order"].is_number()
            || ( pair.contains( "name" ) && !pair["name"].is_string() ) )
        {
            return "A layer pair preset has \"top\" and \"bottom\" layers, \"enabled\", \"order\" and an optional "
                   "\"name\".";
        }

        int layers[2] = { layerNamed( pair["top"] ), layerNamed( pair["bottom"] ) };

        for( int i = 0; i < 2; i++ )
        {
            const std::string name = pair[i ? "bottom" : "top"].get<std::string>();

            if( layers[i] == UNDEFINED_LAYER || !IsCopperLayer( layers[i] ) )
                return "Layer pair presets are copper layers: " + name + " is not one.";

            if( aBoard && !aBoard->IsLayerEnabled( ToLAYER_ID( layers[i] ) ) )
                return name + " is not one of the board's copper layers.";
        }

        if( layers[0] == layers[1] )
            return "The top and bottom layers of a layer pair preset must be different.";

        const std::string canonical = pairKey( ToLAYER_ID( layers[0] ), ToLAYER_ID( layers[1] ) );

        if( key != canonical )
        {
            if( pairs.contains( canonical ) )
                return pairExists( pairs[canonical] );

            return "The layer pair " + pair["top"].get<std::string>() + " / " + pair["bottom"].get<std::string>()
                   + " is kept as \"" + canonical + "\".";
        }
    }

    aInvalid->clear();
    return "";
}


/// PANEL_SETUP_VIA_STACKS and DIALOG_MICROVIA_STACK's checks
std::string checkViaStacks( BOARD* aBoard, const json& aState, std::string* aInvalid )
{
    const json::json_pointer ptr( "/via_stack_presets" );

    if( !aState.contains( ptr ) )
        return "";

    *aInvalid = ptr.to_string();

    if( !aState[ptr].is_array() )
        return "Microvia stack presets are a list.";

    std::vector<wxString> names;

    for( const json& preset : aState[ptr] )
    {
        if( !preset.is_object() || !preset.contains( "name" ) || !preset["name"].is_string()
            || wxString::FromUTF8( preset["name"].get<std::string>() ).Trim().Trim( false ).IsEmpty() )
        {
            return "Each preset has a name.";
        }

        wxString          name = wxString::FromUTF8( preset["name"].get<std::string>() );
        const std::string row = "Preset \"" + preset["name"].get<std::string>() + "\": ";

        for( const wxString& other : names )
        {
            if( other.CmpNoCase( name ) == 0 )
                return "A preset named \"" + std::string( name.utf8_str() ) + "\" already exists.";
        }

        names.push_back( name );

        if( !isLayer( preset, "start_layer", false ) || !isLayer( preset, "end_layer", false ) )
            return row + "Select a start and an end layer present on this board.";

        int start = layerNamed( preset["start_layer"] );
        int end = layerNamed( preset["end_layer"] );

        if( aBoard && ( !aBoard->IsLayerEnabled( ToLAYER_ID( start ) ) || !aBoard->IsLayerEnabled( ToLAYER_ID( end ) ) ) )
            return row + "Select a start and an end layer present on this board.";

        if( start == end )
            return row + "The start and end layers must be different.";

        double pitch = number( preset, "pitch", 0 );

        if( preset.value( "staggered", false ) && pitch <= 0 )
            return row + "Staggered stacks need a pitch greater than zero.";

        if( pitch < 0 || pitch > MAX_MICROVIA_STACK_PITCH_MM )
            return row + "The pitch must be " + mm( MAX_MICROVIA_STACK_PITCH_MM ) + " or less.";

        if( preset.value( "use_netclass", false ) )
            continue;

        std::optional<int> diameter, drill;
        double             size = number( preset, "via_size", 0 ), hole = number( preset, "via_drill", 0 );

        if( size < 0 || size > 1000 || hole < 0 || hole > 1000 )
            return row + "Via diameter and hole must be between 0 mm and 1000 mm.";

        if( size > 0 )
            diameter = pcbIUScale.mmToIU( size );

        if( hole > 0 )
            drill = pcbIUScale.mmToIU( hole );

        if( std::optional<PCB_VIA::VIA_PARAMETER_ERROR> error = PCB_VIA::ValidateViaParameters( diameter, drill ) )
            return row + std::string( error->m_Message.utf8_str() );
    }

    aInvalid->clear();
    return "";
}


json rulesState( const std::string& aRules )
{
    return json{ { "sharedcopper", { { "design_rules", aRules } } } };
}


struct PIECE
{
    const char*              kiid;
    const char*              type;
    std::vector<std::string> paths; ///< the parameters' JSON paths in BOARD_DESIGN_SETTINGS ("a.b")
};


/// A layer class' parameters ("defaults.<name>_..."), as PANEL_SETUP_TEXT_AND_GRAPHICS' rows
const char* const TEXT_CLASSES[] = { "silk", "copper", "fab", "other" };


std::vector<std::string> defaultsPaths()
{
    std::vector<std::string> paths;

    for( const char* name : TEXT_CLASSES )
    {
        for( const char* key : { "line_width", "text_size_h", "text_size_v", "text_thickness", "text_italic",
                                 "text_upright" } )
        {
            paths.push_back( std::string( "defaults." ) + name + "_" + key );
        }
    }

    for( const char* path : { "defaults.board_outline_line_width", "defaults.courtyard_line_width",
                              // the dimension defaults (PANEL_SETUP_DIMENSIONS)
                              "defaults.dimension_units", "defaults.dimension_precision",
                              "defaults.dimensions.units_format", "defaults.dimensions.suppress_zeroes",
                              "defaults.dimensions.text_position", "defaults.dimensions.keep_text_aligned",
                              "defaults.dimensions.arrow_length", "defaults.dimensions.extension_offset" } )
    {
        paths.push_back( path );
    }

    return paths;
}


const std::vector<PIECE>& pieces()
{
    static const std::vector<PIECE> all = {
        { "board-defaults", "BOARD_DEFAULTS", defaultsPaths() },
        { "board-formatting", "BOARD_FORMATTING",
          { "defaults.apply_defaults_to_fp_fields", "defaults.apply_defaults_to_fp_text",
            "defaults.apply_defaults_to_fp_shapes", "defaults.apply_defaults_to_fp_dimensions",
            "defaults.apply_defaults_to_fp_barcodes" } },
        // PANEL_SETUP_CONSTRAINTS' fields; their ranges are the parameters' (ValidateDesignRules()'s)
        { "board-constraints", "CONSTRAINTS",
          { "rules.min_clearance", "rules.min_track_width", "rules.min_connection", "rules.min_via_annular_width",
            "rules.min_via_diameter", "rules.min_hole_clearance", "rules.min_copper_edge_clearance",
            "rules.min_groove_width", "rules.min_through_hole_diameter", "rules.min_hole_to_hole",
            "rules.min_microvia_diameter", "rules.min_microvia_drill", "rules.min_silk_clearance",
            "rules.min_text_height", "rules.min_silk_line_width", "rules.max_error", "rules.min_resolved_spokes",
            "rules.use_height_for_length_calcs", "zones_allow_external_fillets" } },
        { "board-sizes", "TRACK_VIA_SIZES", { "track_widths", "via_dimensions", "diff_pair_dimensions" } },
        { "board-zones", "ZONE_DEFAULTS",
          { "defaults.zones.min_clearance", "defaults.zones.min_thickness", "defaults.zones.fill_mode",
            "defaults.zones.hatch_thickness", "defaults.zones.hatch_gap", "defaults.zones.hatch_orientation",
            "defaults.zones.hatch_smoothing_level", "defaults.zones.hatch_smoothing_value",
            "defaults.zones.border_display_style", "defaults.zones.border_hatch_pitch",
            "defaults.zones.thermal_relief_gap", "defaults.zones.thermal_relief_spoke_width",
            "defaults.zones.pad_connection", "defaults.zones.corner_smoothing", "defaults.zones.corner_radius",
            "defaults.zones.remove_islands", "defaults.zones.min_island_area" } },
        // (with Edit Teardrops' targets, "teardrop_options", which Board Setup leaves as they are)
        { "board-teardrops", "TEARDROP_DEFAULTS", { "teardrop_parameters", "teardrop_options" } },
        { "board-tuning", "TUNING_DEFAULTS", { "tuning_pattern_settings" } },
        { "board-severities", "DRC_SEVERITIES", { "rule_severities" } },
        // (the DRC panel's exclusions, pcb_drc.h; keyed by sort key here, so two people excluding
        // different violations both keep theirs)
        { "board-drc-exclusions", "DRC_EXCLUSIONS", { "drc_exclusions" } },
        { "board-via-stacks", "VIA_STACKS", { "via_stack_presets" } },
    };
    return all;
}


const PIECE* pieceOf( const std::string& aKiid )
{
    for( const PIECE& p : pieces() )
    {
        if( aKiid == p.kiid )
            return &p;
    }

    return nullptr;
}


/// KiCad keeps the teardrop shapes as a list; the state keys them by target name
json teardropsToState( json aState )
{
    if( !aState.contains( "teardrop_parameters" ) || !aState["teardrop_parameters"].is_array() )
        return aState;

    json keyed = json::object();

    for( const json& entry : aState["teardrop_parameters"] )
    {
        if( entry.is_object() && entry.contains( "td_target_name" ) && entry["td_target_name"].is_string() )
            keyed[entry["td_target_name"].get<std::string>()] = entry;
    }

    aState["teardrop_parameters"] = keyed;
    return aState;
}


json teardropsFromState( json aState )
{
    if( !aState.contains( "teardrop_parameters" ) || !aState["teardrop_parameters"].is_object() )
        return aState;

    json list = json::array();

    for( int i = TARGET_ROUND; i <= TARGET_TRACK; i++ )
    {
        std::string name = GetTeardropTargetCanonicalName( (TARGET_TD) i );

        if( aState["teardrop_parameters"].contains( name ) )
            list.push_back( aState["teardrop_parameters"][name] );
    }

    aState["teardrop_parameters"] = list;
    return aState;
}



/// "<label> must be between <min> and <max>." when @a aState's value at @a aPointer is outside; the
/// pointer into @a aInvalid
std::string inRange( const json& aState, const std::string& aPointer, const std::string& aLabel, double aMin,
                     double aMax, std::string* aInvalid, bool aLength = true )
{
    json::json_pointer ptr( aPointer );

    if( !aState.contains( ptr ) )
        return "";

    const json& v = aState[ptr];

    auto show = [aLength]( double aValue )
    {
        if( aLength )
            return mm( aValue );

        std::ostringstream out;
        out << aValue;
        return out.str();
    };

    if( v.is_number() && v.get<double>() >= aMin - 1e-9 && v.get<double>() <= aMax + 1e-9 )
        return "";

    *aInvalid = aPointer;
    return aLabel + " must be between " + show( aMin ) + " and " + show( aMax ) + ".";
}


std::string checkSizes( const json& aState, std::string* aInvalid )
{
    // A track width, via size or pair over 1 m is a slip (and overflows KiCad's integers past 2 m)
    constexpr double LARGEST = 1000.0;
    const char*      lists[] = { "track_widths", "via_dimensions", "diff_pair_dimensions" };

    for( const char* key : lists )
    {
        if( aState.contains( key ) && !aState[key].is_array() )
        {
            *aInvalid = std::string( "/" ) + key;
            return "Pre-defined sizes are lists.";
        }
    }

    auto bad = []( const json& v ) { return !v.is_number() || v.get<double>() < 0 || v.get<double>() > LARGEST; };

    const json& widths = aState.contains( "track_widths" ) ? aState["track_widths"] : json::array();

    for( size_t i = 1; i < widths.size(); i++ )
    {
        if( bad( widths[i] ) )
        {
            *aInvalid = "/track_widths";
            return "Track width must be between 0 mm and " + mm( LARGEST ) + ".";
        }
    }

    const json& vias = aState.contains( "via_dimensions" ) ? aState["via_dimensions"] : json::array();

    for( size_t i = 1; i < vias.size(); i++ )
    {
        const json& v = vias[i];

        if( !v.is_object() || !v.contains( "diameter" ) || !v.contains( "drill" ) || bad( v["diameter"] )
            || bad( v["drill"] ) )
        {
            *aInvalid = "/via_dimensions";
            return "Via size and hole must be between 0 mm and " + mm( LARGEST ) + ".";
        }

        std::optional<int> diameter, drill;

        if( v["diameter"].get<double>() > 0 )
            diameter = pcbIUScale.mmToIU( v["diameter"].get<double>() );

        if( v["drill"].get<double>() > 0 )
            drill = pcbIUScale.mmToIU( v["drill"].get<double>() );

        if( std::optional<PCB_VIA::VIA_PARAMETER_ERROR> error = PCB_VIA::ValidateViaParameters( diameter, drill ) )
        {
            *aInvalid = "/via_dimensions";
            return std::string( error->m_Message.utf8_str() );
        }
    }

    const json& pairs = aState.contains( "diff_pair_dimensions" ) ? aState["diff_pair_dimensions"] : json::array();

    for( size_t i = 1; i < pairs.size(); i++ )
    {
        const json& p = pairs[i];

        if( !p.is_object() || !p.contains( "width" ) || !p.contains( "gap" ) || !p.contains( "via_gap" )
            || bad( p["width"] ) || bad( p["gap"] ) || bad( p["via_gap"] ) )
        {
            *aInvalid = "/diff_pair_dimensions";
            return "Differential pair width and gaps must be between 0 mm and " + mm( LARGEST ) + ".";
        }

        if( p["width"].get<double>() > 0 && p["gap"].get<double>() <= 0 )
        {
            *aInvalid = "/diff_pair_dimensions";
            return "No differential pair gap defined.";
        }
    }

    return "";
}


std::string checkZones( const json& aState, std::string* aInvalid )
{
    const std::string at = "/defaults/zones/";
    const double      minThickness = ZONE_THICKNESS_MIN_VALUE_MM;
    std::string       problem;

    auto check = [&]( const char* aKey, const char* aLabel, double aMin, double aMax, bool aLength = true )
    {
        if( problem.empty() )
            problem = inRange( aState, at + aKey, aLabel, aMin, aMax, aInvalid, aLength );
    };

    // (the parameters' ranges are 25 mm where AcceptOptions() allows more: the tighter one)
    check( "min_clearance", "Clearance", 0, 25 );
    check( "min_thickness", "Minimum width", minThickness, 25 );
    check( "corner_radius", "Radius", 0, 1000 );
    check( "thermal_relief_gap", "Thermal relief gap", 0, 25 );
    check( "thermal_relief_spoke_width", "Thermal spoke width", 0, 25 );
    check( "border_hatch_pitch", "Outline hatch pitch", ZONE_BORDER_HATCH_MINDIST_MM, ZONE_BORDER_HATCH_MAXDIST_MM );
    check( "min_island_area", "Area limit", 0, 1e9, false );
    check( "pad_connection", "Pad connections", 0, 3, false );
    check( "border_display_style", "Outline display", 0, 3, false );
    check( "corner_smoothing", "Corner smoothing", 0, 2, false );
    check( "remove_islands", "Remove islands", 0, 2, false );
    check( "fill_mode", "Fill mode", 0, 2, false );
    check( "hatch_smoothing_level", "Smoothing effort", 0, 3, false );
    check( "hatch_smoothing_value", "Smoothing amount", 0, 1, false );
    check( "hatch_orientation", "Orientation", -360, 360, false );

    if( !problem.empty() )
        return problem;

    if( !aState.contains( json::json_pointer( "/defaults/zones" ) ) )
        return "";

    const json& zones = aState.at( json::json_pointer( "/defaults/zones" ) );
    double      thickness = number( zones, "min_thickness", minThickness );

    if( number( zones, "fill_mode" ) == (int) ZONE_FILL_MODE::HATCH_PATTERN )
    {
        check( "hatch_thickness", "Hatch width", thickness, 25 );
        check( "hatch_gap", "Hatch gap", thickness, 25 );
    }
    else
    {
        check( "hatch_thickness", "Hatch width", 0, 25 );
        check( "hatch_gap", "Hatch gap", 0, 25 );
    }

    if( !problem.empty() )
        return problem;

    if( number( zones, "thermal_relief_spoke_width", thickness ) < thickness - 1e-9 )
    {
        *aInvalid = at + "thermal_relief_spoke_width";
        return "Thermal spoke width cannot be smaller than the minimum width.";
    }

    return "";
}


std::string checkDefaults( const json& aState, std::string* aInvalid )
{
    const std::string at = "/defaults/";
    std::string       problem;

    auto check = [&]( const std::string& aKey, const std::string& aLabel, double aMin, double aMax, bool aLength )
    {
        if( problem.empty() )
            problem = inRange( aState, at + aKey, aLabel, aMin, aMax, aInvalid, aLength );
    };

    // PANEL_SETUP_TEXT_AND_GRAPHICS::TransferDataFromWindow()
    const char* const labels[] = { "Silk Layers", "Copper Layers", "Fab Layers", "Other Layers" };

    for( int i = 0; i < 4; i++ )
    {
        std::string name = TEXT_CLASSES[i], row = labels[i];

        check( name + "_line_width", row + ": line width", MINIMUM_LINE_WIDTH_MM, MAXIMUM_LINE_WIDTH_MM, true );
        check( name + "_text_size_h", row + ": text width", TEXT_MIN_SIZE_MM, TEXT_MAX_SIZE_MM, true );
        check( name + "_text_size_v", row + ": text height", TEXT_MIN_SIZE_MM, TEXT_MAX_SIZE_MM, true );

        if( !problem.empty() )
            return problem;

        json::json_pointer w( at + name + "_text_size_h" ), h( at + name + "_text_size_v" ),
                t( at + name + "_text_thickness" );

        if( aState.contains( w ) && aState.contains( h ) && aState.contains( t ) )
        {
            // Text thickness cannot be over a quarter of the text's size
            double largest = std::min( (double) MAXIMUM_LINE_WIDTH_MM,
                                       std::min( aState[w].get<double>(), aState[h].get<double>() ) / 4 );

            check( name + "_text_thickness", row + ": text thickness", MINIMUM_LINE_WIDTH_MM, largest, true );

            if( !problem.empty() )
                return problem;
        }
    }

    check( "board_outline_line_width", "Edge Cuts: line width", MINIMUM_LINE_WIDTH_MM, MAXIMUM_LINE_WIDTH_MM, true );
    check( "courtyard_line_width", "Courtyards: line width", MINIMUM_LINE_WIDTH_MM, MAXIMUM_LINE_WIDTH_MM, true );
    check( "dimension_units", "Units", 0, 3, false );
    check( "dimension_precision", "Precision", 0, 9, false );
    check( "dimensions/units_format", "Units format", 0, 2, false );
    check( "dimensions/text_position", "Text position", 0, 1, false );
    // (stored in nm)
    check( "dimensions/arrow_length", "Arrow length (nm)", 0, 1e9, false );
    check( "dimensions/extension_offset", "Extension line offset (nm)", 0, 1e9, false );
    return problem;
}


std::string checkTeardrops( const json& aState, std::string* aInvalid )
{
    json::json_pointer ptr( "/teardrop_parameters" );

    if( !aState.contains( ptr ) )
        return "";

    if( !aState[ptr].is_object() )
    {
        *aInvalid = ptr.to_string();
        return "Teardrop settings are kept per shape.";
    }

    const std::pair<TARGET_TD, const char*> shapes[] = { { TARGET_ROUND, "Round shapes" },
                                                         { TARGET_RECT, "Rectangular shapes" },
                                                         { TARGET_TRACK, "Track to track" } };

    for( const auto& [target, label] : shapes )
    {
        std::string name = GetTeardropTargetCanonicalName( target );

        if( !aState[ptr].contains( name ) )
        {
            *aInvalid = ptr.to_string() + "/" + name;
            return std::string( label ) + ": the settings are missing.";
        }

        std::string at = ptr.to_string() + "/" + name + "/", row = label;

        struct RANGE
        {
            const char* key;
            const char* label;
            double      min, max;
            bool        length;
        };

        // (the ratios are shown as percentages: ValidateDesignRules() holds them to 0..1)
        for( const RANGE& r : { RANGE{ "td_length_ratio", "best length ratio", 0, 1, false },
                                RANGE{ "td_height_ratio", "best width ratio", 0, 1, false },
                                RANGE{ "td_width_to_size_filter_ratio", "track width limit ratio", 0, 1, false },
                                RANGE{ "td_maxlen", "maximum length", 0, 1000, true },
                                RANGE{ "td_maxheight", "maximum width", 0, 1000, true } } )
        {
            std::string problem = inRange( aState, at + r.key, row + ": " + r.label, r.min, r.max, aInvalid, r.length );

            if( !problem.empty() )
                return problem;
        }
    }

    return "";
}


std::string checkTuning( const json& aState, std::string* aInvalid )
{
    const std::pair<const char*, const char*> kinds[] = { { "single_track_defaults", "Single track" },
                                                          { "diff_pair_defaults", "Differential pair" },
                                                          { "diff_pair_skew_defaults", "Differential pair skew" } };

    for( const auto& [key, label] : kinds )
    {
        std::string at = std::string( "/tuning_pattern_settings/" ) + key + "/", row = label;
        std::string problem;

        for( const auto& [param, name] : { std::pair{ "min_amplitude", "minimum amplitude" },
                                           std::pair{ "max_amplitude", "maximum amplitude" },
                                           std::pair{ "spacing", "spacing" } } )
        {
            if( problem.empty() )
                problem = inRange( aState, at + param, row + ": " + name, 0, 1000, aInvalid );
        }

        if( problem.empty() )
            problem = inRange( aState, at + "corner_radius_percentage", row + ": radius (%)", 0, 100, aInvalid, false );

        if( problem.empty() )
            problem = inRange( aState, at + "corner_style", row + ": corner style", 0, 1, aInvalid, false );

        if( !problem.empty() )
            return problem;
    }

    return "";
}


std::string checkSeverities( const json& aState, std::string* aInvalid )
{
    json::json_pointer ptr( "/rule_severities" );

    if( !aState.contains( ptr ) )
        return "";

    for( const auto& [key, v] : aState[ptr].items() )
    {
        if( !v.is_string() || ( v != "error" && v != "warning" && v != "ignore" ) )
        {
            *aInvalid = ( ptr / key ).to_string();
            return "Severity must be error, warning, or ignore.";
        }
    }

    return "";
}


/// A new board's settings (the panels' Reset to Defaults)
BOARD_DESIGN_SETTINGS& freshSettings()
{
    static std::unique_ptr<BOARD_DESIGN_SETTINGS> fresh;

    if( !fresh )
        fresh = std::make_unique<BOARD_DESIGN_SETTINGS>( nullptr, "board_design_settings" );

    return *fresh;
}


/// KiCad keeps the DRC exclusions as a list; the state keys them by their sort key
json exclusionsToState( json aState )
{
    if( !aState.contains( "drc_exclusions" ) || !aState["drc_exclusions"].is_array() )
        return aState;

    json keyed = json::object();

    for( const json& entry : aState["drc_exclusions"] )
    {
        if( !entry.is_object() )
            continue;

        DRC_EXCLUSION exclusion = entry.get<DRC_EXCLUSION>();

        if( !exclusion.GetSortKey().empty() )
            keyed[SHAREDCOPPER::DrcExclusionKey( exclusion.GetSortKey() )] = entry;
    }

    aState["drc_exclusions"] = keyed;
    return aState;
}


json exclusionsFromState( json aState )
{
    if( !aState.contains( "drc_exclusions" ) || !aState["drc_exclusions"].is_object() )
        return aState;

    json list = json::array();

    for( const auto& [key, entry] : aState["drc_exclusions"].items() )
        list.push_back( entry );

    aState["drc_exclusions"] = list;
    return aState;
}


json settingsJson( BOARD_DESIGN_SETTINGS& aSettings, const PIECE& aPiece )
{
    return exclusionsToState( teardropsToState( SHAREDCOPPER::SettingsParamsJson( aSettings, aPiece.paths ) ) );
}

} // namespace


const std::vector<std::string>& SHAREDCOPPER::BoardPieceKiids()
{
    static const std::vector<std::string> all = []
    {
        std::vector<std::string> out;

        for( const PIECE& p : pieces() )
            out.push_back( p.kiid );

        for( const std::string& kiid : BoardFilePieceKiids() )
            out.push_back( kiid );

        out.push_back( TUNING_KIID );
        out.push_back( CLASSES_KIID );
        out.push_back( EMBEDDED_KIID );
        out.push_back( PAIRS_KIID );

        for( const std::string& kiid : SavedViewsKiids() )
            out.push_back( kiid );

        out.push_back( BOARD_PAGE_KIID );
        out.push_back( BOARD_NET_CHAINS_KIID );
        out.push_back( BOARD_ORIGINS_KIID );
        out.push_back( BOARD_VARIANTS_KIID );
        out.push_back( BOARD_BOM_PRESETS_KIID );
        out.push_back( RULES_KIID );
        out.push_back( NET_SETTINGS_KIID );
        out.push_back( TEXT_VARIABLES_KIID );
        return out;
    }();
    return all;
}


bool SHAREDCOPPER::BoardPieceIs( const std::string& aKiid )
{
    return pieceOf( aKiid ) || BoardFilePieceIs( aKiid ) || customIs( aKiid ) || aKiid == RULES_KIID
           || ProjectPieceIs( aKiid );
}


const char* SHAREDCOPPER::BoardPieceType( const std::string& aKiid )
{
    if( aKiid == RULES_KIID )
        return "DESIGN_RULES";

    if( SavedViewsIs( aKiid ) )
        return SavedViewsType( aKiid );

    if( customIs( aKiid ) )
    {
        return aKiid == TUNING_KIID             ? "TUNING_PROFILES"
               : aKiid == CLASSES_KIID          ? "COMPONENT_CLASSES"
               : aKiid == PAIRS_KIID            ? "LAYER_PAIRS"
               : aKiid == BOARD_PAGE_KIID       ? "PAGE_SETTINGS"
               : aKiid == BOARD_NET_CHAINS_KIID ? "NET_CHAINS"
               : aKiid == BOARD_ORIGINS_KIID    ? "ORIGINS"
               : aKiid == BOARD_VARIANTS_KIID   ? "VARIANTS"
               : aKiid == BOARD_BOM_PRESETS_KIID ? "BOM_PRESETS"
                                                : "EMBEDDED_FILES";
    }

    if( BoardFilePieceIs( aKiid ) )
        return BoardFilePieceType( aKiid );

    const PIECE* piece = pieceOf( aKiid );
    return piece ? piece->type : ProjectPieceType( aKiid );
}


json SHAREDCOPPER::BoardPieceJson( BOARD& aBoard, const std::string& aKiid )
{
    if( const PIECE* piece = pieceOf( aKiid ) )
    {
        json state = settingsJson( aBoard.GetDesignSettings(), *piece );
        BoardFileExtraJson( aBoard, aKiid, state );
        return state;
    }

    if( BoardFilePieceIs( aKiid ) )
        return BoardFilePieceJson( aBoard, aKiid );

    if( aKiid == RULES_KIID )
        return rulesState( BoardRules( aBoard ) );

    if( aKiid == TUNING_KIID )
        return tuningJson( aBoard );

    if( aKiid == CLASSES_KIID )
        return classesJson( aBoard );

    if( aKiid == EMBEDDED_KIID )
        return EmbeddedJson( *aBoard.GetEmbeddedFiles() );

    if( aKiid == PAIRS_KIID )
        return pairsJson( aBoard );

    if( SavedViewsIs( aKiid ) )
        return SavedViewsJson( aBoard, aKiid );

    if( aKiid == BOARD_PAGE_KIID )
        return BoardPageJson( aBoard );

    if( aKiid == BOARD_NET_CHAINS_KIID )
        return BoardNetChainsJson( aBoard );

    if( aKiid == BOARD_ORIGINS_KIID )
        return BoardOriginsJson( aBoard );

    if( aKiid == BOARD_VARIANTS_KIID )
        return BoardVariantsJson( aBoard );

    if( aKiid == BOARD_BOM_PRESETS_KIID )
        return BoardBomPresetsJson( aBoard );

    return ProjectPieceJson( *aBoard.GetProject(), aKiid );
}


json SHAREDCOPPER::BoardPieceDefault( BOARD& aBoard, const std::string& aKiid )
{
    const PIECE* piece = pieceOf( aKiid );

    if( BoardFilePieceIs( aKiid ) )
        return BoardFilePieceDefault( aBoard, aKiid );

    if( aKiid == RULES_KIID )
        return rulesState( "" );

    if( aKiid == TUNING_KIID )
        return json{ { "profiles", json::object() } };

    if( aKiid == CLASSES_KIID )
        return json{ { "sheet_component_classes", { { "enabled", false } } }, { "assignments", json::array() } };

    if( aKiid == PAIRS_KIID )
        return json{ { "pairs", json::object() } };

    if( SavedViewsIs( aKiid ) )
        return SavedViewsDefault( aKiid );

    if( aKiid == BOARD_PAGE_KIID )
        return BoardPageDefault();

    if( aKiid == BOARD_NET_CHAINS_KIID )
        return json{ { "chains", json::object() } };

    if( aKiid == BOARD_ORIGINS_KIID )
        return BoardOriginsDefault();

    if( aKiid == BOARD_VARIANTS_KIID )
        return json{ { "variants", json::array() } };

    if( aKiid == BOARD_BOM_PRESETS_KIID )
        return json{ { "bom", json::object() }, { "formats", json::object() } };

    // (the panel has no Reset to Defaults for embedded files)
    if( aKiid == EMBEDDED_KIID )
        return EmbeddedJson( *aBoard.GetEmbeddedFiles() );

    if( !piece )
        return ProjectPieceDefault( aKiid );

    json state = settingsJson( freshSettings(), *piece );

    // (a new board's lists are empty: "use netclass" alone, as the panel saves them)
    BoardPieceNormalize( aKiid, state );
    BoardFileExtraDefault( aKiid, state );
    return state;
}


std::set<std::string> SHAREDCOPPER::BoardPieceSet( BOARD& aBoard, const std::string& aKiid, const json& aState )
{
    const PIECE* piece = pieceOf( aKiid );

    if( aKiid == RULES_KIID )
    {
        json::json_pointer ptr( RULES_POINTER );

        if( !aState.contains( ptr ) || !aState[ptr].is_string() || aState[ptr] == BoardRules( aBoard ) )
            return {};

        SetBoardRules( aBoard, aState[ptr].get<std::string>() );
        return { "sharedcopper.design_rules" };
    }

    if( BoardFilePieceIs( aKiid ) )
    {
        json before = BoardFilePieceJson( aBoard, aKiid );
        BoardFilePieceSet( aBoard, aKiid, aState );
        return before == BoardFilePieceJson( aBoard, aKiid ) ? std::set<std::string>()
                                                              : std::set<std::string>{ aKiid };
    }

    if( aKiid == TUNING_KIID )
    {
        TUNING_PROFILES& profiles = *aBoard.GetProject()->GetProjectFile().TuningProfileParameters();
        return SettingsParamsSet( profiles, { TUNING_PARAM }, profilesFromState( aState ) );
    }

    if( aKiid == CLASSES_KIID )
    {
        COMPONENT_CLASS_SETTINGS& settings = *aBoard.GetProject()->GetProjectFile().ComponentClassSettings();
        return SettingsParamsSet( settings, CLASSES_PATHS, aState );
    }

    if( aKiid == EMBEDDED_KIID )
    {
        std::set<std::string> changed = EmbeddedSet( *aBoard.GetEmbeddedFiles(), aState );

        // (the drawing sheet can be one of them)
        if( !changed.empty() )
            ReloadDrawingSheet( &aBoard );

        return changed;
    }

    if( aKiid == PAIRS_KIID )
        return pairsSet( aBoard, aState );

    if( SavedViewsIs( aKiid ) )
        return SavedViewsSet( aBoard, aKiid, aState );

    if( aKiid == BOARD_PAGE_KIID )
        return BoardPageSet( aBoard, aState ) ? std::set<std::string>{ aKiid } : std::set<std::string>();

    if( aKiid == BOARD_NET_CHAINS_KIID )
        return BoardNetChainsSet( aBoard, aState ) ? std::set<std::string>{ aKiid } : std::set<std::string>();

    if( aKiid == BOARD_ORIGINS_KIID )
        return BoardOriginsSet( aBoard, aState ) ? std::set<std::string>{ aKiid } : std::set<std::string>();

    if( aKiid == BOARD_VARIANTS_KIID )
        return BoardVariantsSet( aBoard, aState ) ? std::set<std::string>{ aKiid } : std::set<std::string>();

    if( aKiid == BOARD_BOM_PRESETS_KIID )
        return BoardBomPresetsSet( aBoard, aState );

    if( !piece )
        return ProjectPieceSet( *aBoard.GetProject(), aKiid, aState );

    const bool legacy = aBoard.LegacyTeardrops();

    BoardFileExtraSet( aBoard, aKiid, aState );

    BOARD_DESIGN_SETTINGS& bds = aBoard.GetDesignSettings();
    json                   state = exclusionsFromState( teardropsFromState( aState ) );

    if( aKiid == "board-teardrops" )
    {
        std::set<std::string> changed;

        if( legacy != aBoard.LegacyTeardrops() )
            changed.insert( "legacy_teardrops" );

        json before = SettingsParamsJson( bds, piece->paths );

        if( state.contains( "teardrop_parameters" )
            && before.value( "teardrop_parameters", json() ) != state["teardrop_parameters"] )
        {
            // The parameter's load only ever turns curved edges on (an entry with td_curve_segcount 0
            // leaves them as they are): off first, as a load into a new project finds them
            TEARDROP_PARAMETERS_LIST* list = bds.GetTeadropParamsList();

            for( int i = TARGET_ROUND; i <= TARGET_TRACK; i++ )
                list->GetParameters( (TARGET_TD) i )->m_CurvedEdges = false;

            SettingsParamsSet( bds, { "teardrop_parameters" }, state );
            changed.insert( "teardrop_parameters" );
        }

        for( const std::string& path : SettingsParamsSet( bds, { "teardrop_options" }, state ) )
            changed.insert( path );

        return changed;
    }

    std::set<std::string> changed = SettingsParamsSet( bds, piece->paths, state );

    // The DRC markers follow the exclusions and severities (pcb_drc.h)
    if( !changed.empty() && ( aKiid == "board-drc-exclusions" || aKiid == "board-severities" ) )
        PcbDrcApplySettings( aBoard );

    return changed;
}


std::vector<std::string> SHAREDCOPPER::BoardPiecePointers( const std::string& aKiid )
{
    const PIECE*             piece = pieceOf( aKiid );
    std::vector<std::string> out;

    if( aKiid == RULES_KIID )
        return { RULES_POINTER };

    if( BoardFilePieceIs( aKiid ) )
        return BoardFilePiecePointers( aKiid );

    if( aKiid == TUNING_KIID )
        return { "/profiles" };

    if( aKiid == CLASSES_KIID )
        return { "/sheet_component_classes", "/assignments" };

    if( aKiid == EMBEDDED_KIID )
        return { "/files", "/embedded_fonts" };

    if( aKiid == PAIRS_KIID )
        return { "/pairs" };

    if( SavedViewsIs( aKiid ) )
        return { SavedViewsPointer( aKiid ) };

    if( aKiid == BOARD_PAGE_KIID )
        return { "/paper", "/title_block", "/drawing_sheet" };

    if( aKiid == BOARD_NET_CHAINS_KIID )
        return { "/chains" };

    if( aKiid == BOARD_ORIGINS_KIID )
        return { "/drill", "/grid" };

    if( aKiid == BOARD_VARIANTS_KIID )
        return { "/variants" };

    if( aKiid == BOARD_BOM_PRESETS_KIID )
        return { "/bom", "/formats" };

    for( const std::string& path : piece ? piece->paths : ProjectPiecePaths( aKiid ) )
        out.push_back( SettingsPointer( path ).to_string() );

    for( const std::string& pointer : BoardFileExtraPointers( aKiid ) )
        out.push_back( pointer );

    return out;
}


void SHAREDCOPPER::BoardPieceNormalize( const std::string& aKiid, json& aState )
{
    // (the shared pieces' values in KiCad's form, as the schematic's SchSetupSet())
    ProjectPieceNormalize( aKiid, aState );

    if( aKiid == BOARD_PAGE_KIID )
        PageNormalize( aState );

    if( aKiid == PAIRS_KIID )
    {
        // A preset added without them: enabled (LAYER_PAIR_SETTINGS' Add), after the others
        if( !aState.contains( "pairs" ) || !aState["pairs"].is_object() )
            return;

        double last = -1;

        for( const auto& [key, pair] : aState["pairs"].items() )
        {
            if( pair.is_object() && pair.contains( "order" ) && pair["order"].is_number() )
                last = std::max( last, pair["order"].get<double>() );
        }

        for( auto& [key, pair] : aState["pairs"].items() )
        {
            if( !pair.is_object() )
                continue;

            if( !pair.contains( "order" ) )
                pair["order"] = ++last;

            if( !pair.contains( "enabled" ) )
                pair["enabled"] = true;
        }

        return;
    }

    if( aKiid == "board-zones" )
    {
        json::json_pointer zones( "/defaults/zones" );

        // AcceptOptions(): no smoothing, no radius
        if( aState.contains( zones ) && number( aState[zones], "corner_smoothing", -1 ) == 0 )
            aState[zones]["corner_radius"] = 0.0;

        return;
    }

    if( aKiid != "board-sizes" )
        return;

    // PANEL_SETUP_TRACKS_AND_VIAS::TransferDataFromWindow(): rows without their first value dropped,
    // the lists sorted, "use netclass" (zeros) first
    auto isList = [&]( const char* aKey ) { return aState.contains( aKey ) && aState[aKey].is_array(); };

    if( isList( "track_widths" ) )
    {
        std::vector<double> widths;
        bool                numbers = true;

        for( const json& w : aState["track_widths"] )
        {
            numbers &= w.is_number();

            if( w.is_number() && w.get<double>() != 0 )
                widths.push_back( w.get<double>() );
        }

        if( numbers )
        {
            std::sort( widths.begin(), widths.end() );
            widths.insert( widths.begin(), 0.0 );
            aState["track_widths"] = widths;
        }
    }

    auto rows = [&]( const char* aKey, const std::vector<const char*>& aColumns )
    {
        if( !isList( aKey ) )
            return;

        std::vector<json> kept;
        json              blank = json::object();

        for( const char* column : aColumns )
            blank[column] = 0.0;

        for( const json& row : aState[aKey] )
        {
            // (a malformed row stays, for the check to refuse)
            if( !row.is_object() || !row.contains( aColumns[0] ) || !row[aColumns[0]].is_number() )
                return;

            if( row[aColumns[0]].get<double>() != 0 )
                kept.push_back( row );
        }

        std::stable_sort( kept.begin(), kept.end(),
                          [&]( const json& a, const json& b )
                          {
                              for( const char* column : aColumns )
                              {
                                  double x = number( a, column ), y = number( b, column );

                                  if( x != y )
                                      return x < y;
                              }

                              return false;
                          } );
        kept.insert( kept.begin(), blank );
        aState[aKey] = kept;
    };

    rows( "via_dimensions", { "diameter", "drill" } );
    rows( "diff_pair_dimensions", { "width", "gap", "via_gap" } );
}


std::string SHAREDCOPPER::BoardPieceCheck( const std::string& aKiid, const json& aState, std::string* aInvalid,
                                           BOARD* aBoard )
{
    if( aKiid == RULES_KIID )
    {
        json::json_pointer ptr( RULES_POINTER );

        // (KiCad saves rules with syntax errors: its "Check rule syntax" reports them, CheckDesignRules())
        if( !aState.contains( ptr ) || !aState[ptr].is_string() )
        {
            *aInvalid = ptr.to_string();
            return "Custom rules are text.";
        }

        if( aState[ptr].get<std::string>().size() > 1000000 )
        {
            *aInvalid = ptr.to_string();
            return "Custom rules exceed the 1 MB limit.";
        }

        return "";
    }

    if( BoardFilePieceIs( aKiid ) )
        return BoardFilePieceCheck( aKiid, aState, aInvalid );

    if( aKiid == TUNING_KIID )
        return checkProfiles( aState, aInvalid );

    if( aKiid == CLASSES_KIID )
        return checkClasses( aState, aInvalid );

    if( aKiid == EMBEDDED_KIID )
        return EmbeddedCheck( aState, aInvalid );

    if( aKiid == BOARD_PAGE_KIID )
        return BoardPageCheck( aState, aInvalid );

    if( aKiid == BOARD_NET_CHAINS_KIID )
        return BoardNetChainsCheck( aState, aInvalid );

    if( aKiid == BOARD_ORIGINS_KIID )
        return BoardOriginsCheck( aState, aInvalid );

    if( aKiid == BOARD_VARIANTS_KIID )
        return BoardVariantsCheck( aState, aInvalid );

    if( aKiid == BOARD_BOM_PRESETS_KIID )
        return BoardBomPresetsCheck( aState, aInvalid );

    if( aKiid == PAIRS_KIID )
        return checkPairs( aBoard, aState, aBoard ? pairsJson( *aBoard ) : json(), aInvalid );

    if( SavedViewsIs( aKiid ) )
        return SavedViewsCheck( aKiid, aState, aInvalid );

    if( aKiid == "board-via-stacks" )
        return checkViaStacks( aBoard, aState, aInvalid );

    if( !pieceOf( aKiid ) )
        return ProjectPieceCheck( aKiid, aState, aInvalid );

    if( std::string problem = BoardFileExtraCheck( aKiid, aState, aInvalid ); !problem.empty() )
        return problem;

    if( aKiid == "board-constraints" )
    {
        // (the rest of PANEL_SETUP_CONSTRAINTS' ranges are the parameters' own, checked after the set)
        return inRange( aState, "/rules/max_error", "Maximum allowed deviation", MINIMUM_ERROR_SIZE_MM,
                        MAXIMUM_ERROR_SIZE_MM, aInvalid );
    }

    if( aKiid == "board-sizes" )
        return checkSizes( aState, aInvalid );

    if( aKiid == "board-zones" )
        return checkZones( aState, aInvalid );

    if( aKiid == "board-defaults" )
        return checkDefaults( aState, aInvalid );

    if( aKiid == "board-teardrops" )
        return checkTeardrops( aState, aInvalid );

    if( aKiid == "board-tuning" )
        return checkTuning( aState, aInvalid );

    if( aKiid == "board-severities" )
        return checkSeverities( aState, aInvalid );

    return "";
}


std::string SHAREDCOPPER::BoardPieceCheckChanges( const std::string& aKiid, const json& aBefore,
                                                  const json& aChanges, std::string* aInvalid )
{
    if( aKiid != PAIRS_KIID || !aChanges.is_object() )
        return "";

    // A preset set whole is an add: a pair that is a preset already is refused (LAYER_PAIR_SETTINGS::
    // AddLayerPair()); edits change its fields ("/pairs/<key>/name")
    for( const auto& [pointer, value] : aChanges.items() )
    {
        if( value.is_null() || pointer.rfind( "/pairs/", 0 ) != 0 || pointer.find( '/', 7 ) != std::string::npos )
            continue;

        json::json_pointer ptr( pointer );

        if( aBefore.contains( ptr ) )
        {
            *aInvalid = pointer;
            return pairExists( aBefore[ptr] );
        }
    }

    return "";
}


json SHAREDCOPPER::BoardSeverityRows()
{
    json rows = json::array();

    for( const std::reference_wrapper<RC_ITEM>& ref : DRC_ITEM::GetItemsWithSeverities() )
    {
        const RC_ITEM& item = ref.get();
        std::string    title( item.GetErrorText( false ).utf8_str() );

        if( item.GetErrorCode() == 0 )
            rows.push_back( { { "key", "" }, { "title", title }, { "heading", true } } );
        else if( !title.empty() && !item.GetSettingsKey().IsEmpty() )
            rows.push_back( { { "key", std::string( item.GetSettingsKey().utf8_str() ) }, { "title", title } } );
    }

    return rows;
}
