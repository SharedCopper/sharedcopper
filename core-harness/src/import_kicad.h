/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a KiCad project from before KiCad 6 (.pro, .sch, .lib, and a .kicad_pcb or the older .brd) brought up to
 * date, for import_project.cpp: what KiCad does over several questions when it opens such a project and saves it.
 */

#ifndef SHAREDCOPPER_IMPORT_KICAD_H
#define SHAREDCOPPER_IMPORT_KICAD_H

#include "import_sources.h"

#include <nlohmann/json.hpp>

class PROJECT;
class REPORTER;

namespace SHAREDCOPPER
{
/// What has to lie beside the project @p aProject (its .kicad_pro, not there yet) before it is opened: the older project
/// file, whose settings KiCad takes over, the library tables with their libraries converted, and the files that stay as
/// they are. Returns the libraries converted.
std::vector<wxString> PrepareKicadProject( const IMPORT_SOURCES& aSources, const IMPORT_DESIGN& aDesign,
                                           const wxString& aProject, REPORTER& aReporter, REPORTER& aNotes );

/// Then the design itself, in that project, open: the schematic (its sheets around it) and the board as @p aName's
/// .kicad_sch and .kicad_pcb, and their halves of @p aReply. @p aLibraries: the project's own symbol libraries,
/// converted, from before KiCad had library tables.
void UpgradeKicadProject( const IMPORT_DESIGN& aDesign, const wxString& aName, const wxString& aOutDir,
                          const std::vector<wxString>& aLibraries, PROJECT& aProject, REPORTER& aReporter,
                          REPORTER& aNotes, nlohmann::json& aReply );
} // namespace SHAREDCOPPER

#endif
