/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

#include "saved_views.h"

#include <board.h>
#include <lset.h>
#include <project.h>
#include <project/project_file.h>
#include <settings/layer_settings_utils.h>
#include <wx/string.h>
#include <cmath>
#include <map>
#include <optional>

using nlohmann::json;

namespace
{
const char* const PRESETS_KIID = "board-layer-presets";
const char* const VIEWPORTS_KIID = "board-viewports";


std::string utf8( const wxString& aText )
{
    return std::string( aText.utf8_str() );
}


/// The name the page has for it ("F.Silkscreen"), whatever the board calls it
std::string layerName( PCB_LAYER_ID aLayer )
{
    return utf8( BOARD::GetStandardLayerName( aLayer ) );
}


int layerNamed( const json& aName )
{
    static const std::map<std::string, int> layers = []
    {
        std::map<std::string, int> all;

        for( int layer = 0; layer < PCB_LAYER_ID_COUNT; layer++ )
            all[layerName( ToLAYER_ID( layer ) )] = layer;

        return all;
    }();

    const auto it = aName.is_string() ? layers.find( aName.get<std::string>() ) : layers.end();
    return it == layers.end() ? UNDEFINED_LAYER : it->second;
}


json layerNames( const LSET& aLayers )
{
    json names = json::array();

    for( PCB_LAYER_ID layer : aLayers.Seq() )
        names.push_back( layerName( layer ) );

    return names;
}


/// What APPEARANCE_CONTROLS has as its presets, in the order of its list
std::vector<LAYER_PRESET> builtins()
{
    return { LAYER_PRESET( wxS( "All Layers" ), LSET::AllLayersMask(), false ),
             LAYER_PRESET( wxS( "No Layers" ), LSET(), false ),
             LAYER_PRESET( wxS( "All Copper Layers" ), LSET( LSET::AllCuMask() ).set( Edge_Cuts ), false ),
             LAYER_PRESET( wxS( "Inner Copper Layers" ), LSET( LSET::InternalCuMask() ).set( Edge_Cuts ), false ),
             LAYER_PRESET( wxS( "Front Layers" ), LSET( LSET::FrontMask() ).set( Edge_Cuts ), false ),
             LAYER_PRESET( wxS( "Front Assembly View" ), LSET( LSET::FrontAssembly() ).set( Edge_Cuts ),
                           GAL_SET::DefaultVisible(), F_SilkS, false ),
             LAYER_PRESET( wxS( "Back Layers" ), LSET( LSET::BackMask() ).set( Edge_Cuts ), true ),
             LAYER_PRESET( wxS( "Back Assembly View" ), LSET( LSET::BackAssembly() ).set( Edge_Cuts ),
                           GAL_SET::DefaultVisible(), B_SilkS, true ) };
}


bool isBuiltin( const std::string& aName )
{
    for( const LAYER_PRESET& preset : builtins() )
    {
        if( utf8( preset.name ) == aName )
            return true;
    }

    return false;
}


json presetJson( const LAYER_PRESET& aPreset )
{
    json    objects = json::object();
    GAL_SET shown = aPreset.renderLayers;

    for( int i = GAL_LAYER_ID_START; i < GAL_LAYER_ID_END; i++ )
    {
        const GAL_LAYER_ID layer = static_cast<GAL_LAYER_ID>( i );
        const std::string  name = SHAREDCOPPER::ObjectName( layer );

        if( !name.empty() )
            objects[name] = shown.Contains( layer );
    }

    json preset = { { "layers", layerNames( aPreset.layers ) }, { "objects", objects }, { "flip", aPreset.flipBoard } };

    if( aPreset.activeLayer >= 0 && aPreset.activeLayer < PCB_LAYER_ID_COUNT )
        preset["active"] = layerName( aPreset.activeLayer );

    return preset;
}


LAYER_PRESET presetFrom( const std::string& aName, const json& aPreset )
{
    LAYER_PRESET preset( wxString::FromUTF8( aName ) );
    preset.layers.reset();
    preset.renderLayers = GAL_SET::DefaultVisible();
    preset.flipBoard = aPreset.contains( "flip" ) && aPreset["flip"] == true;

    if( aPreset.contains( "layers" ) && aPreset["layers"].is_array() )
    {
        for( const json& name : aPreset["layers"] )
        {
            if( const int layer = layerNamed( name ); layer >= 0 )
                preset.layers.set( layer );
        }
    }

    if( aPreset.contains( "objects" ) && aPreset["objects"].is_object() )
    {
        for( const auto& [name, shown] : aPreset["objects"].items() )
        {
            if( std::optional<GAL_LAYER_ID> layer = RenderLayerFromVisbilityString( name ) )
                preset.renderLayers.set( *layer, shown == true );
        }
    }

    if( aPreset.contains( "active" ) )
    {
        if( const int layer = layerNamed( aPreset["active"] ); layer >= 0 )
            preset.activeLayer = ToLAYER_ID( layer );
    }

    return preset;
}


std::string listOf( const std::string& aKiid )
{
    return aKiid == PRESETS_KIID ? "presets" : "viewports";
}
} // namespace


