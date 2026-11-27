/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb: eeschema's symbol edits beyond the selection tools (see sch_symbol_edits.h). Change and
 * Update Symbols are KiCad's CHANGE_SYMBOLS (patch 0070, DIALOG_CHANGE_SYMBOLS' logic); the dialog's
 * defaults and field list are its constructor's and updateFieldsList()'s. Variants are SCHEMATIC's own
 * calls as eeschema/api/api_handler_sch.cpp makes them, with its checks and messages. Derived from
 * KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later). Compiled against eeschema's
 * headers only (as schematic.cpp).
 */

#include "sch_symbol_edits.h"
#include "report_collector.h"
#include "sch_collab.h"
#include "sch_erc.h"
#include "sch_fields_table.h"
#include "sch_project_items.h"
#include "sch_symbols.h"
#include "sch_viewer.h"
#include "schematic.h"

#include <change_symbols.h>
#include <eeschema_settings.h>
#include <env_vars.h>
#include <libraries/library_manager.h>
#include <libraries/library_table.h>
#include <lib_symbol.h>
#include <pgm_base.h>
#include <project.h>
#include <sch_commit.h>
#include <sch_pin.h>
#include <sch_screen.h>
#include <sch_sheet.h>
#include <sch_symbol.h>
#include <schematic.h>
#include <schematic_settings.h>
#include <settings/settings_manager.h>
#include <string_utils.h>
#include <template_fieldnames.h>

#include <wx/filename.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <map>
#include <memory>
#include <optional>
#include <set>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


wxString wx( const std::string& aStr )
{
    return wxString::FromUTF8( aStr );
}


json errorReply( const std::string& aError )
{
    return { { "ok", false }, { "error", aError }, { "ops", json::array() } };
}


EESCHEMA_SETTINGS* settings()
{
    return GetAppSettings<EESCHEMA_SETTINGS>( "eeschema" );
}


/**
 * Where library symbols come from: the project's symbol library table first (its enabled rows that
 * are not the official library of the same name through ${KICAD10_SYMBOL_DIR}), then the official
 * libraries the page fetched (<root>/<nickname>.kicad_symdir), as LIBRARY_SOURCE does for footprints.
 */
class SYMBOL_LIBS
{
public:
    SYMBOL_LIBS( SCHEMATIC& aSch, const std::string& aRoot ) :
            m_root( aRoot )
    {
        PROJECT&   prj = aSch.Project();
        wxFileName path( prj.GetProjectPath(), wxS( "sym-lib-table" ) );

        if( !path.FileExists() )
            return;

        LIBRARY_TABLE  table( path, LIBRARY_TABLE_SCOPE::PROJECT );
        const wxString officialVar =
                wxS( "${" ) + ENV_VAR::GetVersionedEnvVarName( wxS( "SYMBOL_DIR" ) ) + wxS( "}" );

        for( const LIBRARY_TABLE_ROW& row : table.Rows() )
        {
            if( row.Disabled() )
                continue;

            wxString uri = row.URI();

            if( uri.StartsWith( officialVar ) )
            {
                wxString rest = uri.Mid( officialVar.length() );

                if( rest == wxS( "/" ) + row.Nickname() + wxS( ".kicad_sym" )
                    || rest == wxS( "/" ) + row.Nickname() + wxS( ".kicad_symdir" ) )
                {
                    continue; // the official library of that name
                }
            }

            // ${KIPRJMOD} is this schematic's project directory: KiCad reads it from the process
            // environment, which names the project loaded last (in a page, the board's)
            wxString dir = prj.GetProjectPath();

            if( dir.EndsWith( wxS( "/" ) ) )
                dir.RemoveLast();

            uri.Replace( wxS( "${KIPRJMOD}" ), dir );
            uri.Replace( wxS( "$(KIPRJMOD)" ), dir );
            m_rows[row.Nickname()] = utf8( LIBRARY_MANAGER::ExpandURI( uri, prj ) );
        }
    }

    bool InProject( const wxString& aNickname ) const { return m_rows.count( aNickname ) > 0; }

    std::string Path( const wxString& aNickname ) const
    {
        auto it = m_rows.find( aNickname );
        return it != m_rows.end() ? it->second : m_root + "/" + utf8( aNickname ) + ".kicad_symdir";
    }

