/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb: Schematic Setup's pages as project-settings ops (see sch_setup.h). The parameters are
 * KiCad's own PARAM objects of SCHEMATIC_SETTINGS, ERC_SETTINGS, PROJECT_FILE and NET_SETTINGS; the
 * schematic data (net chains, embedded files) is read and set through SCHEMATIC's own calls; the checks
 * are the panels' (PANEL_SETUP_FORMATTING's connection grid binder, PANEL_TEMPLATE_FIELDNAMES'
 * TransferDataFromWindow(), PANEL_SETUP_BUSES', PANEL_SETUP_NET_CHAINS' Validate(), the parameters' own
 * ranges). Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later). Compiled
 * against eeschema's headers only (as schematic.cpp).
 */

#include "sch_setup.h"
#include "project_pieces.h"
#include "sch_collab.h"
#include "sch_project_items.h"
#include "sch_symbol_edits.h"
#include "sch_viewer.h"
#include "schematic.h"

#include <connection_graph.h>
#include <connectivity/conn_netchain_manager.h>
#include <embedded_files.h>
#include <erc/erc.h>
#include <erc/erc_item.h>
#include <erc/erc_settings.h>
#include <pin_type.h>
#include <project.h>
#include <project/project_file.h>
#include <sch_netchain.h>
#include <sch_sheet_path.h>
#include <schematic.h>
#include <schematic_settings.h>
#include <schematic_text_var_adapter.h>
#include <settings/json_settings.h>
#include <settings/parameters.h>
#include <template_fieldnames.h>

#include <nlohmann/json.hpp>
#include <wx/ffile.h>
#include <wx/filename.h>

#include <algorithm>
#include <cmath>
#include <set>

using json = nlohmann::json;
using KICADWEB::SettingsPointer;

