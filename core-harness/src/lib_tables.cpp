/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper library tables (see lib_tables.h).
 */

#include "lib_tables.h"
#include "headless_app.h"

#include <common.h>
#include <io/kicad/kicad_io_utils.h>
#include <lib_id.h>
#include <libraries/library_manager.h>
#include <libraries/library_table.h>
#include <pgm_base.h>
#include <project.h>
#include <project/project_file.h>
#include <richio.h>
#include <string_utils.h>

#include <wx/ffile.h>
#include <wx/filename.h>
#include <wx/log.h>
#include <wx/regex.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cstdlib>
#include <optional>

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


json errorReply( const std::string& aMessage )
{
    return { { "ok", false }, { "error", aMessage } };
}


/// A JSON file, or a discarded value: there is none, or it can't be read.
json readJson( const wxString& aPath )
{
    if( !wxFileName::FileExists( aPath ) )
        return json( json::value_t::discarded );

    wxFFile  f( aPath, wxS( "rb" ) );
    wxString text;
    f.ReadAll( &text, wxConvUTF8 );
    return json::parse( utf8( text ), nullptr, false );
}


std::vector<wxString> strings( const json& aList )
{
    std::vector<wxString> out;

    if( aList.is_array() )
    {
        for( const json& s : aList )
        {
            if( s.is_string() )
                out.push_back( wx( s.get<std::string>() ) );
        }
    }

    return out;
}


const char* const BAD_KIND = "the kind is symbol, footprint or block";


/// The JSON calls' name for it (ParseLibKind())
const char* kindName( SHAREDCOPPER::LIB_KIND aKind )
{
    return aKind == SHAREDCOPPER::LIB_KIND::SYMBOL ? "symbol" : aKind == SHAREDCOPPER::LIB_KIND::FOOTPRINT ? "footprint" : "block";
}


wxString tableName( SHAREDCOPPER::LIB_KIND aKind )
{
    switch( aKind )
    {
    case SHAREDCOPPER::LIB_KIND::SYMBOL:       return wxS( "sym-lib-table" );
    case SHAREDCOPPER::LIB_KIND::FOOTPRINT:    return wxS( "fp-lib-table" );
    case SHAREDCOPPER::LIB_KIND::DESIGN_BLOCK: return wxS( "design-block-lib-table" );
    }

    return wxEmptyString;
}


LIBRARY_TABLE_TYPE tableType( SHAREDCOPPER::LIB_KIND aKind )
{
    switch( aKind )
    {
    case SHAREDCOPPER::LIB_KIND::SYMBOL:       return LIBRARY_TABLE_TYPE::SYMBOL;
    case SHAREDCOPPER::LIB_KIND::FOOTPRINT:    return LIBRARY_TABLE_TYPE::FOOTPRINT;
    case SHAREDCOPPER::LIB_KIND::DESIGN_BLOCK: return LIBRARY_TABLE_TYPE::DESIGN_BLOCK;
    }

    return LIBRARY_TABLE_TYPE::UNINITIALIZED;
}


/// A path without its trailing separators
wxString trimmed( wxString aPath )
{
    while( aPath.length() > 1 && aPath.EndsWith( wxS( "/" ) ) )
        aPath.RemoveLast();

    return aPath;
}


/// Absolute, without "." and ".."
wxString normalized( const wxString& aPath, const wxString& aBase = wxEmptyString )
{
    wxFileName fn( trimmed( aPath ) );
    fn.Normalize( wxPATH_NORM_DOTS | wxPATH_NORM_ABSOLUTE, aBase );
    return trimmed( fn.GetFullPath() );
}


bool inside( const wxString& aPath, const std::string& aRoot )
{
    return !aRoot.empty() && aPath.StartsWith( wx( aRoot ) + wxS( "/" ) );
}


bool exists( const std::string& aPath )
{
    return wxFileName::DirExists( wx( aPath ) ) || wxFileName::FileExists( wx( aPath ) );
}


SHAREDCOPPER::LIBRARY_CHECK& checkOf( SHAREDCOPPER::LIB_KIND aKind )
{
    static SHAREDCOPPER::LIBRARY_CHECK checks[3] = { nullptr, nullptr, nullptr };
    return checks[static_cast<int>( aKind )];
}


wxString notFound( SHAREDCOPPER::LIB_KIND aKind, const wxString& aUri )
{
    return wxString::Format( aKind == SHAREDCOPPER::LIB_KIND::SYMBOL      ? _( "Symbol library '%s' not found." )
                             : aKind == SHAREDCOPPER::LIB_KIND::FOOTPRINT ? _( "Footprint library '%s' not found." )
                                                                          : _( "Design block library '%s' not found." ),
                             aUri );
}


