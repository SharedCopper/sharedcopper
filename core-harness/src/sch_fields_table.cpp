/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the Symbol Fields Table and BOM export (sch_fields_table.h). What the dialog does around
 * KiCad's model follows eeschema/dialogs/dialog_symbol_fields_table.cpp and
 * common/dialogs/dialog_fields_table.cpp at the pinned commit (Copyright The KiCad Developers,
 * GPL-3.0-or-later); the model, the presets and the export are KiCad's own code.
 *
 * Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sch_fields_table.h"
#include "base64.h"
#include "fields_table.h"
#include "report_collector.h"
#include "sch_collab.h"
#include "sch_erc.h"
#include "sch_viewer.h"
#include "schematic.h"

#include <cli/exit_codes.h>
#include <common.h>
#include <jobs/job_export_bom.h>
#include <jobs/job_export_sch_pythonbom.h>
#include <project.h>
#include <project/project_file.h>
#include <sch_commit.h>
#include <sch_export_jobs.h>
#include <sch_reference_list.h>
#include <sch_sheet.h>
#include <sch_sheet_path.h>
#include <sch_symbol.h>
#include <schematic.h>
#include <schematic_settings.h>
#include <settings/bom_settings.h>
#include <symbol_fields_data_model.h>
#include <template_fieldnames.h>

#include <nlohmann/json.hpp>

#include <wx/filefn.h>
#include <wx/filename.h>
#include <wx/tokenzr.h>
#include <wx/translation.h>

#include <atomic>
#include <cstdio>
#include <fstream>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <sstream>

using json = nlohmann::json;
using namespace SHAREDCOPPER;

namespace
{
std::string utf8( const wxString& aStr )
{
    return aStr.ToStdString( wxConvUTF8 );
}


wxString wx( const std::string& aStr )
{
    return wxString::FromUTF8( aStr );
}


using MODEL = SHAREDCOPPER::LASTING_MODEL<SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL>;


/// An open table: the dialog's model and what the dialog keeps around it, following the schematic as
/// the dialog's SCHEMATIC_LISTENER does.
class FIELDS_TABLE : public FIELDS_TABLE_SESSION, public SCHEMATIC_LISTENER
{
public:
    FIELDS_TABLE( SCHEMATIC& aSch ) :
            m_sch( aSch ),
            m_templates( aSch.Project().GetProjectFile().m_TemplateFieldNames )
    {
        // DIALOG_SYMBOL_FIELDS_TABLE's constructor: every non-power symbol of the hierarchy (a field case
        // conflict is resolved there by a dialog first; here it is reported)
        m_sch.Hierarchy().GetSymbols( m_symbols, SYMBOL_FILTER_NON_POWER );
        m_conflicts = DetectFieldCaseConflicts( m_symbols ).size();
        m_model = std::make_unique<MODEL>( m_symbols );
        loadFieldNames();
        m_sch.AddListener( this );
    }

    ~FIELDS_TABLE() override { m_sch.RemoveListener( this ); }

    MODEL&                           Model() override { return *m_model; }
    ROW_STATE                        RowState( int aRow ) override { return m_model->GetRowState( aRow ); }
    const FIELDS_TABLE_BOM_SETTINGS& Settings() override { return m_sch.Settings(); }
    size_t                           Count() override { return m_model->GetReferenceList().GetCount(); }
    size_t                           Conflicts() override { return m_conflicts; }
    TEMPLATES&                       Templates() { return m_templates; }

    /// DIALOG_SYMBOL_FIELDS_TABLE::setScope(): {"scope"? ("all" | "sheet" | "sheetRecursive"), "path"?}
    std::string SetScope( const json& aScope ) override
    {
        using SCOPE = SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL::SCOPE;
        const std::string name = aScope.value( "scope", "all" );
        SCH_SHEET_PATH    path = m_sch.Hierarchy().at( 0 );
        SCOPE             scope = SCOPE::SCOPE_ALL;

        if( name == "sheet" )
            scope = SCOPE::SCOPE_SHEET;
        else if( name == "sheetRecursive" )
            scope = SCOPE::SCOPE_SHEET_RECURSIVE;
        else if( name != "all" )
            return "unknown scope '" + name + "'";

        if( std::string sheet = aScope.value( "path", "" ); !sheet.empty() )
        {
            std::optional<SCH_SHEET_PATH> found = m_sch.Hierarchy().GetSheetPathByKIIDPath( KIID_PATH( wx( sheet ) ) );

            if( !found )
                return "no sheet " + sheet;

            path = *found;
        }

        m_model->SetPath( path );
        m_model->SetScope( scope );
        m_model->RebuildRows();
        return "";
    }

