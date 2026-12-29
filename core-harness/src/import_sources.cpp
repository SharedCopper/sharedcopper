/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: which of another tool's files make a design, and what each importer is told of it (import_sources.h).
 * KiCad's project manager asks for one file and looks for the others beside it (kicad/import_proj.cpp
 * IMPORT_PROJ_HELPER); here the files are given together, so the same rules run over all of them. Compiled against
 * pcbnew's headers.
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "import_sources.h"

#include <import_proj_properties.h>
#include <io/common/plugin_common_choose_project.h>
#include <io/easyedapro/easyedapro_import_utils.h>
#include <io/easyedapro/easyedapro_v3_parser.h>
#include <io/easypc/easypc_document.h>
#include <ki_exception.h>
#include <kiway_player.h>
#include <pcb_io/pcb_io_mgr.h>
#include <reporter.h>

#include <nlohmann/json.hpp>
#include <wx/dir.h>
#include <wx/ffile.h>
#include <wx/file.h>
#include <wx/fileconf.h>
#include <wx/filename.h>
#include <wx/regex.h>
#include <wx/textfile.h>
#include <wx/tokenzr.h>
#include <wx/wfstream.h>
#include <wx/zipstrm.h>

#include <cstring>
#include <memory>
#include <optional>

using json = nlohmann::json;
using SHAREDCOPPER::IMPORT_DESIGN;
using SHAREDCOPPER::IMPORT_SOURCES;
using SHAREDCOPPER::SCH_SOURCE;

namespace
{
/// What the zips may grow to: the module's memory holds the files, and the conversion beside them
constexpr wxFileOffset MAX_UNPACKED = wxFileOffset( 1 ) << 30;


bool hasExt( const wxString& aPath, const wxString& aExt )
{
    return aPath.AfterLast( '.' ).CmpNoCase( aExt ) == 0;
}


bool isAltiumBoard( const wxString& aPath )
{
    return hasExt( aPath, wxS( "PcbDoc" ) ) || hasExt( aPath, wxS( "CSPcbDoc" ) ) || hasExt( aPath, wxS( "CMPcbDoc" ) )
           || hasExt( aPath, wxS( "SWPcbDoc" ) );
}


wxString folderOf( const wxString& aPath )
{
    return wxFileName( aPath ).GetPath();
}


wxString stemOf( const wxString& aPath )
{
    return wxFileName( aPath ).GetName();
}


/// What a design is called: its file's name, without what EasyEDA adds to one it exports
/// ("ProProject_Light Meter_2025-11-14")
wxString nameOf( const wxString& aPath )
{
    static const wxRegEx exported( wxS( "^(ProProject|BackupProjects?)_(.+)$" ), wxRE_ADVANCED );
    static const wxRegEx dated( wxS( "^(.+)_[0-9]{4}-[0-9]{2}-[0-9]{2}$" ), wxRE_ADVANCED );

    wxString name = stemOf( aPath );

    if( exported.Matches( name ) )
    {
        name = exported.GetMatch( name, 2 );

        if( dated.Matches( name ) )
            name = dated.GetMatch( name, 1 );
    }

    return name;
}


bool readsBoard( const wxString& aPath )
{
    try
    {
        return PCB_IO_MGR::FindPluginTypeFromBoardPath( aPath, KICTL_NONKICAD_ONLY ) != PCB_IO_MGR::FILE_TYPE_NONE;
    }
    catch( ... )
    {
        return false; // (a reader's look at a file that is something else)
    }
}


SCH_SOURCE readsSchematic( const wxString& aPath )
{
    try
    {
        return SHAREDCOPPER::RecognizeSchematic( aPath );
    }
    catch( ... )
    {
        return SCH_SOURCE::NONE;
    }
}


/// Whether the first line of @p aPath is what an older KiCad began its files with
bool beginsWith( const wxString& aPath, const char* aText )
{
    char         head[32] = {};
    const size_t length = strlen( aText );
    wxFFile      file( aPath, "rb" );

    return file.IsOpened() && file.Read( head, length ) == length && !memcmp( head, aText, length );
}


/// What an editor of KiCad's left of its own: a copy it saved by itself
bool isAutosave( const wxString& aPath )
{
    const wxString name = wxFileName( aPath ).GetFullName();
    return name.StartsWith( wxS( "_autosave-" ) ) || name.StartsWith( wxS( "_saved_" ) ) || name.StartsWith( wxS( "$" ) );
}
} // namespace