bool usesProjectDir( const wxString& aUri )
{
    return aUri.Contains( wxS( "${KIPRJMOD}" ) ) || aUri.Contains( wxS( "$(KIPRJMOD)" ) );
}


/// The dialogs' rows as a table (nicknames as shown). Throws json exceptions on a malformed request.
void rowsFrom( const json& aRows, LIBRARY_TABLE& aTable )
{
    for( const json& r : aRows )
    {
        LIBRARY_TABLE_ROW& row = aTable.InsertRow();
        row.SetNickname( EscapeString( wx( r.at( "nickname" ).get<std::string>() ), CTX_LIBID ) );
        row.SetURI( wx( r.at( "uri" ).get<std::string>() ) );
        row.SetType( wx( r.value( "type", std::string( "KiCad" ) ) ) );
        row.SetOptions( wx( r.value( "options", std::string() ) ) );
        row.SetDescription( wx( r.value( "descr", std::string() ) ) );
        row.SetDisabled( !r.value( "enabled", true ) );
        row.SetHidden( !r.value( "visible", true ) );
        row.SetOk();
    }
}


/// An empty table of a kind, its rows to be added
LIBRARY_TABLE emptyTable( SHAREDCOPPER::LIB_KIND aKind, LIBRARY_TABLE_SCOPE aScope )
{
    LIBRARY_TABLE table( true, wxEmptyString, aScope );
    table.SetType( tableType( aKind ) );
    table.SetOk();
    return table;
}

} // namespace


bool SHAREDCOPPER::ParseLibKind( const std::string& aName, LIB_KIND* aKind )
{
    if( aName == "symbol" )
        *aKind = LIB_KIND::SYMBOL;
    else if( aName == "footprint" )
        *aKind = LIB_KIND::FOOTPRINT;
    else if( aName == "block" )
        *aKind = LIB_KIND::DESIGN_BLOCK;
    else
        return false;

    return true;
}


const char* SHAREDCOPPER::ScopeName( LIB_SCOPE aScope )
{
    switch( aScope )
    {
    case LIB_SCOPE::USER:    return "user";
    case LIB_SCOPE::ORG:     return "org";
    case LIB_SCOPE::PROJECT: return "project";
    }

    return "";
}


bool SHAREDCOPPER::SetLibraryCheck( LIB_KIND aKind, LIBRARY_CHECK aCheck )
{
    checkOf( aKind ) = aCheck;
    return true;
}


std::string SHAREDCOPPER::LibMessage( const LIBRARY_ENTRY& aEntry, std::string aMessage )
{
    const std::string uri = utf8( aEntry.uri );

    if( aEntry.path.empty() )
        return aMessage;

    for( size_t at = 0; ( at = aMessage.find( aEntry.path, at ) ) != std::string::npos; at += uri.size() )
        aMessage.replace( at, aEntry.path.size(), uri );

    return aMessage;
}


std::string SHAREDCOPPER::LibNeed( const LIBRARIES& aLibs, const wxString& aNickname )
{
    LIBRARY_ENTRY entry;
    wxString      why;
    json          j = { { "nickname", utf8( aNickname ) }, { "available", aLibs.Available( aNickname ) } };

    if( aLibs.Path( aNickname, &why ).empty() )
        j["error"] = utf8( why );
    else if( aLibs.Find( aNickname, &entry ) && !entry.official.empty() )
        j["official"] = entry.official;

    return j.dump();
}


namespace
{

/// The folder @a aTo as the official library folder @a aFrom with @a aItems alone, and the symbols they are derived from.
void copyItems( SHAREDCOPPER::LIB_KIND aKind, const wxString& aFrom, const wxString& aTo, const std::set<wxString>& aItems )
{
    static const wxRegEx  extends( wxS( "\\(extends \"([^\"]+)\"" ) );
    const wxString        ext = aKind == SHAREDCOPPER::LIB_KIND::SYMBOL ? wxS( ".kicad_sym" ) : wxS( ".kicad_mod" );
    std::vector<wxString> todo( aItems.begin(), aItems.end() );
    std::set<wxString>    seen = aItems;

    wxFileName::Mkdir( aTo, wxS_DIR_DEFAULT, wxPATH_MKDIR_FULL );

    for( size_t i = 0; i < todo.size(); ++i )
    {
        const wxString file = wxS( "/" ) + todo[i] + ext;
        wxString       text;

        // (A name is the design's: no way out of the folder. One that isn't there is the check's to report)
        if( todo[i].Contains( wxS( "/" ) ) || !wxFileName::FileExists( aFrom + file )
            || !wxFFile( aFrom + file, wxS( "rb" ) ).ReadAll( &text, wxConvUTF8 ) )
        {
            continue;
        }

        wxFFile( aTo + file, wxS( "wb" ) ).Write( text, wxConvUTF8 );

        if( aKind == SHAREDCOPPER::LIB_KIND::SYMBOL && extends.Matches( text ) )
        {
            if( const wxString parent = extends.GetMatch( text, 1 ); seen.insert( parent ).second )
                todo.push_back( parent );
        }
    }
}

} // namespace


