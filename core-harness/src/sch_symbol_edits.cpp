/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: eeschema's symbol edits beyond the selection tools (see sch_symbol_edits.h). Change and
 * Update Symbols are KiCad's CHANGE_SYMBOLS (patch 0070, DIALOG_CHANGE_SYMBOLS' logic); the dialog's
 * defaults and field list are its constructor's and updateFieldsList()'s. Variants are SCHEMATIC's own
 * calls as eeschema/api/api_handler_sch.cpp makes them, with its checks and messages. Derived from
 * KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later). Compiled against eeschema's
 * headers only (as schematic.cpp).
 */

#include "sch_symbol_edits.h"
#include "base64.h"
#include "design_parts.h"
#include "report_collector.h"
#include "sch_collab.h"
#include "sch_erc.h"
#include "sch_fields_table.h"
#include "sch_project_items.h"
#include "sch_setup.h"
#include "lib_tables.h"
#include "sch_symbols.h"
#include "sch_viewer.h"
#include "schematic.h"

#include <change_symbols.h>
#include <eeschema_settings.h>
#include <io/kicad/kicad_io_utils.h>
#include <lib_symbol.h>
#include <pgm_base.h>
#include <project.h>
#include <richio.h>
#include <sch_commit.h>
#include <sch_io/kicad_sexpr/sch_io_kicad_sexpr.h>
#include <sch_pin.h>
#include <sch_reference_list.h>
#include <sch_screen.h>
#include <sch_sheet.h>
#include <sch_symbol.h>
#include <schematic.h>
#include <schematic_settings.h>
#include <settings/color_settings.h>
#include <settings/settings_manager.h>
#include <string_utils.h>
#include <template_fieldnames.h>
#include <variant_symbol_utils.h>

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


/// Library symbols, from the libraries of the project and the user (lib_tables.h)
class SYMBOL_LIBS
{
public:
    SYMBOL_LIBS( SCHEMATIC& aSch, const std::string& aRoot ) :
            m_libs( SHAREDCOPPER::LIB_KIND::SYMBOL, &aSch.Project(), aRoot )
    {
    }

    const SHAREDCOPPER::LIBRARIES& Libraries() const { return m_libs; }

    /// The flattened library symbol (CHANGE_SYMBOLS flattens it again: a copy), or nullptr.
    LIB_SYMBOL* Get( const LIB_ID& aId ) const
    {
        if( !aId.IsValid() || !m_libs.Available( aId.GetLibNickname() ) )
            return nullptr;

        const LIB_SYMBOL* sym = SHAREDCOPPER::SchLibSymbol( m_libs.Path( aId.GetLibNickname() ),
                                                            utf8( aId.GetLibNickname() ),
                                                            utf8( aId.GetLibItemName() ), nullptr );
        return const_cast<LIB_SYMBOL*>( sym );
    }

private:
    SHAREDCOPPER::LIBRARIES m_libs;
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

    SHAREDCOPPER::SchViewerAfterEdit( aSch, all );
}

} // namespace


std::string SHAREDCOPPER::SchChangeSymbolsInfo( int aSch, const std::string& aJson )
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
        libs.push_back( json::parse( SHAREDCOPPER::LibNeed( req.libs->Libraries(), nick ) ) );

    j["libraries"] = libs;
    return j.dump();
}


std::string SHAREDCOPPER::SchChangeSymbols( int aSch, const std::string& aJson )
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


namespace
{

/// DIALOG_EDIT_SYMBOLS_LIBID's symbols: each one with its references (a sheet used twice has two), in their order.
struct LINKED_SYMBOL
{
    SCH_SYMBOL*           symbol;
    SCH_SCREEN*           screen;
    std::vector<wxString> references;
};


std::vector<LINKED_SYMBOL> linkedSymbols( SCHEMATIC& aSch )
{
    SCH_REFERENCE_LIST references;
    aSch.Hierarchy().GetSymbols( references, SYMBOL_FILTER_ALL, true /* include orphan symbols */ );

    std::vector<LINKED_SYMBOL>    out;
    std::map<SCH_SYMBOL*, size_t> at;

    for( unsigned ii = 0; ii < references.GetCount(); ii++ )
    {
        SCH_REFERENCE& item = references[ii];
        SCH_SYMBOL*    symbol = item.GetSymbol();
        auto [it, added] = at.try_emplace( symbol, out.size() );

        if( added )
            out.push_back( { symbol, item.GetSheetPath().LastScreen(), {} } );

        out[it->second].references.push_back( symbol->GetRef( &item.GetSheetPath() ) );
    }

    return out;
}


std::string libIdText( const LIB_ID& aId )
{
    return utf8( UnescapeString( aId.Format() ) );
}

} // namespace


