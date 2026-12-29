/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a KiCad project from before KiCad 6 brought up to date (import_kicad.h). Compiled against pcbnew's
 * headers; eeschema's half is sch_import.cpp's UpgradeSchematic().
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "import_kicad.h"
#include "sch_import.h"

#include <board.h>
#include <board_design_settings.h>
#include <board_loader.h>
#include <footprint.h>
#include <footprint_import_reconciler.h>
#include <import_net_reconciler.h>
#include <import_proj_properties.h>
#include <ki_exception.h>
#include <layer_ids.h>
#include <libraries/library_table.h>
#include <netlist_reader/netlist_reader.h>
#include <netlist_reader/pcb_netlist.h>
#include <pcb_io/pcb_io_mgr.h>
#include <pcb_shape.h>
#include <pcb_track.h>
#include <project.h>
#include <reporter.h>
#include <richio.h>
#include <wildcards_and_files_ext.h>

#include <wx/filename.h>
#include <wx/regex.h>

#include <algorithm>
#include <memory>

using json = nlohmann::json;
using SHAREDCOPPER::IMPORT_DESIGN;
using SHAREDCOPPER::IMPORT_SOURCES;

namespace
{
std::string utf8( const wxString& aText )
{
    return std::string( aText.utf8_str() );
}


wxString extOf( const wxString& aPath )
{
    return wxFileName( aPath ).GetExt().Lower();
}


json report( const char* aFormat, json aStatistics )
{
    return { { "source_format", aFormat },
             { "statistics", std::move( aStatistics ) },
             { "warnings", json::array() },
             { "errors", json::array() } };
}


/// Copies a file into the new project, making its folder
bool copyTo( const wxString& aFrom, const wxString& aTo )
{
    wxFileName to( aTo );
    return to.Mkdir( wxS_DIR_DEFAULT, wxPATH_MKDIR_FULL ) && wxCopyFile( aFrom, aTo );
}


/// The older project's files on their way to the new one
class PREPARATION
{
public:
    PREPARATION( const IMPORT_SOURCES& aSources, const IMPORT_DESIGN& aDesign, const wxString& aOutDir,
                 REPORTER& aReporter, REPORTER& aNotes ) :
            m_sources( aSources ),
            m_main( aDesign.schematic.IsEmpty() ? aDesign.board : aDesign.schematic ),
            m_folder( wxFileName( m_main ).GetPath() ),
            m_out( aOutDir ),
            m_reporter( aReporter ),
            m_notes( aNotes )
    {
    }

    /// The files that KiCad still reads as they are: footprints, drawing sheets, rules, and 3D models
    void Files()
    {
        for( const wxString& path : m_sources.Files() )
        {
            static const wxString kept = wxS( "|kicad_mod|kicad_sym|kicad_wks|kicad_dru|stp|step|stpz|stepz|igs|iges|"
                                              "wrl|wrz|x3d|gz|" );

            if( inProject( path ) && kept.Contains( wxS( "|" ) + extOf( path ) + wxS( "|" ) ) )
                copyTo( path, m_out + path.Mid( m_folder.length() ) );
        }
    }

    /// A table of the project's libraries, naming what they were converted to
    void Table( LIBRARY_TABLE_TYPE aType, const wxString& aName )
    {
        const wxString from = m_folder + wxFileName::GetPathSeparator() + aName;

        if( !wxFileExists( from ) )
            return;

        LIBRARY_TABLE table( wxFileName( from ), LIBRARY_TABLE_SCOPE::PROJECT, aType );

        if( !table.IsOk() )
        {
            m_notes.Report( wxString::Format( wxS( "'%s' could not be read: %s" ), aName, table.ErrorDescription() ),
                            RPT_SEVERITY_WARNING );
            return;
        }

        std::erase_if( table.Rows(), [&]( LIBRARY_TABLE_ROW& aRow ) { return !row( aRow, aType ); } );
        table.SetPath( m_out + wxFileName::GetPathSeparator() + aName );
        table.Save( true ).map_error( [&]( const LIBRARY_ERROR& aError )
                                      { m_reporter.Report( aError.message, RPT_SEVERITY_WARNING ); } );
    }

    std::vector<wxString> Used() const { return m_used; }

private:
    bool inProject( const wxString& aPath ) const
    {
        return aPath.StartsWith( m_folder + wxFileName::GetPathSeparator() );
    }