SHAREDCOPPER::CHECK_LIBRARIES::CHECK_LIBRARIES( const PROJECT* aProject, const std::vector<NAMED_LIBRARIES>& aNamed )
{
    static int s_next = 0;
    wxFileName dir;
    dir.AssignDir( wxFileName::GetTempDir() );
    dir.AppendDir( wxString::Format( wxS( "check-libs-%lu-%d" ), wxGetProcessId(), ++s_next ) );
    dir.Mkdir( wxS_DIR_DEFAULT, wxPATH_MKDIR_FULL );
    m_dir = utf8( dir.GetPath() );

    for( const NAMED_LIBRARIES& named : aNamed )
    {
        LIBRARIES libs( named.kind, aProject, named.officialRoot );
        json      rows = json::array();

        for( const auto& [nickname, items] : named.items )
        {
            LIBRARY_ENTRY entry;

            if( !libs.Find( nickname, &entry ) )
                continue;

            const bool here = libs.Available( nickname );

            // One that no table names, and that isn't an official one either: KiCad's "does not include"
            if( !here && entry.stock && !entry.disabled )
                continue;

            std::string uri = here ? entry.path : utf8( entry.uri );

            if( here && !entry.official.empty() && !items.empty() && !entry.disabled )
            {
                const wxString part = dir.GetPath() + wxString::Format( wxS( "/%d-%zu" ), int( named.kind ), rows.size() );
                copyItems( named.kind, wx( entry.path ), part, items );
                uri = utf8( part );
            }

            rows.push_back( { { "nickname", utf8( UnescapeString( nickname ) ) },
                              { "uri", uri },
                              { "type", "KiCad" },
                              { "options", "" },
                              { "descr", "" },
                              { "enabled", !entry.disabled },
                              { "visible", true } } );
        }

        json table = json::parse( LibTableWrite( kindName( named.kind ), rows.dump() ), nullptr, false );

        if( table.is_object() && table.value( "ok", false ) )
        {
            wxFFile file( dir.GetPath() + wxS( "/" ) + tableName( named.kind ), wxS( "wb" ) );
            file.Write( wx( table.value( "text", std::string() ) ), wxConvUTF8 );
        }

        m_kinds.push_back( named.kind );
    }

    for( LIB_KIND kind : m_kinds )
        Pgm().GetLibraryManager().LoadProjectTables( dir.GetPath(), { tableType( kind ) } );
}


SHAREDCOPPER::CHECK_LIBRARIES::~CHECK_LIBRARIES()
{
    // The active project's own tables again
    for( LIB_KIND kind : m_kinds )
        Pgm().GetLibraryManager().LoadProjectTables( { tableType( kind ) } );

    wxFileName::Rmdir( wx( m_dir ), wxPATH_RMDIR_RECURSIVE );
}


PROJECT* SHAREDCOPPER::LibProject( int aSch )
{
    return aSch && HeadlessFaces().schProject ? HeadlessFaces().schProject( aSch ) : nullptr;
}