    bool Available( const wxString& aNickname ) const
    {
        wxString p = wx( Path( aNickname ) );
        return wxFileName::DirExists( p ) || wxFileName::FileExists( p );
    }

    /// The flattened library symbol (CHANGE_SYMBOLS flattens it again: a copy), or nullptr.
    LIB_SYMBOL* Get( const LIB_ID& aId ) const
    {
        if( !aId.IsValid() || !Available( aId.GetLibNickname() ) )
            return nullptr;

        const LIB_SYMBOL* sym = KICADWEB::SchLibSymbol( Path( aId.GetLibNickname() ), utf8( aId.GetLibNickname() ),
                                                        utf8( aId.GetLibItemName() ), nullptr );
        return const_cast<LIB_SYMBOL*>( sym );
    }

private:
    std::string                     m_root;
    std::map<wxString, std::string> m_rows;
};


/// The dialog's getLibIdValue(): a typed "lib:name", escaped as a LIB_ID.
LIB_ID parseLibId( const std::string& aText )
{
    wxString raw = wx( aText );
    wxString itemName;
    wxString libName = raw.BeforeFirst( ':', &itemName );
    LIB_ID   id;
    id.Parse( EscapeString( libName, CTX_LIBID ) + ':' + EscapeString( itemName, CTX_LIBID ) );
    return id;
}


struct REQUEST
{
    std::unique_ptr<SYMBOL_LIBS>    libs;
    std::unique_ptr<CHANGE_SYMBOLS> engine;
};


/// The dialog's options as its constructor sets them for the mode.
json defaultOptions( CHANGE_SYMBOLS::MODE aMode )
{
    bool change = aMode == CHANGE_SYMBOLS::MODE::CHANGE;
    return { { "removeExtraFields", false },      { "resetEmptyFields", false },
             { "resetFieldText", true },          { "resetCustomPower", false },
             { "resetFieldVisibilities", change }, { "resetFieldEffects", change },
             { "resetFieldPositions", change },   { "resetAttributes", change },
             { "resetPinTextVisibility", change }, { "resetAlternatePin", change },
             { "resetPinMapOverrides", change } };
}


std::optional<json> setUp( SCHEMATIC& aSch, const json& aIn, REQUEST& aReq, REPORTER& aReporter )
{
    using MODE = CHANGE_SYMBOLS::MODE;
    using MATCH = CHANGE_SYMBOLS::MATCH;

    aReq.libs = std::make_unique<SYMBOL_LIBS>( aSch, aIn.value( "libRoot", std::string( "/symlib" ) ) );
    SYMBOL_LIBS* libs = aReq.libs.get();
    aReq.engine = std::make_unique<CHANGE_SYMBOLS>(
            aSch,
            [libs]( const LIB_ID& aId )
            {
                return libs->Get( aId );
            },
            aReporter );

    CHANGE_SYMBOLS::SETTINGS& s = aReq.engine->Settings();
    std::string               mode = aIn.value( "mode", "update" );

    if( mode != "update" && mode != "change" )
        return errorReply( "mode: update or change" );

    s.mode = mode == "change" ? MODE::CHANGE : MODE::UPDATE;

    std::string match = aIn.value( "match", s.mode == MODE::UPDATE ? "all" : "reference" );

    if( match == "all" && s.mode == MODE::UPDATE )
        s.match = MATCH::ALL_SYMBOLS;
    else if( match == "selected" )
        s.match = MATCH::SELECTED_SYMBOLS;
    else if( match == "reference" )
        s.match = MATCH::REFERENCE;
    else if( match == "value" )
        s.match = MATCH::VALUE;
    else if( match == "libId" )
        s.match = MATCH::LIBRARY_ID;
    else
        return errorReply( "match: all (update only), selected, reference, value or libId" );

    if( aIn.contains( "kiid" ) && aIn["kiid"].is_string() )
    {
        SCH_ITEM* item = aSch.ResolveItem( KIID( wx( aIn["kiid"].get<std::string>() ) ), nullptr, true );
        s.symbol = dynamic_cast<SCH_SYMBOL*>( item );

        if( !s.symbol )
            return errorReply( "no symbol " + aIn["kiid"].get<std::string>() );
    }

    s.reference = wx( aIn.value( "reference", std::string() ) );
    s.value = wx( aIn.value( "value", std::string() ) );
    s.matchId = parseLibId( aIn.value( "matchId", std::string() ) );

    if( s.mode == MODE::CHANGE )
        s.newId = parseLibId( aIn.value( "newId", std::string() ) );

    json opts = defaultOptions( s.mode );

    if( aIn.contains( "options" ) && aIn["options"].is_object() )
    {
        for( const auto& [key, value] : aIn["options"].items() )
        {
            if( !opts.contains( key ) || !value.is_boolean() )
                return errorReply( "options: no boolean option '" + key + "'" );

            opts[key] = value;
        }
    }

    s.removeExtraFields = opts["removeExtraFields"];
    s.resetEmptyFields = opts["resetEmptyFields"];
    s.resetFieldText = opts["resetFieldText"];
    s.resetFieldVisibilities = opts["resetFieldVisibilities"];
    s.resetFieldEffects = opts["resetFieldEffects"];
    s.resetFieldPositions = opts["resetFieldPositions"];
    s.resetAttributes = opts["resetAttributes"];
    s.resetPinTextVisibility = opts["resetPinTextVisibility"];
    s.resetAlternatePin = opts["resetAlternatePin"];
    s.resetPinMapOverrides = opts["resetPinMapOverrides"];
    s.resetCustomPower = opts["resetCustomPower"];

    EESCHEMA_SETTINGS* cfg = settings();
    s.autoplaceFields = cfg ? cfg->m_AutoplaceFields.enable : true;

    return std::nullopt;
}


