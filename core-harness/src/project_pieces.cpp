/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the project file's pieces the schematic and the board share (project_pieces.h). The
 * parameters are KiCad's own PARAM objects of NET_SETTINGS and PROJECT_FILE; the checks are
 * PANEL_SETUP_NETCLASSES' and PANEL_TEXT_VARIABLES'. Derived from KiCad sources (Copyright The KiCad
 * Developers, GPL-3.0-or-later). Common headers only.
 */

#include "project_pieces.h"

#include <gal/color4d.h>
#include <netclass.h>
#include <project.h>
#include <project/net_settings.h>
#include <project/project_file.h>
#include <settings/json_settings.h>
#include <settings/parameters.h>

#include <wx/string.h>

#include <algorithm>
#include <memory>

using json = nlohmann::json;

namespace
{

/// JSON_SETTINGS keeps its parameters protected; a pointer to member through a derived class reads them
struct PARAMS_OF : JSON_SETTINGS
{
    static std::vector<PARAM_BASE*>& Of( JSON_SETTINGS& aSettings ) { return aSettings.*( &PARAMS_OF::m_params ); }
};


const std::vector<std::string> NET_PATHS = { "classes", "netclass_patterns", "net_colors", "net_chain_classes" };
const std::vector<std::string> TEXT_VAR_PATHS = { "text_variables" };


/// The net settings' paths that decide the nets' classes (a change clears the classes cached per net, as
/// PANEL_SETUP_NETCLASSES' does): all but the nets' colors
bool netClassPath( const std::string& aPath )
{
    return aPath != "net_colors";
}


/// A net's color in one of the three forms ("#rrggbb", "rgb(r, g, b)", "rgba(r, g, b, a)") into @a aColor: a
/// color's name would go to wxWidgets' colour database, so only these. False when it is not one.
bool netColor( const json& aValue, KIGFX::COLOR4D& aColor )
{
    const std::string text = aValue.is_string() ? aValue.get<std::string>() : "";
    const bool        form = text.rfind( "#", 0 ) == 0 || text.rfind( "rgb(", 0 ) == 0 || text.rfind( "rgba(", 0 ) == 0;

    return form && aColor.SetFromWxString( wxString::FromUTF8( text ) );
}


JSON_SETTINGS& ownerOf( PROJECT& aProject, const std::string& aKiid )
{
    if( aKiid == SHAREDCOPPER::NET_SETTINGS_KIID )
        return *aProject.GetProjectFile().NetSettings();

    return aProject.GetProjectFile();
}


/// KiCad stores the net classes as a list (Default first, then by name); the state keys them by name
json classesToState( const json& aList )
{
    json out = json::object();

    if( !aList.is_array() )
        return out;

    for( const json& nc : aList )
    {
        if( nc.is_object() && nc.contains( "name" ) && nc["name"].is_string() )
            out[nc["name"].get<std::string>()] = nc;
    }

    return out;
}


json classesFromState( const json& aClasses )
{
    json out = json::array();

    if( !aClasses.is_object() )
        return out;

    if( aClasses.contains( std::string( NETCLASS::Default ) ) )
        out.push_back( aClasses[std::string( NETCLASS::Default )] );

    for( const auto& [name, nc] : aClasses.items() )
    {
        if( name != std::string( NETCLASS::Default ) )
            out.push_back( nc );
    }

    return out;
}


json toState( const std::string& aKiid, json aJson )
{
    if( aKiid == SHAREDCOPPER::NET_SETTINGS_KIID && aJson.contains( "classes" ) )
        aJson["classes"] = classesToState( aJson["classes"] );

    return aJson;
}


json fromState( const std::string& aKiid, json aState )
{
    if( aKiid == SHAREDCOPPER::NET_SETTINGS_KIID && aState.contains( "classes" ) )
        aState["classes"] = classesFromState( aState["classes"] );

    return aState;
}

} // namespace