SHAREDCOPPER::LIBRARIES::LIBRARIES( LIB_KIND aKind, const PROJECT* aProject, const std::string& aOfficialRoot ) :
        m_kind( aKind ),
        m_project( aProject )
{
    // (none is no folder, not the process's own one)
    if( !aOfficialRoot.empty() )
        m_officialRoot = utf8( normalized( wx( aOfficialRoot ) ) );

    if( aProject && !aProject->GetProjectPath().IsEmpty() )
        m_projectDir = utf8( normalized( aProject->GetProjectPath() ) );
    else if( const char* dir = std::getenv( "SHAREDCOPPER_PROJECT_LIBS" ); !aProject && dir && *dir && exists( dir ) )
        m_projectDir = utf8( normalized( wx( dir ) ) );

    if( const char* dir = std::getenv( "SHAREDCOPPER_USER_LIBS" ); dir && *dir )
        m_userDir = utf8( normalized( wx( dir ) ) );

    if( const char* dir = std::getenv( "SHAREDCOPPER_ORG_LIBS" ); dir && *dir )
        m_orgDir = utf8( normalized( wx( dir ) ) );

    if( m_kind != LIB_KIND::DESIGN_BLOCK )
        readPinned();

    if( !m_userDir.empty() && m_kind != LIB_KIND::DESIGN_BLOCK )
    {
        json all = readJson( wx( m_userDir ) + wxS( "/overrides.json" ) );

        if( const char* name = m_kind == LIB_KIND::SYMBOL ? "symbol" : "footprint";
            all.is_object() && all.contains( name ) && all[name].is_object() )
        {
            for( const auto& [nickname, o] : all[name].items() )
            {
                if( o.is_object() )
                    m_overrides[wx( nickname )] = { o.value( "disabled", false ), o.value( "hidden", false ) };
            }
        }
    }

    std::vector<std::string> seen;
    wxFileName               user( wx( m_userDir ), tableName( m_kind ) );

    if( !m_userDir.empty() && user.FileExists() )
    {
        addTable( LIBRARY_TABLE( user, LIBRARY_TABLE_SCOPE::GLOBAL, tableType( m_kind ) ), LIB_SCOPE::USER, false,
                  false, seen );
    }
    else if( m_kind != LIB_KIND::DESIGN_BLOCK )
    {
        // KiCad's default global table (LIBRARY_MANAGER::CreateGlobalTable()): one row nesting its own table (it has
        // none of design blocks)
        LIBRARY_TABLE      table = emptyTable( m_kind, LIBRARY_TABLE_SCOPE::GLOBAL );
        LIBRARY_TABLE_ROW& row = table.InsertRow();
        row.SetType( LIBRARY_TABLE_ROW::TABLE_TYPE_NAME );
        row.SetNickname( wxS( "KiCad" ) );
        row.SetURI( wxS( "${KICAD10_TEMPLATE_DIR}/" ) + tableName( m_kind ) );
        row.SetOk();
        addTable( table, LIB_SCOPE::USER, false, false, seen );
    }

    wxFileName org( wx( m_orgDir ), tableName( m_kind ) );

    if( !m_orgDir.empty() && org.FileExists() )
    {
        addTable( LIBRARY_TABLE( org, LIBRARY_TABLE_SCOPE::GLOBAL, tableType( m_kind ) ), LIB_SCOPE::ORG, false, false,
                  seen );
    }

    wxFileName project( wx( m_projectDir ), tableName( m_kind ) );

    if( !m_projectDir.empty() && project.FileExists() )
    {
        addTable( LIBRARY_TABLE( project, LIBRARY_TABLE_SCOPE::PROJECT, tableType( m_kind ) ), LIB_SCOPE::PROJECT,
                  false, false, seen );
    }
}


void SHAREDCOPPER::LIBRARIES::readPinned()
{
    const bool symbols = m_kind == LIB_KIND::SYMBOL;

    if( m_project )
    {
        const PROJECT_FILE& file = m_project->GetProjectFile();
        m_pinnedByProject = symbols ? file.m_PinnedSymbolLibs : file.m_PinnedFootprintLibs;
    }
    else if( !m_projectDir.empty() )
    {
        // (The library pages: the project isn't open, but its file is here)
        wxString name = wxFindFirstFile( wx( m_projectDir ) + wxS( "/*.kicad_pro" ), wxFILE );
        json     file = name.IsEmpty() ? json() : readJson( name );

        if( file.is_object() && file.contains( "libraries" ) && file["libraries"].is_object() )
        {
            m_pinnedByProject = strings(
                    file["libraries"].value( symbols ? "pinned_symbol_libs" : "pinned_footprint_libs", json() ) );
        }
    }

    if( m_userDir.empty() )
        return;

    json mine = readJson( wx( m_userDir ) + wxS( "/pinned.json" ) );

    if( mine.is_object() )
        m_pinnedByUser = strings( mine.value( kindName( m_kind ), json() ) );
}


bool SHAREDCOPPER::LIBRARIES::IsPinned( const wxString& aNickname ) const
{
    auto has = [&]( const std::vector<wxString>& aList )
    {
        return std::find( aList.begin(), aList.end(), aNickname ) != aList.end();
    };

    return has( m_pinnedByProject ) || has( m_pinnedByUser );
}


std::string SHAREDCOPPER::LIBRARIES::PinnedJson() const
{
    auto list = []( const std::vector<wxString>& aNames )
    {
        json out = json::array();

        for( const wxString& name : aNames )
            out.push_back( utf8( name ) );

        return out;
    };

    return json( { { "project", list( m_pinnedByProject ) }, { "user", list( m_pinnedByUser ) } } ).dump();
}