/// The dialog's field list: the mandatory fields (Reference and Value checked as the user last left
/// them, the others checked), then updateFieldsList()'s names, all checked as the list starts.
json fieldList( CHANGE_SYMBOLS& aEngine )
{
    EESCHEMA_SETTINGS* cfg = settings();
    json               out = json::array();

    for( FIELD_T id : MANDATORY_FIELDS )
    {
        bool checked = true;

        if( id == FIELD_T::REFERENCE )
            checked = cfg ? cfg->m_ChangeSymbols.updateReferences : false;
        else if( id == FIELD_T::VALUE )
            checked = cfg ? cfg->m_ChangeSymbols.updateValues : false;

        out.push_back( { { "name", utf8( GetDefaultFieldName( id, UNTRANSLATED ) ) }, { "mandatory", true }, { "checked", checked } } );
    }

    for( const wxString& name : aEngine.FieldNames() )
        out.push_back( { { "name", utf8( name ) }, { "mandatory", false }, { "checked", true } } );

    return out;
}


std::set<wxString> variantNames( SCHEMATIC& aSch )
{
    return aSch.GetVariantNames();
}


/// A variant of that name, case-insensitively (the IPC API's FindVariantNoCase()).
std::optional<wxString> findVariant( SCHEMATIC& aSch, const wxString& aName )
{
    for( const wxString& name : aSch.GetVariantNames() )
    {
        if( name.CmpNoCase( aName ) == 0 )
            return name;
    }

    return std::nullopt;
}


json variantsJson( SCHEMATIC& aSch )
{
    json out = json::array();

    for( const wxString& name : aSch.GetVariantNames() )
    {
        json entry = { { "name", utf8( name ) } };
        wxString desc = aSch.GetVariantDescription( name );

        if( !desc.IsEmpty() )
            entry["description"] = utf8( desc );

        out.push_back( entry );
    }

    return out;
}


void refreshAllSheets( int aSch, SCHEMATIC& aSchematic )
{
    std::set<SCH_SCREEN*> all;

    for( const SCH_SHEET_PATH& path : aSchematic.Hierarchy() )
        all.insert( path.LastScreen() );

    KICADWEB::SchViewerAfterEdit( aSch, all );
}

} // namespace