    // SCHEMATIC_LISTENER: DIALOG_SYMBOL_FIELDS_TABLE::OnSchItemsAdded / Removed / Changed
    void OnSchItemsAdded( SCHEMATIC& aSch, std::vector<SCH_ITEM*>& aItems ) override
    {
        follow( aItems, false );
    }

    void OnSchItemsChanged( SCHEMATIC& aSch, std::vector<SCH_ITEM*>& aItems ) override
    {
        follow( aItems, true );
    }

    void OnSchItemsRemoved( SCHEMATIC& aSch, std::vector<SCH_ITEM*>& aItems ) override
    {
        for( SCH_ITEM* item : aItems )
        {
            if( item->Type() == SCH_SYMBOL_T )
                m_model->RemoveSymbol( *static_cast<SCH_SYMBOL*>( item ) );
            else if( item->Type() == SCH_SHEET_T )
                m_model->RemoveReferences(
                        GetSymbolFieldsTableSheetRefs( m_sch.Hierarchy(), *static_cast<SCH_SHEET*>( item ) ) );
        }

        m_model->RebuildRows();
    }

private:
    /// DIALOG_SYMBOL_FIELDS_TABLE::LoadFieldNames()
    void loadFieldNames()
    {
        for( FIELD_T id : { FIELD_T::REFERENCE, FIELD_T::VALUE, FIELD_T::FOOTPRINT, FIELD_T::DATASHEET,
                            FIELD_T::DESCRIPTION } )
        {
            AddMandatoryField( id );
        }

        // Generated fields present only in the fields table
        AddField( SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL::QUANTITY_VARIABLE, _( "Qty" ), false );
        AddField( SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL::ITEM_NUMBER_VARIABLE, _( "#" ), false );

        std::set<wxString> userFieldNames;

        for( const SCH_REFERENCE& ref : m_symbols )
        {
            for( const SCH_FIELD& field : ref.GetSymbol()->GetFields() )
            {
                if( !field.IsMandatory() && !field.IsPrivate() )
                    userFieldNames.insert( field.GetName() );
            }
        }

        for( const wxString& name : userFieldNames )
            AddField( name, GetGeneratedFieldDisplayName( name ), false );

        for( const TEMPLATE_FIELDNAME& templateField : m_templates.GetResolvedTemplateFieldNames() )
        {
            if( userFieldNames.count( templateField.m_Name ) == 0 )
                AddField( templateField.m_Name, GetGeneratedFieldDisplayName( templateField.m_Name ), false );
        }
    }

    void addFieldsOf( SCH_SYMBOL* aSymbol )
    {
        // Add all fields again in case this symbol has a new one
        for( SCH_FIELD& field : aSymbol->GetFields() )
        {
            if( !field.IsMandatory() && !field.IsPrivate() )
                AddField( field.GetUntranslatedName(), field.GetName(), false );
        }
    }

    void follow( std::vector<SCH_ITEM*>& aItems, bool aChanged )
    {
        SCH_REFERENCE_LIST allRefs;
        m_sch.Hierarchy().GetSymbols( allRefs, SYMBOL_FILTER_NON_POWER );

        for( SCH_ITEM* item : aItems )
        {
            if( item->Type() == SCH_SYMBOL_T )
            {
                SCH_SYMBOL* symbol = static_cast<SCH_SYMBOL*>( item );

                // Don't add power symbols
                if( !symbol->IsMissingLibSymbol() && symbol->IsPower() )
                    continue;

                addFieldsOf( symbol );
                SCH_REFERENCE_LIST refs = GetSymbolFieldsTableSymbolRefs( symbol, allRefs );

                if( aChanged )
                    m_model->UpdateReferences( refs );
                else
                    m_model->AddReferences( refs );
            }
            else if( item->Type() == SCH_SHEET_T )
            {
                std::set<SCH_SYMBOL*> symbols;
                SCH_REFERENCE_LIST    refs =
                        GetSymbolFieldsTableSheetRefs( m_sch.Hierarchy(), *static_cast<SCH_SHEET*>( item ) );

                for( SCH_REFERENCE& ref : refs )
                    symbols.insert( ref.GetSymbol() );

                for( SCH_SYMBOL* symbol : symbols )
                    addFieldsOf( symbol );

                if( aChanged )
                    m_model->UpdateReferences( refs );
                else
                    m_model->AddReferences( refs );
            }
        }

        m_model->RebuildRows();
    }

