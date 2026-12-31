/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper's canvas color themes (see color_themes.h).
 */

#include "color_themes.h"

#include <gal/color4d.h>
#include <layer_ids.h>
#include <pgm_base.h>
#include <settings/color_settings.h>
#include <settings/settings_manager.h>

#include <nlohmann/json.hpp>
#include <wx/ffile.h>
#include <wx/filename.h>

#include <map>
#include <memory>
#include <utility>
#include <vector>

using KIGFX::COLOR4D;

namespace
{
inline COLOR4D rgba( int aR, int aG, int aB, double aA = 1.0 )
{
    return COLOR4D( aR / 255.0, aG / 255.0, aB / 255.0, aA );
}


COLOR_SETTINGS* buildPcbLightTheme()
{
    COLOR_SETTINGS* base = ::GetColorSettings( DEFAULT_THEME );
    static std::unique_ptr<COLOR_SETTINGS> s_theme;

    if( !s_theme )
    {
        s_theme = std::make_unique<COLOR_SETTINGS>( *base );
        s_theme->SetName( wxS( "SharedCopper PCB Light" ) );

        // Brightfield drafting canvas (#f6f6f3) with high-contrast copper, silkscreen, and aids
        const std::vector<std::pair<int, COLOR4D>> overrides = {
            { LAYER_PCB_BACKGROUND,      rgba( 246, 246, 243, 1.0 ) },
            { LAYER_GRID,                rgba( 192, 196, 202, 1.0 ) },
            { LAYER_GRID_AXES,           rgba( 110, 120, 138, 1.0 ) },
            { LAYER_CURSOR,              rgba( 24,  28,  36,  1.0 ) },
            { LAYER_AUX_ITEMS,           rgba( 28,  32,  42,  1.0 ) },
            { LAYER_DRAWINGSHEET,        rgba( 148, 42,  92,  1.0 ) },
            { LAYER_PAGE_LIMITS,         rgba( 160, 164, 172, 1.0 ) },
            { LAYER_BOARD_OUTLINE_AREA,  rgba( 130, 136, 146, 0.22 ) },
            { LAYER_RATSNEST,            rgba( 0,   112, 184, 0.62 ) },
            { LAYER_SELECT_OVERLAY,      rgba( 0,   148, 56,  1.0 ) },
            { LAYER_ANCHOR,              rgba( 176, 24,  156, 1.0 ) },
            { LAYER_POINTS,              rgba( 176, 24,  156, 1.0 ) },
            { LAYER_LOCKED_ITEM_SHADOW,  rgba( 176, 24,  156, 0.45 ) },
            { LAYER_CONFLICTS_SHADOW,    rgba( 216, 16,  24,  0.55 ) },
            { LAYER_CONSTRAINT_SHADOW,   rgba( 28,  104, 196, 0.45 ) },
            { LAYER_CONSTRAINT_UNDER,    rgba( 176, 86,  0,   0.92 ) },
            { LAYER_CONSTRAINT_WELL,     rgba( 24,  138, 52,  0.92 ) },
            { LAYER_CONSTRAINT_OVER,     rgba( 204, 28,  28,  0.92 ) },
            { LAYER_DRC_ERROR,           rgba( 204, 32,  48,  0.85 ) },
            { LAYER_DRC_WARNING,         rgba( 184, 122, 0,   0.85 ) },
            { LAYER_DRC_EXCLUSION,       rgba( 96,  102, 112, 0.80 ) },
            { LAYER_DRC_HIGHLIGHTED,     rgba( 188, 0,   188, 1.0 ) },
            { LAYER_PAD_PLATEDHOLES,     rgba( 158, 116, 16,  1.0 ) },
            { LAYER_NON_PLATEDHOLES,     rgba( 0,   138, 154, 1.0 ) },
            { LAYER_VIA_HOLES,           rgba( 158, 116, 16,  1.0 ) },
            { LAYER_VIA_HOLEWALLS,       rgba( 72,  78,  88,  1.0 ) },
            { LAYER_VIA_STITCHING,       rgba( 0,   138, 114, 1.0 ) },
            { LAYER_SUBGRIDS,            rgba( 156, 134, 0,   1.0 ) },
            // Light label stays white so dark copper gets white net names and bright copper inverts to dark
            { NETNAMES_LAYER_ID_START,   rgba( 255, 255, 255, 0.88 ) },
            { LAYER_PAD_NETNAMES,        rgba( 255, 255, 255, 0.92 ) },
            { LAYER_VIA_NETNAMES,        rgba( 248, 248, 248, 0.92 ) },

            // Copper layers: deeper drafting hues preserving KiCad's color identity on bright paper
            { F_Cu,                      rgba( 194, 42,  42,  1.0 ) },
            { B_Cu,                      rgba( 38,  94,  178, 1.0 ) },
            { In1_Cu,                    rgba( 46,  138, 62,  1.0 ) },
            { In2_Cu,                    rgba( 192, 102, 20,  1.0 ) },
            { In3_Cu,                    rgba( 0,   136, 146, 1.0 ) },
            { In4_Cu,                    rgba( 176, 54,  104, 1.0 ) },
            { In5_Cu,                    rgba( 106, 98,  158, 1.0 ) },
            { In6_Cu,                    rgba( 0,   142, 168, 1.0 ) },
            { In7_Cu,                    rgba( 176, 96,  80,  1.0 ) },
            { In8_Cu,                    rgba( 158, 138, 20,  1.0 ) },
            { In9_Cu,                    rgba( 64,  142, 58,  1.0 ) },
            { In10_Cu,                   rgba( 200, 88,  22,  1.0 ) },
            { In11_Cu,                   rgba( 28,  132, 184, 1.0 ) },
            { In12_Cu,                   rgba( 196, 54,  90,  1.0 ) },

            // Technical and documentation layers
            { F_SilkS,                   rgba( 132, 104, 12,  1.0 ) },
            { B_SilkS,                   rgba( 148, 76,  98,  1.0 ) },
            { Edge_Cuts,                 rgba( 32,  36,  44,  1.0 ) },
            { Margin,                    rgba( 176, 24,  156, 1.0 ) },
            { F_CrtYd,                   rgba( 168, 32,  148, 1.0 ) },
            { B_CrtYd,                   rgba( 0,   134, 160, 1.0 ) },
            { F_Fab,                     rgba( 96,  102, 112, 1.0 ) },
            { B_Fab,                     rgba( 72,  78,  124, 1.0 ) },
            { F_Mask,                    rgba( 148, 44,  192, 0.35 ) },
            { B_Mask,                    rgba( 0,   156, 148, 0.35 ) },
            { F_Paste,                   rgba( 136, 108, 100, 0.85 ) },
            { B_Paste,                   rgba( 0,   134, 138, 0.85 ) },
            { F_Adhes,                   rgba( 132, 0,   132, 1.0 ) },
            { B_Adhes,                   rgba( 0,   48,  156, 1.0 ) },
            { Dwgs_User,                 rgba( 92,  98,  108, 1.0 ) },
            { Cmts_User,                 rgba( 46,  102, 174, 1.0 ) },
            { Eco1_User,                 rgba( 46,  128, 114, 1.0 ) },
            { Eco2_User,                 rgba( 150, 126, 22,  1.0 ) },
        };

        for( const auto& [layer, color] : overrides )
            s_theme->SetColor( layer, color );

        // Higher inner copper layers (In13_Cu..In30_Cu)
        const std::vector<COLOR4D> innerLoop = {
            rgba( 106, 98,  158, 1.0 ),
            rgba( 0,   142, 168, 1.0 ),
            rgba( 176, 96,  80,  1.0 ),
            rgba( 158, 138, 20,  1.0 ),
            rgba( 200, 88,  22,  1.0 ),
            rgba( 28,  132, 184, 1.0 ),
            rgba( 196, 54,  90,  1.0 ),
        };

        for( int layer = In13_Cu; layer <= In30_Cu; ++layer )
            s_theme->SetColor( layer, innerLoop[( layer - In13_Cu ) % innerLoop.size()] );

        // User_1..User_45
        const std::vector<COLOR4D> userLoop = {
            rgba( 92,  98,  108, 1.0 ),
            rgba( 46,  102, 174, 1.0 ),
            rgba( 46,  128, 114, 1.0 ),
            rgba( 150, 126, 22,  1.0 ),
        };

        for( int layer = User_1; layer <= User_45; ++layer )
            s_theme->SetColor( layer, userLoop[( layer - User_1 ) % userLoop.size()] );
    }

    return s_theme.get();
}


COLOR_SETTINGS* buildSchDarkTheme()
{
    COLOR_SETTINGS* base = ::GetColorSettings( DEFAULT_THEME );
    static std::unique_ptr<COLOR_SETTINGS> s_theme;

    if( !s_theme )
    {
        s_theme = std::make_unique<COLOR_SETTINGS>( *base );
        s_theme->SetName( wxS( "SharedCopper Schematic Dark" ) );

        // Darkfield schematic canvas (#12161c) preserving KiCad's semantic color roles
        const std::vector<std::pair<int, COLOR4D>> overrides = {
            { LAYER_SCHEMATIC_BACKGROUND,   rgba( 18,  22,  28,  1.0 ) },
            { LAYER_DEVICE_BACKGROUND,      rgba( 40,  38,  30,  1.0 ) },
            { LAYER_DEVICE,                 rgba( 228, 104, 104, 1.0 ) },
            { LAYER_PIN,                    rgba( 228, 104, 104, 1.0 ) },
            { LAYER_PINNAM,                 rgba( 102, 206, 206, 1.0 ) },
            { LAYER_PINNUM,                 rgba( 240, 132, 124, 1.0 ) },
            { LAYER_WIRE,                   rgba( 88,  204, 116, 1.0 ) },
            { LAYER_JUNCTION,               rgba( 88,  204, 116, 1.0 ) },
            { LAYER_BUS,                    rgba( 104, 164, 248, 1.0 ) },
            { LAYER_BUS_JUNCTION,           rgba( 104, 164, 248, 1.0 ) },
            { LAYER_REFERENCEPART,          rgba( 104, 212, 212, 1.0 ) },
            { LAYER_VALUEPART,              rgba( 124, 204, 218, 1.0 ) },
            { LAYER_FIELDS,                 rgba( 206, 134, 224, 1.0 ) },
            { LAYER_LOCLABEL,               rgba( 232, 236, 242, 1.0 ) },
            { LAYER_GLOBLABEL,              rgba( 236, 116, 108, 1.0 ) },
            { LAYER_HIERLABEL,              rgba( 224, 180, 92,  1.0 ) },
            { LAYER_NETCLASS_REFS,          rgba( 176, 184, 196, 1.0 ) },
            { LAYER_NOCONNECT,              rgba( 116, 168, 248, 1.0 ) },
            { LAYER_NOTES,                  rgba( 130, 176, 248, 1.0 ) },
            { LAYER_PRIVATE_NOTES,          rgba( 158, 164, 255, 1.0 ) },
            { LAYER_NOTES_BACKGROUND,       rgba( 0,   0,   0,   0.0 ) },
            { LAYER_SHEET,                  rgba( 220, 108, 128, 1.0 ) },
            { LAYER_SHEET_BACKGROUND,       rgba( 0,   0,   0,   0.0 ) },
            { LAYER_SHEETFILENAME,          rgba( 224, 180, 92,  1.0 ) },
            { LAYER_SHEETFIELDS,            rgba( 206, 134, 224, 1.0 ) },
            { LAYER_SHEETLABEL,             rgba( 104, 212, 212, 1.0 ) },
            { LAYER_SHEETNAME,              rgba( 104, 212, 212, 1.0 ) },
            { LAYER_SCHEMATIC_DRAWINGSHEET, rgba( 196, 98,  104, 1.0 ) },
            { LAYER_SCHEMATIC_PAGE_LIMITS,  rgba( 74,  82,  96,  1.0 ) },
            { LAYER_SCHEMATIC_GRID,         rgba( 58,  66,  78,  1.0 ) },
            { LAYER_SCHEMATIC_GRID_AXES,    rgba( 84,  120, 186, 1.0 ) },
            { LAYER_SCHEMATIC_CURSOR,       rgba( 236, 240, 246, 1.0 ) },
            { LAYER_SCHEMATIC_AUX_ITEMS,    rgba( 226, 232, 240, 1.0 ) },
            { LAYER_SCHEMATIC_ANCHOR,       rgba( 110, 168, 255, 1.0 ) },
            { LAYER_HOVERED,                rgba( 110, 168, 255, 1.0 ) },
            { LAYER_BRIGHTENED,             rgba( 255, 102, 255, 1.0 ) },
            { LAYER_SELECTION_SHADOWS,      COLOR4D( 0.35, 0.65, 1.0, 0.65 ) },
            { LAYER_HIDDEN,                 rgba( 108, 116, 128, 1.0 ) },
            { LAYER_DNP_MARKER,             rgba( 242, 86,  86,  0.90 ) },
            { LAYER_EXCLUDED_FROM_SIM,      rgba( 116, 124, 136, 0.90 ) },
            { LAYER_ERC_ERR,                rgba( 245, 84,  88,  0.85 ) },
            { LAYER_ERC_WARN,               rgba( 238, 184, 58,  0.85 ) },
            { LAYER_ERC_EXCLUSION,          rgba( 128, 136, 148, 0.80 ) },
            { LAYER_DRAG_NET_COLLISION,     rgba( 245, 84,  88,  0.85 ) },
            { LAYER_RULE_AREAS,             rgba( 240, 96,  96,  1.0 ) },
            { LAYER_OP_VOLTAGES,            rgba( 224, 128, 178, 1.0 ) },
            { LAYER_OP_CURRENTS,            rgba( 245, 108, 108, 1.0 ) },
        };

        for( const auto& [layer, color] : overrides )
            s_theme->SetColor( layer, color );
    }

    return s_theme.get();
}
/// The themes AddColorTheme() has taken, by name
std::map<std::string, std::unique_ptr<COLOR_SETTINGS>>& ownThemes()
{
    static std::map<std::string, std::unique_ptr<COLOR_SETTINGS>> s_themes;
    return s_themes;
}


COLOR_SETTINGS* ownTheme( const std::string& aTheme )
{
    auto it = ownThemes().find( aTheme );
    return it == ownThemes().end() ? nullptr : it->second.get();
}


/// The color theme of a KiCad theme file's text, or null with why
std::unique_ptr<COLOR_SETTINGS> readTheme( const std::string& aJson, std::string* aError )
{
    if( !nlohmann::json::parse( aJson, nullptr, false ).is_object() )
    {
        *aError = "the color theme isn't valid JSON";
        return nullptr;
    }

    // KiCad's own reader, which brings older versions up to date, takes a file
    static int s_serial = 0;
    wxFileName file( wxFileName::GetTempDir(), wxString::Format( wxS( "theme-%d" ), ++s_serial ), wxS( "json" ) );

    {
        wxFFile out( file.GetFullPath(), wxS( "wb" ) );

        if( !out.IsOpened() || out.Write( aJson.data(), aJson.size() ) != aJson.size() )
        {
            *aError = "the color theme can't be stored";
            return nullptr;
        }
    }

    wxFileName base( file );
    base.ClearExt();
    auto       theme = std::make_unique<COLOR_SETTINGS>( base.GetFullPath(), true );
    const bool read = theme->LoadFromFile();
    wxRemoveFile( file.GetFullPath() );

    if( !read )
    {
        *aError = "the color theme can't be read";
        return nullptr;
    }

    return theme;
}
} // namespace


