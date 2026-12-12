/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: where a project's library footprints come from (project_libs.h LIBRARY_SOURCE). Its own
 * object, apart from project_sync.cpp's updates: footprint exchange on a board alone uses it too, and
 * the board module (kicad-web-board) has no schematic for the updates to read.
 */

#include "project_libs.h"
#include "footprints.h"
#include "project_uri.h"

#include <env_vars.h>
#include <footprint.h>
#include <libraries/library_table.h>
#include <lib_id.h>
#include <netlist_reader/pcb_netlist_utils.h>
#include <project.h>

#include <wx/filename.h>

#include <memory>


namespace
{

std::string utf8( const wxString& aStr )
{
    return aStr.ToStdString( wxConvUTF8 );
}

} // namespace


SHAREDCOPPER::LIBRARY_SOURCE::LIBRARY_SOURCE( PROJECT* aProject, const std::string& aLibRoot ) :
        m_libRoot( aLibRoot )
{
    if( !aProject )
        return;

    wxFileName path( aProject->GetProjectPath(), wxS( "fp-lib-table" ) );

    if( !path.FileExists() )
        return;

    LIBRARY_TABLE table( path, LIBRARY_TABLE_SCOPE::PROJECT );

    // The official libraries live at the root here, as at KICAD10_FOOTPRINT_DIR on the desktop: a
    // project row naming one of them through that variable is that official library
    const wxString officialVar = wxS( "${" ) + ENV_VAR::GetVersionedEnvVarName( wxS( "FOOTPRINT_DIR" ) ) + wxS( "}" );

    for( const LIBRARY_TABLE_ROW& row : table.Rows() )
    {
        if( row.Disabled() )
            continue;

        wxString uri = row.URI();

        if( uri.StartsWith( officialVar ) )
        {
            wxString rest = uri.Mid( officialVar.length() );

            if( rest == wxS( "/" ) + row.Nickname() + wxS( ".pretty" ) )
                continue; // the official library of that name

            uri = wxString::FromUTF8( m_libRoot ) + rest;
        }

        // ${KIPRJMOD} as this project's folder, not the active project's (project_uri.h)
        m_project_rows[row.Nickname()] = utf8( ExpandProjectUri( uri, *aProject ) );
        m_project_uris[row.Nickname()] = utf8( row.URI() );
    }
}


std::string SHAREDCOPPER::LIBRARY_SOURCE::Dir( const wxString& aNickname ) const
{
    auto it = m_project_rows.find( aNickname );
    return it != m_project_rows.end() ? it->second : m_libRoot + "/" + utf8( aNickname ) + ".pretty";
}


bool SHAREDCOPPER::LIBRARY_SOURCE::Available( const wxString& aNickname ) const
{
    return wxFileName::DirExists( wxString::FromUTF8( Dir( aNickname ) ) );
}


FOOTPRINT* SHAREDCOPPER::LIBRARY_SOURCE::Load( BOARD* aBoard, const LIB_ID& aId ) const
{
    if( aId.GetLibNickname().empty() || aId.GetLibItemName().empty() )
        return nullptr;

    std::string                why;
    std::unique_ptr<FOOTPRINT> fp = SHAREDCOPPER::LoadLibraryFootprint( Dir( aId.GetLibNickname() ),
                                                                     utf8( aId.GetLibItemName() ), &why );

    if( !fp )
        return nullptr;

    LIB_ID id = fp->GetFPID();
    id.SetLibNickname( aId.GetLibNickname() );
    fp->SetFPID( id );
    fp->SetParent( nullptr );
    fp->SetParentGroup( nullptr );
    PrepareLibraryFootprint( aBoard, fp.get() );
    return fp.release();
}