    /// A folder of footprints (.pretty) that a table names, wherever it is among the files
    wxString prettyFolder( const wxString& aNamed ) const
    {
        wxFileName named( m_folder + wxS( "/" ) + aNamed );
        named.Normalize( wxPATH_NORM_DOTS );
        wxString byName;

        for( const wxString& path : m_sources.Files() )
        {
            if( extOf( path ) != wxS( "kicad_mod" ) )
                continue;

            const wxString folder = wxFileName( path ).GetPath();

            if( folder.CmpNoCase( named.GetFullPath() ) == 0 )
                return folder;

            if( folder.AfterLast( wxFileName::GetPathSeparator() ).CmpNoCase( named.GetFullName() ) == 0 )
                byName = folder;
        }

        return byName;
    }

    /// Converts or copies the library of @p aRow and points the row at it. False for a row to leave out: a library of
    /// KiCad's own, which older projects listed too (its name still finds it), or one that isn't here.
    bool row( LIBRARY_TABLE_ROW& aRow, LIBRARY_TABLE_TYPE aType )
    {
        static const wxRegEx project( wxS( "^\\$[{(]KIPRJMOD[})][/\\\\]*" ), wxRE_ADVANCED );
        wxString             named = aRow.URI();

        project.ReplaceFirst( &named, wxEmptyString );

        if( named.StartsWith( wxS( "$" ) ) || named.StartsWith( wxS( "http" ) ) )
            return false;

        while( named.EndsWith( wxS( "/" ) ) )
            named.RemoveLast();

        const bool     symbols = aType == LIBRARY_TABLE_TYPE::SYMBOL;
        const bool     pretty = !symbols && extOf( named ) == wxS( "pretty" );
        const wxString from = pretty ? prettyFolder( named ) : m_sources.Find( m_main, named );

        if( from.IsEmpty() )
        {
            m_notes.Report( wxString::Format( wxS( "The library '%s' (%s) wasn't among the files you added." ), aRow.Nickname(),
                                              wxFileName( named ).GetFullName() ),
                            RPT_SEVERITY_WARNING );
            return false;
        }

        // Where it was in the project, or beside the project file
        wxFileName to( m_out + ( inProject( from ) ? from.Mid( m_folder.length() )
                                                   : wxS( "/" ) + wxFileName( from ).GetFullName() ) );
        bool       ok = true;

        if( pretty )
        {
            for( const wxString& path : m_sources.Files() )
            {
                if( !inProject( from ) && wxFileName( path ).GetPath() == from )
                    ok &= copyTo( path, to.GetFullPath() + wxS( "/" ) + wxFileName( path ).GetFullName() );
            }
        }
        else if( symbols && extOf( from ) == FILEEXT::KiCadSymbolLibFileExtension )
        {
            ok = wxFileExists( to.GetFullPath() ) || copyTo( from, to.GetFullPath() );
        }
        else
        {
            to.SetExt( symbols ? FILEEXT::KiCadSymbolLibFileExtension : FILEEXT::KiCadFootprintLibPathExtension );
            to.Mkdir( wxS_DIR_DEFAULT, wxPATH_MKDIR_FULL );
            ok = symbols ? SHAREDCOPPER::ConvertSymbolLibrary( from, to.GetFullPath(), m_reporter )
                         : PCB_IO_MGR::ConvertLibrary( {}, from, to.GetFullPath(), &m_reporter );
        }

        if( !ok )
        {
            m_notes.Report( wxString::Format( wxS( "The library '%s' couldn't be converted." ),
                                              wxFileName( from ).GetFullName() ),
                            RPT_SEVERITY_WARNING );
            return false;
        }

        if( !pretty )
            m_used.push_back( from );

        to.MakeRelativeTo( m_out );
        aRow.SetURI( wxS( "${KIPRJMOD}/" ) + to.GetFullPath( wxPATH_UNIX ) );
        aRow.SetType( wxS( "KiCad" ) );
        return true;
    }