wxString IMPORT_SOURCES::Relative( const wxString& aPath ) const
{
    wxString rel = aPath.Mid( m_dir.length() + 1 );
    rel.Replace( wxS( "\\" ), wxS( "/" ) );
    return rel;
}


/// A zip's files, in a folder of its name beside it; a zip that is a design itself stays as it is.
void IMPORT_SOURCES::unzip()
{
    wxArrayString files;
    wxDir::GetAllFiles( m_dir, &files, wxEmptyString, wxDIR_FILES | wxDIR_DIRS );
    wxFileOffset unpacked = 0;

    for( const wxString& path : files )
    {
        if( !hasExt( path, wxS( "zip" ) ) || readsSchematic( path ) != SCH_SOURCE::NONE || readsBoard( path ) )
            continue;

        {
            wxFFileInputStream file( path );
            wxZipInputStream   zip( file );

            while( std::unique_ptr<wxZipEntry> entry{ zip.GetNextEntry() } )
            {
                // (some Windows tools write "\" between folders)
                wxString name = entry->GetName( wxPATH_UNIX );
                name.Replace( wxS( "\\" ), wxS( "/" ) );

                bool skip = entry->IsDir() || name.EndsWith( wxS( "/" ) ) || name.StartsWith( wxS( "/" ) )
                            || name.StartsWith( wxS( "__MACOSX/" ) );

                for( const wxString& part : wxSplit( name, '/', '\0' ) )
                    skip |= part == wxS( ".." );

                if( skip )
                    continue;

                wxFileName to( path.BeforeLast( '.' ) + wxS( "/" ) + name );
                to.Mkdir( wxS_DIR_DEFAULT, wxPATH_MKDIR_FULL );

                wxFFileOutputStream out( to.GetFullPath() );
                char                buffer[65536];

                while( out.IsOk() && zip.Read( buffer, sizeof( buffer ) ).LastRead() > 0 )
                {
                    out.Write( buffer, zip.LastRead() );
                    unpacked += zip.LastRead();

                    if( unpacked > MAX_UNPACKED )
                        THROW_IO_ERROR( wxS( "This .zip unpacks to more than 1 GB. Leave out what isn't part of the design, "
                                             "such as build outputs, and try again." ) );
                }
            }
        }

        wxRemoveFile( path );
    }
}


void IMPORT_SOURCES::list()
{
    wxArrayString found;
    wxDir::GetAllFiles( m_dir, &found, wxEmptyString, wxDIR_FILES | wxDIR_DIRS );
    found.Sort();

    for( const wxString& path : found )
    {
        // Folders that hold no design: hidden ones, and what Altium writes beside a project
        bool skip = false;

        for( const wxString& part : wxSplit( Relative( path ).Lower(), '/', '\0' ) )
        {
            skip |= part.StartsWith( wxS( "." ) ) || part.StartsWith( wxS( "__" ) ) || part == wxS( "history" )
                    || part.StartsWith( wxS( "project outputs" ) ) || part.StartsWith( wxS( "project logs" ) );
        }

        if( skip )
            continue;

        m_files.push_back( path );
        m_byLower.emplace( path.Lower(), path );

        SOURCE_FILE file{ path, readsSchematic( path ), readsBoard( path ) };

        // Older KiCad's own: a schematic from before KiCad 6 that hasn't been saved by a newer one since, a board from
        // before KiCad 4, and the boards between, which are what KiCad still writes
        if( !isAutosave( path ) )
        {
            if( hasExt( path, wxS( "sch" ) ) && beginsWith( path, "EESchema Schematic" )
                && !wxFileExists( path.BeforeLast( '.' ) + wxS( ".kicad_sch" ) ) )
            {
                file.sch = SCH_SOURCE::KICAD;
            }

            if( hasExt( path, wxS( "kicad_pcb" ) ) || ( hasExt( path, wxS( "brd" ) ) && beginsWith( path, "PCBNEW-BOARD" ) ) )
                file.board = file.kicadBoard = true;
        }

        if( file.sch != SCH_SOURCE::NONE || file.board )
            m_recognized.push_back( file );
    }
}