const std::vector<std::string>& SHAREDCOPPER::SavedViewsKiids()
{
    static const std::vector<std::string> kiids = { PRESETS_KIID, VIEWPORTS_KIID };
    return kiids;
}


bool SHAREDCOPPER::SavedViewsIs( const std::string& aKiid )
{
    return aKiid == PRESETS_KIID || aKiid == VIEWPORTS_KIID;
}


const char* SHAREDCOPPER::SavedViewsType( const std::string& aKiid )
{
    return aKiid == PRESETS_KIID ? "LAYER_PRESETS" : "VIEWPORTS";
}


std::string SHAREDCOPPER::SavedViewsPointer( const std::string& aKiid )
{
    return "/" + listOf( aKiid );
}


std::string SHAREDCOPPER::ObjectName( GAL_LAYER_ID aLayer )
{
    std::optional<VISIBILITY_LAYER> layer = VisibilityLayerFromRenderLayer( aLayer );
    return layer ? VisibilityLayerToString( *layer ) : "";
}


bool SHAREDCOPPER::ObjectDefault( GAL_LAYER_ID aLayer )
{
    return GAL_SET::DefaultVisible().Contains( aLayer );
}


json SHAREDCOPPER::SavedViewsDefault( const std::string& aKiid )
{
    return json{ { listOf( aKiid ), json::object() } };
}


json SHAREDCOPPER::SavedViewsJson( BOARD& aBoard, const std::string& aKiid )
{
    const PROJECT_FILE& file = aBoard.GetProject()->GetProjectFile();
    json                state = SavedViewsDefault( aKiid );
    json&               list = state[listOf( aKiid )];

    if( aKiid == PRESETS_KIID )
    {
        // (APPEARANCE_CONTROLS::SetUserLayerPresets(): the first of a name, and none with a built-in one's)
        for( const LAYER_PRESET& preset : file.m_LayerPresets )
        {
            const std::string name = utf8( preset.name );

            if( !list.contains( name ) && !isBuiltin( name ) )
                list[name] = presetJson( preset );
        }
    }
    else
    {
        for( const VIEWPORT& viewport : file.m_Viewports )
        {
            list[utf8( viewport.name )] = { { "x", viewport.rect.GetX() },
                                            { "y", viewport.rect.GetY() },
                                            { "w", viewport.rect.GetWidth() },
                                            { "h", viewport.rect.GetHeight() } };
        }
    }

    return state;
}


