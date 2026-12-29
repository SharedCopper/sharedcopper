/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the schematic's side of Update PCB / Update Schematic from PCB (sch_netlist.h).
 */

#include "sch_netlist.h"
#include "headless_app.h"
#include "report_collector.h"
#include "sch_collab.h"
#include "sch_viewer.h"
#include "schematic.h"

#include <backannotate.h>
#include <erc/erc.h>
#include <netlist_exporters/netlist_exporter_kicad.h>
#include <richio.h>
#include <sch_commit.h>
#include <sch_reference_list.h>
#include <sch_sheet_path.h>
#include <schematic.h>
#include <tools/sch_editor_control.h>

#include <nlohmann/json.hpp>

#include <memory>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return aStr.ToStdString( wxConvUTF8 );
}


json errorReply( const std::string& aWhy )
{
    return { { "ok", false }, { "error", aWhy } };
}


/// The dialog's options (DIALOG_UPDATE_FROM_PCB_BASE's initial values; KiCad keeps the user's last
/// choices in its dialog state, which a page keeps itself).
json backAnnotateDefaults()
{
    return { { "relink", false },           { "processFootprints", true }, { "processValues", true },
             { "processReferences", true }, { "processNetNames", true },   { "processAttributes", true },
             { "processOtherFields", true }, { "preferUnitSwaps", true },  { "preferPinSwaps", true } };
}

} // namespace


std::string SHAREDCOPPER::SchNetlistForPcb( int aSch, bool aAllowDuplicateSheetNames,
                                         const wxString& aNotAnnotatedMessage )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    // SCH_EDIT_FRAME::ReadyToNetlist(): every symbol annotated (the frame offers its Annotate dialog
    // here; the page offers its own), then the duplicate sheet name question
    SCH_REFERENCE_LIST refs;
    sch->Hierarchy().GetSymbols( refs, SYMBOL_FILTER_NON_POWER, true );

    // KiCad's messages, but for the symbols not annotated: its check stops at the first of them
    // (the frame's Annotate dialog fixes them all), so each is listed here, in the check's order
    json problems = json::array();

    if( refs.GetCount() > 0
        && refs.CheckAnnotation(
                [&]( ERCE_T aCode, const wxString& aMsg, SCH_REFERENCE*, SCH_REFERENCE* )
                {
                    if( aCode != ERCE_UNANNOTATED )
                        problems.push_back( utf8( wxString( aMsg ).Trim() ) );
                } ) )
    {
        json unannotated = json::array();

        for( unsigned ii = 0; ii < refs.GetCount(); ii++ )
        {
            const SCH_REFERENCE& ref = refs[ii];

            // SCH_REFERENCE::Split(): a reference that ends in '?' or not in a digit is not annotated
            const wxString written = ref.GetSymbol()->GetBaseRef( &ref.GetSheetPath() );

            if( !written.IsEmpty() && written.Last() != '?' && wxIsdigit( written.Last() ) )
                continue;

            wxString msg = wxString::Format( wxS( "Item not annotated: %s" ), written );

            if( ref.GetLibPart() && ref.GetLibPart()->GetUnitCount() > 1 && ref.GetUnit() > 0
                && ref.GetUnit() < 0x7FFFFFFF )
            {
                msg << wxString::Format( wxS( " (unit %d)" ), ref.GetUnit() );
            }

            if( wxString sheet = ref.GetSheetPath().PathHumanReadable(); sheet != wxS( "/" ) )
                msg << wxString::Format( wxS( " in sheet %s" ), sheet );

            unannotated.push_back( utf8( msg ) );
        }

        unannotated.insert( unannotated.end(), problems.begin(), problems.end() );

        json j = errorReply( utf8( aNotAnnotatedMessage.IsEmpty()
                                           ? _( "Updating PCB requires a fully annotated schematic." )
                                           : aNotAnnotatedMessage ) );
        j["annotation"] = true;
        j["annotationErrors"] = unannotated;
        return j.dump();
    }

    ERC_TESTER erc( sch );

    if( int dups = erc.TestDuplicateSheetNames( false ); dups > 0 && !aAllowDuplicateSheetNames )
    {
        json j = errorReply( utf8( _( "Error: duplicate sheet names. Continue?" ) ) );
        j["duplicateSheetNames"] = dups;
        return j.dump();
    }

    // MAIL_SCH_GET_NETLIST. (eeschema's PrepareForNetlist() first runs a global connection clean-up
    // as an edit of its own; here every edit was cleaned up as it was made, by its own commit.)
    STRING_FORMATTER formatter;

    {
        NETLIST_EXPORTER_KICAD exporter( sch, HeadlessKiway() );
        exporter.Format( &formatter, GNL_ALL | GNL_OPT_KICAD );
    }

    return json( { { "ok", true }, { "netlist", formatter.GetString() } } ).dump();
}