wxString IMPORT_SOURCES::Find( const wxString& aProject, const wxString& aNamed ) const
{
    wxString named = aNamed;
    named.Replace( wxS( "\\" ), wxS( "/" ) );

    if( !named.StartsWith( wxS( "/" ) ) && ( named.length() < 2 || named[1] != ':' ) )
    {
        wxFileName fn( folderOf( aProject ) + wxS( "/" ) + named );
        fn.Normalize( wxPATH_NORM_DOTS );

        if( auto it = m_byLower.find( fn.GetFullPath().Lower() ); it != m_byLower.end() )
            return it->second;
    }

    // Outside the project's folder, or moved since: the one file of its name
    const wxString base = named.AfterLast( '/' ).Lower();
    wxString       only;

    for( const auto& [lower, path] : m_byLower )
    {
        if( wxFileName( lower ).GetFullName() != base )
            continue;

        if( !only.IsEmpty() )
            return wxEmptyString;

        only = path;
    }

    return only;
}


wxString IMPORT_SOURCES::inFolder( const wxString& aFolder, const wxString& aStem, const wxString& aExt ) const
{
    auto it = m_byLower.find( ( aFolder + wxFileName::GetPathSeparator() + aStem + wxS( "." ) + aExt ).Lower() );
    return it == m_byLower.end() ? wxString() : it->second;
}


void IMPORT_SOURCES::missing( const wxString& aNamed )
{
    m_reporter.Report( wxString::Format( wxS( "The project names '%s', which wasn't among the files you added." ), aNamed ),
                       RPT_SEVERITY_WARNING );
}


void IMPORT_SOURCES::take( IMPORT_DESIGN& aDesign, const wxString& aPath )
{
    if( aPath.IsEmpty() )
        return;

    aDesign.sources.insert( aPath );
    m_taken.insert( aPath );
}


/// The folders under @p aFolder with gEDA symbols in them, for its importer to look in
void IMPORT_SOURCES::symbolFolders( const wxString& aFolder, wxString& aPaths ) const
{
    std::set<wxString> folders;

    for( const wxString& path : m_files )
    {
        wxString folder = folderOf( path );

        if( hasExt( path, wxS( "sym" ) ) && folder.StartsWith( aFolder + wxFileName::GetPathSeparator() ) )
            folders.insert( folder );
    }

    for( const wxString& folder : folders )
    {
        if( !aPaths.IsEmpty() )
            aPaths << wxS( "\n" );

        aPaths << folder;
    }
}


/// IMPORT_PROJ_HELPER::AltiumProjectHandler(): the documents a .PrjPcb names
void IMPORT_SOURCES::altiumProject( const wxString& aProject )
{
    wxFileConfig config( wxEmptyString, wxEmptyString, wxEmptyString, aProject, wxCONFIG_USE_NO_ESCAPE_CHARACTERS );

    IMPORT_DESIGN         design;
    std::set<wxString>    sheets;
    std::vector<wxString> boards;
    wxString              group;
    long                  id;

    design.name = stemOf( aProject );

    for( bool more = config.GetFirstGroup( group, id ); more; more = config.GetNextGroup( group, id ) )
    {
        long number;

        if( !group.StartsWith( wxS( "Document" ) ) || !group.Mid( 8 ).ToLong( &number ) )
            continue;

        const wxString named = config.Read( group + wxS( "/DocumentPath" ), wxEmptyString );
        const bool     sheet = hasExt( named, wxS( "SchDoc" ) );
        const bool     board = isAltiumBoard( named );
        const bool     symbols = hasExt( named, wxS( "SchLib" ) );
        const bool     footprints = hasExt( named, wxS( "PcbLib" ) );

        if( !sheet && !board && !symbols && !footprints )
            continue;

        const wxString path = Find( aProject, named );

        if( path.IsEmpty() )
        {
            missing( named );
            continue;
        }

        if( sheet )
            sheets.insert( path );
        else if( board )
            boards.push_back( path );
        else if( symbols )
            design.symbolLibraries.push_back( path );
        else
            design.footprintLibraries.push_back( path );

        take( design, path );
    }

    if( sheets.empty() && boards.empty() )
        return;

    // (as KiCad: the project's first board)
    if( !boards.empty() )
        design.board = boards.front();

    for( size_t i = 1; i < boards.size(); i++ )
        design.sources.erase( boards[i] );

    if( !sheets.empty() )
    {
        int n = 0;

        design.schematic = *sheets.begin();
        design.schProperties[IMPORT_PROJ_PROPS::PROJECT_FILE] = aProject;

        for( const wxString& path : sheets )
            design.schProperties["sch" + std::to_string( n++ )] = path;
    }

    for( const wxString& path : design.footprintLibraries )
        design.footprintNicknames.Add( stemOf( path ) );

    take( design, aProject );
    m_designs.push_back( design );
}


