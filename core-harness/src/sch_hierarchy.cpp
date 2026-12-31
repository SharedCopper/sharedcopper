/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper schematic annotation and sheet pins (see sch_hierarchy.h). The annotation is eeschema's
 * (annotate.cpp through KiCad patch 0054) with DIALOG_ANNOTATE::OnAnnotateClick()'s arguments; the
 * sheet pin lists are PANEL_SYNC_SHEET_PINS::UpdateForms()'s and its actions GenericSync(), the
 * agent's removals and SCH_DRAWING_TOOLS::AutoPlaceAllSheetPins()'s placement. Derived from KiCad
 * sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 *
 * Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sch_hierarchy.h"
#include "sch_collab.h"
#include "sch_selection.h"
#include "sch_symbol_edits.h"
#include "sch_viewer.h"
#include "schematic.h"

#include <annotate_ops.h>
#include <eeschema_settings.h>
#include <pgm_base.h>
#include <reporter.h>
#include <sch_commit.h>
#include <sch_label.h>
#include <sch_reference_list.h>
#include <sch_screen.h>
#include <sch_sheet.h>
#include <sch_sheet_path.h>
#include <sch_sheet_pin.h>
#include <schematic.h>
#include <settings/settings_manager.h>
#include <string_utils.h>
#include <tools/sch_selection_tool.h>
#include <tools/sch_tool_utils.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <limits>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <vector>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


std::string kiidStr( const KIID& aId )
{
    return utf8( aId.AsString() );
}


EESCHEMA_SETTINGS* settings()
{
    return GetAppSettings<EESCHEMA_SETTINGS>( "eeschema" );
}


/// The annotation dialog's message window, as JSON
class JSON_REPORTER : public REPORTER
{
public:
    REPORTER& Report( const wxString& aText, SEVERITY aSeverity = RPT_SEVERITY_UNDEFINED ) override
    {
        REPORTER::Report( aText, aSeverity );
        const char* s = aSeverity == RPT_SEVERITY_ERROR     ? "error"
                        : aSeverity == RPT_SEVERITY_WARNING ? "warning"
                        : aSeverity == RPT_SEVERITY_ACTION  ? "action"
                                                            : "info";
        m_messages.push_back( { { "severity", s }, { "text", utf8( aText ) } } );
        return *this;
    }

    bool HasMessage() const override { return !m_messages.empty(); }

    json m_messages = json::array();
};


const char* scopeName( int aScope )
{
    switch( aScope )
    {
    case ANNOTATE_CURRENT_SHEET: return "sheet";
    case ANNOTATE_SELECTION: return "selection";
    default: return "all";
    }
}


ANNOTATE_SCOPE_T scopeOf( const std::string& aName )
{
    return aName == "sheet" ? ANNOTATE_CURRENT_SHEET : aName == "selection" ? ANNOTATE_SELECTION : ANNOTATE_ALL;
}


json defaults( SCHEMATIC& aSch )
{
    EESCHEMA_SETTINGS*  cfg = settings();
    SCHEMATIC_SETTINGS& s = aSch.Settings();

    // DIALOG_ANNOTATE::TransferDataToWindow(): the panel's scope, recursion and regrouping; the
    // project's order, method and first number; "keep existing annotation"
    json d;
    d["scope"] = scopeName( cfg ? cfg->m_AnnotatePanel.scope : 0 );
    d["recursive"] = cfg ? cfg->m_AnnotatePanel.recursive : true;
    d["regroup"] = cfg ? cfg->m_AnnotatePanel.regroup_units : false;
    d["order"] = s.m_AnnotateSortOrder == SORT_BY_Y_POSITION ? "y" : "x";
    d["method"] = s.m_AnnotateMethod == SHEET_NUMBER_X_100    ? "sheet100"
                  : s.m_AnnotateMethod == SHEET_NUMBER_X_1000 ? "sheet1000"
                                                              : "incremental";
    d["startNumber"] = s.m_AnnotateStartNum;
    d["reset"] = false;
    d["reusedSheets"] = s.m_AnnotateReusedSheetSuffixes ? "suffix" : "separate";
    return d;
}


