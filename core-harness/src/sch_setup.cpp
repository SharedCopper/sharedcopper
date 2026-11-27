/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb: Schematic Setup's pages as project-settings ops (see sch_setup.h). The parameters are
 * KiCad's own PARAM objects of SCHEMATIC_SETTINGS, ERC_SETTINGS and PROJECT_FILE; the checks are the
 * panels' (PANEL_SETUP_FORMATTING's connection grid binder, PANEL_TEMPLATE_FIELDNAMES'
 * TransferDataFromWindow(), the parameters' own ranges). Derived from KiCad sources (Copyright The
 * KiCad Developers, GPL-3.0-or-later). Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sch_setup.h"
#include "sch_collab.h"
#include "sch_project_items.h"
#include "sch_symbol_edits.h"
#include "sch_viewer.h"
#include "schematic.h"

#include <erc/erc.h>
#include <erc/erc_item.h>
#include <erc/erc_settings.h>
#include <pin_type.h>
#include <project.h>
#include <project/project_file.h>
#include <sch_sheet_path.h>
#include <schematic.h>
#include <schematic_settings.h>
#include <settings/json_settings.h>
#include <settings/parameters.h>
#include <template_fieldnames.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cmath>
#include <set>

using json = nlohmann::json;

namespace
{

enum class OWNER
{
    SCHEMATIC_SETTINGS, ///< nested at "schematic" in the project file
    ERC_SETTINGS,       ///< nested at "erc"
    PROJECT_FILE        ///< the project file's own parameters
};

struct PIECE
{
    const char*              kiid;
    const char*              type;
    OWNER                    owner;
    std::vector<std::string> paths; ///< the parameters' JSON paths in their owner ("a.b")
};


const std::vector<PIECE>& pieces()
{
    static const std::vector<PIECE> all = {
        { KICADWEB::FORMATTING_KIID, "SCHEMATIC_FORMATTING", OWNER::SCHEMATIC_SETTINGS,
          { "drawing.default_text_size", "drawing.overbar_offset_ratio", "drawing.text_offset_ratio",
            "drawing.label_size_ratio", "drawing.default_line_thickness", "drawing.pin_symbol_size",
            "drawing.show_dnp_markers", "drawing.junction_size_choice", "drawing.hop_over_size_choice",
            "connection_grid_size", "drawing.intersheets_ref_show", "drawing.intersheets_ref_own_page",
            "drawing.intersheets_ref_short", "drawing.intersheets_ref_prefix", "drawing.intersheets_ref_suffix",
            "drawing.dashed_lines_dash_length_ratio", "drawing.dashed_lines_gap_length_ratio",
            "drawing.operating_point_overlay_v_precision", "drawing.operating_point_overlay_v_range",
            "drawing.operating_point_overlay_i_precision", "drawing.operating_point_overlay_i_range" } },
        { KICADWEB::ANNOTATION_KIID, "ANNOTATION", OWNER::SCHEMATIC_SETTINGS,
          { "subpart_id_separator", "subpart_first_id", "annotation.sort_order", "annotation.method",
            "annotate_start_num", "reuse_designators", "annotation.reused_sheet_suffixes",
            "annotation.increment_pasted_suffix" } },
        { KICADWEB::FIELD_TEMPLATES_KIID, "TEMPLATE_FIELDNAMES", OWNER::PROJECT_FILE,
          { "schematic.drawing.field_names" } },
        { KICADWEB::ERC_SEVERITIES_KIID, "ERC_SEVERITIES", OWNER::ERC_SETTINGS, { "rule_severities" } },
        { KICADWEB::SYMBOL_PARITY_KIID, "SYMBOL_PARITY", OWNER::SCHEMATIC_SETTINGS,
          { "compare_symbols.missing_fields", "compare_symbols.extra_fields", "compare_symbols.field_texts",
            "compare_symbols.field_visibilities", "compare_symbols.field_styles",
            "compare_symbols.field_positions", "compare_symbols.pin_name_number_visibilities",
            "compare_symbols.pin_alt_function_definitions", "compare_symbols.exclude_from_board_flags",
            "compare_symbols.dnp_flags", "compare_symbols.exclude_from_bom_flags",
            "compare_symbols.exclude_from_position_file_flags" } },
        { KICADWEB::PIN_MAP_KIID, "ERC_PIN_MAP", OWNER::ERC_SETTINGS, { "pin_map" } },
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


/// JSON_SETTINGS keeps its parameters protected; a pointer to member through a derived class reads them
struct PARAMS_OF : JSON_SETTINGS
{
    static std::vector<PARAM_BASE*>& Of( JSON_SETTINGS& aSettings ) { return aSettings.*( &PARAMS_OF::m_params ); }
};


PARAM_BASE* paramOf( JSON_SETTINGS& aSettings, const std::string& aPath )
{
    for( PARAM_BASE* param : PARAMS_OF::Of( aSettings ) )
    {
        if( param->GetJsonPath() == aPath )
            return param;
    }

    return nullptr;
}


JSON_SETTINGS& ownerOf( SCHEMATIC& aSch, OWNER aOwner )
{
    switch( aOwner )
    {
    case OWNER::SCHEMATIC_SETTINGS: return aSch.Settings();
    case OWNER::ERC_SETTINGS: return aSch.ErcSettings();
    default: return aSch.Project().GetProjectFile();
    }
}


/// KiCad's defaults: settings objects with no file (as the panels' Reset to Defaults make them), every
/// parameter set to its default as a load of a file without it does (a lambda's setter run too)
JSON_SETTINGS* defaultsOf( OWNER aOwner )
{
    static SCHEMATIC_SETTINGS* sch = nullptr;
    static ERC_SETTINGS*       erc = nullptr;

    switch( aOwner )
    {
    case OWNER::SCHEMATIC_SETTINGS:
        if( !sch )
        {
            sch = new SCHEMATIC_SETTINGS( nullptr, "" );
            sch->ResetToDefaults();
        }

        return sch;

    case OWNER::ERC_SETTINGS:
        if( !erc )
        {
            erc = new ERC_SETTINGS( nullptr, "" );
            erc->ResetToDefaults();
        }

        return erc;

    default: return nullptr;
    }
}


json::json_pointer pointerOf( const std::string& aPath )
{
    std::string p = "/";

    for( char c : aPath )
        p += c == '.' ? '/' : c;

    return json::json_pointer( p );
}


/// The piece's parameters as KiCad stores them (each parameter's Store(), then its JSON).
json pieceJson( JSON_SETTINGS& aOwner, const PIECE& aPiece )
{
    json out = json::object();

    for( const std::string& path : aPiece.paths )
    {
        PARAM_BASE* param = paramOf( aOwner, path );

        if( !param )
            continue;

        param->Store( &aOwner );

        if( std::optional<json> v = aOwner.GetJson( path ) )
            out[pointerOf( path )] = *v;
    }

    return out;
}


json defaultJson( const PIECE& aPiece )
{
    if( aPiece.owner == OWNER::PROJECT_FILE )
        return json{ { "schematic", { { "drawing", { { "field_names", json::array() } } } } } };

    return pieceJson( *defaultsOf( aPiece.owner ), aPiece );
}


/// Set the parameters @a aState has (as loading them from the file does); what changed.
std::set<std::string> setPiece( SCHEMATIC& aSch, const PIECE& aPiece, const json& aState )
{
    JSON_SETTINGS&        owner = ownerOf( aSch, aPiece.owner );
    json                  now = pieceJson( owner, aPiece );
    std::set<std::string> changed;

    for( const std::string& path : aPiece.paths )
    {
        json::json_pointer ptr = pointerOf( path );
        PARAM_BASE*        param = paramOf( owner, path );

        if( !param || !aState.contains( ptr ) || ( now.contains( ptr ) && now[ptr] == aState[ptr] ) )
            continue;

        owner.Set( path, aState[ptr] );
        param->Load( owner, false );
        changed.insert( path );
    }

    if( changed.empty() )
        return changed;

    // What eeschema does after the dialog (SCH_EDIT_FRAME::ShowSchematicSetupDialog(),
    // RefreshProjectSettings(), DIALOG_ANNOTATE::storeReusedSheetMode()); the viewers follow in the caller
    if( changed.count( "annotation.reused_sheet_suffixes" ) || changed.count( "subpart_id_separator" )
        || changed.count( "subpart_first_id" ) )
    {
        aSch.RefreshRefSuffixes();
    }

    if( aPiece.owner == OWNER::SCHEMATIC_SETTINGS && std::any_of( changed.begin(), changed.end(),
                                                                  []( const std::string& p )
                                                                  { return p.rfind( "drawing.intersheets_ref", 0 ) == 0; } ) )
    {
        // SCHEMATIC::RecomputeIntersheetRefs() shows or hides the references of the current sheet's
        // global labels (eeschema's frame does the others as it shows them): every sheet in turn, so
        // every copy (each showing its own sheet) ends the same
        SCH_SHEET_PATH current = aSch.CurrentSheet();

        for( const SCH_SHEET_PATH& path : aSch.Hierarchy() )
        {
            aSch.SetCurrentSheet( path );
            aSch.RecomputeIntersheetRefs();
        }

        aSch.SetCurrentSheet( current );
    }

    return changed;
}


/// A state from an op: M10 g's annotation item held only {"reused_sheet_suffixes"}.
json normalized( const PIECE& aPiece, json aState )
{
    if( std::string( aPiece.kiid ) == KICADWEB::ANNOTATION_KIID && aState.is_object()
        && aState.contains( "reused_sheet_suffixes" ) && !aState.contains( "annotation" ) )
    {
        aState["annotation"]["reused_sheet_suffixes"] = aState["reused_sheet_suffixes"];
        aState.erase( "reused_sheet_suffixes" );
    }

    return aState;
}


json errorReply( const std::string& aError, const std::string& aInvalid = "" )
{
    json j = { { "ok", false }, { "error", aError }, { "ops", json::array() } };

    if( !aInvalid.empty() )
        j["invalid"] = aInvalid;

    return j;
}


bool sameValue( const json& a, const json& b )
{
    if( a.is_number() && b.is_number() )
    {
        double x = a.get<double>(), y = b.get<double>();
        return std::fabs( x - y ) <= 1e-9 * std::max( 1.0, std::max( std::fabs( x ), std::fabs( y ) ) );
    }

    return a == b;
}


/// The panels' checks on a page's new state (the parameters' own ranges are checked after the set).
std::string check( const PIECE& aPiece, const json& aState, std::string* aInvalid )
{
    const std::string kiid = aPiece.kiid;

    if( kiid == KICADWEB::FORMATTING_KIID )
    {
        // PANEL_SETUP_FORMATTING::TransferDataFromWindow(): m_connectionGridSize.Validate( 25, 10000, MILS )
        json::json_pointer grid( "/connection_grid_size" );

        if( aState.contains( grid ) )
        {
            if( !aState[grid].is_number() )
            {
                *aInvalid = grid.to_string();
                return "Connection grid must be a number.";
            }

            double mils = aState[grid].get<double>();

            if( mils < MIN_CONNECTION_GRID_MILS )
            {
                *aInvalid = grid.to_string();
                return "Connection grid must be at least " + std::to_string( MIN_CONNECTION_GRID_MILS ) + " mils.";
            }

            if( mils > 10000 )
            {
                *aInvalid = grid.to_string();
                return "Connection grid must be less than 10000 mils.";
            }
        }
    }
    else if( kiid == KICADWEB::FIELD_TEMPLATES_KIID )
    {
        // PANEL_TEMPLATE_FIELDNAMES::TransferDataFromWindow() (white space is the page's question)
        json::json_pointer ptr( "/schematic/drawing/field_names" );
        const json&        fields = aState.contains( ptr ) ? aState[ptr] : json::array();
        std::set<wxString> names;

        if( !fields.is_array() )
        {
            *aInvalid = ptr.to_string();
            return "Field name templates must be a list.";
        }

        for( size_t i = 0; i < fields.size(); i++ )
        {
            const json& f = fields[i];

            if( !f.is_object() || !f.contains( "name" ) || !f["name"].is_string() )
            {
                *aInvalid = ptr.to_string() + "/" + std::to_string( i );
                return "A field name template without a name.";
            }

            wxString name = wxString::FromUTF8( f["name"].get<std::string>() );

            if( name.IsEmpty() )
                continue;

            for( FIELD_T fieldId : MANDATORY_FIELDS )
            {
                if( name.CmpNoCase( GetDefaultFieldName( fieldId, UNTRANSLATED ) ) == 0 )
                {
                    *aInvalid = ptr.to_string() + "/" + std::to_string( i );
                    return "Field name template '" + std::string( name.utf8_str() ) + "' already exists as a mandatory field.";
                }
            }

            if( !names.insert( name ).second )
            {
                *aInvalid = ptr.to_string() + "/" + std::to_string( i );
                return "Field name template '" + std::string( name.utf8_str() ) + "' already exists.";
            }
        }
    }
    else if( kiid == KICADWEB::ERC_SEVERITIES_KIID )
    {
        json::json_pointer ptr( "/rule_severities" );

        if( aState.contains( ptr ) )
        {
            for( const auto& [key, v] : aState[ptr].items() )
            {
                if( !v.is_string() || ( v != "error" && v != "warning" && v != "ignore" ) )
                {
                    *aInvalid = ptr.to_string() + "/" + key;
                    return "A severity is error, warning or ignore.";
                }
            }
        }
    }
    else if( kiid == KICADWEB::PIN_MAP_KIID )
    {
        json::json_pointer ptr( "/pin_map" );

        if( aState.contains( ptr ) )
        {
            const json& map = aState[ptr];
            bool        ok = map.is_array() && map.size() == ELECTRICAL_PINTYPES_TOTAL;

            for( size_t i = 0; ok && i < map.size(); i++ )
            {
                ok = map[i].is_array() && map[i].size() == ELECTRICAL_PINTYPES_TOTAL;

                for( size_t j = 0; ok && j < map[i].size(); j++ )
                    ok = map[i][j].is_number_integer() && map[i][j].get<int>() >= 0 && map[i][j].get<int>() <= 2;
            }

            if( !ok )
            {
                *aInvalid = ptr.to_string();
                return "The pin conflicts map is " + std::to_string( ELECTRICAL_PINTYPES_TOTAL ) + " by "
                       + std::to_string( ELECTRICAL_PINTYPES_TOTAL ) + " of 0 (no error), 1 (warning) or 2 (error).";
            }
        }
    }

    return "";
}


void diffInto( const json& a, const json& b, const json::json_pointer& at, std::vector<std::string>& out )
{
    if( a.is_object() && b.is_object() )
    {
        std::set<std::string> keys;

        for( const auto& [k, v] : a.items() )
            keys.insert( k );

        for( const auto& [k, v] : b.items() )
            keys.insert( k );

        for( const std::string& k : keys )
        {
            if( !a.contains( k ) || !b.contains( k ) )
                out.push_back( ( at / k ).to_string() );
            else
                diffInto( a[k], b[k], at / k, out );
        }
    }
    else if( a != b )
    {
        out.push_back( at.to_string() );
    }
}

} // namespace


std::vector<std::string> KICADWEB::SchSettingsDiff( const json& aBefore, const json& aAfter )
{
    std::vector<std::string> out;
    diffInto( aBefore, aAfter, json::json_pointer(), out );
    return out;
}


std::optional<std::string> KICADWEB::SchProjectItemMergeState( const std::string& aNow, const std::string& aState,
                                                               const std::vector<std::string>& aProps )
{
    json now = json::parse( SchBase64Decode( aNow ), nullptr, false );
    json theirs = json::parse( SchBase64Decode( aState ), nullptr, false );

    if( !now.is_object() || !theirs.is_object() )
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

        if( theirs.contains( ptr ) )
        {
            now[ptr] = theirs[ptr];
        }
        else if( now.contains( ptr ) )
        {
            json& parent = now[ptr.parent_pointer()];

            if( parent.is_object() )
                parent.erase( ptr.back() );
        }
    }

    return SchBase64Encode( now.dump() );
}


bool KICADWEB::SchSetupIsPiece( const std::string& aKiid )
{
    return pieceOf( aKiid ) != nullptr;
}


std::string KICADWEB::SchSetupPieceState( SCHEMATIC& aSch, const std::string& aKiid )
{
    const PIECE* piece = pieceOf( aKiid );
    return piece ? SchBase64Encode( pieceJson( ownerOf( aSch, piece->owner ), *piece ).dump() ) : "";
}


bool KICADWEB::SchSetupPieceSetState( SCHEMATIC& aSch, const std::string& aKiid, const std::string& aState,
                                      std::string* aError )
{
    const PIECE* piece = pieceOf( aKiid );
    json         state = json::parse( SchBase64Decode( aState ), nullptr, false );

    if( !piece || !state.is_object() )
    {
        *aError = aKiid + ": the state is not KiCad's settings JSON";
        return false;
    }

    setPiece( aSch, *piece, normalized( *piece, state ) );
    return true;
}


void KICADWEB::SchSetupStoreToProjectFile( SCHEMATIC& aSch )
{
    PROJECT_FILE& pro = aSch.Project().GetProjectFile();

    for( const PIECE& piece : pieces() )
    {
        if( piece.owner != OWNER::SCHEMATIC_SETTINGS )
            continue; // the ERC settings save themselves whole, the project file's own parameters too

        json now = pieceJson( aSch.Settings(), piece );
        json dflt = defaultJson( piece );

        for( const std::string& path : piece.paths )
        {
            json::json_pointer ptr = pointerOf( path );
            const std::string  key = "schematic." + path;

            if( !now.contains( ptr ) )
                continue;

            if( pro.GetJson( key ) || !dflt.contains( ptr ) || dflt[ptr] != now[ptr] )
                pro.Set( key, now[ptr] );
        }
    }
}


std::string KICADWEB::SchSetup( int aSch )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    json pages = json::object(), defaults = json::object();