/// Altium sheets given without their project: a folder's sheets belong together, with the board beside them. The
/// importer takes several sheets only as a project's, so they get a project that names them.
void IMPORT_SOURCES::altiumFolders()
{
    std::map<wxString, std::vector<wxString>> sheets;
    std::map<wxString, std::vector<wxString>> boards;

    for( const SOURCE_FILE& file : m_recognized )
    {
        if( m_taken.count( file.path ) )
            continue;

        if( file.sch == SCH_SOURCE::ALTIUM )
            sheets[folderOf( file.path )].push_back( file.path );
        else if( isAltiumBoard( file.path ) )
            boards[folderOf( file.path )].push_back( file.path );
    }

    for( const auto& [folder, files] : sheets )
    {
        if( files.size() < 2 )
            continue; // (pairs() has it)

        std::vector<wxString> withBoards = boards[folder];

        if( withBoards.empty() )
            withBoards.push_back( wxEmptyString );

        for( const wxString& board : withBoards )
        {
            // (named as the board, or as the folder)
            const wxString        own = folder == m_dir ? stemOf( files.front() ) : wxFileName( folder ).GetFullName();
            wxFileName            project( folder, board.IsEmpty() ? own : stemOf( board ), wxS( "PrjPcb" ) );
            wxString              text = wxS( "[Design]\r\nVersion=1.0\r\n" );
            std::vector<wxString> documents = files;
            int                   n = 0;

            if( !board.IsEmpty() )
                documents.push_back( board );

            for( const wxString& path : documents )
            {
                text << wxString::Format( wxS( "\r\n[Document%d]\r\nDocumentPath=%s\r\n" ), ++n,
                                          wxFileName( path ).GetFullName() );
            }

            wxFile( project.GetFullPath(), wxFile::write ).Write( text );
            altiumProject( project.GetFullPath() );
            m_designs.back().sources.erase( project.GetFullPath() );
        }
    }
}