json errorReply( const std::string& aError )
{
    return { { "ok", false }, { "error", aError }, { "ops", json::array() } };
}


/// The sheet path whose KIID path string is @a aPath.
std::optional<SCH_SHEET_PATH> sheetAt( SCHEMATIC& aSch, const std::string& aPath )
{
    for( const SCH_SHEET_PATH& path : aSch.Hierarchy() )
    {
        if( utf8( path.Path().AsString() ) == aPath )
            return path;
    }

    return std::nullopt;
}


const char* shapeName( LABEL_FLAG_SHAPE aShape )
{
    switch( aShape )
    {
    case LABEL_FLAG_SHAPE::L_INPUT: return "input";
    case LABEL_FLAG_SHAPE::L_OUTPUT: return "output";
    case LABEL_FLAG_SHAPE::L_BIDI: return "bidirectional";
    case LABEL_FLAG_SHAPE::L_TRISTATE: return "tristate";
    default: return "passive";
    }
}


/// PANEL_SYNC_SHEET_PINS::UpdateForms() for one sheet (labels in KIID order before the de-duplication,
/// where KiCad takes the R-tree's order, which differs between builds)
json syncLists( const SCH_SHEET_PATH& aPath )
{
    SCH_SHEET*  sheet = aPath.Last();
    SCH_SCREEN* screen = sheet->GetScreen();
    json        out;

    out["path"] = utf8( aPath.Path().AsString() );
    out["sheet"] = kiidStr( sheet->m_Uuid );
    out["name"] = utf8( sheet->GetName() );
    out["file"] = utf8( sheet->GetFileName() );
    out["matched"] = json::array();
    out["labels"] = json::array();
    out["pins"] = json::array();

    std::vector<SCH_HIERLABEL*> labels;

    if( screen )
    {
        for( SCH_ITEM* item : screen->Items().OfType( SCH_HIER_LABEL_T ) )
            labels.push_back( static_cast<SCH_HIERLABEL*>( item ) );
    }

    std::sort( labels.begin(), labels.end(), []( SCH_HIERLABEL* a, SCH_HIERLABEL* b ) { return a->m_Uuid < b->m_Uuid; } );

    // De-duplicate the hierarchical labels list
    std::set<wxString>          seen;
    std::vector<SCH_HIERLABEL*> dedup;

    for( SCH_HIERLABEL* label : labels )
    {
        if( seen.insert( label->GetText() ).second )
            dedup.push_back( label );
    }

    std::sort( dedup.begin(), dedup.end(),
               []( const SCH_HIERLABEL* a, const SCH_HIERLABEL* b )
               {
                   return StrNumCmp( a->GetText(), b->GetText(), CMP_T::IGNORE_CASE ) < 0;
               } );

    std::vector<SCH_SHEET_PIN*> pins = sheet->GetPins();

    for( SCH_HIERLABEL* label : dedup )
    {
        bool matched = false;

        for( size_t i = 0; i < pins.size(); i++ )
        {
            if( label->GetText() == pins[i]->GetText() && label->GetShape() == pins[i]->GetShape() )
            {
                out["matched"].push_back( { { "name", utf8( UnescapeString( label->GetText() ) ) },
                                            { "shape", shapeName( label->GetShape() ) },
                                            { "label", kiidStr( label->m_Uuid ) },
                                            { "pin", kiidStr( pins[i]->m_Uuid ) } } );
                pins.erase( pins.begin() + i );
                matched = true;
                break;
            }
        }

        if( !matched )
        {
            out["labels"].push_back( { { "kiid", kiidStr( label->m_Uuid ) },
                                       { "name", utf8( UnescapeString( label->GetText() ) ) },
                                       { "shape", shapeName( label->GetShape() ) } } );
        }
    }

    for( SCH_SHEET_PIN* pin : pins )
    {
        out["pins"].push_back( { { "kiid", kiidStr( pin->m_Uuid ) },
                                 { "name", utf8( UnescapeString( pin->GetText() ) ) },
                                 { "shape", shapeName( pin->GetShape() ) } } );
    }

    return out;
}