std::set<std::string> SHAREDCOPPER::SavedViewsSet( BOARD& aBoard, const std::string& aKiid, const json& aState )
{
    if( SavedViewsJson( aBoard, aKiid ) == aState )
        return {};

    PROJECT_FILE&     file = aBoard.GetProject()->GetProjectFile();
    const std::string list = listOf( aKiid );
    const json        saved = aState.contains( list ) && aState[list].is_object() ? aState[list] : json::object();

    // (json keeps its keys sorted, which is pcbnew's order too)
    if( aKiid == PRESETS_KIID )
    {
        file.m_LayerPresets.clear();

        for( const auto& [name, preset] : saved.items() )
        {
            if( preset.is_object() )
                file.m_LayerPresets.push_back( presetFrom( name, preset ) );
        }

        return { "board.layer_presets" };
    }

    file.m_Viewports.clear();

    for( const auto& [name, v] : saved.items() )
    {
        if( !v.is_object() )
            continue;

        VIEWPORT viewport( wxString::FromUTF8( name ) );
        viewport.rect.SetX( v.value( "x", 0.0 ) );
        viewport.rect.SetY( v.value( "y", 0.0 ) );
        viewport.rect.SetWidth( v.value( "w", 0.0 ) );
        viewport.rect.SetHeight( v.value( "h", 0.0 ) );
        file.m_Viewports.push_back( viewport );
    }

    return { "board.viewports" };
}


std::string SHAREDCOPPER::SavedViewsCheck( const std::string& aKiid, const json& aState, std::string* aInvalid )
{
    const bool               presets = aKiid == PRESETS_KIID;
    const json::json_pointer ptr( SavedViewsPointer( aKiid ) );

    *aInvalid = ptr.to_string();

    if( !aState.contains( ptr ) || !aState[ptr].is_object() )
        return presets ? "Layer presets are kept by name." : "Viewports are kept by name.";

    for( const auto& [name, saved] : aState[ptr].items() )
    {
        *aInvalid = ( ptr / name ).to_string();

        if( wxString::FromUTF8( name ).Trim().Trim( false ).IsEmpty() )
            return presets ? "Enter a name for the layer preset." : "Enter a name for the viewport.";

        if( !presets )
        {
            for( const char* key : { "x", "y", "w", "h" } )
            {
                if( !saved.is_object() || !saved.contains( key ) || !saved[key].is_number()
                    || !std::isfinite( saved[key].get<double>() ) )
                {
                    return "A viewport needs the numbers “x”, “y”, “w”, and “h”.";
                }
            }

            // (a flipped view's width is negative in pcbnew's files)
            if( saved["w"].get<double>() == 0 || saved["h"].get<double>() == 0 )
                return "A viewport's width and height can't be zero.";

            continue;
        }

        // APPEARANCE_CONTROLS::onLayerPresetChanged(): "Default presets cannot be modified."
        if( isBuiltin( name ) )
            return "“" + name + "” is a built-in preset. Use a different name.";

        if( !saved.is_object() || !saved.contains( "layers" ) || !saved["layers"].is_array()
            || !saved.contains( "objects" ) || !saved["objects"].is_object() || !saved.contains( "flip" )
            || !saved["flip"].is_boolean() )
        {
            return "A layer preset needs “layers”, “objects”, and “flip”.";
        }

        json layers = saved["layers"];

        if( saved.contains( "active" ) )
            layers.push_back( saved["active"] );

        for( const json& layer : layers )
        {
            if( layerNamed( layer ) < 0 )
                return ( layer.is_string() ? "“" + layer.get<std::string>() + "”" : layer.dump() ) + " is not a board layer.";
        }

        for( const auto& [object, shown] : saved["objects"].items() )
        {
            if( !RenderLayerFromVisbilityString( object ) )
                return "“" + object + "” is not an object that can be shown or hidden.";

            if( !shown.is_boolean() )
                return "“" + object + "” must be true or false.";
        }
    }

    aInvalid->clear();
    return "";
}


std::string SHAREDCOPPER::BuiltinLayerPresets()
{
    json list = json::array();

    for( const LAYER_PRESET& preset : builtins() )
    {
        json entry = { { "name", utf8( preset.name ) },
                       { "layers", layerNames( preset.layers ) },
                       { "flip", preset.flipBoard } };

        if( preset.activeLayer >= 0 && preset.activeLayer < PCB_LAYER_ID_COUNT )
            entry["active"] = layerName( preset.activeLayer );

        list.push_back( entry );
    }

    return list.dump();
}