/// IMPORT_PROJ_HELPER::EasyEDAProProjectHandler(): an EasyEDA Pro project holds several schematics and boards
void IMPORT_SOURCES::easyEdaPro( const SOURCE_FILE& aFile )
{
    json project;

    if( EASYEDAPRO::V3_DOC_PARSER::IsV3Archive( aFile.path ) )
    {
        EASYEDAPRO::V3_DOC_PARSER parser( aFile.path );
        parser.Load();
        project = EASYEDAPRO::BuildV3ProjectIndexFromRawDocs( parser, false );
    }
    else
    {
        project = EASYEDAPRO::ReadProjectOrDeviceFile( aFile.path );
    }

    const wxString                         stem = stemOf( aFile.path );
    const std::vector<IMPORT_PROJECT_DESC> entries = EASYEDAPRO::ProjectToSelectorDialog( project, false, false );

    // (a lone entry can leave out the half that isn't tied to it)
    auto only = [&]( const char* aKind ) -> wxString
    {
        if( entries.size() == 1 && project.contains( aKind ) && project.at( aKind ).is_object()
            && project.at( aKind ).size() == 1 )
        {
            return wxString::FromUTF8( project.at( aKind ).begin().key() );
        }

        return wxEmptyString;
    };

    for( const IMPORT_PROJECT_DESC& entry : entries )
    {
        IMPORT_DESIGN  design;
        const wxString schId = entry.SchematicId.IsEmpty() ? only( "schematics" ) : entry.SchematicId;

        design.pcbId = entry.PCBId.IsEmpty() ? only( "pcbs" ) : entry.PCBId;
        design.name = nameOf( aFile.path );

        if( entries.size() > 1 )
        {
            design.name << wxS( " " )
                        << ( !entry.ComboName.IsEmpty() ? entry.ComboName
                             : !entry.PCBName.IsEmpty() ? entry.PCBName
                                                        : entry.SchematicName );
        }

        // Both importers name the source's footprints by this library
        design.footprintNicknames.Add( EASYEDAPRO::ShortenLibName( stem ) );
        design.schProperties["pcb_id"] = design.pcbId;
        design.schProperties["sch_id"] = schId;

        if( !schId.IsEmpty() )
            design.schematic = aFile.path;

        if( !design.pcbId.IsEmpty() )
            design.board = aFile.path;

        take( design, aFile.path );
        m_designs.push_back( design );
    }
}


/// IMPORT_PROJ_HELPER::EasyPcProjectHandler(): the schematic's importer reads the project's sheets itself
void IMPORT_SOURCES::easyPcProject( const wxString& aProject )
{
    std::unique_ptr<EASYPC::PROJECT_DOCUMENT> document = EASYPC::LoadProject( aProject );
    IMPORT_DESIGN                             design;

    design.name = stemOf( aProject );
    design.schematic = aProject;

    if( !document->Project->Boards.empty() )
    {
        const wxString named = document->Project->Boards.front()->Name;
        design.board = Find( aProject, named );

        if( design.board.IsEmpty() )
            missing( named );
    }

    take( design, aProject );
    take( design, design.board );

    for( const SOURCE_FILE& file : m_recognized )
    {
        if( file.sch == SCH_SOURCE::EASYPC && !hasExt( file.path, wxS( "prj" ) )
            && folderOf( file.path ) == folderOf( aProject ) )
        {
            take( design, file.path );
        }
    }

    m_designs.push_back( design );
}