SCH_HIERLABEL* labelIn( SCH_SCREEN* aScreen, const std::string& aKiid )
{
    if( !aScreen )
        return nullptr;

    for( SCH_ITEM* item : aScreen->Items().OfType( SCH_HIER_LABEL_T ) )
    {
        if( kiidStr( item->m_Uuid ) == aKiid )
            return static_cast<SCH_HIERLABEL*>( item );
    }

    return nullptr;
}


SCH_SHEET_PIN* pinOf( SCH_SHEET* aSheet, const std::string& aKiid )
{
    for( SCH_SHEET_PIN* pin : aSheet->GetPins() )
    {
        if( kiidStr( pin->m_Uuid ) == aKiid )
            return pin;
    }

    return nullptr;
}

} // namespace


std::string SHAREDCOPPER::SchAnnotateDefaults( int aSch )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    return sch ? defaults( *sch ).dump() : "{}";
}


std::string SHAREDCOPPER::SchAnnotate( int aSch, const std::string& aJson )
{
    SCHEMATIC*   sch = GetSchematic( aSch );
    SCH_TOOL_SET t = SchTools( aSch );

    if( !sch || !t.sel )
        return errorReply( "the schematic's tools need its viewer" ).dump();

    json in = json::parse( aJson, nullptr, false );
    json d = defaults( *sch );

    if( in.is_object() )
        d.update( in );

    std::string      method = d.value( "method", "incremental" );
    ANNOTATE_ALGO_T  algo = method == "sheet100"    ? SHEET_NUMBER_X_100
                            : method == "sheet1000" ? SHEET_NUMBER_X_1000
                                                    : INCREMENTAL_BY_REF;
    ANNOTATE_ORDER_T order = d.value( "order", "x" ) == "y" ? SORT_BY_Y_POSITION : SORT_BY_X_POSITION;
    bool             reset = d.value( "reset", false );
    bool             regroup = reset && d.value( "regroup", false );

    // DIALOG_ANNOTATE::OnAnnotateClick(): annotation reads the reused-sheet mode from the project
    // (storeReusedSheetMode(): a project setting, the "annotation" item's op in the same group)
    std::string reused = d.value( "reusedSheets", "separate" );

    if( reused != "separate" && reused != "suffix" )
        return errorReply( "reusedSheets: separate or suffix" ).dump();

    std::string annotationBefore = SchAnnotationState( *sch );
    bool        suffixMode = reused == "suffix";

    if( sch->Settings().m_AnnotateReusedSheetSuffixes != suffixMode )
    {
        sch->Settings().m_AnnotateReusedSheetSuffixes = suffixMode;
        sch->RefreshRefSuffixes();
    }

    // ~DIALOG_ANNOTATE(): the order, the numbering and its first number are the project's too (Schematic
    // Setup's Annotation page), stored as the dialog closes: the same op
    SCHEMATIC_SETTINGS& projSettings = sch->Settings();
    projSettings.m_AnnotateSortOrder = order;
    projSettings.m_AnnotateMethod = algo;
    projSettings.m_AnnotateStartNum = d.value( "startNumber", 0 );

    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
    JSON_REPORTER               reporter;

    AnnotateSchematicSymbols( *sch, *t.sel, commit.get(), scopeOf( d.value( "scope", "all" ) ), order, algo,
                              d.value( "recursive", true ), d.value( "startNumber", 0 ), reset, regroup,
                              true /* repair timestamps */, reporter );

    json ops = commit->Empty() ? json::array() : SchPushCaptured( aSch, *commit, wxS( "Annotate" ) );
    SchAppendProjectItemOp( *sch, ANNOTATION_KIID, annotationBefore, ops );
    SchViewerRefresh( aSch );

    json j = json::parse( SchSelectionReply( aSch ) );
    j["ok"] = true;
    j["ops"] = ops;
    j["messages"] = reporter.m_messages;
    return j.dump();
}