namespace
{

enum class OWNER
{
    SCHEMATIC_SETTINGS, ///< nested at "schematic" in the project file
    ERC_SETTINGS,       ///< nested at "erc"
    PROJECT_FILE,       ///< the project file's own parameters
    SHARED,             ///< a piece the board has too (project_pieces.h)
    SCHEMATIC_DATA      ///< kept in the root sheet file (net chains, embedded files)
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
        // The Project and Schematic Data pages (M10 d2)
        { KICADWEB::NET_SETTINGS_KIID, "NET_SETTINGS", OWNER::SHARED,
          KICADWEB::ProjectPiecePaths( KICADWEB::NET_SETTINGS_KIID ) },
        { KICADWEB::BUS_ALIASES_KIID, "BUS_ALIASES", OWNER::PROJECT_FILE, { "schematic.bus_aliases" } },
        { KICADWEB::NET_CHAINS_KIID, "NET_CHAINS", OWNER::SCHEMATIC_DATA, { "chains" } },
        { KICADWEB::TEXT_VARIABLES_KIID, "TEXT_VARIABLES", OWNER::SHARED,
          KICADWEB::ProjectPiecePaths( KICADWEB::TEXT_VARIABLES_KIID ) },
        { KICADWEB::EMBEDDED_FILES_KIID, "EMBEDDED_FILES", OWNER::SCHEMATIC_DATA, { "embedded_fonts", "files" } },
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


std::string utf8( const wxString& aText )
{
    return std::string( aText.utf8_str() );
}


wxString wx( const std::string& aText )
{
    return wxString::FromUTF8( aText );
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


// ---- Net Chains: the committed chains as the root sheet file keeps them (SCH_IO_KICAD_SEXPR::Format)

json netChainsJson( SCHEMATIC& aSch )
{
    SCH_CONNECTIVITY::NETCHAIN_MANAGER& manager = aSch.NetChains();
    json                                chains = json::object();

    // (as the save: the terminals' references follow annotation)
    manager.RefreshTerminalReferences();

    for( const std::unique_ptr<SCH_NETCHAIN>& chain : manager.GetCommittedNetChains() )
    {
        // A chain without both terminals is not saved
        if( !chain || chain->GetTerminalRefDes( 0 ).IsEmpty() || chain->GetTerminalRefDes( 1 ).IsEmpty() )
            continue;

        json j = { { "from", { utf8( chain->GetTerminalRefDes( 0 ) ), utf8( chain->GetTerminalPinNum( 0 ) ) } },
                   { "to", { utf8( chain->GetTerminalRefDes( 1 ) ), utf8( chain->GetTerminalPinNum( 1 ) ) } } };

        if( !chain->GetNetClass().IsEmpty() )
            j["net_class"] = utf8( chain->GetNetClass() );

        if( chain->GetColor() != KIGFX::COLOR4D::UNSPECIFIED )
            j["color"] = utf8( chain->GetColor().ToCSSString() );

        json nets = json::array();

        for( const wxString& n : chain->GetNets() )
        {
            if( SCH_NETCHAIN::IsPersistableNet( n ) )
                nets.push_back( utf8( n ) );
        }

        if( !nets.empty() )
            j["nets"] = nets;

        chains[utf8( chain->GetName() )] = j;
    }

    return json{ { "chains", chains } };
}


/// Make the committed chains @a aState's, as a load of a file with them does: the chains that are gone
/// (or whose terminals or nets differ) deleted, every chain's terminals, nets, class and colour put
/// where the file's parser puts them, the new ones made by the connectivity rebuild that restores them.
std::set<std::string> setNetChains( SCHEMATIC& aSch, const json& aState )
{
    if( !aState.contains( "chains" ) )
        return {};

    json now = netChainsJson( aSch )["chains"];
    json want = aState["chains"].is_object() ? aState["chains"] : json::object();

    if( now == want )
        return {};

    SCH_CONNECTIVITY::NETCHAIN_MANAGER& manager = aSch.NetChains();
    bool                                rebuild = false;

    auto structural = []( const json& a, const json& b )
    {
        return a.value( "from", json() ) != b.value( "from", json() ) || a.value( "to", json() ) != b.value( "to", json() )
               || a.value( "nets", json::array() ) != b.value( "nets", json::array() );
    };

    std::vector<wxString> names;

    for( const std::unique_ptr<SCH_NETCHAIN>& chain : manager.GetCommittedNetChains() )
    {
        if( chain )
            names.push_back( chain->GetName() );
    }

    for( const wxString& name : names )
    {
        std::string key = utf8( name );

        // (a committed chain the file would not keep is not in the state: left alone)
        if( !now.contains( key ) )
            continue;

        if( !want.contains( key ) || structural( now[key], want[key] ) )
        {
            manager.DeleteCommittedNetChain( name );
            rebuild = true;
        }
    }

    std::map<wxString, SCH_CONNECTIVITY::NETCHAIN_MANAGER::CHAIN_TERMINAL_REFS> terms = manager.GetNetChainTerminalRefOverrides();
    std::map<wxString, wxString>        classes = manager.GetNetChainNetClassOverrides();
    std::map<wxString, KIGFX::COLOR4D>  colors = manager.GetNetChainColorOverrides();
    std::map<wxString, std::set<wxString>> members = manager.GetNetChainMemberNetOverrides();

    for( const auto& [key, c] : want.items() )
    {
        wxString   name = wx( key );
        const json from = c.value( "from", json::array() ), to = c.value( "to", json::array() );

        if( from.size() == 2 && to.size() == 2 )
        {
            terms[name] = { { wx( from[0].get<std::string>() ), wx( from[1].get<std::string>() ) },
                            { wx( to[0].get<std::string>() ), wx( to[1].get<std::string>() ) } };
        }

        if( c.contains( "net_class" ) )
            classes[name] = wx( c["net_class"].get<std::string>() );
        else
            classes.erase( name );

        if( c.contains( "color" ) )
            colors[name] = KIGFX::COLOR4D( wx( c["color"].get<std::string>() ) );
        else
            colors.erase( name );

        std::set<wxString> nets;

        for( const json& n : c.value( "nets", json::array() ) )
            nets.insert( wx( n.get<std::string>() ) );

        if( nets.empty() )
            members.erase( name );
        else
            members[name] = nets;

        if( SCH_NETCHAIN* chain = manager.GetNetChainByName( name ) )
        {
            chain->SetNetClass( classes.count( name ) ? classes[name] : wxString() );
            chain->SetColor( colors.count( name ) ? colors[name] : KIGFX::COLOR4D::UNSPECIFIED );
        }
        else
        {
            rebuild = true;
        }
    }

    manager.SetNetChainTerminalRefOverrides( terms );
    manager.SetNetChainNetClassOverrides( classes );
    manager.SetNetChainColorOverrides( colors );
    manager.SetNetChainMemberNetOverrides( members );

    if( rebuild )
    {
        // SCH_EDIT_FRAME::RefreshProjectSettings(): a rebuild without the clean-up (which could edit wires)
        aSch.RecalculateConnections( nullptr, GLOBAL_CLEANUP, KICADWEB::SchToolManager( KICADWEB::SchHandleOf( &aSch ) ),
                                     nullptr, nullptr, nullptr, nullptr, true );
    }
    else if( CONNECTION_GRAPH* graph = aSch.ConnectionGraph() )
    {
        graph->ApplyNetChainNetclasses();
    }

    return { "chains" };
}


// ---- Embedded Files: the schematic's files as the root sheet file keeps them (WriteEmbeddedFiles)

const char* fileTypeName( EMBEDDED_FILES::EMBEDDED_FILE::FILE_TYPE aType )
{
    using FT = EMBEDDED_FILES::EMBEDDED_FILE::FILE_TYPE;

    switch( aType )
    {
    case FT::DATASHEET: return "datasheet";
    case FT::FONT: return "font";
    case FT::MODEL: return "model";
    case FT::WORKSHEET: return "worksheet";
    default: return "other";
    }
}


EMBEDDED_FILES::EMBEDDED_FILE::FILE_TYPE fileTypeOf( const std::string& aName )
{
    using FT = EMBEDDED_FILES::EMBEDDED_FILE::FILE_TYPE;

    return aName == "datasheet" ? FT::DATASHEET
           : aName == "font"    ? FT::FONT
           : aName == "model"   ? FT::MODEL
           : aName == "worksheet" ? FT::WORKSHEET
                                  : FT::OTHER;
}


json embeddedJson( SCHEMATIC& aSch )
{
    json files = json::object();

    for( const auto& [name, file] : aSch.EmbeddedFileMap() )
    {
        // (the save skips a file without data)
        if( !file || file->compressedEncodedData.empty() )
            continue;

        files[utf8( name )] = { { "type", fileTypeName( file->type ) },
                                { "checksum", file->data_hash },
                                { "data", file->compressedEncodedData } };
    }

    return json{ { "embedded_fonts", aSch.GetAreFontsEmbedded() }, { "files", files } };
}


/// The page's view: the data left out (the size instead), as the panel lists the files
json embeddedView( SCHEMATIC& aSch, json aState )
{
    for( auto& [name, file] : aState["files"].items() )
    {
        EMBEDDED_FILES::EMBEDDED_FILE* f = aSch.GetEmbeddedFile( wx( name ) );
        file.erase( "data" );
        file["size"] = f ? (double) f->decompressedData.size() : 0.0;
    }

    return aState;
}


std::set<std::string> setEmbedded( SCHEMATIC& aSch, const json& aState )
{
    std::set<std::string> changed;

    if( aState.contains( "embedded_fonts" ) && aState["embedded_fonts"].is_boolean()
        && aState["embedded_fonts"].get<bool>() != aSch.GetAreFontsEmbedded() )
    {
        aSch.SetAreFontsEmbedded( aState["embedded_fonts"].get<bool>() );
        changed.insert( "embedded_fonts" );
    }

    if( !aState.contains( "files" ) || !aState["files"].is_object() )
        return changed;

    json now = embeddedJson( aSch )["files"];
    const json& want = aState["files"];

    for( const auto& [name, file] : now.items() )
    {
        if( !want.contains( name ) )
        {
            aSch.RemoveFile( wx( name ) );
            changed.insert( "files" );
        }
    }

    for( const auto& [name, file] : want.items() )
    {
        if( now.contains( name ) && now[name] == file )
            continue;

        // As the file's parser reads one (SCH_IO_KICAD_SEXPR_PARSER: name, type, data, checksum)
        auto f = std::make_shared<EMBEDDED_FILES::EMBEDDED_FILE>();
        f->name = wx( name );
        f->type = fileTypeOf( file.value( "type", "other" ) );
        f->compressedEncodedData = file.value( "data", "" );
        f->data_hash = file.value( "checksum", "" );

        if( EMBEDDED_FILES::DecompressAndDecode( *f ) != EMBEDDED_FILES::RETURN_CODE::OK )
            continue;

        aSch.RemoveFile( f->name );
        aSch.AddFile( f );
        changed.insert( "files" );
    }

    return changed;
}


json pieceJson( SCHEMATIC& aSch, const PIECE& aPiece )
{
    switch( aPiece.owner )
    {
    case OWNER::SHARED: return KICADWEB::ProjectPieceJson( aSch.Project(), aPiece.kiid );
    case OWNER::SCHEMATIC_DATA:
        return std::string( aPiece.kiid ) == KICADWEB::NET_CHAINS_KIID ? netChainsJson( aSch ) : embeddedJson( aSch );
    default: return KICADWEB::SettingsParamsJson( ownerOf( aSch, aPiece.owner ), aPiece.paths );
    }
}


/// What the page shows of a state (Setup's pages, a Set's reply)
json pageView( SCHEMATIC& aSch, const PIECE& aPiece, const json& aState )
{
    return std::string( aPiece.kiid ) == KICADWEB::EMBEDDED_FILES_KIID ? embeddedView( aSch, aState ) : aState;
}


/// KiCad's defaults for the page's Reset to Defaults (none for the schematic's data)
std::optional<json> defaultJson( const PIECE& aPiece )
{
    const std::string kiid = aPiece.kiid;

    if( aPiece.owner == OWNER::SHARED )
        return KICADWEB::ProjectPieceDefault( kiid );

    if( aPiece.owner == OWNER::SCHEMATIC_DATA )
        return std::nullopt;

    if( kiid == KICADWEB::FIELD_TEMPLATES_KIID )
        return json{ { "schematic", { { "drawing", { { "field_names", json::array() } } } } } };

    if( kiid == KICADWEB::BUS_ALIASES_KIID )
        return json{ { "schematic", { { "bus_aliases", json::object() } } } };

    return KICADWEB::SettingsParamsJson( *defaultsOf( aPiece.owner ), aPiece.paths );
}


/// Set the parameters @a aState has (as loading them from the file does); what changed.
std::set<std::string> setPiece( SCHEMATIC& aSch, const PIECE& aPiece, const json& aState )
{
    std::set<std::string> changed;
    const std::string     kiid = aPiece.kiid;

    switch( aPiece.owner )
    {
    case OWNER::SHARED: changed = KICADWEB::ProjectPieceSet( aSch.Project(), kiid, aState ); break;
    case OWNER::SCHEMATIC_DATA:
        changed = kiid == KICADWEB::NET_CHAINS_KIID ? setNetChains( aSch, aState ) : setEmbedded( aSch, aState );
        break;
    default: changed = KICADWEB::SettingsParamsSet( ownerOf( aSch, aPiece.owner ), aPiece.paths, aState );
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

    if( kiid == KICADWEB::TEXT_VARIABLES_KIID )
    {
        // RefreshProjectSettings(): text that names a project variable is resolved again
        if( SCHEMATIC_TEXT_VAR_ADAPTER* adapter = aSch.GetTextVarAdapter() )
            adapter->Tracker().InvalidateProjectScoped();
    }

    if( kiid == KICADWEB::NET_SETTINGS_KIID )
    {
        // RefreshProjectSettings() without an alias change: the chain-derived class assignments again
        if( CONNECTION_GRAPH* graph = aSch.ConnectionGraph() )
            graph->ApplyNetChainNetclasses();
    }

    if( kiid == KICADWEB::BUS_ALIASES_KIID )
    {
        // ReloadProjectFileSettings() / RefreshProjectSettings( true ): the aliases from the project,
        // then a connectivity rebuild without the clean-up
        aSch.ReloadProjectBusAliases();
        aSch.RecalculateConnections( nullptr, GLOBAL_CLEANUP, KICADWEB::SchToolManager( KICADWEB::SchHandleOf( &aSch ) ),
                                     nullptr, nullptr, nullptr, nullptr, true );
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

    if( aPiece.owner == OWNER::SHARED )
        return KICADWEB::ProjectPieceCheck( kiid, aState, aInvalid );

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

            wxString name = wx( f["name"].get<std::string>() );

            if( name.IsEmpty() )
                continue;

            for( FIELD_T fieldId : MANDATORY_FIELDS )
            {
                if( name.CmpNoCase( GetDefaultFieldName( fieldId, UNTRANSLATED ) ) == 0 )
                {
                    *aInvalid = ptr.to_string() + "/" + std::to_string( i );
                    return "Field name template '" + utf8( name ) + "' already exists as a mandatory field.";
                }
            }

            if( !names.insert( name ).second )
            {
                *aInvalid = ptr.to_string() + "/" + std::to_string( i );
                return "Field name template '" + utf8( name ) + "' already exists.";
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
    else if( kiid == KICADWEB::BUS_ALIASES_KIID )
    {
        // PANEL_SETUP_BUSES: names unique (they are keys here), members not empty
        json::json_pointer ptr( "/schematic/bus_aliases" );

        if( aState.contains( ptr ) && !aState[ptr].is_null() )
        {
            if( !aState[ptr].is_object() )
            {
                *aInvalid = ptr.to_string();
                return "Bus aliases are a list of names and members.";
            }

            for( const auto& [name, members] : aState[ptr].items() )
            {
                wxString trimmed = wx( name );

                if( trimmed.Trim( true ).Trim( false ).IsEmpty() )
                {
                    *aInvalid = ( ptr / name ).to_string();
                    return "Alias name cannot be empty.";
                }

                if( !members.is_array() )
                {
                    *aInvalid = ( ptr / name ).to_string();
                    return "An alias's members are a list.";
                }

                for( const json& m : members )
                {
                    wxString member = m.is_string() ? wx( m.get<std::string>() ) : wxString();

                    if( member.Trim( true ).Trim( false ).IsEmpty() )
                    {
                        *aInvalid = ( ptr / name ).to_string();
                        return "Member net/alias name cannot be empty.";
                    }
                }
            }
        }
    }
    else if( kiid == KICADWEB::NET_CHAINS_KIID )
    {
        // PANEL_SETUP_NET_CHAINS::Validate(): names valid (and unique: they are keys here)
        json::json_pointer ptr( "/chains" );

        if( !aState.contains( ptr ) || !aState[ptr].is_object() )
        {
            *aInvalid = ptr.to_string();
            return "Net chains are a list.";
        }

        for( const auto& [name, chain] : aState[ptr].items() )
        {
            if( name.empty() )
            {
                *aInvalid = ( ptr / name ).to_string();
                return "Net chain cannot have an empty name.";
            }

            if( !SCH_NETCHAIN::IsValidName( wx( name ) ) )
            {
                *aInvalid = ( ptr / name ).to_string();
                return "Net chain name '" + name + "' contains invalid characters.";
            }

            auto terminal = []( const json& t ) { return t.is_array() && t.size() == 2 && t[0].is_string() && t[1].is_string(); };

            if( !chain.is_object() || !terminal( chain.value( "from", json() ) ) || !terminal( chain.value( "to", json() ) ) )
            {
                *aInvalid = ( ptr / name ).to_string();
                return "A net chain runs from a pin to a pin.";
            }

            for( const char* key : { "net_class", "color" } )
            {
                if( chain.contains( key ) && !chain[key].is_string() )
                {
                    *aInvalid = ( ptr / name / key ).to_string();
                    return std::string( "A net chain's " ) + ( key[0] == 'n' ? "net class is a name." : "colour is a CSS colour." );
                }
            }
        }
    }
    else if( kiid == KICADWEB::EMBEDDED_FILES_KIID )
    {
        json::json_pointer ptr( "/files" );

        if( aState.contains( ptr ) && !aState[ptr].is_object() )
        {
            *aInvalid = ptr.to_string();
            return "Embedded files are a list.";
        }

        if( aState.contains( "embedded_fonts" ) && !aState["embedded_fonts"].is_boolean() )
        {
            *aInvalid = "/embedded_fonts";
            return "Embed fonts is on or off.";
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


/// Set @a aWant (the page's whole new state) with the checks; the op appended to @a aOps. An error reply,
/// or null when it is done.
json setChecked( int aSch, SCHEMATIC& aSch_, const PIECE& aPiece, const json& aBefore, const json& aWant,
                 const std::vector<std::string>& aChanged, json& aOps )
{
    std::string invalid;
    std::string problem = check( aPiece, aWant, &invalid );

    if( !problem.empty() )
        return errorReply( problem, invalid );

    std::string beforeState = KICADWEB::SchBase64Encode( aBefore.dump() );
    setPiece( aSch_, aPiece, aWant );

    // The parameters' own ranges (PARAM's min and max: a value outside loads as the default), and what
    // KiCad's own set kept (a net chain whose terminals it cannot find)
    json after = pieceJson( aSch_, aPiece );

    for( const std::string& pointer : aChanged )
    {
        json::json_pointer ptr( pointer );
        bool               kept = aWant.contains( ptr ) ? after.contains( ptr ) && sameValue( after[ptr], aWant[ptr] )
                                                        : !after.contains( ptr );

        if( !kept )
        {
            setPiece( aSch_, aPiece, aBefore );
            return errorReply( pointer + ": out of range", pointer );
        }
    }

    KICADWEB::SchAppendProjectItemOp( aSch_, aPiece.kiid, beforeState, aOps );
    KICADWEB::SchViewerSettingsChanged( aSch );
    return json();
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

    std::optional<json> merged = MergeJsonProps( now, theirs, aProps );

    if( !merged )
        return std::nullopt;

    return SchBase64Encode( merged->dump() );
}


bool KICADWEB::SchSetupIsPiece( const std::string& aKiid )
{
    return pieceOf( aKiid ) != nullptr;
}


std::string KICADWEB::SchSetupPieceState( SCHEMATIC& aSch, const std::string& aKiid )
{
    const PIECE* piece = pieceOf( aKiid );
    return piece ? SchBase64Encode( pieceJson( aSch, *piece ).dump() ) : "";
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

        json now = pieceJson( aSch, piece );
        json dflt = *defaultJson( piece );

        for( const std::string& path : piece.paths )
        {
            json::json_pointer ptr = SettingsPointer( path );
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
        pages[piece.kiid] = pageView( *sch, piece, pieceJson( *sch, piece ) );

        if( std::optional<json> d = defaultJson( piece ) )
            defaults[piece.kiid] = *d;
    }

    // PANEL_SETUP_SEVERITIES' rows: headings (code 0), the items with a message, the pin conflicts
    // map's item last ("From Pin Conflicts Map" / "Ignore")
    json severities = json::array();
    json pinMapRow;

    for( const std::reference_wrapper<RC_ITEM>& ref : ERC_ITEM::GetItemsWithSeverities() )
    {
        const RC_ITEM& item = ref.get();
        std::string    title = utf8( item.GetErrorText( false ) );

        if( item.GetErrorCode() == ERCE_PIN_TO_PIN_WARNING )
        {
            pinMapRow = { { "key", utf8( item.GetSettingsKey() ) }, { "title", title }, { "pinMap", true } };
        }
        else if( item.GetErrorCode() == 0 )
        {
            severities.push_back( { { "key", "" }, { "title", title }, { "heading", true } } );
        }
        else if( !title.empty() )
        {
            severities.push_back( { { "key", utf8( item.GetSettingsKey() ) }, { "title", title } } );
        }
    }

    if( !pinMapRow.is_null() )
        severities.push_back( pinMapRow );

    json pinTypes = json::array();

    for( int i = 0; i < ELECTRICAL_PINTYPES_TOTAL; i++ )
        pinTypes.push_back( utf8( CommentERC_H[i] ) );

    // The Net Chains page's member counts: each chain's nets (synthetic ones too, as the panel counts)
    json chainNets = json::object();

    for( const std::unique_ptr<SCH_NETCHAIN>& chain : sch->NetChains().GetCommittedNetChains() )
    {
        if( chain )
            chainNets[utf8( chain->GetName() )] = (double) chain->GetNets().size();
    }

    return json{ { "ok", true }, { "pages", pages }, { "defaults", defaults }, { "severities", severities },
                 { "pinTypes", pinTypes }, { "chainNets", chainNets } }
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

    json                     before = pieceJson( *sch, *piece );
    json                     want = before;
    std::vector<std::string> changed;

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
        bool ours = false, inside = false;

        for( const std::string& path : piece->paths )
        {
            std::string p = SettingsPointer( path ).to_string();
            ours |= pointer == p || pointer.rfind( p + "/", 0 ) == 0;
            inside |= pointer.rfind( p + "/", 0 ) == 0;
        }

        if( !ours )
            return errorReply( pointer + " is not a setting of this page", pointer ).dump();

        if( value.is_null() && inside )
        {
            // null inside a parameter: that key goes (a net class, a variable, an alias, a file)
            if( want.contains( ptr ) && want[ptr.parent_pointer()].is_object() )
                want[ptr.parent_pointer()].erase( ptr.back() );
        }
        else
        {
            want[ptr] = value;
        }

        changed.push_back( pointer );
    }

    json ops = json::array();
    json err = setChecked( aSch, *sch, *piece, before, want, changed, ops );

    if( !err.is_null() )
        return err.dump();

    return json{ { "ok", true }, { "ops", ops }, { "state", pageView( *sch, *piece, pieceJson( *sch, *piece ) ) } }.dump();
}


std::string KICADWEB::SchEmbeddedFileAdd( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    json        in = json::parse( aJson, nullptr, false );
    std::string name = in.is_object() ? in.value( "name", "" ) : "";

    if( name.empty() || name.find( '/' ) != std::string::npos || name.find( '\\' ) != std::string::npos )
        return errorReply( "Failed to add file '" + name + "'." ).dump();

    // PANEL_EMBEDDED_FILES::AddEmbeddedFile(): the file as EMBEDDED_FILES::AddFile() reads it from disk
    std::string bytes = SchBase64Decode( in.value( "data", "" ) );
    wxFileName  fn( wxFileName::GetTempDir(), wx( name ) );

    {
        wxFFile out( fn.GetFullPath(), wxS( "wb" ) );

        if( !out.IsOpened() || out.Write( bytes.data(), bytes.size() ) != bytes.size() )
            return errorReply( "Failed to read file '" + name + "'." ).dump();
    }

    const PIECE* piece = pieceOf( EMBEDDED_FILES_KIID );
    json         before = pieceJson( *sch, *piece );
    EMBEDDED_FILES scratch;
    EMBEDDED_FILES::EMBEDDED_FILE* added = scratch.AddFile( fn, true );
    wxRemoveFile( fn.GetFullPath() );

    if( !added )
        return errorReply( "Failed to add file '" + name + "'." ).dump();

    json want = before;
    want["files"][name] = { { "type", fileTypeName( added->type ) },
                            { "checksum", added->data_hash },
                            { "data", added->compressedEncodedData } };

    json ops = json::array();
    json err = setChecked( aSch, *sch, *piece, before, want, { ( json::json_pointer( "/files" ) / name ).to_string() }, ops );

    if( !err.is_null() )
        return err.dump();

    return json{ { "ok", true }, { "ops", ops }, { "state", pageView( *sch, *piece, pieceJson( *sch, *piece ) ) } }.dump();
}


std::string KICADWEB::SchEmbeddedFileData( int aSch, const std::string& aName )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    EMBEDDED_FILES::EMBEDDED_FILE* file = sch->GetEmbeddedFile( wx( aName ) );

    if( !file )
        return errorReply( "Failed to open file '" + aName + "'." ).dump();

    std::string bytes( file->decompressedData.begin(), file->decompressedData.end() );
    return json{ { "ok", true }, { "name", aName }, { "data", SchBase64Encode( bytes ) } }.dump();
}


std::string KICADWEB::SchNetChainPotentials( int aSch )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    // DIALOG_CREATE_NET_CHAIN::loadPotentials(), in a stable order (by terminals)
    json list = json::array();

    for( const std::unique_ptr<SCH_NETCHAIN>& chain : sch->NetChains().GetPotentialNetChains() )
    {
        if( !chain || chain->GetTerminalRefDes( 0 ).IsEmpty() || chain->GetTerminalRefDes( 1 ).IsEmpty() )
            continue;

        json nets = json::array();

        for( const wxString& n : chain->GetNets() )
        {
            if( SCH_NETCHAIN::IsPersistableNet( n ) )
                nets.push_back( utf8( n ) );
        }

        // (which end the inferred chain starts from depends on the walk: the smaller first)
        json a = { utf8( chain->GetTerminalRefDes( 0 ) ), utf8( chain->GetTerminalPinNum( 0 ) ) };
        json b = { utf8( chain->GetTerminalRefDes( 1 ) ), utf8( chain->GetTerminalPinNum( 1 ) ) };

        if( b < a )
            std::swap( a, b );

        list.push_back( { { "from", a }, { "to", b }, { "nets", nets } } );
    }

    std::sort( list.begin(), list.end(),
               []( const json& a, const json& b ) { return std::tie( a["from"], a["to"] ) < std::tie( b["from"], b["to"] ); } );
    return json{ { "ok", true }, { "potentials", list } }.dump();
}


std::string KICADWEB::SchNetChainCreate( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    json        in = json::parse( aJson, nullptr, false );
    std::string name = in.is_object() ? in.value( "name", "" ) : "";
    json        potentials = json::parse( SchNetChainPotentials( aSch ) )["potentials"];
    json        chosen;

    for( const json& p : potentials )
    {
        const json from = in.value( "from", json() ), to = in.value( "to", json() );

        if( ( p["from"] == from && p["to"] == to ) || ( p["from"] == to && p["to"] == from ) )
            chosen = p;
    }

    if( chosen.is_null() )
        return errorReply( "No potential net chain between those pins." ).dump();

    const PIECE* piece = pieceOf( NET_CHAINS_KIID );
    json         before = pieceJson( *sch, *piece );

    if( before["chains"].contains( name ) )
        return errorReply( "Net chain '" + name + "' already exists." ).dump();

    json want = before;
    json chain = { { "from", chosen["from"] }, { "to", chosen["to"] } };

    if( !chosen["nets"].empty() )
        chain["nets"] = chosen["nets"];

    want["chains"][name] = chain;

    json ops = json::array();
    json err = setChecked( aSch, *sch, *piece, before, want, { ( json::json_pointer( "/chains" ) / name ).to_string() }, ops );

    if( !err.is_null() )
        return err.dump();

    return json{ { "ok", true }, { "ops", ops }, { "state", pieceJson( *sch, *piece ) } }.dump();
}