    SCHEMATIC&             m_sch;
    TEMPLATES&             m_templates;
    SCH_REFERENCE_LIST     m_symbols;
    std::unique_ptr<MODEL> m_model;
    size_t                 m_conflicts = 0;
};


std::map<int, std::unique_ptr<FIELDS_TABLE>> g_tables;


FIELDS_TABLE* tableOf( int aSch )
{
    auto it = g_tables.find( aSch );
    return it == g_tables.end() ? nullptr : it->second.get();
}


/// kicad-cli's `sch export bom` option defaults (kicad/cli/command_export_bom.cpp).
json bomDefaults()
{
    return { { "preset", "" },
             { "format-preset", "" },
             { "fields", "Reference,Value,Footprint,QUANTITY,DNP" },
             { "labels", "Refs,Value,Footprint,Qty,DNP" },
             { "group-by", "" },
             { "sort-field", "Reference" },
             { "sort-asc", true },
             { "filter", "" },
             { "filter-scope", "reference" },
             { "exclude-dnp", false },
             { "field-delimiter", "," },
             { "string-delimiter", "\"" },
             { "ref-delimiter", "," },
             { "ref-range-delimiter", "-" },
             { "keep-tabs", false },
             { "keep-line-breaks", false },
             { "include-byte-order-mark", false },
             { "variant", "" } };
}


/// CLI::EXPORT_BOM_COMMAND::convertStringList()
std::vector<wxString> stringList( const wxString& aList )
{
    std::vector<wxString> v;

    if( !aList.IsEmpty() )
    {
        wxStringTokenizer tokens( aList, "," );

        while( tokens.HasMoreTokens() )
            v.emplace_back( tokens.GetNextToken() );
    }

    return v;
}


std::string readFile( const wxString& aPath )
{
    std::ifstream      in( aPath.ToStdString( wxConvUTF8 ), std::ios::binary );
    std::ostringstream ss;
    ss << in.rdbuf();
    return ss.str();
}


/// Run an export job into a scratch file: {"ok", "exitCode", "text" (the file), "report"}.
std::string runJob( JOB* aJob, const char* aExt, const std::function<int( REPORTER& )>& aRun )
{
    static std::atomic<int> serial{ 0 };
    wxString out = wxFileName::GetTempDir() + wxS( "/sharedcopper-job-" ) + wxString::Format( "%d", ++serial ) + aExt;
    aJob->SetConfiguredOutputPath( out );

    SHAREDCOPPER::REPORT_COLLECTOR reporter;
    int                        code = aRun( reporter );
    std::string                text = wxFileName::FileExists( out ) ? readFile( out ) : std::string();
    wxRemoveFile( out );

    return json{ { "ok", code == CLI::EXIT_CODES::OK },
                 { "exitCode", code },
                 { "text", text },
                 { "report", reporter.Json() } }
            .dump();
}

} // namespace


std::string SHAREDCOPPER::SchFieldsTableOpen( int aSch, const std::string& aRequestJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return FieldsTableError( "bad schematic handle" ).dump();

    json req = json::parse( aRequestJson.empty() ? "{}" : aRequestJson, nullptr, false );

    if( !req.is_object() )
        return FieldsTableError( "expected a JSON object" ).dump();

    g_tables.erase( aSch );
    auto table = std::make_unique<FIELDS_TABLE>( *sch );
    table->Model().SetCurrentVariant( sch->GetCurrentVariant() );

    if( std::string err = table->Start( req ); !err.empty() )
        return FieldsTableError( err ).dump();

    json out = table->View();
    g_tables[aSch] = std::move( table );
    return out.dump();
}


std::string SHAREDCOPPER::SchFieldsTableView( int aSch )
{
    FIELDS_TABLE* table = tableOf( aSch );
    return ( table ? table->View() : FieldsTableError( "no Symbol Fields Table is open" ) ).dump();
}


std::string SHAREDCOPPER::SchFieldsTableDo( int aSch, const std::string& aActionsJson )
{
    FIELDS_TABLE* table = tableOf( aSch );
    return ( table ? table->Do( aActionsJson ) : FieldsTableError( "no Symbol Fields Table is open" ) ).dump();
}