std::string SHAREDCOPPER::SchClearAnnotation( int aSch, const std::string& aJson )
{
    SCHEMATIC*   sch = GetSchematic( aSch );
    SCH_TOOL_SET t = SchTools( aSch );

    if( !sch || !t.sel )
        return errorReply( "the schematic's tools need its viewer" ).dump();

    json in = json::parse( aJson, nullptr, false );
    json d = defaults( *sch );

    if( in.is_object() )
        d.update( in );

    // DIALOG_ANNOTATE::OnClearAnnotationClick()
    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
    JSON_REPORTER               reporter;

    DeleteSchematicAnnotation( *sch, *t.sel, *commit, scopeOf( d.value( "scope", "all" ) ), d.value( "recursive", true ),
                               reporter );

    json ops = commit->Empty() ? json::array() : SchPushCaptured( aSch, *commit, wxS( "Delete Annotation" ) );
    SchViewerRefresh( aSch );

    json j = json::parse( SchSelectionReply( aSch ) );
    j["ok"] = true;
    j["ops"] = ops;
    j["messages"] = reporter.m_messages;
    return j.dump();
}


std::string SHAREDCOPPER::SchIncrementAnnotations( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    const json in = json::parse( aJson, nullptr, false );

    if( !sch || !in.is_object() )
        return errorReply( "bad request" ).dump();

    // SCH_EDITOR_CONTROL::IncrementAnnotations()
    SCH_REFERENCE start;
    start.SetRef( wxString::FromUTF8( in.value( "from", "" ) ).Trim().Trim( false ) );

    if( start.IsSplitNeeded() )
        start.Split();

    long first = 0;

    if( start.GetRef().IsEmpty() || !start.GetRefNumber().ToLong( &first ) )
        return errorReply( "Enter a reference with a number, such as R5." ).dump();

    const long         by = in.value( "by", 1 );
    const bool         here = in.value( "scope", "all" ) == "sheet";
    SCH_REFERENCE_LIST references;
    sch->Hierarchy().GetSymbols( references, SYMBOL_FILTER_ALL );
    references.SplitReferences();

    std::map<long, wxString>    changed;
    std::set<long>              kept;
    std::vector<SCH_REFERENCE*> moving;

    for( SCH_REFERENCE& ref : references )
    {
        const wxString number = ref.GetRefNumber();
        long           num = 0;

        if( ref.GetRef() != start.GetRef() || !number.ToLong( &num ) )
            continue;

        if( num < first || ( here && ref.GetSheetPath() != sch->CurrentSheet() ) )
        {
            kept.insert( num );
            continue;
        }

        changed[num] = ref.GetRef() + number;
        moving.push_back( &ref );
    }

    if( !changed.empty() && changed.begin()->first + by < 1 )
        return errorReply( "The numbers would go below 1." ).dump();

    if( !changed.empty() && changed.rbegin()->first + by > std::numeric_limits<int>::max() )
        return errorReply( "The numbers would be too high." ).dump();

    json out = { { "ok", true }, { "ops", json::array() }, { "changed", json::array() }, { "taken", json::array() } };

    const auto after = [&]( long aNumber ) { return start.GetRef() + wxString::Format( wxS( "%ld" ), aNumber + by ); };

    for( const auto& [num, ref] : changed )
    {
        out["changed"].push_back( { utf8( ref ), utf8( after( num ) ) } );

        if( kept.contains( num + by ) )
            out["taken"].push_back( utf8( after( num ) ) );
    }

    if( in.value( "count", false ) || changed.empty() || by == 0 )
        return out.dump();

    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );

    for( SCH_REFERENCE* ref : moving )
    {
        const SCH_SHEET_PATH& sheet = ref->GetSheetPath();

        commit->Modify( ref->GetSymbol(), sheet.LastScreen(), RECURSE_MODE::NO_RECURSE );
        ref->GetSymbol()->SetUserRef( sheet, after( wxAtol( ref->GetRefNumber() ) ) );
    }

    json ops = SchPushCaptured( aSch, *commit, wxS( "Increment Annotations" ) );
    SchViewerRefresh( aSch );

    json j = json::parse( SchSelectionReply( aSch ) );
    j.update( out );
    j["ops"] = ops;
    return j.dump();
}


