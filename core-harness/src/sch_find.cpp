/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: Find / Find and Replace and the net navigator without a frame (sch_find.h). The candidate
 * lists, the sheet order and the replace loops are SCH_FIND_REPLACE_TOOL's (eeschema/tools/
 * sch_find_replace_tool.cpp: nextMatch(), FindNext(), ReplaceAndFindNext(), ReplaceAll()) with the frame's
 * state as arguments; the matching and replacing are KiCad's own (SCH_ITEM::Matches() / Replace()). The net
 * navigator is net_navigator.cpp's data. Derived from KiCad sources (Copyright The KiCad Developers,
 * GPL-3.0-or-later). Compiled against eeschema's headers only.
 */

#include "sch_find.h"
#include "sch_collab.h"
#include "sch_viewer.h"
#include "schematic.h"

#include <connectivity/conn_navigation.h>
#include <eda_search_data.h>
#include <net_navigator.h>
#include <sch_commit.h>
#include <sch_field.h>
#include <sch_label.h>
#include <sch_pin.h>
#include <sch_screen.h>
#include <sch_sheet.h>
#include <sch_sheet_path.h>
#include <sch_sheet_pin.h>
#include <sch_symbol.h>
#include <schematic.h>
#include <schematic_settings.h>
#include <string_utils.h>
#include <tool/tool_manager.h>
#include <tools/sch_selection_tool.h>
#include <units_provider.h>
#include <wx/filename.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <optional>
#include <set>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aText )
{
    return std::string( aText.utf8_str() );
}


wxString wx( const std::string& aText )
{
    return wxString::FromUTF8( aText );
}


json errorReply( const std::string& aError )
{
    return json{ { "ok", false }, { "error", aError }, { "ops", json::array() } };
}


/// DIALOG_SCH_FIND::updateFlags(): the dialog's options as KiCad's search data (whole words over regex,
/// "selected only" over "current sheet only")
SCH_SEARCH_DATA searchData( const json& aIn )
{
    const json      o = aIn.value( "options", json::object() );
    SCH_SEARCH_DATA d;

    d.findString = wx( aIn.value( "find", "" ) );
    d.replaceString = wx( aIn.value( "replace", "" ) );
    d.matchCase = o.value( "matchCase", false );
    d.matchMode = o.value( "wholeWords", false ) ? EDA_SEARCH_MATCH_MODE::WHOLEWORD
                  : o.value( "regex", false )    ? EDA_SEARCH_MATCH_MODE::REGEX
                                                 : EDA_SEARCH_MATCH_MODE::PLAIN;
    d.searchAllFields = o.value( "hiddenFields", false );
    d.searchAllPins = o.value( "pins", false );
    d.searchSelectedOnly = o.value( "selectedOnly", false );
    d.searchCurrentSheetOnly = d.searchSelectedOnly || o.value( "currentSheetOnly", false );
    d.searchNetNames = o.value( "netNames", false );
    d.replaceReferences = o.value( "replaceReferences", false );
    return d;
}


SCH_ITEM* topOf( SCH_ITEM* aItem, std::string* aSub );


