/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the schematic half of importing another tool's project (sch_import.h). Compiled against eeschema's
 * headers only.
 */

#include "sch_import.h"
#include "headless_app.h"

#include <connection_graph.h>
#include <eeschema_helpers.h>
#include <kiface_base.h>
#include <lib_symbol.h>
#include <libraries/legacy_symbol_library.h>
#include <libraries/library_manager.h>
#include <libraries/symbol_library_adapter.h>
#include <import_local_symbol_libs.h>
#include <locale_io.h>
#include <netlist_exporters/netlist_exporter_kicad.h>
#include <pgm_base.h>
#include <project.h>
#include <project/project_file.h>
#include <project_sch.h>
#include <reporter.h>
#include <richio.h>
#include <sch_bus_entry.h>
#include <sch_commit.h>
#include <sch_import_job.h>
#include <sch_io/sch_io.h>
#include <sch_io/sch_io_mgr.h>
#include <sch_line.h>
#include <sch_screen.h>
#include <sch_sheet.h>
#include <sch_sheet_path.h>
#include <sch_symbol.h>
#include <schematic.h>
#include <symbol_import_reconciler.h>
#include <tool/tool_manager.h>
#include <wildcards_and_files_ext.h>

#include <wx/file.h>
#include <wx/filename.h>

#include <memory>


SHAREDCOPPER::SCH_SOURCE SHAREDCOPPER::RecognizeSchematic( const wxString& aPath )
{
    switch( SCH_IO_MGR::GuessPluginTypeFromSchPath( aPath, KICTL_NONKICAD_ONLY ) )
    {
    case SCH_IO_MGR::SCH_FILE_UNKNOWN:  return SCH_SOURCE::NONE;
    case SCH_IO_MGR::SCH_ALTIUM:        return SCH_SOURCE::ALTIUM;
    case SCH_IO_MGR::SCH_EASYEDAPRO:
    case SCH_IO_MGR::SCH_EASYEDAPRO_V3: return SCH_SOURCE::EASYEDA_PRO;
    case SCH_IO_MGR::SCH_EASYPC:        return SCH_SOURCE::EASYPC;
    case SCH_IO_MGR::SCH_GEDA:          return SCH_SOURCE::GEDA;
    default:                            return SCH_SOURCE::OTHER;
    }
}


int SHAREDCOPPER::RunSchImport( JOB* aJob, REPORTER& aReporter )
{
    return RunSchImportJob( aJob, aReporter );
}


bool SHAREDCOPPER::ConvertSymbolLibrary( const wxString& aFrom, const wxString& aTo, REPORTER& aReporter )
{
    try
    {
        return SCH_IO_MGR::ConvertLibrary( nullptr, aFrom, aTo, &aReporter ) && wxFileExists( aTo );
    }
    catch( const IO_ERROR& ioe )
    {
        aReporter.Report( ioe.What(), RPT_SEVERITY_WARNING );
        return false;
    }
}


bool SHAREDCOPPER::WriteSchematicNetlist( const wxString& aSchematic, PROJECT& aProject, const wxString& aOut,
                                          wxString* aError )
{
    std::unique_ptr<SCHEMATIC> schematic( EESCHEMA_HELPERS::LoadSchematic( aSchematic, false, false, &aProject, true ) );

    if( !schematic )
    {
        *aError = wxS( "the converted schematic could not be read back" );
        return false;
    }

    STRING_FORMATTER formatter;

    try
    {
        // (as eeschema answers MAIL_SCH_GET_NETLIST, which the desktop's import asks for)
        NETLIST_EXPORTER_KICAD exporter( schematic.get(), HeadlessKiway() );
        exporter.Format( &formatter, GNL_ALL | GNL_OPT_KICAD );
    }
    catch( const IO_ERROR& ioe )
    {
        *aError = ioe.What();
    }

    schematic->SetProject( nullptr );

    if( !aError->IsEmpty() )
        return false;

    const std::string& text = formatter.GetString();
    wxFile             file( aOut, wxFile::write );

    if( file.IsOpened() && file.Write( text.data(), text.size() ) == text.size() )
        return true;

    *aError = wxS( "the netlist could not be written" );
    return false;
}


