/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the schematic half of importing another tool's project (import_project.cpp): eeschema's own importers
 * and job, behind functions that name no eeschema type, so pcbnew's half can call them. Part of the importer module and
 * the command line harness, not of the core the browsers load.
 */

#ifndef SHAREDCOPPER_SCH_IMPORT_H
#define SHAREDCOPPER_SCH_IMPORT_H

#include <wx/string.h>

class JOB;
class PROJECT;
class REPORTER;

namespace SHAREDCOPPER
{
/// Another tool's schematic by the importer that reads it, as far as the rules for its project differ
enum class SCH_SOURCE
{
    NONE,
    ALTIUM,
    EASYEDA_PRO,
    EASYPC,
    GEDA,
    OTHER
};

/// The importer that reads @p aPath, by its extension and its contents.
SCH_SOURCE RecognizeSchematic( const wxString& aPath );

/// `kicad-cli sch import`'s job (JOB_SCH_IMPORT) in the open project; its exit code.
int RunSchImport( JOB* aJob, REPORTER& aReporter );

/// Another tool's symbol library as a .kicad_sym file; false when no importer reads it.
bool ConvertSymbolLibrary( const wxString& aFrom, const wxString& aTo, REPORTER& aReporter );

/// The netlist of a saved schematic of the open project, as Update PCB from Schematic sends it, into @p aOut.
bool WriteSchematicNetlist( const wxString& aSchematic, PROJECT& aProject, const wxString& aOut, wxString* aError );
} // namespace SHAREDCOPPER

#endif