    for( const PIECE& piece : pieces() )
    {
        pages[piece.kiid] = pieceJson( ownerOf( *sch, piece.owner ), piece );
        defaults[piece.kiid] = defaultJson( piece );
    }

    // PANEL_SETUP_SEVERITIES' rows: headings (code 0), the items with a message, the pin conflicts
    // map's item last ("From Pin Conflicts Map" / "Ignore")
    json severities = json::array();
    json pinMapRow;

    for( const std::reference_wrapper<RC_ITEM>& ref : ERC_ITEM::GetItemsWithSeverities() )
    {
        const RC_ITEM& item = ref.get();
        std::string    title = std::string( item.GetErrorText( false ).utf8_str() );

        if( item.GetErrorCode() == ERCE_PIN_TO_PIN_WARNING )
        {
            pinMapRow = { { "key", std::string( item.GetSettingsKey().utf8_str() ) }, { "title", title }, { "pinMap", true } };
        }
        else if( item.GetErrorCode() == 0 )
        {
            severities.push_back( { { "key", "" }, { "title", title }, { "heading", true } } );
        }
        else if( !title.empty() )
        {
            severities.push_back( { { "key", std::string( item.GetSettingsKey().utf8_str() ) }, { "title", title } } );
        }
    }

    if( !pinMapRow.is_null() )
        severities.push_back( pinMapRow );