/// IMPORT_PROJ_HELPER::GedaProjectHandler(): a gEDA or Lepton EDA project names its schematics and its layout
void IMPORT_SOURCES::gedaProject( const wxString& aProject )
{
    wxTextFile file;

    if( !file.Open( aProject ) )
        return;

    const wxString        folder = folderOf( aProject );
    std::vector<wxString> schematics;
    std::vector<wxString> absent;
    wxString              output;
    wxString              elements;

    for( size_t i = 0; i < file.GetLineCount(); ++i )
    {
        wxString line = file.GetLine( i ).BeforeFirst( '#' );
        line.Trim( true ).Trim( false );

        if( line.IsEmpty() || line.StartsWith( wxS( ";" ) ) )
            continue;

        wxStringTokenizer tokens( line );
        const wxString    keyword = tokens.GetNextToken().Lower();
        wxString          rest = line.Mid( keyword.length() );
        rest.Trim( true ).Trim( false );

        if( keyword == wxS( "output-name" ) )
            output = rest;
        else if( keyword == wxS( "elements-dir" ) )
            elements = rest;

        while( keyword == wxS( "schematics" ) && tokens.HasMoreTokens() )
        {
            const wxString named = tokens.GetNextToken();
            const wxString path = Find( aProject, named );

            if( path.IsEmpty() )
                absent.push_back( named );
            else
                schematics.push_back( path );
        }
    }

    if( schematics.empty() )
    {
        if( wxString beside = inFolder( folder, stemOf( aProject ), wxS( "sch" ) );
            !beside.IsEmpty() && readsSchematic( beside ) == SCH_SOURCE::GEDA )
        {
            schematics.push_back( beside );
        }
    }

    if( schematics.empty() )
        return; // (another tool's .prj)

    for( const wxString& named : absent )
        missing( named );

    IMPORT_DESIGN design;
    design.name = stemOf( aProject );
    design.schematic = schematics.front();

    if( !elements.IsEmpty() )
    {
        wxFileName dir = wxFileName::DirName( elements );

        if( !dir.IsAbsolute() )
            dir.MakeAbsolute( folder );

        design.schProperties["elements_dir"] = dir.GetPath();
    }

    wxString more;

    for( size_t i = 1; i < schematics.size(); i++ )
    {
        if( !more.IsEmpty() )
            more << wxS( ";" );

        more << schematics[i];
    }

    if( !more.IsEmpty() )
        design.schProperties["additional_schematics"] = more;

    wxString symbols;
    symbolFolders( folder, symbols );

    if( wxString sheets = folderOf( schematics.front() ); !sheets.StartsWith( folder ) )
        symbolFolders( sheets, symbols );

    if( !symbols.IsEmpty() )
        design.schProperties["sym_search_paths"] = symbols;

    // The layout: beside the project, or in ../layout, which gEDA's own projects use
    wxFileName layout = wxFileName::DirName( folder );
    layout.RemoveLastDir();
    layout.AppendDir( wxS( "layout" ) );

    for( const auto& [dir, stem] : { std::pair( layout.GetPath(), output ), std::pair( folder, stemOf( aProject ) ),
                                     std::pair( layout.GetPath(), stemOf( aProject ) ), std::pair( folder, output ) } )
    {
        if( design.board.IsEmpty() && !stem.IsEmpty() )
            design.board = inFolder( dir, stem, wxS( "pcb" ) );
    }

    for( const wxString& path : schematics )
    {
        take( design, path );
        gedaSheets( path, design.sources );
    }

    take( design, design.board );
    take( design, aProject );
    m_designs.push_back( design );
}


/// The schematics that @p aPath names as the sheets inside its blocks ("source=" on a symbol), and theirs
void IMPORT_SOURCES::gedaSheets( const wxString& aPath, std::set<wxString>& aSheets ) const
{
    wxTextFile file;

    if( !file.Open( aPath ) )
        return;

    for( wxString line = file.GetFirstLine(); !file.Eof(); line = file.GetNextLine() )
    {
        wxString named;

        if( !line.StartsWith( wxS( "source=" ), &named ) )
            continue;

        const wxString sheet = Find( aPath, named.Trim() );

        if( !sheet.IsEmpty() && sheet != aPath && aSheets.insert( sheet ).second )
            gedaSheets( sheet, aSheets );
    }
}


/// A project of KiCad 5 or before: <name>.pro with the schematic and the board of its name
void IMPORT_SOURCES::kicadProject( const wxString& aProject )
{
    const wxString folder = folderOf( aProject );
    const wxString stem = stemOf( aProject );
    IMPORT_DESIGN  design;

    auto recognized = [&]( const wxString& aExt ) -> wxString
    {
        const wxString path = inFolder( folder, stem, aExt );

        for( const SOURCE_FILE& file : m_recognized )
        {
            if( file.path == path && ( file.sch == SCH_SOURCE::KICAD || file.kicadBoard ) && !m_taken.count( path ) )
                return path;
        }

        return wxEmptyString;
    };

    // (saved by KiCad 6 or later since: nothing to bring up to date)
    if( !inFolder( folder, stem, wxS( "kicad_sch" ) ).IsEmpty() )
        return;

    design.name = stem;
    design.project = aProject;
    design.schematic = recognized( wxS( "sch" ) );
    design.board = recognized( wxS( "kicad_pcb" ) );

    if( design.board.IsEmpty() )
        design.board = recognized( wxS( "brd" ) );

    if( design.schematic.IsEmpty() && ( design.board.IsEmpty() || hasExt( aProject, wxS( "kicad_pro" ) ) ) )
        return;

    take( design, aProject );
    take( design, design.board );
    kicadFiles( design );
    m_designs.push_back( design );
}