PARAM_BASE* SHAREDCOPPER::SettingsParam( JSON_SETTINGS& aSettings, const std::string& aPath )
{
    for( PARAM_BASE* param : PARAMS_OF::Of( aSettings ) )
    {
        if( param->GetJsonPath() == aPath )
            return param;
    }

    return nullptr;
}


json::json_pointer SHAREDCOPPER::SettingsPointer( const std::string& aPath )
{
    std::string p = "/";

    for( char c : aPath )
        p += c == '.' ? '/' : c;

    return json::json_pointer( p );
}


json SHAREDCOPPER::SettingsParamsJson( JSON_SETTINGS& aSettings, const std::vector<std::string>& aPaths )
{
    json out = json::object();

    for( const std::string& path : aPaths )
    {
        PARAM_BASE* param = SettingsParam( aSettings, path );

        if( !param )
            continue;

        param->Store( &aSettings );

        if( std::optional<json> v = aSettings.GetJson( path ) )
            out[SettingsPointer( path )] = *v;
    }

    return out;
}


std::set<std::string> SHAREDCOPPER::SettingsParamsSet( JSON_SETTINGS& aSettings, const std::vector<std::string>& aPaths,
                                                       const json& aState )
{
    json                  now = SettingsParamsJson( aSettings, aPaths );
    std::set<std::string> changed;

    for( const std::string& path : aPaths )
    {
        json::json_pointer ptr = SettingsPointer( path );
        PARAM_BASE*        param = SettingsParam( aSettings, path );

        if( !param || !aState.contains( ptr ) || ( now.contains( ptr ) && now[ptr] == aState[ptr] ) )
            continue;

        aSettings.Set( path, aState[ptr] );
        param->Load( aSettings, false );
        changed.insert( path );
    }

    return changed;
}


bool SHAREDCOPPER::ProjectPieceIs( const std::string& aKiid )
{
    return aKiid == NET_SETTINGS_KIID || aKiid == TEXT_VARIABLES_KIID;
}


const char* SHAREDCOPPER::ProjectPieceType( const std::string& aKiid )
{
    return aKiid == NET_SETTINGS_KIID ? "NET_SETTINGS" : "TEXT_VARIABLES";
}


const std::vector<std::string>& SHAREDCOPPER::ProjectPiecePaths( const std::string& aKiid )
{
    return aKiid == NET_SETTINGS_KIID ? NET_PATHS : TEXT_VAR_PATHS;
}


json SHAREDCOPPER::ProjectPieceJson( PROJECT& aProject, const std::string& aKiid )
{
    return toState( aKiid, SettingsParamsJson( ownerOf( aProject, aKiid ), ProjectPiecePaths( aKiid ) ) );
}


json SHAREDCOPPER::ProjectPieceDefault( const std::string& aKiid )
{
    if( aKiid == TEXT_VARIABLES_KIID )
        return json{ { "text_variables", json::object() } };

    // NET_SETTINGS with no file (a project file without "net_settings"): the Default class only
    static std::unique_ptr<NET_SETTINGS> dflt;

    if( !dflt )
    {
        dflt = std::make_unique<NET_SETTINGS>( nullptr, "" );
        dflt->ResetToDefaults();
    }

    return toState( aKiid, SettingsParamsJson( *dflt, NET_PATHS ) );
}


std::set<std::string> SHAREDCOPPER::ProjectPieceSet( PROJECT& aProject, const std::string& aKiid, const json& aState )
{
    JSON_SETTINGS&        owner = ownerOf( aProject, aKiid );
    std::set<std::string> changed = SettingsParamsSet( owner, ProjectPiecePaths( aKiid ), fromState( aKiid, aState ) );

    // (a net's color alone is the canvas's: the viewers load it, ViewerProjectSettingsChanged())
    if( aKiid == NET_SETTINGS_KIID && std::any_of( changed.begin(), changed.end(), netClassPath ) )
    {
        // PANEL_SETUP_NETCLASSES::TransferDataFromWindow(): the effective classes are cached per net
        static_cast<NET_SETTINGS&>( owner ).ClearAllCaches();
        aProject.IncrementNetclassesTicker();
    }

    if( !changed.empty() && aKiid == TEXT_VARIABLES_KIID )
        aProject.IncrementTextVarsTicker();

    return changed;
}