std::string SHAREDCOPPER::SchFieldsTableApply( int aSch )
{
    SCHEMATIC*    sch = GetSchematic( aSch );
    FIELDS_TABLE* table = tableOf( aSch );

    if( !sch || !table )
        return FieldsTableError( "no Symbol Fields Table is open" ).dump();

    // DIALOG_SYMBOL_FIELDS_TABLE::TransferDataFromWindow(): the model's data into one commit
    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
    table->Model().ApplyData( *commit, table->Templates() );

    json ops = json::array();
    bool changed = !commit->Empty();

    if( changed )
    {
        ops = SchPushCaptured( aSch, *commit, wxS( "Symbol Fields Table Edit" ) );
        SchViewerRefresh( aSch );
    }

    table->Model().Applied();

    // The table shows the schematic as it now is (the data store's baselines are the new values)
    table->Model().RebuildRows();
    return json{ { "ok", true }, { "ops", ops }, { "changed", changed } }.dump();
}


std::string SHAREDCOPPER::SchFieldsTableExport( int aSch, const std::string& aFormatJson )
{
    FIELDS_TABLE* table = tableOf( aSch );
    return ( table ? table->Export( aFormatJson ) : FieldsTableError( "no Symbol Fields Table is open" ) ).dump();
}


void SHAREDCOPPER::SchFieldsTableVariantsChanged( int aSch )
{
    FIELDS_TABLE* table = tableOf( aSch );
    SCHEMATIC*    sch = GetSchematic( aSch );

    // DIALOG_SYMBOL_FIELDS_TABLE::showSelectedVariant(): the variant's values, pending edits kept
    if( table && sch )
    {
        table->Model().SetCurrentVariant( sch->GetCurrentVariant() );
        table->Model().RebuildRows();
    }
}


void SHAREDCOPPER::SchFieldsTableClose( int aSch )
{
    g_tables.erase( aSch );
}


void SHAREDCOPPER::SchFieldsTableForget( int aSch )
{
    g_tables.erase( aSch );
}


std::unique_ptr<JOB_EXPORT_BOM> SHAREDCOPPER::MakeSchBomJob( const SCHEMATIC& aSch, const std::string& aOptionsJson,
                                                             std::string* aError )
{
    auto refused = [&]( const std::string& aWhy )
    {
        *aError = aWhy;
        return nullptr;
    };

    json in = json::parse( aOptionsJson.empty() ? "{}" : aOptionsJson, nullptr, false );

    if( !in.is_object() )
        return refused( "expected a JSON object" );

    json o = bomDefaults();

    for( const auto& [key, value] : in.items() )
    {
        if( !o.contains( key ) )
            return refused( "unknown option '" + key + "'" );

        if( o[key].is_boolean() != value.is_boolean() )
            return refused( "option '" + key + "' has the wrong type" );

        o[key] = value;
    }

    auto str = [&]( const char* aKey ) { return wx( o[aKey].get<std::string>() ); };

    // CLI::EXPORT_BOM_COMMAND::doPerform()
    auto job = std::make_unique<JOB_EXPORT_BOM>();
    job->m_filename = aSch.GetFileName();
    job->m_bomPresetName = str( "preset" );
    job->m_bomFmtPresetName = str( "format-preset" );
    job->m_fieldDelimiter = str( "field-delimiter" );
    job->m_stringDelimiter = str( "string-delimiter" );
    job->m_refDelimiter = str( "ref-delimiter" );
    job->m_refRangeDelimiter = str( "ref-range-delimiter" );
    job->m_keepTabs = o["keep-tabs"].get<bool>();
    job->m_keepLineBreaks = o["keep-line-breaks"].get<bool>();
    job->m_includeByteOrderMark = o["include-byte-order-mark"].get<bool>();
    job->m_fieldsOrdered = stringList( str( "fields" ) );
    job->m_fieldsLabels = stringList( str( "labels" ) );

    // We only apply the default labels if the default fields are used
    if( in.contains( "fields" ) && !in.contains( "labels" ) )
        job->m_fieldsLabels.clear();

    job->m_fieldsGroupBy = stringList( str( "group-by" ) );
    job->m_sortField = str( "sort-field" );
    job->m_sortAsc = o["sort-asc"].get<bool>();
    job->m_filterString = str( "filter" );

    if( o["filter-scope"] == "visible" )
        job->m_filterScope = BOM_FILTER_SCOPE::VISIBLE;
    else if( o["filter-scope"] == "all" )
        job->m_filterScope = BOM_FILTER_SCOPE::ALL;

    job->m_excludeDNP = o["exclude-dnp"].get<bool>();

    // kicad-cli's --variant (one; the default variant without it). kicad-cli loads the schematic
    // fresh, in the default variant, and the job sets the variant asked for on the schematic: the
    // variant this copy's user views is put back after.
    if( !o["variant"].get<std::string>().empty() )
        job->m_variantNames = { str( "variant" ) };

    return job;
}