    const IMPORT_SOURCES& m_sources;
    wxString              m_main;
    wxString              m_folder;
    wxString              m_out;
    REPORTER&             m_reporter;
    REPORTER&             m_notes;
    std::vector<wxString> m_used;
};


/// PCB_EDIT_FRAME::inferLegacyEdgeClearance(): before boards had a copper to edge clearance, the width of the outline
/// was used for one
int edgeClearance( const BOARD& aBoard )
{
    int width = 0;

    auto look = [&]( const BOARD_ITEM* aItem )
    {
        if( aItem->Type() == PCB_SHAPE_T && aItem->GetLayer() == Edge_Cuts )
            width = std::max( width, static_cast<const PCB_SHAPE*>( aItem )->GetWidth() );
    };

    for( const BOARD_ITEM* item : aBoard.Drawings() )
        look( item );

    for( const FOOTPRINT* footprint : aBoard.Footprints() )
    {
        for( const BOARD_ITEM* item : footprint->GraphicalItems() )
            look( item );
    }

    return width / 2;
}


bool isLegacyBoard( const wxString& aPath )
{
    return extOf( aPath ) != FILEEXT::KiCadPcbFileExtension;
}


std::unique_ptr<BOARD> loadBoard( const wxString& aPath, PROJECT& aProject, REPORTER& aReporter )
{
    BOARD_LOADER::OPTIONS options;
    options.reporter = &aReporter;

    std::unique_ptr<BOARD> board = BOARD_LOADER::Load(
            aPath, isLegacyBoard( aPath ) ? PCB_IO_MGR::LEGACY : PCB_IO_MGR::KICAD_SEXP, &aProject, options );

    if( !board )
        THROW_IO_ERROR( wxS( "The board couldn't be read. Check that its file isn't damaged." ) );

    if( board->m_LegacyDesignSettingsLoaded && !board->m_LegacyCopperEdgeClearanceLoaded )
        board->GetDesignSettings().m_CopperEdgeClearance = edgeClearance( *board );

    return board;
}


/// From before footprints named their library, nothing says where they came from: they get one of the project's own, as
/// another tool's do. (KiCad leaves them without, and then can't update or add any.) Returns them by reference; nothing
/// when they do name libraries.
std::map<wxString, wxString> collectFootprints( BOARD& aBoard, const wxString& aPath, const wxString& aName,
                                                PROJECT& aProject, REPORTER& aReporter )
{
    if( !std::ranges::all_of( aBoard.Footprints(), []( const FOOTPRINT* aFootprint )
                              { return aFootprint->GetFPID().GetLibNickname().empty(); } ) )
    {
        return {};
    }

    const std::map<std::string, UTF8> properties = {
        { IMPORT_PROJ_PROPS::FP_CACHE_NICKNAME, IMPORT_PROJ_PROPS::MakeCacheNickname( aName ) },
    };

    ReconcileImportedFootprints( {}, aBoard, aProject, aPath, &properties, aReporter );
    return ImportedFootprintIds( aBoard );
}


/// The board's links to its schematic. The oldest boards have none, or not in every footprint: those are found by their
/// reference, once, as KiCad's Update PCB from Schematic does when asked to. Nets that KiCad named get the names that it
/// gives them now.
void linkBoard( BOARD& aBoard, const wxString& aSchematic, PROJECT& aProject, REPORTER& aReporter )
{
    const wxString file = wxFileName::GetTempDir() + wxS( "/sharedcopper-upgrade.net" );
    wxString       error;
    NETLIST        netlist;

    if( !SHAREDCOPPER::WriteSchematicNetlist( aSchematic, aProject, file, &error ) )
    {
        aReporter.Report( error, RPT_SEVERITY_WARNING );
        return;
    }

    {
        KICAD_NETLIST_READER reader( new FILE_LINE_READER( file ), &netlist );
        reader.LoadNetlist();
    }

    wxRemoveFile( file );

    std::map<KIID_PATH, wxString> references;

    for( unsigned i = 0; i < netlist.GetCount(); i++ )
    {
        const COMPONENT* component = netlist.GetComponent( i );

        for( const KIID& id : component->GetKIIDs() )
        {
            KIID_PATH path = component->GetPath();
            path.push_back( id );
            references.emplace( path, component->GetReference() );
        }
    }

    // A link that is there counts for more than the reference, which may have changed in the schematic since
    struct LINK
    {
        KIID_PATH path;
        wxString  sheetName;
        wxString  sheetFile;
    };

    std::map<FOOTPRINT*, LINK> kept;

    for( FOOTPRINT* footprint : aBoard.Footprints() )
    {
        auto found = references.find( footprint->GetPath() );

        if( found != references.end() && found->second != footprint->GetReference() )
            kept[footprint] = { footprint->GetPath(), footprint->GetSheetname(), footprint->GetSheetfile() };
    }

    LinkImportedFootprints( aBoard, netlist );

    for( const auto& [footprint, link] : kept )
    {
        footprint->SetPath( link.path );
        footprint->SetSheetname( link.sheetName );
        footprint->SetSheetfile( link.sheetFile );
    }

    if( !kept.empty() )
        return;

    ReconcileImportedNetNames( aBoard, netlist, aReporter );
    FillImportedFootprintFields( aBoard, netlist );
}


void noteUnlinked( const SHAREDCOPPER::SCH_UPGRADE& aUpgrade, REPORTER& aNotes )
{
    if( aUpgrade.unlinked.empty() )
        return;

    wxString names;
    int      n = 0;

    for( const wxString& name : aUpgrade.unlinked )
    {
        if( n++ < 5 )
            names << ( names.IsEmpty() ? wxS( "" ) : wxS( ", " ) ) << name;
    }

    if( n > 5 )
        names << wxString::Format( wxS( ", and %d more" ), n - 5 );

    aNotes.Report( wxString::Format( wxS( "These symbols have no graphics, because neither the project's libraries nor "
                                          "'%s-cache.lib' was among the files you added: %s. Convert the project again "
                                          "with that file, or run Update Symbols from Library in the schematic if "
                                          "KiCad's own libraries have them." ),
                                     wxFileName( aUpgrade.input ).GetName(), names ),
                   RPT_SEVERITY_WARNING );
}


json failed( const wxString& aError )
{
    return { { "ok", false }, { "error", utf8( aError ) }, { "report", nullptr } };
}
} // namespace