void SHAREDCOPPER::ProjectPiecesStoreToProjectFile( PROJECT& aProject )
{
    PROJECT_FILE&                 pro = aProject.GetProjectFile();
    std::shared_ptr<NET_SETTINGS> net = pro.NetSettings();

    if( !net )
        return;

    json now = SettingsParamsJson( *net, NET_PATHS );

    for( const std::string& path : NET_PATHS )
    {
        json::json_pointer ptr = SettingsPointer( path );

        if( now.contains( ptr ) )
            pro.Set( "net_settings." + path, now[ptr] );
    }
}


std::string SHAREDCOPPER::ProjectPieceCheck( const std::string& aKiid, const json& aState, std::string* aInvalid )
{
    if( aKiid == TEXT_VARIABLES_KIID )
    {
        // PANEL_TEXT_VARIABLES::TransferDataFromWindow()
        json::json_pointer ptr( "/text_variables" );

        if( !aState.contains( ptr ) || !aState[ptr].is_object() )
        {
            *aInvalid = ptr.to_string();
            return "Text variables are a list of names and values.";
        }

        for( const auto& [name, value] : aState[ptr].items() )
        {
            if( name.empty() )
            {
                *aInvalid = ptr.to_string() + "/";
                return "Variable name cannot be empty.";
            }

            if( !value.is_string() )
            {
                *aInvalid = ( ptr / name ).to_string();
                return "A text variable's value is text.";
            }
        }

        return "";
    }

    // PANEL_SETUP_NETCLASSES::Validate(): every class named, names unique (case aside), the Default kept
    json::json_pointer ptr( "/classes" );

    if( aState.contains( ptr ) )
    {
        const json& classes = aState[ptr];

        if( !classes.is_object() )
        {
            *aInvalid = ptr.to_string();
            return "The net classes are a list.";
        }

        if( !classes.contains( std::string( NETCLASS::Default ) ) )
        {
            *aInvalid = ( ptr / std::string( NETCLASS::Default ) ).to_string();
            return "The default net class is required.";
        }

        std::vector<wxString> seen;

        for( const auto& [key, nc] : classes.items() )
        {
            wxString name = wxString::FromUTF8( key );
            wxString trimmed = name;
            trimmed.Trim( true ).Trim( false );

            if( trimmed.IsEmpty() )
            {
                *aInvalid = ( ptr / key ).to_string();
                return "Netclass must have a name.";
            }

            if( !nc.is_object() || nc.value( "name", "" ) != key )
            {
                *aInvalid = ( ptr / key ).to_string();
                return "A net class's key is its name.";
            }

            for( const wxString& other : seen )
            {
                if( other.CmpNoCase( name ) == 0 )
                {
                    *aInvalid = ( ptr / key ).to_string();
                    return "Netclass name already in use.";
                }
            }

            seen.push_back( name );

            // The Default's sizes can't be left unset (its grid cells aren't nullable: setNetclassRowNullableEditors()),
            // and NET_SETTINGS would load a Default without them
            if( key == NETCLASS::Default )
            {
                static const std::pair<const char*, const char*> required[] = {
                    { "clearance", "Clearance" },        { "track_width", "Track Width" },
                    { "via_diameter", "Via Size" },      { "via_drill", "Via Hole" },
                    { "microvia_diameter", "uVia Size" }, { "microvia_drill", "uVia Hole" },
                    { "diff_pair_width", "DP Width" },   { "diff_pair_gap", "DP Gap" },
                    { "wire_width", "Wire Thickness" },  { "bus_width", "Bus Thickness" },
                };

                for( const auto& [param, label] : required )
                {
                    if( !nc.contains( param ) || !nc[param].is_number() || nc[param].get<double>() < 0 )
                    {
                        *aInvalid = ( ptr / key / param ).to_string();
                        return std::string( label ) + " is required for the Default net class.";
                    }
                }
            }

            // validateNetclassClearance(): KiCad clips a clearance over 500 mm (overflows otherwise)
            if( nc.contains( "clearance" ) && nc["clearance"].is_number() && nc["clearance"].get<double>() > 500.0 )
            {
                *aInvalid = ( ptr / key / "clearance" ).to_string();
                return "Clearance was too large.";
            }
        }
    }

    json::json_pointer patterns( "/netclass_patterns" );

    if( aState.contains( patterns ) )
    {
        const json& list = aState[patterns];

        if( !list.is_array() )
        {
            *aInvalid = patterns.to_string();
            return "The net class assignments are a list.";
        }

        for( size_t i = 0; i < list.size(); i++ )
        {
            const json& p = list[i];

            if( !p.is_object() || !p.contains( "pattern" ) || !p["pattern"].is_string() || !p.contains( "netclass" )
                || !p["netclass"].is_string() )
            {
                *aInvalid = patterns.to_string() + "/" + std::to_string( i );
                return "A net class assignment is a pattern and a net class.";
            }
        }
    }

    // The Net Inspector's Set Net Color... (APPEARANCE_CONTROLS: a color for a net by name; KiCad reads each with
    // COLOR4D's from_json, which takes a string wxColour parses)
    json::json_pointer colors( "/net_colors" );

    if( aState.contains( colors ) )
    {
        if( !aState[colors].is_object() )
        {
            *aInvalid = colors.to_string();
            return "The net colors are a list of net names and colors.";
        }

        for( const auto& [net, color] : aState[colors].items() )
        {
            KIGFX::COLOR4D parsed;

            if( net.empty() )
            {
                *aInvalid = colors.to_string() + "/";
                return "A net color names a net.";
            }

            if( !netColor( color, parsed ) )
            {
                *aInvalid = ( colors / net ).to_string();
                return "A net color is a color: #rrggbb, rgb(r, g, b) or rgba(r, g, b, a).";
            }
        }
    }

    json::json_pointer chains( "/net_chain_classes" );

    if( aState.contains( chains ) )
    {
        if( !aState[chains].is_object() )
        {
            *aInvalid = chains.to_string();
            return "The net chain classes are a list.";
        }

        for( const auto& [chain, cls] : aState[chains].items() )
        {
            if( !cls.is_string() )
            {
                *aInvalid = ( chains / chain ).to_string();
                return "A net chain's class is a name.";
            }
        }
    }

    return "";
}