std::string SHAREDCOPPER::SchSymbolLinks( int aSch, const std::string& aLibRoot )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    struct USES
    {
        int                symbols = 0;
        std::set<wxString> references;
    };

    SYMBOL_LIBS            libs( *sch, aLibRoot );
    std::map<LIB_ID, USES> links;
    std::set<wxString>     nicknames;

    for( const LINKED_SYMBOL& s : linkedSymbols( *sch ) )
    {
        USES& uses = links[s.symbol->GetLibId()];
        uses.symbols++;
        uses.references.insert( s.references.begin(), s.references.end() );
    }

    json out = json::array();

    for( const auto& [id, uses] : links )
    {
        std::vector<wxString> sorted( uses.references.begin(), uses.references.end() );
        std::sort( sorted.begin(), sorted.end(),
                   []( const wxString& a, const wxString& b )
                   {
                       return StrNumCmp( a, b, CMP_T::IGNORE_CASE ) < 0;
                   } );
        json references = json::array();

        for( const wxString& r : sorted )
            references.push_back( utf8( r ) );

        json link = { { "libId", libIdText( id ) }, { "symbols", uses.symbols }, { "references", references } };

        // Found in its library, or not; neither while the page still has to fetch that
        if( !id.IsValid() )
        {
            link["found"] = false;
        }
        else
        {
            const wxString nickname = id.GetLibNickname();

            if( libs.Libraries().Available( nickname ) )
                link["found"] = libs.Get( id ) != nullptr;
            else if( !json::parse( LibNeed( libs.Libraries(), nickname ) ).contains( "official" ) )
                link["found"] = false;

            nicknames.insert( nickname );
        }

        out.push_back( link );
    }

    json needs = json::array();

    for( const wxString& nick : nicknames )
        needs.push_back( json::parse( LibNeed( libs.Libraries(), nick ) ) );

    return json{ { "ok", true }, { "links", out }, { "libraries", needs } }.dump();
}


std::string SHAREDCOPPER::SchEditSymbolLinks( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch || !SchToolManager( aSch ) )
        return errorReply( "bad schematic handle" ).dump();

    json in = json::parse( aJson, nullptr, false );

    if( !in.is_object() || !in.value( "links", json() ).is_array() )
        return errorReply( "links: a list of {from, to}" ).dump();

    std::map<LIB_ID, LIB_ID> to;

    for( const json& link : in["links"] )
    {
        const LIB_ID from = parseLibId( link.value( "from", std::string() ) );
        const LIB_ID id = parseLibId( link.value( "to", std::string() ) );

        if( !id.IsValid() )
        {
            return errorReply( utf8( wxString::Format( _( "Symbol library identifier %s is not valid." ),
                                                       wx( link.value( "to", std::string() ) ) ) ) )
                    .dump();
        }

        if( from != id )
            to[from] = id;
    }

    // DIALOG_EDIT_SYMBOLS_LIBID::TransferDataFromWindow()
    const SYMBOL_LIBS           libs( *sch, in.value( "libRoot", std::string( "/symlib" ) ) );
    const bool                  updateFields = in.value( "updateFields", false );
    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
    std::set<LIB_ID>            reported;
    REPORT_COLLECTOR            reporter;
    int                         processed = 0;

    auto getName = []( const LIB_ID& aLibId )
    {
        return UnescapeString( aLibId.GetLibItemName().wx_str() );
    };

    for( const LINKED_SYMBOL& s : linkedSymbols( *sch ) )
    {
        auto it = to.find( s.symbol->GetLibId() );

        if( it == to.end() )
            continue;

        const LIB_ID&     id = it->second;
        const LIB_SYMBOL* symbol = libs.Get( id );

        if( !symbol )
        {
            if( reported.insert( id ).second )
            {
                reporter.Report( wxString::Format( _( "Symbol %s not found in any library." ), wx( libIdText( id ) ) ),
                                 RPT_SEVERITY_ERROR );
            }

            continue;
        }

        if( symbol->GetUnitCount() < s.symbol->GetUnit() )
        {
            reporter.Report( wxString::Format( _( "Cannot remap symbol %s to '%s': the new symbol has too few units." ),
                                               s.references.front(), wx( libIdText( id ) ) ),
                             RPT_SEVERITY_ERROR );
            continue;
        }

        commit->Modify( s.symbol, s.screen );
        s.screen->Remove( s.symbol );

        // If value is a proxy for the itemName then make sure it gets updated
        if( getName( s.symbol->GetLibId() ) == s.symbol->GetField( FIELD_T::VALUE )->GetText() )
            s.symbol->SetValueFieldText( getName( id ) );

        s.symbol->SetLibId( id );
        s.symbol->SetLibSymbol( symbol->Flatten().release() );
        s.screen->Append( s.symbol );
        s.screen->SetContentModified();

        if( updateFields )
        {
            s.symbol->UpdateFields( nullptr, false, /* update style */
                                    false,          /* update ref */
                                    false,          /* update other fields */
                                    false,          /* reset ref */
                                    true /* reset other fields */ );
        }

        processed++;
    }

    json ops = json::array();

    if( processed && !commit->Empty() )
        ops = SchPushCaptured( aSch, *commit, wxS( "Edit Symbol Library Links" ) );

    return json{ { "ok", true }, { "ops", ops }, { "processed", processed }, { "messages", reporter.Json() } }.dump();
}