namespace
{
std::vector<SCH_SYMBOL*> placedSymbols( SCH_SCREENS& aScreens )
{
    std::vector<SCH_SYMBOL*> symbols;

    for( SCH_SCREEN* screen = aScreens.GetFirst(); screen; screen = aScreens.GetNext() )
    {
        for( SCH_ITEM* item : screen->Items().OfType( SCH_SYMBOL_T ) )
            symbols.push_back( static_cast<SCH_SYMBOL*>( item ) );
    }

    return symbols;
}


/// SCH_EDIT_FRAME::OpenProjectFiles(): an entry between two buses is a piece of bus since KiCad 6
void convertBusEntries( SCH_SCREENS& aScreens )
{
    for( SCH_SCREEN* screen = aScreens.GetFirst(); screen; screen = aScreens.GetNext() )
    {
        std::vector<SCH_ITEM*> entries;

        for( SCH_ITEM* item : screen->Items().OfType( SCH_BUS_BUS_ENTRY_T ) )
            entries.push_back( item );

        for( SCH_ITEM* item : entries )
        {
            auto* entry = static_cast<SCH_BUS_BUS_ENTRY*>( item );
            auto  wire = std::make_unique<SCH_LINE>();

            wire->SetLayer( LAYER_BUS );
            wire->SetStartPoint( entry->GetPosition() );
            wire->SetEndPoint( entry->GetEnd() );
            screen->Append( wire.release() );
            screen->Remove( entry );
            delete entry;
        }
    }
}


/// DIALOG_SYMBOL_REMAP: before library tables, a symbol was found by its name in the project's libraries, in order
void remapSymbols( const std::vector<SCH_SYMBOL*>& aSymbols, const std::vector<wxString>& aNicknames,
                   SYMBOL_LIBRARY_ADAPTER& aAdapter )
{
    for( SCH_SYMBOL* symbol : aSymbols )
    {
        LIB_ID id = symbol->GetLibId();

        if( !id.GetLibNickname().empty() )
            continue;

        for( const wxString& nickname : aNicknames )
        {
            LIB_SYMBOL* found = nullptr;

            try
            {
                found = aAdapter.LoadSymbol( nickname, id.GetUniStringLibItemName() );
            }
            catch( const IO_ERROR& )
            {
                // (a library that can't be read: the next, or the cache)
            }

            if( found )
            {
                id.SetLibNickname( nickname );
                symbol->SetLibId( id );
                break;
            }
        }
    }
}


/// The sheets' new files: around the new root as they were around the old one, and beside it for one from elsewhere
void moveSheets( SCH_SCREENS& aScreens, const wxFileName& aFrom, const wxFileName& aTo )
{
    std::set<wxString> taken = { aTo.GetFullPath() };

    for( SCH_SCREEN* screen = aScreens.GetFirst(); screen; screen = aScreens.GetNext() )
    {
        wxFileName from( screen->GetFileName() );

        if( from.GetFullPath() == aFrom.GetFullPath() )
        {
            screen->SetFileName( aTo.GetFullPath() );
            continue;
        }

        if( !from.MakeRelativeTo( aFrom.GetPath() ) || from.GetFullPath().StartsWith( wxS( ".." ) ) )
            from.Assign( wxEmptyString, from.GetFullName() );

        wxFileName to( aTo.GetPathWithSep() + from.GetFullPath() );
        to.SetExt( FILEEXT::KiCadSchematicFileExtension );

        const wxString name = to.GetName();

        for( int n = 2; !taken.insert( to.GetFullPath() ).second; n++ )
            to.SetName( wxString::Format( wxS( "%s-%d" ), name, n ) );

        screen->SetFileName( to.GetFullPath() );
    }

    for( SCH_SCREEN* screen = aScreens.GetFirst(); screen; screen = aScreens.GetNext() )
    {
        for( SCH_ITEM* item : screen->Items().OfType( SCH_SHEET_T ) )
        {
            auto* sheet = static_cast<SCH_SHEET*>( item );

            if( !sheet->GetScreen() )
                continue;

            wxFileName to( sheet->GetScreen()->GetFileName() );
            to.MakeRelativeTo( wxFileName( screen->GetFileName() ).GetPath() );
            sheet->SetFileName( to.GetFullPath( wxPATH_UNIX ) );
        }
    }
}


/// The board's footprints on the symbols that name none, or the same one without its library
void fillFootprints( const SCH_SHEET_LIST& aSheets, const std::map<wxString, wxString>& aFootprints )
{
    if( aFootprints.empty() )
        return;

    for( const SCH_SHEET_PATH& path : aSheets )
    {
        for( SCH_ITEM* item : path.LastScreen()->Items().OfType( SCH_SYMBOL_T ) )
        {
            auto*          symbol = static_cast<SCH_SYMBOL*>( item );
            const wxString own = symbol->GetField( FIELD_T::FOOTPRINT )->GetText();
            const auto     found = aFootprints.find( symbol->GetRef( &path ) );

            if( found != aFootprints.end() && ( own.IsEmpty() || own == found->second.AfterFirst( ':' ) ) )
                symbol->SetFootprintFieldText( found->second );
        }
    }
}


/// The project's symbols without a library, in one of their own
void collectSymbols( SCHEMATIC& aSchematic, PROJECT& aProject, const wxString& aNickname,
                     const std::vector<wxString>& aNicknames, REPORTER& aReporter )
{
    try
    {
        SYMBOL_IMPORT_RECONCILER( *PROJECT_SCH::SymbolLibAdapter( &aProject ), aProject.GetProjectPath(), aReporter )
                .Reconcile( &aSchematic, {}, aNickname, aNicknames );
    }
    catch( const IO_ERROR& ioe )
    {
        aReporter.Report( ioe.What(), RPT_SEVERITY_WARNING );
    }
}
} // namespace


