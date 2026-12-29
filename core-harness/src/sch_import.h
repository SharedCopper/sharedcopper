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

#include <map>
#include <set>
#include <vector>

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
    KICAD, ///< its own, from before KiCad 6 (import_sources.cpp knows it; no importer reads it)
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
/// An older KiCad's schematic (.sch, before KiCad 6) brought up to date
struct SCH_UPGRADE
{
    wxString              input;     ///< its root sheet, with the others and the symbols' cache around it
    wxString              output;    ///< the root sheet to write; the others go around it as they were
    std::vector<wxString> libraries; ///< the project's own symbol libraries, converted, from before KiCad had a table
    wxString              nickname;  ///< the library for the symbols that name none

    std::map<wxString, wxString> footprints; ///< the board's, by reference, for symbols that name none or no library

    // of the result
    size_t             symbols = 0;
    size_t             sheets = 0;
    std::set<wxString> unlinked; ///< the symbols that nothing here has: "Library:Name"
};

/// As eeschema opens and saves one, in the open project. False with @p aError.
bool UpgradeSchematic( SCH_UPGRADE& aUpgrade, PROJECT& aProject, REPORTER& aReporter, wxString* aError );
} // namespace SHAREDCOPPER

#endif