namespace
{
/// linkedSymbols(), or the request's "selected" ones.
std::vector<LINKED_SYMBOL> requestedSymbols( SCHEMATIC& aSch, const json& aIn )
{
    std::vector<LINKED_SYMBOL> out = linkedSymbols( aSch );

    if( aIn.contains( "selected" ) && aIn["selected"].is_array() )
    {
        const std::set<std::string> selected = aIn["selected"].get<std::set<std::string>>();
        std::erase_if( out,
                       [&]( const LINKED_SYMBOL& aSymbol )
                       {
                           return !selected.contains( utf8( aSymbol.symbol->m_Uuid.AsString() ) );
                       } );
    }

    return out;
}
} // namespace


std::string SHAREDCOPPER::SchLibraryParts( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    const json in = json::parse( aJson, nullptr, false );

    if( !sch || !in.is_object() )
        return errorReply( "bad schematic handle or request" ).dump();

    const bool                           power = in.value( "power", false );
    DESIGN_PARTS<LIB_SYMBOL, LIB_SYMBOL> parts(
            []( LIB_SYMBOL& aPlaced, const LIB_SYMBOL& aPart ) { return aPlaced.Compare( aPart, 0 ) == 0; } );
    int left = 0;

    for( const LINKED_SYMBOL& s : requestedSymbols( *sch, in ) )
    {
        LIB_SYMBOL*  symbol = s.symbol->GetLibSymbolRef().get();
        const LIB_ID id = s.symbol->GetLibId();

        if( !symbol || id.GetLibItemName().empty() )
            continue;

        if( symbol->IsPower() && !power )
        {
            left++;
            continue;
        }

        parts.Add( libIdText( id ), UnescapeString( id.GetLibItemName().wx_str() ), s.references, *symbol,
                   [&]() { return symbol->Flatten(); } );
    }

    const json out = parts.Json(
            []( LIB_SYMBOL& aPart, const wxString& aName )
            {
                // SYMBOL_EDIT_FRAME::CopySymbolToClipboard()
                STRING_FORMATTER formatter;
                aPart.SetName( EscapeString( aName, CTX_LIBID ) );
                aPart.SetLibId( LIB_ID( wxEmptyString, EscapeString( aName, CTX_LIBID ) ) );
                SCH_IO_KICAD_SEXPR::FormatLibSymbol( &aPart, formatter );
                std::string text = formatter.GetString();
                KICAD_FORMAT::Prettify( text, KICAD_FORMAT::FORMAT_MODE::COMPACT_TEXT_PROPERTIES );
                return text;
            } );
    return json{ { "ok", true }, { "parts", out }, { "power", left } }.dump();
}