/// nextMatch()'s candidates of a sheet in its order: every item (the selection, for "selected only"), a
/// symbol's fields and pins, a sheet's fields and pins, a label's fields; by position, then KIID
std::vector<SCH_ITEM*> candidates( SCH_SCREEN* aScreen, const SCH_SHEET_PATH& aSheet, SCH_SELECTION_TOOL* aSel,
                                   bool aSelectedOnly )
{
    std::vector<SCH_ITEM*> sorted;

    auto addItem = [&]( SCH_ITEM* item )
    {
        sorted.push_back( item );

        if( item->Type() == SCH_SYMBOL_T )
        {
            SCH_SYMBOL* symbol = static_cast<SCH_SYMBOL*>( item );

            for( SCH_FIELD& field : symbol->GetFields() )
                sorted.push_back( &field );

            for( SCH_PIN* pin : symbol->GetPins( &aSheet ) )
                sorted.push_back( pin );
        }
        else if( item->Type() == SCH_SHEET_T )
        {
            SCH_SHEET* sheet = static_cast<SCH_SHEET*>( item );

            for( SCH_FIELD& field : sheet->GetFields() )
                sorted.push_back( &field );

            for( SCH_SHEET_PIN* pin : sheet->GetPins() )
                sorted.push_back( pin );
        }
        else if( item->IsType( { SCH_LABEL_LOCATE_ANY_T } ) )
        {
            SCH_LABEL_BASE* label = static_cast<SCH_LABEL_BASE*>( item );

            for( SCH_FIELD& field : label->GetFields() )
                sorted.push_back( &field );
        }
    };

    if( aSelectedOnly )
    {
        if( aSel )
        {
            for( EDA_ITEM* item : aSel->GetSelection() )
                addItem( static_cast<SCH_ITEM*>( item ) );
        }
    }
    else
    {
        for( SCH_ITEM* item : aScreen->Items() )
            addItem( item );
    }

    // (KiCad breaks ties by the items' KIIDs; a field's is made at each load, so every copy would order
    // fields at one place differently: ties go by the top item's KIID and the field's index or pin's KIID)
    std::vector<std::pair<SCH_ITEM*, std::string>> keyed;

    for( SCH_ITEM* item : sorted )
    {
        std::string sub;
        SCH_ITEM*   top = topOf( item, &sub );
        keyed.emplace_back( item, utf8( top->m_Uuid.AsString() ) + "/" + sub );
    }

    std::stable_sort( keyed.begin(), keyed.end(),
                      []( const auto& a, const auto& b )
                      {
                          VECTOR2I pa = a.first->GetPosition(), pb = b.first->GetPosition();

                          if( pa.x != pb.x )
                              return pa.x < pb.x;

                          if( pa.y != pb.y )
                              return pa.y < pb.y;

                          return a.second < b.second;
                      } );

    for( size_t i = 0; i < keyed.size(); i++ )
        sorted[i] = keyed[i].first;

    return sorted;
}


/// The top-level item a candidate belongs to (a field's or pin's parent), and its sub id: a field's index
/// among its parent's fields, a pin's or sheet pin's KIID
SCH_ITEM* topOf( SCH_ITEM* aItem, std::string* aSub )
{
    aSub->clear();

    if( aItem->Type() == SCH_FIELD_T && aItem->GetParent() )
    {
        SCH_ITEM* parent = static_cast<SCH_ITEM*>( aItem->GetParent() );
        int       i = 0;

        auto indexIn = [&]( std::vector<SCH_FIELD>& aFields )
        {
            for( SCH_FIELD& f : aFields )
            {
                if( &f == aItem )
                    *aSub = "field:" + std::to_string( i );

                i++;
            }
        };

        if( parent->Type() == SCH_SYMBOL_T )
            indexIn( static_cast<SCH_SYMBOL*>( parent )->GetFields() );
        else if( parent->Type() == SCH_SHEET_T )
            indexIn( static_cast<SCH_SHEET*>( parent )->GetFields() );
        else if( parent->IsType( { SCH_LABEL_LOCATE_ANY_T } ) )
            indexIn( static_cast<SCH_LABEL_BASE*>( parent )->GetFields() );

        return parent;
    }

    if( ( aItem->Type() == SCH_PIN_T || aItem->Type() == SCH_SHEET_PIN_T ) && aItem->GetParent() )
    {
        *aSub = ( aItem->Type() == SCH_PIN_T ? "pin:" : "sheetpin:" ) + utf8( aItem->m_Uuid.AsString() );
        return static_cast<SCH_ITEM*>( aItem->GetParent() );
    }

    return aItem;
}


/// The candidate a match names on its sheet, or nullptr
SCH_ITEM* resolve( const SCH_SHEET_PATH& aSheet, const std::string& aKiid, const std::string& aSub )
{
    for( SCH_ITEM* item : candidates( aSheet.LastScreen(), aSheet, nullptr, false ) )
    {
        std::string sub;
        SCH_ITEM*   top = topOf( item, &sub );

        if( utf8( top->m_Uuid.AsString() ) == aKiid && sub == aSub )
            return item;
    }

    return nullptr;
}


std::optional<SCH_SHEET_PATH> sheetOf( SCHEMATIC& aSch, const json& aIn, const char* aKey )
{
    std::string path = aIn.value( aKey, "" );

    if( path.empty() )
        return std::nullopt;

    return aSch.Hierarchy().GetSheetPathByKIIDPath( KIID_PATH( wx( path ) ) );
}