std::string KICADWEB::SchChangeSymbolsInfo( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    json in = json::parse( aJson, nullptr, false );

    if( !in.is_object() )
        return errorReply( "expected a JSON object" ).dump();

    REQUEST req;

    if( std::optional<json> e = setUp( *sch, in, req, NULL_REPORTER::GetInstance() ) )
        return e->dump();

    CHANGE_SYMBOLS::SETTINGS& s = req.engine->Settings();
    json                      j;
    j["ok"] = true;

    // TransferDataToWindow(): the symbol the dialog was opened on fills the match entries
    if( s.symbol )
    {
        j["symbol"] = { { "kiid", utf8( s.symbol->m_Uuid.AsString() ) },
                        { "reference", utf8( s.symbol->GetRef( &sch->CurrentSheet() ) ) },
                        { "value", utf8( UnescapeString( s.symbol->GetField( FIELD_T::VALUE )->GetText() ) ) },
                        { "libId", utf8( UnescapeString( s.symbol->GetLibId().Format() ) ) } };
    }

    j["options"] = defaultOptions( s.mode );
    j["fields"] = fieldList( *req.engine );

    std::set<wxString> nicknames;
    json               matches = json::array();

    for( const auto& [symbol, info] : req.engine->MatchingSymbols() )
    {
        json refs = json::array();

        for( const SCH_SHEET_PATH& path : info.m_Instances )
            refs.push_back( utf8( symbol->GetRef( &path ) ) );

        matches.push_back( { { "kiid", utf8( symbol->m_Uuid.AsString() ) },
                             { "references", refs },
                             { "libId", utf8( UnescapeString( info.m_LibId.Format() ) ) } } );

        if( info.m_LibId.IsValid() )
            nicknames.insert( info.m_LibId.GetLibNickname() );
    }

    // Symbols by reference order, as people read them (the engine's map is by address)
    std::sort( matches.begin(), matches.end(),
               []( const json& a, const json& b )
               {
                   return std::make_pair( a["references"].dump(), a["kiid"].get<std::string>() )
                          < std::make_pair( b["references"].dump(), b["kiid"].get<std::string>() );
               } );

    j["matches"] = matches;

    if( s.mode == CHANGE_SYMBOLS::MODE::CHANGE && s.newId.IsValid() )
        nicknames.insert( s.newId.GetLibNickname() );

    json libs = json::array();

    for( const wxString& nick : nicknames )
    {
        libs.push_back( { { "nickname", utf8( nick ) },
                          { "project", req.libs->InProject( nick ) },
                          { "available", req.libs->Available( nick ) } } );
    }

    j["libraries"] = libs;
    return j.dump();
}


std::string KICADWEB::SchChangeSymbols( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch || !SchToolManager( aSch ) )
        return errorReply( "bad schematic handle" ).dump();

    json in = json::parse( aJson, nullptr, false );

    if( !in.is_object() )
        return errorReply( "expected a JSON object" ).dump();

    REQUEST          req;
    REPORT_COLLECTOR reporter;

    if( std::optional<json> e = setUp( *sch, in, req, reporter ) )
        return e->dump();

    CHANGE_SYMBOLS::SETTINGS& s = req.engine->Settings();

    // onOkButtonClicked(): the checked fields, mandatory ones by their untranslated names
    if( in.contains( "fields" ) && in["fields"].is_array() )
    {
        for( const json& f : in["fields"] )
        {
            if( f.is_string() )
                s.updateFields.insert( wx( f.get<std::string>() ) );
        }
    }
    else
    {
        for( const json& f : fieldList( *req.engine ) )
        {
            if( f["checked"].get<bool>() )
                s.updateFields.insert( wx( f["name"].get<std::string>() ) );
        }
    }

    if( s.mode == CHANGE_SYMBOLS::MODE::CHANGE && !s.newId.IsValid() )
        return errorReply( "Change Symbols needs the new symbol's library identifier (library:name)" ).dump();

    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
    int                         processed = req.engine->ProcessMatchingSymbols( commit.get() );
    json                        ops = json::array();

    if( processed && !commit->Empty() )
    {
        ops = SchPushCaptured( aSch, *commit,
                               s.mode == CHANGE_SYMBOLS::MODE::CHANGE ? wxS( "Change Symbols" )
                                                                      : wxS( "Update Symbols" ) );
    }

    return json{ { "ok", true }, { "ops", ops }, { "processed", processed }, { "messages", reporter.Json() } }.dump();
}