std::string SHAREDCOPPER::SchLinkParts( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    const json in = json::parse( aJson, nullptr, false );

    if( !sch || !SchToolManager( aSch ) || !in.is_object() )
        return errorReply( "bad schematic handle or request" ).dump();

    std::map<std::string, LIB_ID> to;

    for( const json& link : in.value( "links", json::array() ) )
    {
        const LIB_ID id = parseLibId( link.value( "to", std::string() ) );

        if( !id.IsValid() )
            return errorReply( "bad library id " + link.value( "to", std::string() ) ).dump();

        to[link.value( "from", std::string() )] = id;
    }

    // SCH_EDITOR_CONTROL::ExportSymbolsToLibrary()'s "Update schematic symbols to link to exported symbols"
    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
    int                         count = 0;

    for( const LINKED_SYMBOL& s : requestedSymbols( *sch, in ) )
    {
        auto it = to.find( libIdText( s.symbol->GetLibId() ) );

        if( it == to.end() || it->second == s.symbol->GetLibId() || !s.symbol->GetLibSymbolRef() )
            continue;

        std::unique_ptr<LIB_SYMBOL> symbol = s.symbol->GetLibSymbolRef()->Flatten();
        symbol->SetName( it->second.GetLibItemName() );
        symbol->SetLibId( it->second );

        commit->Modify( s.symbol, s.screen );
        s.screen->Remove( s.symbol );
        s.symbol->SetLibId( it->second );
        s.symbol->SetSchSymbolLibraryName( wxEmptyString );
        s.symbol->SetLibSymbol( symbol.release() );
        s.screen->Append( s.symbol );
        s.screen->SetContentModified();
        count++;
    }

    json ops = json::array();

    if( count && !commit->Empty() )
        ops = SchPushCaptured( aSch, *commit, wxS( "Update Library Identifiers" ) );

    return json{ { "ok", true }, { "ops", ops }, { "count", count } }.dump();
}


std::string SHAREDCOPPER::SchCompareSymbol( int aSch, const std::string& aKiid, const std::string& aLibRoot )
{
    SCHEMATIC*  sch = GetSchematic( aSch );
    SCH_SYMBOL* symbol =
            sch ? dynamic_cast<SCH_SYMBOL*>( sch->ResolveItem( KIID( wx( aKiid ) ), nullptr, true ) ) : nullptr;

    if( !symbol )
        return errorReply( "no symbol " + aKiid ).dump();

    // SCH_INSPECTION_TOOL::DiffSymbol()
    const LIB_ID      id = symbol->GetLibId();
    const wxString    nickname = id.GetLibNickname();
    const std::string name = utf8( UnescapeString( wxString( id.GetLibItemName() ) ) );
    const int         unit = std::max( 1, symbol->GetUnit() );
    const int         bodyStyle = std::max( 1, symbol->GetBodyStyle() );
    json              j = { { "ok", true },
                            { "reference", utf8( symbol->GetRef( &sch->CurrentSheet() ) ) },
                            { "lib", utf8( UnescapeString( nickname ) ) },
                            { "name", name },
                            { "differences", json::array() } };

    std::unique_ptr<LIB_SYMBOL> placed;

    if( symbol->GetLibSymbolRef() )
    {
        placed = symbol->GetLibSymbolRef()->Flatten();
        std::vector<SCH_FIELD> fields;

        for( SCH_FIELD& field : symbol->GetFields() )
        {
            fields.emplace_back( SCH_FIELD( placed.get(), field.GetId(), field.GetName( false ) ) );
            fields.back().CopyText( field );
            fields.back().SetAttributes( field );
            fields.back().Move( -symbol->GetPosition() );
        }

        placed->SetFields( fields );
    }

    BOX2I             box = placed ? SchSymbolBox( *placed, unit, bodyStyle ) : BOX2I();
    const LIB_SYMBOL* saved = nullptr;

    if( nickname.IsEmpty() )
    {
        j["missing"] = "This symbol doesn't name a library.";
    }
    else
    {
        SYMBOL_LIBS libs( *sch, aLibRoot );
        j["library"] = json::parse( LibNeed( libs.Libraries(), nickname ) );

        if( libs.Libraries().Available( nickname ) )
        {
            saved = libs.Get( id );

            if( !saved )
                j["missing"] = "The library no longer has " + name + ".";
        }
    }

    if( saved && placed )
    {
        std::unique_ptr<LIB_SYMBOL> library = saved->Flatten();
        REPORT_COLLECTOR            reporter;
        using FLAGS = SCH_ITEM::COMPARE_FLAGS;
        const int flags = sch->Settings().SymbolCompareFlags();
        const int fields = FLAGS::MISSING_FIELDS | FLAGS::EXTRA_FIELDS | FLAGS::FIELD_TEXT | FLAGS::FIELD_VISIBILITY
                           | FLAGS::FIELD_SIZE_AND_STYLE | FLAGS::FIELD_POSITIONS;
        j["same"] = placed->Compare( *library, flags, &reporter ) == 0;
        j["fieldsOnly"] = !j["same"].get<bool>() && placed->Compare( *library, flags & ~fields ) == 0;
        j["differences"] = reporter.Json();
        box.Merge( SchSymbolBox( *library, unit, bodyStyle ) );
        j["saved"] = SchSymbolSvg( *library, unit, bodyStyle, box );
    }

    if( placed )
    {
        // (A library symbol's reference is drawn as "C?": here it reads as on the sheet)
        SCH_FIELD& reference = placed->GetReferenceField();
        SCH_FIELD  asPlaced( placed.get(), FIELD_T::USER, wxS( "Placed reference" ) );
        asPlaced.SetAttributes( reference );
        asPlaced.SetPosition( reference.GetPosition() );
        asPlaced.SetText( symbol->GetRef( &sch->CurrentSheet(), true ) );
        asPlaced.SetVisible( reference.IsVisible() );

        if( asPlaced.GetTextColor() == COLOR4D::UNSPECIFIED )
            asPlaced.SetTextColor( ::GetColorSettings( DEFAULT_THEME )->GetColor( LAYER_REFERENCEPART ) );

        reference.SetVisible( false );
        placed->AddField( asPlaced );

        j["placed"] = SchSymbolSvg( *placed, unit, bodyStyle, box );
    }

    return j.dump();
}