wxString SHAREDCOPPER::LIBRARIES::expand( const wxString& aUri, const wxString& aBase ) const
{
    wxLogNull noLog; // (what can't be expanded is the row's status)
    wxString  uri = aUri;

    // ${KIPRJMOD} is this project's folder. KiCad reads it from the process environment, which names the project
    // made active: in a page the board's, loaded from a folder of its own.
    if( !m_projectDir.empty() )
    {
        uri.Replace( wxS( "${KIPRJMOD}" ), wx( m_projectDir ) );
        uri.Replace( wxS( "$(KIPRJMOD)" ), wx( m_projectDir ) );
    }

    if( !m_userDir.empty() )
        uri.Replace( wxS( "${SHAREDCOPPER_USER_LIBS}" ), wx( m_userDir ) );

    if( !m_orgDir.empty() )
        uri.Replace( wxS( "${SHAREDCOPPER_ORG_LIBS}" ), wx( m_orgDir ) );

    // KiCad's own libraries and their table, whichever version's variable names them
    if( m_kind != LIB_KIND::DESIGN_BLOCK )
    {
        wxRegEx official( m_kind == LIB_KIND::SYMBOL
                                  ? wxS( "[$][{(](KICAD[0-9]*_SYMBOL_DIR|KICAD[0-9]*_TEMPLATE_DIR)[)}]" )
                                  : wxS( "[$][{(](KICAD[0-9]*_FOOTPRINT_DIR|KISYSMOD|KICAD[0-9]*_TEMPLATE_DIR)[)}]" ) );
        official.ReplaceAll( &uri, wx( m_officialRoot ) );
    }

    // The project's text variables
    uri = ExpandEnvVarSubstitutions( uri, m_project );
    return normalized( uri, aBase );
}


void SHAREDCOPPER::LIBRARIES::Resolve( const LIBRARY_TABLE_ROW& aRow, LIB_SCOPE aScope, LIBRARY_ENTRY* aEntry ) const
{
    aEntry->nickname = aRow.Nickname();
    aEntry->uri = aRow.URI();
    aEntry->scope = aScope;
    aEntry->disabled = aRow.Disabled();
    aEntry->hidden = aRow.Hidden();

    if( aRow.Type() != wxS( "KiCad" ) )
    {
        aEntry->error = wxString::Format( _( "Libraries in %s format can't be used here. Save the library in KiCad "
                                             "format in desktop KiCad, then add it." ),
                                          aRow.Type() );
        return;
    }

    if( m_projectDir.empty() && usesProjectDir( aRow.URI() ) )
    {
        aEntry->error = _( "This path points to a project folder and only works when a project is open." );
        return;
    }

    const wxString path = expand( aRow.URI(), wxEmptyString );

    if( inside( path, m_officialRoot ) )
    {
        // The official libraries are folders here (KiCad 10's .kicad_symdir), whichever form the table names
        wxString name = path.Mid( wx( m_officialRoot ).length() + 1 );

        for( const char* ext : { ".kicad_symdir", ".kicad_sym", ".pretty" } )
        {
            if( name.EndsWith( ext, &name ) )
                break;
        }

        if( name.IsEmpty() || name.Contains( wxS( "/" ) ) )
        {
            aEntry->error = notFound( m_kind, aRow.URI() );
            return;
        }

        aEntry->official = utf8( name );
        aEntry->path = m_officialRoot + "/" + aEntry->official
                       + ( m_kind == LIB_KIND::SYMBOL ? ".kicad_symdir" : ".pretty" );
    }
    else if( inside( path, m_projectDir ) || inside( path, m_orgDir ) || inside( path, m_userDir ) )
    {
        aEntry->path = utf8( path );
    }
    else
    {
        aEntry->error = _( "This path isn't in the project or your libraries. Add the library to use it here." );
    }
}