void SHAREDCOPPER::ProjectPieceNormalize( const std::string& aKiid, json& aState )
{
    json::json_pointer colors( "/net_colors" );

    if( aKiid != NET_SETTINGS_KIID || !aState.contains( colors ) || !aState[colors].is_object() )
        return;

    // KiCad's own form of each color (COLOR4D's to_json: ToCSSString()), as the file holds it after a save
    for( auto& [net, color] : aState[colors].items() )
    {
        KIGFX::COLOR4D parsed;

        if( netColor( color, parsed ) )
            color = parsed.ToCSSString().ToStdString();
    }
}


std::optional<json> SHAREDCOPPER::MergeJsonProps( json aNow, const json& aTheirs, const std::vector<std::string>& aProps )
{
    if( !aNow.is_object() || !aTheirs.is_object() )
        return std::nullopt;

    for( const std::string& prop : aProps )
    {
        json::json_pointer ptr;

        try
        {
            ptr = json::json_pointer( prop );
        }
        catch( const std::exception& )
        {
            return std::nullopt;
        }

        if( ptr.empty() )
            return std::nullopt;

        if( aTheirs.contains( ptr ) )
        {
            aNow[ptr] = aTheirs[ptr];
        }
        else if( aNow.contains( ptr ) )
        {
            json& parent = aNow[ptr.parent_pointer()];

            if( parent.is_object() )
                parent.erase( ptr.back() );
        }
    }

    return aNow;
}