std::string SHAREDCOPPER::SchBomJob( int aSch, const std::string& aOptionsJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return FieldsTableError( "bad schematic handle" ).dump();

    std::string                           err;
    const std::unique_ptr<JOB_EXPORT_BOM> job = MakeSchBomJob( *sch, aOptionsJson, &err );

    if( !job )
        return FieldsTableError( err ).dump();

    wxString viewed = sch->GetCurrentVariant();
    sch->SetCurrentVariant( wxEmptyString );
    std::string out = runJob( job.get(), ".csv", [&]( REPORTER& r ) { return RunSchBomJob( job.get(), sch, &r ); } );
    sch->SetCurrentVariant( viewed );
    return out;
}


std::string SHAREDCOPPER::SchBomXml( int aSch )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return FieldsTableError( "bad schematic handle" ).dump();

    JOB_EXPORT_SCH_PYTHONBOM job;
    job.m_filename = sch->GetFileName();
    return runJob( &job, ".xml", [&]( REPORTER& r ) { return RunSchPythonBomJob( &job, sch, nullptr, &r ); } );
}


std::string SHAREDCOPPER::SchBomPresets( int aSch )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return FieldsTableError( "bad schematic handle" ).dump();

    return BomPresetsJson( sch->Settings(), BOM_PRESET::BuiltInPresets() ).dump();
}


std::string SHAREDCOPPER::SchBomPresetsState( SCHEMATIC& aSch )
{
    const SCHEMATIC_SETTINGS& s = aSch.Settings();
    json                      j = { { "bom_presets", s.m_BomPresets }, { "bom_fmt_presets", s.m_BomFmtPresets } };
    return SHAREDCOPPER::Base64Encode( j.dump() );
}


bool SHAREDCOPPER::SchBomSetPresetsState( SCHEMATIC& aSch, const std::string& aState, std::string* aError )
{
    json j = json::parse( SHAREDCOPPER::Base64Decode( aState ), nullptr, false );

    try
    {
        if( !j.is_object() )
            throw std::runtime_error( "not an object" );

        // SCHEMATIC_SETTINGS' bom_presets / bom_fmt_presets parameters' readers
        std::vector<BOM_PRESET>     presets = j.value( "bom_presets", json::array() ).get<std::vector<BOM_PRESET>>();
        std::vector<BOM_FMT_PRESET> fmts = j.value( "bom_fmt_presets", json::array() ).get<std::vector<BOM_FMT_PRESET>>();
        aSch.Settings().m_BomPresets = std::move( presets );
        aSch.Settings().m_BomFmtPresets = std::move( fmts );
        return true;
    }
    catch( const std::exception& e )
    {
        *aError = std::string( "bom-presets: the state is not KiCad's BOM presets: " ) + e.what();
        return false;
    }
}


std::string SHAREDCOPPER::SchBomPresetSave( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return FieldsTableError( "bad schematic handle" ).dump();

    json in = json::parse( aJson, nullptr, false );

    if( !in.is_object() )
        return FieldsTableError( "expected a JSON object" ).dump();

    std::string before = SchBomPresetsState( *sch );

    if( std::string err = BomPresetSave( sch->Settings(), in ); !err.empty() )
        return FieldsTableError( err ).dump();

    std::string after = SchBomPresetsState( *sch );
    json        ops = json::array();

    if( after != before )
    {
        ops.push_back( { { "kind", "modify" },
                         { "kiid", BOM_PRESETS_KIID },
                         { "type", "BOM_PRESETS" },
                         { "parent", SchProjectFileRel( *sch ) },
                         { "before", before },
                         { "after", after } } );
    }

    return json{ { "ok", true }, { "ops", ops } }.dump();
}