void SHAREDCOPPER::LIBRARIES::addTable( const LIBRARY_TABLE& aTable, LIB_SCOPE aScope, bool aStock, bool aHidden,
                                        std::vector<std::string>& aSeen )
{
    if( !aTable.IsOk() || aTable.Type() != tableType( m_kind ) )
    {
        wxString why = aTable.IsOk() ? wxString( _( "The library table is of wrong type" ) ) : aTable.ErrorDescription();
        m_errors.push_back( wxString::Format( aScope == LIB_SCOPE::PROJECT
                                                      ? _( "The project's library table can't be read: %s" )
                                              : aScope == LIB_SCOPE::ORG
                                                      ? _( "The organization's library table can't be read: %s" )
                                                      : _( "Your library table can't be read: %s" ),
                                              why ) );
        return;
    }

    if( !aTable.Path().IsEmpty() )
        aSeen.push_back( utf8( aTable.Path() ) );

    const LIBRARY_TABLE_SCOPE scope = aScope == LIB_SCOPE::PROJECT ? LIBRARY_TABLE_SCOPE::PROJECT
                                                                   : LIBRARY_TABLE_SCOPE::GLOBAL;

    for( const LIBRARY_TABLE_ROW& row : aTable.Rows() )
    {
        const bool hidden = aHidden || row.Hidden();

        if( row.Type() == LIBRARY_TABLE_ROW::TABLE_TYPE_NAME )
        {
            if( row.Disabled() || ( m_projectDir.empty() && usesProjectDir( row.URI() ) ) )
                continue;

            const wxString path = expand( row.URI(), wxFileName( aTable.Path() ).GetPath() );
            const bool     stock = m_kind != LIB_KIND::DESIGN_BLOCK
                                   && path == wx( m_officialRoot ) + wxS( "/" ) + tableName( m_kind );

            if( std::find( aSeen.begin(), aSeen.end(), utf8( path ) ) != aSeen.end() )
                continue; // "A reference to this library table already exists"

            if( stock )
            {
                // (without the table's file here, an official library is found by its folder: Find())
                m_stock = true;
                m_stockHidden = hidden;
            }
            else if( !inside( path, m_projectDir ) && !inside( path, m_orgDir ) && !inside( path, m_userDir ) )
            {
                continue;
            }

            if( !wxFileName::FileExists( path ) )
                continue;

            m_stockRead = m_stockRead || stock;
            addTable( LIBRARY_TABLE( wxFileName( path ), scope, tableType( m_kind ) ), aScope, stock, hidden, aSeen );
            continue;
        }

        LIBRARY_ENTRY entry;
        Resolve( row, aScope, &entry );
        entry.stock = aStock;

        if( auto it = m_overrides.find( row.Nickname() ); aStock && it != m_overrides.end() )
        {
            entry.disabled = it->second.first;
            entry.hidden = it->second.second;
        }

        entry.hidden = entry.hidden || aHidden;

        if( !m_rows.count( entry.nickname ) )
            m_order.push_back( entry.nickname );

        m_rows[entry.nickname] = std::move( entry );
    }
}


bool SHAREDCOPPER::LIBRARIES::Find( const wxString& aNickname, LIBRARY_ENTRY* aEntry ) const
{
    if( auto it = m_rows.find( aNickname ); it != m_rows.end() )
    {
        *aEntry = it->second;
        return true;
    }

    if( !m_stock || m_stockRead || aNickname.IsEmpty() )
        return false;

    // Without KiCad's table here: it names each official library after its folder
    LIBRARY_TABLE_ROW row;
    row.SetNickname( aNickname );
    row.SetType( wxS( "KiCad" ) );
    row.SetURI( m_kind == LIB_KIND::SYMBOL ? wxS( "${KICAD10_SYMBOL_DIR}/" ) + aNickname + wxS( ".kicad_symdir" )
                                           : wxS( "${KICAD10_FOOTPRINT_DIR}/" ) + aNickname + wxS( ".pretty" ) );
    *aEntry = LIBRARY_ENTRY();
    Resolve( row, LIB_SCOPE::USER, aEntry );
    aEntry->stock = true;
    aEntry->hidden = m_stockHidden;

    if( auto it = m_overrides.find( aNickname ); it != m_overrides.end() )
    {
        aEntry->disabled = it->second.first;
        aEntry->hidden = aEntry->hidden || it->second.second;
    }

    return true;
}


std::string SHAREDCOPPER::LIBRARIES::Path( const wxString& aNickname, wxString* aError ) const
{
    LIBRARY_ENTRY entry;
    wxString      why;

    if( !Find( aNickname, &entry ) )
    {
        why = wxString::Format( m_orgDir.empty() ? _( "Library '%s' isn't in the project's library table or yours. "
                                                      "Add it to a library table first." )
                                                 : _( "Library '%s' isn't in the library table of the project, its "
                                                      "organization, or yours. Add it to a library table first." ),
                                UnescapeString( aNickname ) );
    }
    else if( entry.disabled )
    {
        why = wxString::Format( _( "Library '%s' is turned off in the library table." ), UnescapeString( aNickname ) );
    }
    else if( entry.path.empty() )
    {
        why = entry.error;
    }
    else
    {
        return entry.path;
    }

    if( aError )
        *aError = why;

    return std::string();
}


bool SHAREDCOPPER::LIBRARIES::Available( const wxString& aNickname ) const
{
    const std::string path = Path( aNickname );
    return !path.empty() && exists( path );
}