/// What a KiCad design uses besides its schematic and its board: the sheets, the symbols' cache, and the libraries that
/// its project names (from before KiCad 5, which has a table of them).
void IMPORT_SOURCES::kicadFiles( IMPORT_DESIGN& aDesign )
{
    const wxString& main = aDesign.schematic.IsEmpty() ? aDesign.board : aDesign.schematic;
    const wxString  folder = folderOf( main );

    aDesign.kicad = true;

    if( !aDesign.schematic.IsEmpty() )
    {
        std::set<wxString> sheets = { aDesign.schematic };
        kicadSheets( aDesign.schematic, sheets, true );

        for( const wxString& path : sheets )
            take( aDesign, path );

        for( const wxString& cache : { wxS( "-cache" ), wxS( ".cache" ) } )
            take( aDesign, inFolder( folder, stemOf( aDesign.schematic ) + cache, wxS( "lib" ) ) );
    }

    bool table = false;

    for( const wxString& name : { wxS( "sym-lib-table" ), wxS( "fp-lib-table" ) } )
    {
        if( auto it = m_byLower.find( ( folder + wxFileName::GetPathSeparator() + name ).Lower() ); it != m_byLower.end() )
        {
            take( aDesign, it->second );
            table |= name.StartsWith( wxS( "sym" ) );
        }
    }

    if( table || !hasExt( aDesign.project, wxS( "pro" ) ) )
        return;

    wxFileConfig config( wxEmptyString, wxEmptyString, wxEmptyString, aDesign.project, wxCONFIG_USE_NO_ESCAPE_CHARACTERS );
    config.SetPath( wxS( "/eeschema/libraries" ) );

    // (most are KiCad's own, which aren't among a project's files)
    for( int i = 1; config.HasEntry( wxString::Format( wxS( "LibName%d" ), i ) ); i++ )
    {
        const wxString path = Find( aDesign.project,
                                    config.Read( wxString::Format( wxS( "LibName%d" ), i ), wxEmptyString ) + wxS( ".lib" ) );

        if( path.IsEmpty() || !beginsWith( path, "EESchema-LIBRARY" ) || aDesign.sources.count( path ) )
            continue;

        aDesign.symbolLibraries.push_back( path );
        take( aDesign, path );
    }
}


/// The sheets that the KiCad schematic @p aPath names ("$Sheet" and its F1), and theirs. @p aNote: tells of those that
/// aren't here.
void IMPORT_SOURCES::kicadSheets( const wxString& aPath, std::set<wxString>& aSheets, bool aNote )
{
    static const wxRegEx fileName( wxS( "^F1 \"(.+)\" [0-9]+" ), wxRE_ADVANCED );
    wxTextFile           file;
    bool                 sheet = false;

    if( !file.Open( aPath ) )
        return;

    for( size_t i = 0; i < file.GetLineCount(); i++ )
    {
        const wxString& line = file.GetLine( i );

        if( line.StartsWith( wxS( "$Sheet" ) ) || line.StartsWith( wxS( "$EndSheet" ) ) )
            sheet = line.StartsWith( wxS( "$Sheet" ) );

        if( !sheet || !fileName.Matches( line ) )
            continue;

        const wxString named = fileName.GetMatch( line, 1 );
        const wxString path = Find( aPath, named );

        if( path.IsEmpty() && aNote )
            missing( named );
        else if( !path.IsEmpty() && aSheets.insert( path ).second )
            kicadSheets( path, aSheets, aNote );
    }
}