std::string KICADWEB::SchEditSetPinAlt( int aSch, const std::string& aPinKiid, const std::string& aAlt )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch || !SchToolManager( aSch ) )
        return errorReply( "bad schematic handle" ).dump();

    SCH_SHEET_PATH path;
    SCH_ITEM*      found = sch->ResolveItem( KIID( wx( aPinKiid ) ), &path, true );
    SCH_PIN*       pin = dynamic_cast<SCH_PIN*>( found );

    if( !pin || !dynamic_cast<SCH_SYMBOL*>( pin->GetParentSymbol() ) )
        return errorReply( "no symbol pin " + aPinKiid ).dump();

    wxString alt = wx( aAlt );

    if( !alt.IsEmpty() && alt != pin->GetBaseName() && !pin->GetAlternates().count( alt ) )
        return errorReply( "pin " + utf8( pin->GetNumber() ) + " has no alternate function '" + aAlt + "'" ).dump();

    // SCH_EDIT_FRAME::SetAltPinFunction() (the pin's own name, whatever function it has now, is the
    // default: SetAlt() refuses it)
    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
    commit->Modify( pin, path.LastScreen() );

    if( alt == pin->GetBaseName() )
        pin->SetAlt( wxEmptyString );
    else
        pin->SetAlt( alt );

    json ops = SchPushCaptured( aSch, *commit, wxS( "Set Pin Function" ) );
    return json{ { "ok", true }, { "ops", ops } }.dump();
}


std::string KICADWEB::SchVariants( int aSch )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    return json{ { "ok", true }, { "variants", variantsJson( *sch ) }, { "current", utf8( sch->GetCurrentVariant() ) } }
            .dump();
}


std::string KICADWEB::SchVariantEdit( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch || !SchToolManager( aSch ) )
        return errorReply( "bad schematic handle" ).dump();

    json in = json::parse( aJson, nullptr, false );

    if( !in.is_object() )
        return errorReply( "expected a JSON object" ).dump();

    std::string action = in.value( "action", "" );
    wxString    name = wx( in.value( "name", std::string() ) );
    wxString    newName = wx( in.value( "newName", std::string() ) );
    std::string before = SchVariantsState( *sch );

    auto isDefault = []( const wxString& aName )
    {
        return aName.IsEmpty() || aName.CmpNoCase( GetDefaultVariantName() ) == 0;
    };

    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );

    // eeschema/api/api_handler_sch.cpp's checks and messages
    if( action == "add" )
    {
        if( isDefault( name ) || sch->HasVariant( name ) )
            return errorReply( "'" + utf8( name ) + "' is not a usable new variant name" ).dump();

        sch->AddVariant( name );

        if( in.contains( "description" ) && in["description"].is_string() )
            sch->SetVariantDescription( name, wx( in["description"].get<std::string>() ) );
    }
    else if( action == "delete" || action == "rename" || action == "copy" || action == "describe" )
    {
        if( isDefault( name ) || ( action == "describe" && !sch->HasVariant( name ) ) )
            return errorReply( action == "describe" ? "no variant named '" + utf8( name ) + "' exists"
                                                    : "'" + utf8( name ) + "' is not a valid variant name" )
                    .dump();

        if( !sch->HasVariant( name ) )
            return errorReply( "no variant named '" + utf8( name ) + "' exists" ).dump();

        name = *findVariant( *sch, name );

        if( action == "rename" || action == "copy" )
        {
            if( isDefault( newName ) )
                return errorReply( "'" + utf8( newName ) + "' is not a valid variant name" ).dump();

            if( sch->HasVariant( newName ) )
                return errorReply( "a variant named '" + utf8( newName ) + "' already exists" ).dump();
        }

        if( action == "delete" )
        {
            sch->DeleteVariant( name, commit.get() );
        }
        else if( action == "rename" )
        {
            sch->RenameVariant( name, newName, commit.get() );
        }
        else if( action == "copy" )
        {
            sch->CopyVariant( name, newName, commit.get() );

            if( in.contains( "description" ) && in["description"].is_string() )
                sch->SetVariantDescription( newName, wx( in["description"].get<std::string>() ) );
        }
        else
        {
            sch->SetVariantDescription( name, wx( in.value( "description", std::string() ) ) );
        }
    }
    else
    {
        return errorReply( "action: add, delete, rename, copy or describe" ).dump();
    }

    static const std::map<std::string, wxString> messages = { { "add", wxS( "Add Variant" ) },
                                                              { "delete", wxS( "Delete Variant" ) },
                                                              { "rename", wxS( "Rename Variant" ) },
                                                              { "copy", wxS( "Copy Variant" ) },
                                                              { "describe", wxS( "Edit Variant Description" ) } };

    json ops = commit->Empty() ? json::array() : SchPushCaptured( aSch, *commit, messages.at( action ) );
    SchAppendProjectItemOp( *sch, VARIANTS_KIID, before, ops );
    refreshAllSheets( aSch, *sch );
    SchFieldsTableVariantsChanged( aSch );

    json j = json::parse( SchVariants( aSch ) );
    j["ops"] = ops;
    return j.dump();
}


