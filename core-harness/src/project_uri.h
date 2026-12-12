/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a project library table row's URI as the folder or file it names, for one project of the
 * several a core holds (project_libs.h's footprint libraries, sch_symbol_edits.cpp's symbol libraries).
 * Header only: the schematic half and the board half each use it, and neither links the other.
 */

#ifndef SHAREDCOPPER_PROJECT_URI_H
#define SHAREDCOPPER_PROJECT_URI_H

#include <libraries/library_manager.h>
#include <project.h>

#include <wx/string.h>

namespace SHAREDCOPPER
{
/// LIBRARY_MANAGER::ExpandURI() with ${KIPRJMOD} (or $(KIPRJMOD)) as @a aProject's own folder. KiCad reads it
/// from the process environment, which names the project made active (in a page, the board's, loaded from its
/// own folder), so another project's `${KIPRJMOD}/<lib>.pretty` would be looked for in that folder.
inline wxString ExpandProjectUri( wxString aUri, const PROJECT& aProject )
{
    wxString dir = aProject.GetProjectPath();

    if( dir.EndsWith( wxS( "/" ) ) )
        dir.RemoveLast();

    aUri.Replace( wxS( "${KIPRJMOD}" ), dir );
    aUri.Replace( wxS( "$(KIPRJMOD)" ), dir );
    return LIBRARY_MANAGER::ExpandURI( aUri, aProject );
}
} // namespace SHAREDCOPPER

#endif