std::vector<SHAREDCOPPER::LIBRARY_ENTRY> SHAREDCOPPER::LIBRARIES::Own() const
{
    std::vector<LIBRARY_ENTRY> own;

    for( const wxString& nickname : m_order )
    {
        LIBRARY_ENTRY entry = m_rows.at( nickname );

        if( entry.disabled || entry.stock || !entry.official.empty() )
            continue;

        if( entry.error.IsEmpty() && !exists( entry.path ) )
            entry.error = notFound( m_kind, entry.uri );

        own.push_back( std::move( entry ) );
    }

    return own;
}


std::vector<wxString> SHAREDCOPPER::LIBRARIES::NicknamesOf( const wxString& aOfficial ) const
{
    std::vector<wxString> names;
    LIBRARY_ENTRY         entry;
    const std::string     official = utf8( aOfficial );

    if( Find( aOfficial, &entry ) && !entry.disabled && entry.official == official )
        names.push_back( aOfficial );

    for( const wxString& nickname : m_order )
    {
        const LIBRARY_ENTRY& e = m_rows.at( nickname );

        if( nickname != aOfficial && !e.disabled && e.official == official )
            names.push_back( nickname );
    }

    return names;
}


std::string SHAREDCOPPER::LIBRARIES::OfficialJson() const
{
    const bool listed = m_stock && !m_stockHidden;
    json       off = json::array(), hidden = json::array(), aliases = json::array();

    for( const wxString& nickname : m_order )
    {
        const LIBRARY_ENTRY& e = m_rows.at( nickname );
        const std::string    name = utf8( nickname );
        const bool           itself = e.official == name && !e.disabled;

        if( !itself )
            off.push_back( name );
        else if( e.hidden )
            hidden.push_back( name );

        // (a row of its own lists a library whose own table doesn't)
        if( !e.official.empty() && !e.disabled && ( !itself || ( !listed && !e.hidden ) ) )
            aliases.push_back( { { "nickname", name }, { "official", e.official }, { "hidden", e.hidden } } );
    }

    // The user's switches, where KiCad's table isn't here to carry them
    for( const auto& [nickname, o] : m_overrides )
    {
        if( m_rows.count( nickname ) )
            continue;

        if( o.first )
            off.push_back( utf8( nickname ) );
        else if( o.second )
            hidden.push_back( utf8( nickname ) );
    }

    return json( { { "stock", listed }, { "off", off }, { "hidden", hidden }, { "aliases", aliases } } ).dump();
}


std::string SHAREDCOPPER::LibTableRead( const std::string& aKind, const std::string& aText )
{
    LIB_KIND kind;

    if( !ParseLibKind( aKind, &kind ) )
        return errorReply( BAD_KIND ).dump();

    json rows = json::array();

    if( aText.find_first_not_of( " \t\r\n" ) != std::string::npos )
    {
        LIBRARY_TABLE table( true, wx( aText ), LIBRARY_TABLE_SCOPE::PROJECT );

        if( !table.IsOk() )
            return errorReply( utf8( table.ErrorDescription() ) ).dump();

        if( table.Type() != tableType( kind ) )
            return errorReply( utf8( _( "The library table is of wrong type" ) ) ).dump();

        for( const LIBRARY_TABLE_ROW& row : table.Rows() )
        {
            rows.push_back( { { "nickname", utf8( UnescapeString( row.Nickname() ) ) },
                              { "uri", utf8( row.URI() ) },
                              { "type", utf8( row.Type() ) },
                              { "options", utf8( row.Options() ) },
                              { "descr", utf8( row.Description() ) },
                              { "enabled", !row.Disabled() },
                              { "visible", !row.Hidden() } } );
        }
    }

    return json( { { "ok", true }, { "rows", rows } } ).dump();
}


std::string SHAREDCOPPER::LibTableWrite( const std::string& aKind, const std::string& aRowsJson )
{
    LIB_KIND kind;

    if( !ParseLibKind( aKind, &kind ) )
        return errorReply( BAD_KIND ).dump();

    try
    {
        LIBRARY_TABLE table = emptyTable( kind, LIBRARY_TABLE_SCOPE::PROJECT );
        rowsFrom( json::parse( aRowsJson ), table );

        // The dialogs' checks before they save (the Show switch is the symbol table's only)
        if( std::optional<LIBRARY_TABLE_PROBLEM> problem = table.Verify( kind == LIB_KIND::SYMBOL ) )
            return json( { { "ok", false }, { "row", problem->row }, { "error", utf8( problem->message ) } } ).dump();

        // As LIBRARY_TABLE::Save() formats it
        STRING_FORMATTER out;
        table.Format( &out );
        std::string text = out.GetString();
        KICAD_FORMAT::Prettify( text, KICAD_FORMAT::FORMAT_MODE::LIBRARY_TABLE );
        return json( { { "ok", true }, { "text", text } } ).dump();
    }
    catch( const json::exception& e )
    {
        return errorReply( std::string( "library table rows: " ) + e.what() ).dump();
    }
}