std::vector<wxString> SHAREDCOPPER::PrepareKicadProject( const IMPORT_SOURCES& aSources, const IMPORT_DESIGN& aDesign,
                                                         const wxString& aProject, REPORTER& aReporter,
                                                         REPORTER& aNotes )
{
    const wxFileName pro( aProject );

    // KiCad reads the settings of a <name>.pro when there is no <name>.kicad_pro yet
    if( !aDesign.project.IsEmpty() )
        copyTo( aDesign.project, pro.GetPathWithSep() + pro.GetName() + wxS( "." ) + extOf( aDesign.project ) );

    PREPARATION preparation( aSources, aDesign, pro.GetPath(), aReporter, aNotes );
    preparation.Files();
    preparation.Table( LIBRARY_TABLE_TYPE::SYMBOL, wxS( "sym-lib-table" ) );
    preparation.Table( LIBRARY_TABLE_TYPE::FOOTPRINT, wxS( "fp-lib-table" ) );
    return preparation.Used();
}


void SHAREDCOPPER::UpgradeKicadProject( const IMPORT_DESIGN& aDesign, const wxString& aName, const wxString& aOutDir,
                                        const std::vector<wxString>& aLibraries, PROJECT& aProject,
                                        REPORTER& aReporter, REPORTER& aNotes, json& aReply )
{
    const wxFileName             sch( aOutDir, aName, FILEEXT::KiCadSchematicFileExtension );
    const wxFileName             pcb( aOutDir, aName, FILEEXT::KiCadPcbFileExtension );
    std::unique_ptr<BOARD>       board;
    std::map<wxString, wxString> footprints;

    struct CLOSE
    {
        std::unique_ptr<BOARD>& board;

        ~CLOSE()
        {
            if( board )
                board->ClearProject();
        }
    } close{ board };

    // The board first: the oldest schematics don't say which footprint a symbol has, only the board does
    if( !aDesign.board.IsEmpty() )
    {
        try
        {
            board = loadBoard( aDesign.board, aProject, aReporter );
            footprints = collectFootprints( *board, pcb.GetFullPath(), aName, aProject, aReporter );
        }
        catch( const IO_ERROR& ioe )
        {
            aReply["board"] = failed( ioe.What() );
        }
    }

    if( !aDesign.schematic.IsEmpty() )
    {
        SCH_UPGRADE upgrade;
        wxString    error;

        upgrade.input = aDesign.schematic;
        upgrade.output = sch.GetFullPath();
        upgrade.nickname = IMPORT_PROJ_PROPS::MakeSymbolCacheNickname( aName );
        upgrade.libraries = aLibraries;
        upgrade.footprints = std::move( footprints );

        if( UpgradeSchematic( upgrade, aProject, aReporter, &error ) )
        {
            aReply["schematic"] = { { "ok", true },
                                    { "report", report( "KiCad 5 or earlier", { { "symbols", upgrade.symbols },
                                                                               { "sheets", upgrade.sheets } } ) } };
            noteUnlinked( upgrade, aNotes );

            if( board )
                linkBoard( *board, sch.GetFullPath(), aProject, aReporter );
        }
        else
        {
            aReply["schematic"] = failed( error );
        }
    }

    if( board )
    {
        const size_t vias = std::ranges::count_if( board->Tracks(), []( const PCB_TRACK* aTrack )
                                                   { return aTrack->Type() == PCB_VIA_T; } );
        const json   statistics = { { "footprints", board->Footprints().size() },
                                    { "tracks", board->Tracks().size() - vias },
                                    { "vias", vias },
                                    { "zones", board->Zones().size() } };
        const char*  format = isLegacyBoard( aDesign.board ) ? "KiCad 3 or earlier" : "KiCad";
        wxString     out = pcb.GetFullPath();

        if( BOARD_LOADER::SaveBoard( out, *board ) )
            aReply["board"] = { { "ok", true }, { "report", report( format, statistics ) } };
        else
            aReply["board"] = failed( wxS( "The converted board couldn't be saved." ) );
    }
}