/// The files left, whose tools keep no project file: a schematic goes with the board of its name (in its folder, or the
/// only one of that name), and one schematic and one board left over go together.
void IMPORT_SOURCES::pairs()
{
    std::vector<const SOURCE_FILE*> schematics;
    std::vector<const SOURCE_FILE*> boards;

    auto add = [&]( const SOURCE_FILE* aSch, const SOURCE_FILE* aBoard )
    {
        IMPORT_DESIGN design;
        design.name = nameOf( ( aSch ? aSch : aBoard )->path );

        if( aSch )
        {
            design.schematic = aSch->path;
            take( design, aSch->path );

            // (a gEDA schematic without a project: its symbols lie around it)
            if( aSch->sch == SCH_SOURCE::GEDA )
            {
                wxString symbols = folderOf( aSch->path );
                symbolFolders( folderOf( aSch->path ), symbols );
                design.schProperties["sym_search_paths"] = symbols;
                gedaSheets( aSch->path, design.sources );
            }
        }

        if( aBoard )
        {
            design.board = aBoard->path;
            take( design, aBoard->path );
        }

        if( aSch ? aSch->sch == SCH_SOURCE::KICAD : aBoard->kicadBoard )
            kicadFiles( design );

        m_designs.push_back( design );
    };

    // A sheet of another schematic isn't a design of its own
    std::set<wxString> sheets;

    for( const SOURCE_FILE& file : m_recognized )
    {
        if( file.sch == SCH_SOURCE::GEDA && !sheets.count( file.path ) )
            gedaSheets( file.path, sheets );
        else if( file.sch == SCH_SOURCE::KICAD && !sheets.count( file.path ) )
            kicadSheets( file.path, sheets );
    }

    for( const SOURCE_FILE& file : m_recognized )
    {
        if( m_taken.count( file.path ) || sheets.count( file.path ) )
            continue;

        // One file with both (TARGET 3001!, EasyEDA)
        if( file.sch != SCH_SOURCE::NONE && file.board )
            add( &file, &file );
        else if( file.board )
            boards.push_back( &file );
        else
            schematics.push_back( &file );
    }

    for( const bool sameFolder : { true, false } )
    {
        for( const SOURCE_FILE*& sch : schematics )
        {
            const SOURCE_FILE* match = nullptr;
            int                count = 0;

            for( const SOURCE_FILE* board : boards )
            {
                if( stemOf( board->path ).CmpNoCase( stemOf( sch->path ) ) == 0
                    && board->kicadBoard == ( sch->sch == SCH_SOURCE::KICAD )
                    && ( !sameFolder || folderOf( board->path ) == folderOf( sch->path ) ) )
                {
                    match = board;
                    count++;
                }
            }

            if( count != 1 )
                continue;

            add( sch, match );
            std::erase( boards, match );
            sch = nullptr;
        }

        std::erase( schematics, nullptr );
    }

    if( schematics.size() == 1 && boards.size() == 1
        && boards.front()->kicadBoard == ( schematics.front()->sch == SCH_SOURCE::KICAD ) )
    {
        add( schematics.front(), boards.front() );
        return;
    }

    for( const SOURCE_FILE* sch : schematics )
        add( sch, nullptr );

    for( const SOURCE_FILE* board : boards )
        add( nullptr, board );
}


const std::vector<IMPORT_DESIGN>& IMPORT_SOURCES::Designs()
{
    if( !m_files.empty() )
        return m_designs;

    unzip();
    list();

    // Projects first: what they name isn't a design of its own
    for( const wxString& path : m_files )
    {
        if( hasExt( path, wxS( "PrjPcb" ) ) )
            altiumProject( path );
    }

    altiumFolders();

    for( const wxString& path : m_files )
    {
        if( hasExt( path, wxS( "pro" ) ) || hasExt( path, wxS( "kicad_pro" ) ) )
            kicadProject( path );
    }

    for( const SOURCE_FILE& file : m_recognized )
    {
        if( file.sch == SCH_SOURCE::EASYEDA_PRO )
            easyEdaPro( file );
        else if( file.sch == SCH_SOURCE::EASYPC && hasExt( file.path, wxS( "prj" ) ) )
            easyPcProject( file.path );
    }

    for( const wxString& path : m_files )
    {
        if( hasExt( path, wxS( "prj" ) ) && !m_taken.count( path ) )
            gedaProject( path );
    }

    pairs();
    return m_designs;
}


std::vector<wxString> IMPORT_SOURCES::Unused( const IMPORT_DESIGN& aDesign ) const
{
    std::vector<wxString> out;

    for( const SOURCE_FILE& file : m_recognized )
    {
        if( !aDesign.sources.count( file.path ) )
            out.push_back( Relative( file.path ) );
    }

    return out;
}