COLOR_SETTINGS* SHAREDCOPPER::PcbColorSettings( const std::string& aTheme )
{
    if( COLOR_SETTINGS* own = ownTheme( aTheme ) )
        return own;

    return aTheme == "light" ? buildPcbLightTheme() : ::GetColorSettings( DEFAULT_THEME );
}


COLOR_SETTINGS* SHAREDCOPPER::SchColorSettings( const std::string& aTheme )
{
    if( COLOR_SETTINGS* own = ownTheme( aTheme ) )
        return own;

    return aTheme == "dark" ? buildSchDarkTheme() : ::GetColorSettings( DEFAULT_THEME );
}


bool SHAREDCOPPER::IsLightPcbTheme( const std::string& aTheme )
{
    return PcbColorSettings( aTheme )->GetColor( LAYER_PCB_BACKGROUND ).GetBrightness() > 0.5;
}


std::string SHAREDCOPPER::AddColorTheme( const std::string& aId, const std::string& aJson )
{
    if( aId.empty() || aId.find_first_not_of( "abcdefghijklmnopqrstuvwxyz0123456789-" ) != std::string::npos )
        return "a theme's id is letters, digits, and dashes";

    const std::string name = "own:" + aId;

    if( ownThemes().count( name ) )
        return "";

    std::string                     error;
    std::unique_ptr<COLOR_SETTINGS> theme = readTheme( aJson, &error );

    if( theme )
        ownThemes()[name] = std::move( theme );

    return error;
}


std::string SHAREDCOPPER::PlotThemeName( const std::string& aTheme, const std::string& aColors, bool aSchematic, std::string* aError )
{
    std::unique_ptr<COLOR_SETTINGS> read;
    const COLOR_SETTINGS*           from = nullptr;

    if( !aColors.empty() )
    {
        read = readTheme( aColors, aError );
        from = read.get();

        if( !from )
            return "";
    }
    else if( aTheme == "light" || aTheme == "dark" )
    {
        from = aSchematic ? SchColorSettings( aTheme ) : PcbColorSettings( aTheme );
    }
    else
    {
        return aTheme;
    }

    // (One name for them all: a job reads it before the next one starts)
    const wxString  name = wxS( "sharedcopper-plot" );
    COLOR_SETTINGS* theme = Pgm().GetSettingsManager().AddNewColorSettings( name );
    *theme = *from;
    theme->SetFilename( name );
    return "sharedcopper-plot";
}