/// The viewer's units (sch_viewer.cpp): nm, a box as [x, y, w, h]
constexpr double NM_PER_IU = 100.0;


json box( const BOX2I& aBox )
{
    return json::array( { aBox.GetX() * NM_PER_IU, aBox.GetY() * NM_PER_IU, aBox.GetWidth() * NM_PER_IU,
                          aBox.GetHeight() * NM_PER_IU } );
}


json matchJson( SCH_ITEM* aItem, const SCH_SHEET_PATH& aSheet, UNITS_PROVIDER& aUnits )
{
    std::string sub;
    SCH_ITEM*   top = topOf( aItem, &sub );
    BOX2I       bb = aItem->GetBoundingBox();

    return json{ { "sheet", utf8( aSheet.Path().AsString() ) },
                 { "page", utf8( aSheet.GetPageNumber() ) },
                 { "kiid", utf8( top->m_Uuid.AsString() ) },
                 { "sub", sub },
                 { "type", utf8( aItem->GetClass() ) },
                 { "text", utf8( aItem->GetItemDescription( &aUnits, false ) ) },
                 { "x", bb.GetCenter().x * NM_PER_IU },
                 { "y", bb.GetCenter().y * NM_PER_IU },
                 { "bbox", box( bb ) } };
}

} // namespace


std::string SHAREDCOPPER::SchFind( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    json            in = json::parse( aJson, nullptr, false );
    SCH_SEARCH_DATA data = searchData( in.is_object() ? in : json::object() );
    UNITS_PROVIDER  units( schIUScale, EDA_UNITS::MILS );
    json            matches = json::array();

    if( data.findString.IsEmpty() )
        return json{ { "ok", true }, { "matches", matches } }.dump();

    TOOL_MANAGER*       tools = SchToolManager( aSch );
    SCH_SELECTION_TOOL* sel = tools ? tools->GetTool<SCH_SELECTION_TOOL>() : nullptr;

    // FindNext(): the sheet shown only, or every sheet in page order (the client sheet paths of every screen)
    std::vector<SCH_SHEET_PATH> paths;

    if( data.searchCurrentSheetOnly )
    {
        std::optional<SCH_SHEET_PATH> current = sheetOf( *sch, in, "sheet" );

        if( !current )
            return errorReply( "the sheet shown is needed for \"Search the current sheet only\"" ).dump();

        paths.push_back( *current );
    }
    else
    {
        SCH_SCREENS    screens( sch->Root() );
        SCH_SHEET_LIST list;
        screens.BuildClientSheetPathList();

        for( SCH_SCREEN* screen = screens.GetFirst(); screen; screen = screens.GetNext() )
        {
            for( SCH_SHEET_PATH& sheet : screen->GetClientSheetPaths() )
                list.push_back( sheet );
        }

        list.SortByPageNumbers( false );
        paths.assign( list.begin(), list.end() );
    }

    for( SCH_SHEET_PATH& sheet : paths )
    {
        // (as the frame shows the sheet before FindNext() looks at its items: a reused sheet's references are
        // its instance's, so every copy describes and boxes the same text, whichever sheet it shows)
        sheet.UpdateAllScreenReferences();

        for( SCH_ITEM* item : candidates( sheet.LastScreen(), sheet, sel, data.searchSelectedOnly ) )
        {
            if( item->Matches( data, &sheet ) )
                matches.push_back( matchJson( item, sheet, units ) );
        }
    }

    // (and the sheet this copy shows takes its own references back)
    sch->CurrentSheet().UpdateAllScreenReferences();

    json out = { { "ok", true }, { "matches", matches } };

    // KiCad's status line
    if( matches.empty() )
        out["message"] = "No matches found.";

    return out.dump();
}


