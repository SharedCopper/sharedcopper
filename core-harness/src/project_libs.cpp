/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: where a project's library footprints come from (project_libs.h LIBRARY_SOURCE). Its own
 * object, apart from project_sync.cpp's updates: footprint exchange on a board alone uses it too, and
 * the board module (kicad-web-board) has no schematic for the updates to read.
 */

#include "project_libs.h"
#include "footprints.h"

#include <footprint.h>
#include <lib_id.h>
#include <netlist_reader/pcb_netlist_utils.h>

#include <memory>


namespace
{

std::string utf8( const wxString& aStr )
{
    return aStr.ToStdString( wxConvUTF8 );
}

} // namespace


FOOTPRINT* SHAREDCOPPER::LIBRARY_SOURCE::Load( BOARD* aBoard, const LIB_ID& aId, std::string* aError ) const
{
    if( aId.GetLibNickname().empty() || aId.GetLibItemName().empty() )
        return nullptr;

    wxString          why;
    const std::string dir = m_libs.Path( aId.GetLibNickname(), &why );

    if( dir.empty() )
    {
        if( aError )
            *aError = utf8( why );

        return nullptr;
    }

    std::string                notLoaded;
    std::unique_ptr<FOOTPRINT> fp = LoadLibraryFootprint( dir, utf8( aId.GetLibItemName() ),
                                                          aError ? aError : &notLoaded );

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