std::string KICADWEB::SchSetCurrentVariant( int aSch, const std::string& aName )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    wxString name = wx( aName );

    if( !name.IsEmpty() && name.CmpNoCase( GetDefaultVariantName() ) != 0 )
    {
        std::optional<wxString> found = findVariant( *sch, name );

        if( !found )
            return errorReply( "no variant named '" + aName + "' exists" ).dump();

        name = *found;
    }

    sch->SetCurrentVariant( name );
    refreshAllSheets( aSch, *sch );
    SchFieldsTableVariantsChanged( aSch );
    return SchVariants( aSch );
}


std::string KICADWEB::SchVariantsState( SCHEMATIC& aSch )
{
    // SCHEMATIC_SETTINGS' "variants" parameter's form, for every variant the schematic knows
    return SchBase64Encode( variantsJson( aSch ).dump() );
}


bool KICADWEB::SchVariantsSetState( SCHEMATIC& aSch, const std::string& aState, std::string* aError )
{
    json j = json::parse( SchBase64Decode( aState ), nullptr, false );

    if( !j.is_array() )
    {
        *aError = "variants: the state is not KiCad's variant list";
        return false;
    }

    std::map<wxString, wxString> wanted;

    for( const json& entry : j )
    {
        if( !entry.is_object() || !entry.contains( "name" ) || !entry["name"].is_string() )
        {
            *aError = "variants: an entry without a name";
            return false;
        }

        wanted[wx( entry["name"].get<std::string>() )] = wx( entry.value( "description", std::string() ) );
    }

    // VARIANT_PROXY_UNDO_ITEM::Restore() (the current variant is this copy's own, not the state's)
    std::set<wxString> current = variantNames( aSch );

    for( const auto& [name, description] : wanted )
    {
        if( current.erase( name ) == 0 )
            aSch.AddVariant( name );
    }

    for( const wxString& excess : current )
        aSch.DeleteVariantDefinition( excess );

    // Every variant keeps its entry (AddVariant()'s empty description included), as KiCad's save of
    // a variant added in this session holds it
    std::map<wxString, wxString>& descriptions = aSch.Settings().m_VariantDescriptions;
    descriptions = wanted;
    aSch.SetVariantDescription( wxEmptyString, wxEmptyString ); // invalidates variant text (no entry "")
    return true;
}


std::string KICADWEB::SchAnnotationState( SCHEMATIC& aSch )
{
    json j = { { "reused_sheet_suffixes", aSch.Settings().m_AnnotateReusedSheetSuffixes } };
    return SchBase64Encode( j.dump() );
}


bool KICADWEB::SchAnnotationSetState( SCHEMATIC& aSch, const std::string& aState, std::string* aError )
{
    json j = json::parse( SchBase64Decode( aState ), nullptr, false );

    if( !j.is_object() || !j.contains( "reused_sheet_suffixes" ) || !j["reused_sheet_suffixes"].is_boolean() )
    {
        *aError = "annotation: the state is not KiCad's annotation settings";
        return false;
    }

    bool suffixes = j["reused_sheet_suffixes"].get<bool>();

    if( aSch.Settings().m_AnnotateReusedSheetSuffixes != suffixes )
    {
        // DIALOG_ANNOTATE::storeReusedSheetMode()
        aSch.Settings().m_AnnotateReusedSheetSuffixes = suffixes;
        aSch.RefreshRefSuffixes();
    }

    return true;
}


void KICADWEB::SchAppendProjectItemOp( SCHEMATIC& aSch, const char* aKiid, const std::string& aBefore, json& aOps )
{
    const SCH_PROJECT_ITEM* item = SchProjectItem( aKiid );

    if( !item )
        return;

    std::string after = item->state( aSch );

    if( after == aBefore )
        return;

    aOps.push_back( { { "kind", "modify" },
                      { "kiid", aKiid },
                      { "type", item->type },
                      { "parent", SchProjectFileRel( aSch ) },
                      { "before", aBefore },
                      { "after", after } } );
}
