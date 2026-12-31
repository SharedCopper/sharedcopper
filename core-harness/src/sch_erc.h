/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper schematic ERC: eeschema's Electrical Rules Checker (ERC_TESTER with the project's ERC
 * settings and severities, as its ERC dialog runs it) on the schematic as it is, its markers placed
 * on their sheets (the viewer draws them as eeschema's canvas does), and the violations as the
 * dialog lists them. A server job runs the same on a copy of the document at one seq; its report's
 * markers can be shown on a page's copy (SchErcShow()).
 *
 * Exclusions are the project's, as KiCad stores them (the .kicad_pro's "erc_exclusions"): one
 * collaborative item of the document ("erc-exclusions", sch_collab.h), so excluding a violation is
 * an edit everyone gets, undoes like any other, and the project file every copy saves (and the
 * downloads) carries it.
 *
 * Report JSON: {"ok", "errors", "warnings", "excluded", "ms"?, "violations": [{"key" (base64 of the
 * exclusion's sort key), "code" (eeschema's settings key, e.g. "pin_not_connected"), "title",
 * "description", "severity": "error"|"warning", "excluded", "comment", "sheet" (sheet path),
 * "sheetName", "page", "x", "y" (nm), "items": [{"kiid", "description", "sheet"}], "marker" (the
 * marker's IPC-API protobuf, base64)}]}, violations sorted by severity, sheet, position and key. What a plugin
 * found (SchErcFindings()) is among them as on a board (pcb_drc.h), with "by", the plugin's name.
 */

#ifndef SHAREDCOPPER_SCH_ERC_H
#define SHAREDCOPPER_SCH_ERC_H

#include <set>
#include <string>

class JOB_SCH_ERC;
class REPORTER;
class SCHEMATIC;
class wxString;
class SCH_SHEET;

namespace SHAREDCOPPER
{
/// The collaborative item that is the project's ERC exclusion set.
inline constexpr const char* ERC_EXCLUSIONS_KIID = "erc-exclusions";

/// What ERC needs fetched first: {"ok", "symbols": [need], "footprints": [need]}, a need for each library that the
/// schematic's symbols and their footprints name: LibNeed() (lib_tables.h) with "items", the names looked up in it.
/// @a aSymbolRoot and @a aFootprintRoot hold the official libraries.
std::string SchErcLibraryNeeds( int aSch, const std::string& aSymbolRoot, const std::string& aFootprintRoot );

/// Run ERC (the ERC dialog's Run: the markers it placed before go first) with {"symbolRoot"?, "footprintRoot"?} (where
/// the official libraries are that SchErcLibraryNeeds() asked for; without them, KiCad's own configuration counts): the
/// report.
std::string SchErcRun( int aSch, const std::string& aOptsJson );

/// A jobset's ERC (kicad-cli's `sch erc`): its options, and its report in the file @a aPath. kicad-cli's exit code.
int SchErcJob( int aSch, JOB_SCH_ERC& aJob, const wxString& aPath, const std::string& aOptsJson, REPORTER& aReporter );

/// The markers on the sheets now, as the report (after an exclusion changed or ops applied).
std::string SchErcReport( int aSch );

/// What a plugin found, as PcbDrcFindings() (pcb_drc.h); a finding can have a "sheet" (sheet path) and two items at most.
/// Without a sheet it is on its first item's, or else on the root.
std::string SchErcFindings( int aSch, const std::string& aJson );

/// Show a report's markers (a server job's) in place of the ones there: the report as shown.
std::string SchErcShow( int aSch, const std::string& aReportJson );

/// Remove the ERC markers (the dialog's Delete All Markers).
void SchErcClear( int aSch );

/// Remove the markers about @a aSheets, which are gone from the schematic, and about what is in them. Called before the
/// sheets are freed: a marker's violation points at the sheets it names (in eeschema the undo list keeps them).
void SchErcForgetSheets( int aSch, const std::set<const SCH_SHEET*>& aSheets );

/// Exclude a violation (or include it again) with a comment: {"key", "exclude", "comment"?} ->
/// {"ok", "ops"} (one op on the exclusion set) or {"ok": false, "error"}.
std::string SchErcExclude( int aSch, const std::string& aJson );

/// The exclusion set as its op state (base64 of KiCad's "erc_exclusions" JSON).
std::string SchErcExclusionsState( SCHEMATIC& aSch );

/// Set the exclusion set from an op state; the markers shown follow. False (with why) when the
/// state is not one.
bool SchErcSetExclusionsState( SCHEMATIC& aSch, const std::string& aState, std::string* aError );

/// The project file's path in the project (where the exclusion set is kept).
std::string SchProjectFileRel( SCHEMATIC& aSch );
} // namespace SHAREDCOPPER

#endif