bool SHAREDCOPPER::UpgradeSchematic( SCH_UPGRADE& aUpgrade, PROJECT& aProject, REPORTER& aReporter, wxString* aError )
{
    LOCALE_IO                  locale;
    std::unique_ptr<SCHEMATIC> schematic = std::make_unique<SCHEMATIC>( &aProject );

    struct CLOSE
    {
        SCHEMATIC& schematic;
        ~CLOSE() { schematic.SetProject( nullptr ); }
    } close{ *schematic };

    try
    {
        // EESCHEMA_HELPERS::LoadSchematic(), which gives up when a symbol's library isn't there. Here such a symbol keeps
        // its library's name, as it does on the desktop.
        {
            IO_RELEASER<SCH_IO> pi( SCH_IO_MGR::FindPlugin( SCH_IO_MGR::SCH_LEGACY ) );

            pi->SetReporter( &aReporter );
            schematic->CreateDefaultScreens();

            SCH_SHEET* root = pi->LoadSchematicFile( aUpgrade.input, schematic.get() );

            if( !root )
                THROW_IO_ERROR( wxS( "The schematic could not be read." ) );

            schematic->SetTopLevelSheets( { root } );
            root->SetName( wxS( "Root" ) );

            if( const wxString& error = pi->GetError(); !error.IsEmpty() )
                aReporter.Report( error, RPT_SEVERITY_WARNING );
        }

        SCH_SCREENS              screens( schematic->Root() );
        std::vector<SCH_SYMBOL*> symbols = placedSymbols( screens );
        const bool               noLibraries = screens.HasNoFullyDefinedLibIds();
        SYMBOL_LIBRARY_ADAPTER*  adapter = PROJECT_SCH::SymbolLibAdapter( &aProject );
        std::vector<wxString>    nicknames;
        LEGACY_SYMBOL_LIBS       cache;

        convertBusEntries( screens );

        if( !aUpgrade.libraries.empty() )
        {
            nicknames = RegisterLocalSymbolLibraries( aProject, wxFileName( aUpgrade.output ).GetPath(),
                                                      aUpgrade.libraries, aReporter );
        }

        if( noLibraries )
            remapSymbols( symbols, nicknames, *adapter );

        if( const wxString path = LEGACY_SYMBOL_LIBS::CacheName( aUpgrade.input ); !path.IsEmpty() )
        {
            if( LEGACY_SYMBOL_LIB* library = cache.AddLibrary( path ) )
                library->SetCache();
        }

        for( SCH_SCREEN* screen = screens.GetFirst(); screen; screen = screens.GetNext() )
            screen->UpdateSymbolLinks( nullptr, &cache, adapter );

        // Older files can repeat an item's id
        screens.ReplaceDuplicateTimeStamps();

        for( const SCH_SYMBOL* symbol : symbols )
        {
            if( !symbol->GetLibSymbolRef() )
                aUpgrade.unlinked.insert( symbol->GetLibId().GetUniStringLibId() );
        }

        SCH_SHEET_LIST sheets = schematic->BuildSheetListSortedByPageNumbers();
        const wxString name = aProject.GetProjectName();

        sheets.UpdateSymbolInstanceData( schematic->RootScreen()->GetSymbolInstances() );
        sheets.UpdateSheetInstanceData( schematic->RootScreen()->GetSheetInstances() );
        screens.FixLegacyPowerSymbolMismatches();

        for( SCH_SCREEN* screen = screens.GetFirst(); screen; screen = screens.GetNext() )
            screen->MigrateSimModels();

        sheets.CheckForMissingSymbolInstances( name );
        screens.PruneOrphanedSymbolInstances( name, sheets );
        screens.PruneOrphanedSheetInstances( name, sheets );

        if( sheets.AllSheetPageNumbersEmpty() )
            sheets.SetInitialPageNumbers();
        else
            sheets.RepairPageNumbers();

        fillFootprints( sheets, aUpgrade.footprints );
        schematic->FixupJunctionsAfterImport();
        schematic->ConnectionGraph()->Reset();

        if( noLibraries )
            collectSymbols( *schematic, aProject, aUpgrade.nickname, nicknames, aReporter );

        TOOL_MANAGER toolManager;
        toolManager.SetEnvironment( schematic.get(), nullptr, nullptr, Kiface().KifaceSettings(), nullptr );

        {
            SCH_COMMIT commit( &toolManager );
            schematic->RecalculateConnections( &commit, GLOBAL_CLEANUP, &toolManager );
            commit.Push( wxS( "Schematic Cleanup" ), SKIP_UNDO | SKIP_CONNECTIVITY | DELETE_REMOVED_ITEMS );
        }

        schematic->SetSheetNumberAndCount();
        moveSheets( screens, wxFileName( aUpgrade.input ), wxFileName( aUpgrade.output ) );

        IO_RELEASER<SCH_IO> writer( SCH_IO_MGR::FindPlugin( SCH_IO_MGR::SCH_KICAD ) );

        for( size_t i = 0; i < screens.GetCount(); i++ )
        {
            if( screens.GetSheet( i )->IsVirtualRootSheet() )
                continue;

            wxFileName fn( screens.GetScreen( i )->GetFileName() );

            fn.Mkdir( wxS_DIR_DEFAULT, wxPATH_MKDIR_FULL );
            writer->SaveSchematicFile( fn.GetFullPath(), screens.GetSheet( i ), schematic.get() );
            aUpgrade.sheets++;
        }

        aUpgrade.symbols = symbols.size();
    }
    catch( const IO_ERROR& ioe )
    {
        *aError = ioe.What();
        return false;
    }

    // As an import's job leaves the project (sch_import_job.cpp); its symbols are found through tables now
    std::vector<FILE_INFO_PAIR>& list = aProject.GetProjectFile().GetSheets();
    list.clear();

    for( const SCH_SHEET_PATH& path : schematic->Hierarchy() )
    {
        if( !path.Last()->IsVirtualRootSheet() )
            list.emplace_back( path.Last()->m_Uuid, path.Last()->GetName() );
    }

    aProject.GetProjectFile().GetTopLevelSheets() = schematic->TopLevelSheetInfos();
    LEGACY_SYMBOL_LIBS::SetLibNamesAndPaths( &aProject, wxEmptyString, {} );
    return true;
}