std::string SHAREDCOPPER::SchEditSetPinAlt( int aSch, const std::string& aPinKiid, const std::string& aAlt )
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


std::string SHAREDCOPPER::SchSetVariantSymbol( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    json       in = json::parse( aJson, nullptr, false );

    if( !sch || !SchToolManager( aSch ) || !in.is_object() )
        return errorReply( "bad schematic handle or request" ).dump();

    // SCH_EDIT_TOOL::SetVariantSymbol() and ClearVariantSymbol()
    const std::string kiid = in.value( "kiid", std::string() );
    const wxString    variant = sch->GetCurrentVariant();
    SCH_SHEET_PATH&   sheet = sch->CurrentSheet();
    SCH_SCREEN*       screen = sheet.LastScreen();
    SCH_SYMBOL*       symbol = dynamic_cast<SCH_SYMBOL*>( sch->ResolveItem( KIID( wx( kiid ) ), nullptr, true ) );

    if( !symbol || !screen || symbol->GetParent() != screen )
        return errorReply( "no symbol " + kiid + " on this sheet" ).dump();

    if( variant.IsEmpty() )
        return errorReply( "Show a design variant first." ).dump();

    std::optional<SCH_SYMBOL_VARIANT> had = symbol->GetVariant( sheet, variant );
    const wxString before = had && had->m_SymbolOverride ? wxString( had->m_SymbolOverride->Format() ) : wxString();
    const std::string to = in.value( "libId", std::string() );
    const LIB_ID      id = to.empty() ? LIB_ID() : parseLibId( to );

    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );

    if( to.empty() || id == symbol->GetLibId() )
    {
        if( before.IsEmpty() )
            return json{ { "ok", true }, { "ops", json::array() } }.dump();

        commit->Modify( symbol, screen );
        symbol->ClearVariantSymbolOverride( sheet, variant );
    }
    else
    {
        SYMBOL_LIBS       libs( *sch, in.value( "libRoot", std::string( "/symlib" ) ) );
        const LIB_SYMBOL* candidate = libs.Get( id );

        if( !candidate )
            return errorReply( "The library doesn't have " + to + "." ).dump();

        std::unique_ptr<LIB_SYMBOL> flat = candidate->Flatten();

        if( const std::unique_ptr<LIB_SYMBOL>& base = symbol->GetLibSymbolRef() )
        {
            std::vector<VARIANT_COMPAT_RESULT> issues = ValidateVariantSymbolCompatibility( *base->Flatten(), *flat );

            if( !issues.empty() )
            {
                json j = errorReply( "This symbol doesn't fit" );
                j["issues"] = json::array();

                for( const VARIANT_COMPAT_RESULT& issue : issues )
                {
                    const std::string pin = "Pin " + utf8( issue.pinNumber );
                    std::string       says = utf8( issue.detail );

                    switch( issue.error )
                    {
                    case VARIANT_COMPAT_ERROR::MISSING_PIN_NUMBER:    says = pin + " is missing.";                    break;
                    case VARIANT_COMPAT_ERROR::EXTRA_PIN_NUMBER:      says = pin + " is extra.";                      break;
                    case VARIANT_COMPAT_ERROR::PIN_POSITION_MISMATCH: says = pin + " is in a different place.";       break;
                    case VARIANT_COMPAT_ERROR::PIN_TYPE_MISMATCH:     says = pin + " has a different electrical type."; break;
                    case VARIANT_COMPAT_ERROR::INSUFFICIENT_UNITS:    says = "It has fewer units.";                   break;
                    case VARIANT_COMPAT_ERROR::MISSING_BODY_STYLE:    says = "It has no alternate body style.";       break;
                    default:                                                                                         break;
                    }

                    if( std::find( j["issues"].begin(), j["issues"].end(), json( says ) ) == j["issues"].end() )
                        j["issues"].push_back( says );
                }

                return j.dump();
            }
        }

        commit->Modify( symbol, screen );

        if( const wxString key = id.Format(); !screen->GetLibSymbols().contains( key ) )
        {
            flat->SetParent();
            screen->AddLibSymbol( key, std::move( flat ) );
        }

        symbol->SetVariantSymbolOverride( sheet, variant, id );
    }

    for( SCH_ITEM* item : screen->Items().OfType( SCH_SYMBOL_T ) )
        item->ClearCaches();

    json ops = SchPushCaptured( aSch, *commit, to.empty() ? wxS( "Clear Variant Symbol" ) : wxS( "Set Variant Symbol" ) );

    if( !before.IsEmpty() )
        screen->PruneUnusedLibSymbol( before );

    return json{ { "ok", true }, { "ops", ops } }.dump();
}