std::string SHAREDCOPPER::SchUpdateFromPcbDefaults()
{
    return backAnnotateDefaults().dump();
}


std::string SHAREDCOPPER::SchReferences( int aSch )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    SCH_REFERENCE_LIST refs;
    sch->Hierarchy().GetSymbols( refs, SYMBOL_FILTER_NON_POWER, true );

    json symbols = json::array();

    for( unsigned ii = 0; ii < refs.GetCount(); ii++ )
    {
        const SCH_SHEET_PATH& sheet = refs[ii].GetSheetPath();
        const SCH_SYMBOL*     symbol = refs[ii].GetSymbol();

        symbols.push_back( { { "path", utf8( sheet.PathAsString() + symbol->m_Uuid.AsString() ) },
                             { "ref", utf8( symbol->GetRef( &sheet ) ) } } );
    }

    return json( { { "suffixes", sch->FormatRefSuffixes() }, { "symbols", symbols } } ).dump();
}


std::string SHAREDCOPPER::SchUpdateFromPcb( int aSch, const std::string& aPcbNetlist, const std::string& aOptsJson,
                                            bool aDryRun )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    json o = backAnnotateDefaults();
    json in = json::parse( aOptsJson, nullptr, false );

    if( in.is_object() )
        o.update( in );

    // The dialog greys out "Reference designators" while re-linking
    bool relink = o.value( "relink", false );

    if( relink )
        o["processReferences"] = false;

    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
    REPORT_COLLECTOR            reporter;
    bool                        ok = false;

    try
    {
        BACK_ANNOTATE backAnno( *sch, SchToolManager( aSch ), *commit, reporter, relink,
                                o.value( "processFootprints", true ), o.value( "processValues", true ),
                                o.value( "processReferences", true ), o.value( "processNetNames", true ),
                                o.value( "processAttributes", true ), o.value( "processOtherFields", true ),
                                o.value( "preferUnitSwaps", true ), o.value( "preferPinSwaps", true ), aDryRun );

        ok = backAnno.BackAnnotateSymbols( aPcbNetlist );
    }
    catch( const IO_ERROR& e )
    {
        reporter.ReportTail( e.What(), RPT_SEVERITY_ERROR );
    }

    json ops = json::array();

    if( !aDryRun && ok && !commit->Empty() )
    {
        // (DIALOG_UPDATE_FROM_PCB::OnUpdateClick() then shows each sheet's references again: the
        // viewers do that for the sheet they show)
        ops = SchPushCaptured( aSch, *commit, wxS( "Update Schematic from PCB" ) );
        SchViewerRefresh( aSch );
    }

    json j;
    j["ok"] = ok;
    j["dryRun"] = aDryRun;
    j["options"] = o;
    j["report"] = reporter.Json();
    j["ops"] = ops;

    if( !ok )
        j["error"] = "nothing to update";

    return j.dump();
}


std::string SHAREDCOPPER::SchAssignFootprints( int aSch, const std::string& aCvpcbNetlist )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
    bool                        changed = false;

    try
    {
        changed = SCH_EDITOR_CONTROL::AssignFootprints( *sch, *commit, aCvpcbNetlist );
    }
    catch( const IO_ERROR& e )
    {
        return errorReply( utf8( e.What() ) ).dump();
    }

    json ops = json::array();

    if( changed && !commit->Empty() )
    {
        // (SCH_EDITOR_CONTROL::AssignFootprints() then syncs the frame's view: the viewers refresh)
        ops = SchPushCaptured( aSch, *commit, wxS( "Assign Footprints" ) );
        SchViewerRefresh( aSch );
    }

    return json( { { "ok", true }, { "ops", ops }, { "changed", changed } } ).dump();
}


PROJECT* SHAREDCOPPER::SchProject( int aSch )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    return sch ? &sch->Project() : nullptr;
}