std::string SHAREDCOPPER::SchSheetPins( int aSch, const std::string& aSheetPath )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    json       out = json::array();

    if( !sch )
        return out.dump();

    for( const SCH_SHEET_PATH& path : sch->Hierarchy() )
    {
        // SyncAllSheetsPins(): every sheet below a top-level sheet
        if( path.size() < 2 || !path.Last() || !path.Last()->GetScreen() )
            continue;

        if( !aSheetPath.empty() && utf8( path.Path().AsString() ) != aSheetPath )
            continue;

        out.push_back( syncLists( path ) );
    }

    return out.dump();
}


std::string SHAREDCOPPER::SchSheetPinsSync( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    json       in = json::parse( aJson, nullptr, false );

    if( !sch || !in.is_object() )
        return errorReply( "bad request" ).dump();

    std::optional<SCH_SHEET_PATH> path = sheetAt( *sch, in.value( "path", "" ) );

    if( !path || path->size() < 2 )
        return errorReply( "no such sheet" ).dump();

    SCH_SHEET*     sheet = path->Last();
    SCH_SCREEN*    sheetScreen = path->at( path->size() - 2 )->GetScreen();
    SCH_SCREEN*    subScreen = sheet->GetScreen();
    std::string    action = in.value( "action", "" );
    SCH_HIERLABEL* label = labelIn( subScreen, in.value( "label", "" ) );
    SCH_SHEET_PIN* pin = pinOf( sheet, in.value( "pin", "" ) );

    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
    wxString                    message;

    if( action == "useLabel" || action == "usePin" )
    {
        if( !label || !pin )
            return errorReply( "choose a hierarchical label and a sheet pin" ).dump();

        // GenericSync(): one takes the other's name and shape
        if( action == "useLabel" )
        {
            commit->Modify( sheet, sheetScreen );
            pin->SetText( label->GetText() );
            pin->SetShape( label->GetShape() );
            message = wxS( "Modify Sheet Pin" );
        }
        else
        {
            commit->Modify( label, subScreen );
            label->SetText( pin->GetText() );
            label->SetShape( pin->GetShape() );
            message = wxS( "Modify Schematic Item" );
        }
    }
    else if( action == "removeLabel" )
    {
        if( !label )
            return errorReply( "no such hierarchical label" ).dump();

        // The agent's delete of the label on its sheet (SCH_EDIT_TOOL::DoDelete() of one label)
        commit->Remove( label, subScreen );
        message = wxS( "Delete" );
    }
    else if( action == "removePin" )
    {
        if( !pin )
            return errorReply( "no such sheet pin" ).dump();

        // DoDelete() of a sheet pin: the sheet loses it
        commit->Modify( sheet, sheetScreen );
        sheet->RemovePin( pin );   // (and frees it)
        message = wxS( "Delete" );
    }
    else if( action == "addPins" )
    {
        // AutoPlaceAllSheetPins() for the labels chosen (all unplaced ones when none are named)
        std::vector<SCH_HIERLABEL*> labels;
        std::vector<SCH_HIERLABEL*> unplaced = GetUnplacedSheetPinLabels( *sheet );

        if( in.contains( "labels" ) && in["labels"].is_array() )
        {
            for( SCH_HIERLABEL* l : unplaced )
            {
                for( const json& k : in["labels"] )
                {
                    if( k.is_string() && k.get<std::string>() == kiidStr( l->m_Uuid ) )
                        labels.push_back( l );
                }
            }
        }
        else
        {
            labels = unplaced;
        }

        if( labels.empty() )
            return errorReply( "No new hierarchical labels found." ).dump();

        commit->Modify( sheet, sheetScreen );
        AutoPlaceSheetPins( sheet, labels );
        message = wxS( "Auto-place Sheet Pins" );
    }
    else
    {
        return errorReply( "unknown action " + action ).dump();
    }

    json ops = SchPushCaptured( aSch, *commit, message );
    SchViewerRefresh( aSch );
    return json{ { "ok", true }, { "ops", ops } }.dump();
}