std::string SHAREDCOPPER::SchVariants( int aSch )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    return json{ { "ok", true }, { "variants", variantsJson( *sch ) }, { "current", utf8( sch->GetCurrentVariant() ) } }
            .dump();
}


std::string SHAREDCOPPER::SchVariantEdit( int aSch, const std::string& aJson )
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


std::string SHAREDCOPPER::SchSetCurrentVariant( int aSch, const std::string& aName )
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


std::string SHAREDCOPPER::SchVariantsState( SCHEMATIC& aSch )
{
    // SCHEMATIC_SETTINGS' "variants" parameter's form, for every variant the schematic knows
    return SHAREDCOPPER::Base64Encode( variantsJson( aSch ).dump() );
}


bool SHAREDCOPPER::SchVariantsSetState( SCHEMATIC& aSch, const std::string& aState, std::string* aError )
{
    json j = json::parse( SHAREDCOPPER::Base64Decode( aState ), nullptr, false );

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


std::string SHAREDCOPPER::SchAnnotationState( SCHEMATIC& aSch )
{
    // Schematic Setup's Annotation page (sch_setup.h)
    return SchSetupPieceState( aSch, ANNOTATION_KIID );
}


void SHAREDCOPPER::SchAppendProjectItemOp( SCHEMATIC& aSch, const char* aKiid, const std::string& aBefore, json& aOps )
{
    const SCH_PROJECT_ITEM* item = SchProjectItem( aKiid );

    if( !item )
        return;

    std::string after = item->state( aSch );

    if( after == aBefore )
        return;

    json op = { { "kind", "modify" },
                { "kiid", aKiid },
                { "type", item->type },
                { "parent", SchProjectFileRel( aSch ) },
                { "before", aBefore },
                { "after", after } };

    // Values that merge one by one (sch_setup.h): the pointers that changed, and setting them on
    // `before` gives `after` (each is a whole value)
    if( item->mergeable )
    {
        json b = json::parse( SHAREDCOPPER::Base64Decode( aBefore ), nullptr, false );
        json a = json::parse( SHAREDCOPPER::Base64Decode( after ), nullptr, false );

        if( b.is_object() && a.is_object() )
        {
            std::vector<std::string> props = SchSettingsDiff( b, a );

            if( !props.empty() )
            {
                op["props"] = props;
                op["complete"] = true;
            }
        }
    }

    aOps.push_back( op );
}