    json pinTypes = json::array();

    for( int i = 0; i < ELECTRICAL_PINTYPES_TOTAL; i++ )
        pinTypes.push_back( std::string( CommentERC_H[i].utf8_str() ) );

    return json{ { "ok", true }, { "pages", pages }, { "defaults", defaults }, { "severities", severities },
                 { "pinTypes", pinTypes } }
            .dump();
}


std::string KICADWEB::SchSetupSet( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    json         in = json::parse( aJson, nullptr, false );
    std::string  kiid = in.is_object() ? in.value( "kiid", "" ) : "";
    const PIECE* piece = pieceOf( kiid );

    if( !piece )
        return errorReply( "no Schematic Setup page '" + kiid + "'" ).dump();

    if( !in.contains( "changes" ) || !in["changes"].is_object() )
        return errorReply( "changes: {\"<JSON pointer>\": value}" ).dump();

    JSON_SETTINGS& owner = ownerOf( *sch, piece->owner );
    json           before = pieceJson( owner, *piece );
    json           want = before;

    for( const auto& [pointer, value] : in["changes"].items() )
    {
        json::json_pointer ptr;

        try
        {
            ptr = json::json_pointer( pointer );
        }
        catch( const std::exception& )
        {
            return errorReply( "not a JSON pointer: " + pointer, pointer ).dump();
        }

        // Only the page's own parameters (or values inside them)
        bool ours = false;

        for( const std::string& path : piece->paths )
        {
            std::string p = pointerOf( path ).to_string();
            ours |= pointer == p || pointer.rfind( p + "/", 0 ) == 0;
        }

        if( !ours )
            return errorReply( pointer + " is not a setting of this page", pointer ).dump();

        want[ptr] = value;
    }

    std::string invalid;
    std::string problem = check( *piece, want, &invalid );

    if( !problem.empty() )
        return errorReply( problem, invalid ).dump();

    std::string beforeState = SchBase64Encode( before.dump() );
    setPiece( *sch, *piece, want );

    // The parameters' own ranges (PARAM's min and max: a value outside loads as the default)
    json after = pieceJson( owner, *piece );

    for( const auto& [pointer, value] : in["changes"].items() )
    {
        json::json_pointer ptr( pointer );

        if( !after.contains( ptr ) || !sameValue( after[ptr], want[ptr] ) )
        {
            setPiece( *sch, *piece, before );
            return errorReply( pointer + ": out of range", pointer ).dump();
        }
    }

    json ops = json::array();
    SchAppendProjectItemOp( *sch, piece->kiid, beforeState, ops );
    SchViewerSettingsChanged( aSch );
    return json{ { "ok", true }, { "ops", ops }, { "state", after } }.dump();
}