std::string SHAREDCOPPER::SchReplace( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    json in = json::parse( aJson, nullptr, false );

    if( !in.is_object() || !in.contains( "match" ) || !in["match"].is_object() )
        return errorReply( "match: a match from Find" ).dump();

    SCH_SEARCH_DATA               data = searchData( in );
    const json&                   m = in["match"];
    std::optional<SCH_SHEET_PATH> sheet = sheetOf( *sch, m, "sheet" );
    SCH_ITEM*                     item = sheet ? resolve( *sheet, m.value( "kiid", "" ), m.value( "sub", "" ) ) : nullptr;

    if( data.findString.IsEmpty() )
        return errorReply( "Nothing to find." ).dump();

    if( !item || !item->Matches( data, &*sheet ) )
        return errorReply( "The match is no longer there." ).dump();

    // ReplaceAndFindNext(): the item (a field's or pin's parent) modified in one commit
    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
    std::string                 sub;
    commit->Modify( topOf( item, &sub ), sheet->LastScreen(), RECURSE_MODE::NO_RECURSE );

    bool replaced = item->Replace( data, &*sheet );
    json ops = json::array();

    if( replaced )
    {
        sheet->UpdateAllScreenReferences();
        ops = SchPushCaptured( aSch, *commit, wxS( "Find and Replace" ) );
    }
    else
    {
        commit->Revert();
    }

    return json{ { "ok", true }, { "ops", ops }, { "replaced", replaced } }.dump();
}


std::string SHAREDCOPPER::SchReplaceAll( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    json            in = json::parse( aJson, nullptr, false );
    SCH_SEARCH_DATA data = searchData( in.is_object() ? in : json::object() );

    if( data.findString.IsEmpty() )
        return errorReply( "Nothing to find." ).dump();

    TOOL_MANAGER*       tools = SchToolManager( aSch );
    SCH_SELECTION_TOOL* sel = tools ? tools->GetTool<SCH_SELECTION_TOOL>() : nullptr;

    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
    const bool                  sharedRefs = sch->Settings().m_AnnotateReusedSheetSuffixes;
    std::set<EDA_ITEM*>         replacedRefs;
    std::set<SCH_ITEM*>         modified;
    int                         count = 0;

    // Replacing changes references, so decide which copies share before any of them do
    const std::set<KIID> splitCopies = sharedRefs ? sch->SplitUnitSymbols() : std::set<KIID>();

    auto doReplace = [&]( SCH_ITEM* aItem, SCH_SHEET_PATH* aSheet )
    {
        SCH_FIELD*  field = dynamic_cast<SCH_FIELD*>( aItem );
        SCH_SYMBOL* parent = field && field->GetId() == FIELD_T::REFERENCE ? dynamic_cast<SCH_SYMBOL*>( field->GetParent() )
                                                                          : nullptr;
        EDA_ITEM* sharedRef = nullptr;

        if( sharedRefs && parent && !splitCopies.contains( parent->m_Uuid ) )
            sharedRef = parent;

        // One replacement already reached every instance, and repeating it would compound R1 to R100
        if( sharedRef && replacedRefs.contains( sharedRef ) )
            return;

        // (the item's top-level parent, once: a capturing commit records whole items)
        std::string sub;
        SCH_ITEM*   top = topOf( aItem, &sub );

        if( modified.insert( top ).second )
            commit->Modify( top, aSheet->LastScreen(), RECURSE_MODE::NO_RECURSE );

        if( aItem->Replace( data, aSheet ) )
        {
            count++;

            if( sharedRef )
                replacedRefs.insert( sharedRef );
        }
    };

    auto nextMatch = [&]( SCH_SCREEN* aScreen, SCH_SHEET_PATH& aSheet, SCH_ITEM* aAfter ) -> SCH_ITEM*
    {
        bool past = !aAfter;

        for( SCH_ITEM* item : candidates( aScreen, aSheet, sel, data.searchSelectedOnly ) )
        {
            if( item == aAfter )
                past = true;
            else if( past && item->Matches( data, &aSheet ) )
                return item;
        }

        return nullptr;
    };

    std::optional<SCH_SHEET_PATH> current = sheetOf( *sch, in, "sheet" );

    if( data.searchCurrentSheetOnly || data.searchSelectedOnly )
    {
        if( !current )
            return errorReply( "the sheet shown is needed for \"Search the current sheet only\"" ).dump();

        for( SCH_ITEM* item = nextMatch( current->LastScreen(), *current, nullptr ); item;
             item = nextMatch( current->LastScreen(), *current, item ) )
        {
            doReplace( item, &*current );
        }
    }
    else
    {
        SCH_SHEET_LIST allSheets = sch->Hierarchy();
        SCH_SCREENS    screens( sch->Root() );

        for( SCH_SCREEN* screen = screens.GetFirst(); screen; screen = screens.GetNext() )
        {
            SCH_SHEET_LIST sheets = allSheets.FindAllSheetsForScreen( screen );

            for( unsigned ii = 0; ii < sheets.size(); ++ii )
            {
                for( SCH_ITEM* item = nextMatch( screen, sheets[ii], nullptr ); item;
                     item = nextMatch( screen, sheets[ii], item ) )
                {
                    if( ii == 0 )
                    {
                        doReplace( item, &sheets[0] );
                    }
                    else if( item->Type() == SCH_FIELD_T )
                    {
                        // References must be handled for each distinct sheet
                        if( static_cast<SCH_FIELD*>( item )->GetId() == FIELD_T::REFERENCE )
                            doReplace( item, &sheets[ii] );
                    }
                }
            }
        }
    }

    json ops = json::array();

    if( count )
    {
        ops = SchPushCaptured( aSch, *commit, wxS( "Find and Replace All" ) );

        if( current )
            current->UpdateAllScreenReferences();
    }
    else
    {
        commit->Revert();
    }

    return json{ { "ok", true }, { "ops", ops }, { "count", count } }.dump();
}