std::string SHAREDCOPPER::LibTableStatus( const std::string& aKind, int aSch, const std::string& aOfficialRoot,
                                          const std::string& aRowsJson )
{
    LIB_KIND kind;

    if( !ParseLibKind( aKind, &kind ) )
        return errorReply( BAD_KIND ).dump();

    try
    {
        LIBRARY_TABLE table = emptyTable( kind, LIBRARY_TABLE_SCOPE::PROJECT );
        rowsFrom( json::parse( aRowsJson ), table );

        LIBRARIES libs( kind, LibProject( aSch ), aOfficialRoot );
        json      rows = json::array();

        for( const LIBRARY_TABLE_ROW& row : table.Rows() )
        {
            json          out = json::object();
            LIBRARY_ENTRY entry;

            if( row.Type() == LIBRARY_TABLE_ROW::TABLE_TYPE_NAME )
            {
                out["nested"] = true;
                rows.push_back( out );
                continue;
            }

            libs.Resolve( row, LIB_SCOPE::PROJECT, &entry );

            if( !entry.official.empty() )
                out["official"] = entry.official; // (the page knows which ones are served)
            else if( !entry.error.IsEmpty() )
                out["error"] = utf8( entry.error );
            else if( !exists( entry.path ) )
                out["error"] = utf8( notFound( kind, row.URI() ) );
            else if( std::string why = checkOf( kind ) ? checkOf( kind )( entry.path ) : std::string(); !why.empty() )
                out["error"] = LibMessage( entry, why );

            rows.push_back( out );
        }

        return json( { { "ok", true }, { "rows", rows } } ).dump();
    }
    catch( const json::exception& e )
    {
        return errorReply( std::string( "library table rows: " ) + e.what() ).dump();
    }
}


std::string SHAREDCOPPER::LibCheck( const std::string& aKind, const std::string& aPath )
{
    LIB_KIND kind;

    if( !ParseLibKind( aKind, &kind ) )
        return errorReply( BAD_KIND ).dump();

    LIBRARY_ENTRY entry;
    entry.path = aPath;
    entry.uri = wxFileName( trimmed( wx( aPath ) ) ).GetFullName();

    if( !exists( aPath ) )
        return errorReply( utf8( notFound( kind, entry.uri ) ) ).dump();

    if( std::string why = checkOf( kind ) ? checkOf( kind )( aPath ) : std::string(); !why.empty() )
        return errorReply( LibMessage( entry, why ) ).dump();

    return json( { { "ok", true } } ).dump();
}


std::string SHAREDCOPPER::LibTableRowFor( const std::string& aKind, const std::string& aUri )
{
    LIB_KIND kind;

    if( !ParseLibKind( aKind, &kind ) )
        return errorReply( BAD_KIND ).dump();

    // The dialogs' Add Existing (browseLibrariesHandler()): the file's name, illegal characters replaced
    wxFileName fn( trimmed( wx( aUri ) ) );
    wxString   nickname = LIB_ID::FixIllegalChars( fn.GetName(), true ).wx_str();
    json       row = { { "nickname", utf8( nickname ) }, { "uri", aUri }, { "type", "KiCad" }, { "options", "" },
                       { "descr", "" },                  { "enabled", true }, { "visible", true } };

    return json( { { "ok", true }, { "row", row } } ).dump();
}


std::string SHAREDCOPPER::LibFind( const std::string& aKind, int aSch, const std::string& aOfficialRoot,
                                   const std::string& aNickname )
{
    LIB_KIND kind;

    if( !ParseLibKind( aKind, &kind ) )
        return errorReply( BAD_KIND ).dump();

    LIBRARIES         libs( kind, LibProject( aSch ), aOfficialRoot );
    LIBRARY_ENTRY     entry;
    wxString          why;
    const std::string path = libs.Path( wx( aNickname ), &why );

    if( path.empty() )
        return errorReply( utf8( why ) ).dump();

    libs.Find( wx( aNickname ), &entry );

    json j = { { "ok", true },
               { "path", path },
               { "uri", utf8( entry.uri ) },
               { "scope", entry.stock ? "official" : ScopeName( entry.scope ) } };

    if( !entry.official.empty() )
        j["official"] = entry.official;

    return j.dump();
}
