/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper board DRC (M11 f1): pcbnew's Design Rules Checker dialog (DIALOG_DRC, DRC_TOOL::RunTests)
 * on the board as it is, its markers on the board (pcbnew's painter draws them), and the violations as the
 * dialog lists them. A server job runs the same checks on a copy of the document at one seq; its report's
 * markers can be shown on a page's copy (PcbDrcShow()).
 *
 * Markers are never collaboration ops (collab.cpp skips them). Exclusions are the project's, as KiCad
 * stores them (the .kicad_pro's board.design_settings.drc_exclusions): Board Setup's piece
 * "board-drc-exclusions" (board_setup.h), its state keyed by the exclusion's sort key (base64url), so
 * excluding a violation is an edit everyone gets, undoes like any other, and the project file every copy
 * saves carries it. Severities are Board Setup's "board-severities" piece.
 *
 * Report JSON: {"ok", "errors", "warnings", "excluded", "ms"?, "parity" (whether the parity tests ran),
 * "rulesError"? (a custom rules file that does not compile: KiCad's message), "violations", "unconnected",
 * "footprints" (schematic parity) (each [{"key" (base64url of the exclusion's sort key), "code" (the
 * settings key, e.g. "clearance"), "title", "description", "severity": "error"|"warning", "excluded",
 * "comment", "x", "y" (nm), "layer" (name), "rule" (the violating custom rule's name, or ""), "items":
 * [{"kiid", "description"}], "marker" (the marker's IPC-API protobuf, base64)}]), "ignored": [{"code",
 * "title"}]}; each list sorted by severity, position and key. The counts are the three lists'.
 *
 * What a plugin found (PcbDrcFindings()) is among the violations, as KiCad's generic errors and warnings, with "by", the
 * plugin's name. It can be excluded as the others. The next DRC takes it away; a server's report leaves it.
 */

#ifndef SHAREDCOPPER_PCB_DRC_H
#define SHAREDCOPPER_PCB_DRC_H

#include <string>

class BOARD;
class JOB_PCB_DRC;
class REPORTER;
class wxString;

namespace SHAREDCOPPER
{
/// Board Setup's piece that is the project's DRC exclusion set.
inline constexpr const char* DRC_EXCLUSIONS_KIID = "board-drc-exclusions";

/// Run DRC (the dialog's Run DRC: the markers there were go first) with {"allTrackErrors"?, "parity"?, "libRoot"? (where
/// the official libraries are that DrcLibraryNeeds() asked for; without it, KiCad's own configuration counts)}:
/// the report. With @a aSch (a schematic handle, or 0) and "parity", the schematic parity tests run on its
/// netlist. Zone refill is the caller's (an edit everyone gets).
std::string PcbDrcRun( int aBoard, int aSch, const std::string& aOptsJson );

/// A jobset's DRC (kicad-cli's `pcb drc`): its options, and its report in the file @a aPath. kicad-cli's exit code.
int PcbDrcJob( int aBoard, int aSch, JOB_PCB_DRC& aJob, const wxString& aPath, const std::string& aLibRoot,
               REPORTER& aReporter );

/// The markers on the board now, as the report (after an exclusion or severity changed, or ops applied).
std::string PcbDrcReport( int aBoard );

/// What a plugin found, in place of what it found before (or, with "add", beside it): {"plugin" (its identifier), "name",
/// "add"?, "findings": [{"severity": "error"|"warning", "title", "detail"?, "x"?, "y"? (nm; without them, where the first
/// item is), "items"?: [KIIDs, four at most]}]} -> the report, with "added" (the markers' KIIDs). One whose place nobody
/// knows any more is left out.
std::string PcbDrcFindings( int aBoard, const std::string& aJson );

/// Show a report's markers (a server job's) in place of the ones there: the report as shown.
std::string PcbDrcShow( int aBoard, const std::string& aReportJson );

/// Remove the DRC markers (the dialog's Delete All Markers; the exclusions stay the document's).
void PcbDrcClear( int aBoard );

/// Exclude violations (or include them again) with a comment: {"keys": [...], "exclude", "comment"?} ->
/// the report with "ops" (Board Setup's piece op on the exclusion set), or {"ok": false, "error"}.
std::string PcbDrcExclude( int aBoard, const std::string& aJson );

/// KiCad's DRC report of the markers there are (DIALOG_DRC's Save...): {"format": "text"|"json"} ->
/// {"ok", "text"}.
std::string PcbDrcSaveReport( int aBoard, const std::string& aJson );

/// The markers follow the board's exclusion set (excluded or not, with its comment); markers of an
/// ignored check go (pcbnew's Ignore all). After the exclusion or severity piece changed.
void PcbDrcApplySettings( BOARD& aBoard );

/// The key of an exclusion's sort key (base64url, no padding), as the report and the piece's state name it.
std::string DrcExclusionKey( const std::string& aSortKey );
} // namespace SHAREDCOPPER

#endif