std::string SHAREDCOPPER::SchNetNavigatorNets( int aSch )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    // RefreshNetNavigator(): every net of the connectivity, shown unescaped, sorted
    const SCH_CONNECTIVITY::NAVIGATION_QUERY query( *sch );
    std::vector<std::string>                 names;

    for( const wxString& name : query.NetNames() )
        names.push_back( utf8( UnescapeString( name ) ) );

    std::sort( names.begin(), names.end() );
    names.erase( std::unique( names.begin(), names.end() ), names.end() );
    return json{ { "ok", true }, { "nets", names } }.dump();
}


std::string SHAREDCOPPER::SchNetNavigatorNet( int aSch, const std::string& aNet )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    const SCH_CONNECTIVITY::NAVIGATION_QUERY query( *sch );
    wxString                                 net;

    // (the page has the name as shown: find the net it is)
    for( const wxString& name : query.NetNames() )
    {
        if( utf8( UnescapeString( name ) ) == aNet )
            net = name;
    }

    if( net.IsEmpty() )
        return errorReply( "no net '" + aNet + "'" ).dump();

    UNITS_PROVIDER units( schIUScale, EDA_UNITS::MILS );
    json           sheets = json::array();

    // MakeNetNavigatorNode(): a node per sheet (the top-level sheet's name, then the sub-sheets'), under it
    // the net's items but its lines, junctions and bus entries, each with the tree's text
    for( const auto& [sheetPath, items] : query.NetItems( net, true ) )
    {
        if( !sheetPath.Last() )
            continue;

        wxString txt;

        if( !sheetPath.empty() && sheetPath.at( 0 )->GetScreen() )
        {
            txt = sheetPath.at( 0 )->GetField( FIELD_T::SHEET_NAME )->GetShownText( FOR_GUI );

            if( txt.IsEmpty() )
                txt = wxFileName( sheetPath.at( 0 )->GetScreen()->GetFileName() ).GetName();

            for( unsigned i = 1; i < sheetPath.size(); i++ )
                txt << wxS( "/" ) << sheetPath.at( i )->GetField( FIELD_T::SHEET_NAME )->GetShownText( FOR_GUI );
        }
        else
        {
            txt = sheetPath.PathHumanReadable( true, true );
        }

        json list = json::array();

        for( const SCH_ITEM* item : items )
        {
            if( item->Type() == SCH_LINE_T || item->Type() == SCH_JUNCTION_T || item->Type() == SCH_BUS_WIRE_ENTRY_T
                || item->Type() == SCH_BUS_BUS_ENTRY_T )
            {
                continue;
            }

            // (a pin is shown by its symbol: the page selects and centres that)
            const SCH_ITEM* top = item->Type() == SCH_PIN_T && item->GetParent()
                                          ? static_cast<const SCH_ITEM*>( item->GetParent() )
                                          : item;
            BOX2I bb = item->GetBoundingBox();
            list.push_back( { { "kiid", utf8( top->m_Uuid.AsString() ) },
                              { "text", utf8( GetNetNavigatorItemText( item, sheetPath, &units ) ) },
                              { "x", bb.GetCenter().x * NM_PER_IU },
                              { "y", bb.GetCenter().y * NM_PER_IU },
                              { "bbox", box( bb ) } } );
        }

        // (SortChildren(): by text)
        std::sort( list.begin(), list.end(), []( const json& a, const json& b ) { return a["text"] < b["text"]; } );
        sheets.push_back( { { "path", utf8( sheetPath.Path().AsString() ) }, { "name", utf8( txt ) }, { "items", list } } );
    }

    std::sort( sheets.begin(), sheets.end(), []( const json& a, const json& b ) { return a["name"] < b["name"]; } );
    return json{ { "ok", true }, { "net", aNet }, { "sheets", sheets } }.dump();
}


namespace
{
/// A sub-sheet's path from a request (the root has no sheet symbol to change), or an error
std::optional<SCH_SHEET_PATH> subSheet( SCHEMATIC& aSch, const json& aIn, std::string* aError )
{
    std::optional<SCH_SHEET_PATH> path = sheetOf( aSch, aIn, "path" );

    if( !path )
        *aError = "no sheet " + aIn.value( "path", "" );
    else if( path->size() < 2 )
        *aError = "the root sheet has no sheet symbol to change";

    return aError->empty() ? path : std::nullopt;
}
} // namespace


std::string SHAREDCOPPER::SchSheetRename( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    json                          in = json::parse( aJson, nullptr, false );
    std::string                   err;
    std::optional<SCH_SHEET_PATH> path = in.is_object() ? subSheet( *sch, in, &err ) : std::nullopt;

    if( !path )
        return errorReply( err.empty() ? "path, name" : err ).dump();

    wxString name = wx( in.value( "name", "" ) );

    if( name.Trim( true ).Trim( false ).IsEmpty() )
        return errorReply( "Enter a sheet name." ).dump();

    if( name == path->Last()->GetName() )
        return json{ { "ok", true }, { "ops", json::array() } }.dump();

    // renameSheet(): the sheet's name, on its parent's screen (the sheet symbol is an item there; one
    // SCH_SHEET for every path to it, so renameIdenticalSheets() changes nothing more in the model)
    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
    SCH_SHEET_PATH              parent = *path;
    parent.pop_back();
    commit->Modify( path->Last(), parent.LastScreen() );
    path->Last()->SetName( name );
    json ops = SchPushCaptured( aSch, *commit, wxS( "Rename Sheet" ) );
    return json{ { "ok", true }, { "ops", ops } }.dump();
}


std::string SHAREDCOPPER::SchSheetSetPage( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    json                          in = json::parse( aJson, nullptr, false );
    std::string                   err;
    std::optional<SCH_SHEET_PATH> path = in.is_object() ? subSheet( *sch, in, &err ) : std::nullopt;

    if( !path )
        return errorReply( err.empty() ? "path, page" : err ).dump();

    wxString page = wx( in.value( "page", "" ) );

    // wxFILTER_ALPHANUMERIC: letters and digits only
    if( page.IsEmpty() || !std::all_of( page.begin(), page.end(), []( wxUniChar c ) { return wxIsalnum( c ); } ) )
        return errorReply( "Page number can contain only letters and digits." ).dump();

    if( page == path->GetPageNumber() )
        return json{ { "ok", true }, { "ops", json::array() } }.dump();

    // EDIT_PAGE_NUMBER: the sheet symbol (its instance's page) on its parent's screen
    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
    SCH_SHEET_PATH              parent = *path;
    parent.pop_back();
    commit->Modify( path->Last(), parent.LastScreen() );
    path->SetPageNumber( page );

    // (the frame also sets the shown screen's page for its title block: each viewer does as it shows a sheet)
    json ops = SchPushCaptured( aSch, *commit, wxS( "Change Page Number" ) );
    return json{ { "ok", true }, { "ops", ops } }.dump();
}
