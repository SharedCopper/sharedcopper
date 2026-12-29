/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the schematic's side of Update PCB from Schematic and Update Schematic from PCB
 * (plans/parity.md M10 a), on eeschema's own code. project_sync.h is the board's side and what the
 * page calls; the two halves meet in netlist text, as eeschema and pcbnew do over KIWAY mail.
 */

#ifndef SHAREDCOPPER_SCH_NETLIST_H
#define SHAREDCOPPER_SCH_NETLIST_H

#include <string>

#include <wx/string.h>

class PROJECT;

namespace SHAREDCOPPER
{
/// What eeschema sends the board editor for Update PCB (MAIL_SCH_GET_NETLIST):
/// NETLIST_EXPORTER_KICAD's netlist (GNL_ALL | GNL_OPT_KICAD), after ReadyToNetlist()'s checks:
/// {"ok": true, "netlist": text} or {"ok": false, "error", "annotation": true, "annotationErrors"} (not
/// fully annotated: each symbol not annotated, then KiCad's CheckAnnotation() messages), {"ok": false, "error", "duplicateSheetNames": n} (unless @a aAllowDuplicateSheetNames,
/// the answer to KiCad's "Error: duplicate sheet names. Continue?"). @a aNotAnnotatedMessage replaces
/// Update PCB's message when not annotated (CvPcb's: "Assigning footprints requires ...").
std::string SchNetlistForPcb( int aSch, bool aAllowDuplicateSheetNames,
                              const wxString& aNotAnnotatedMessage = wxEmptyString );

/// The Update Schematic from PCB dialog's options as eeschema starts them
/// (EESCHEMA_SETTINGS::DIALOG_UPDATE_FROM_PCB): {"relink", "processFootprints", "processValues",
/// "processReferences", "processNetNames", "processAttributes", "processOtherFields",
/// "preferUnitSwaps", "preferPinSwaps"}.
std::string SchUpdateFromPcbDefaults();

/// eeschema's BACK_ANNOTATE on @a aPcbNetlist (the board's, FormatBoardNetlist()), options as above
/// (each optional). A dry run reports only; otherwise the changes are one op group. {"ok",
/// "report": [{"severity", "text"}], "changes": n, "ops"}.
std::string SchUpdateFromPcb( int aSch, const std::string& aPcbNetlist, const std::string& aOptsJson,
                              bool aDryRun );

/// What renumbering the board's parts needs to know of the schematic (board_reannotate.h): {"suffixes": SCHEMATIC::
/// FormatRefSuffixes(), "symbols": [{"path" (as a footprint's), "ref"}] (each unit on each sheet)}.
std::string SchReferences( int aSch );

/// eeschema's side of CvPcb's Apply (MAIL_ASSIGN_FOOTPRINTS): SCH_EDITOR_CONTROL::AssignFootprints()
/// on CvPcb's netlist (NETLIST::FormatCvpcbNetlist()), one op group. {"ok", "ops", "changed"}.
std::string SchAssignFootprints( int aSch, const std::string& aCvpcbNetlist );

/// The schematic's project (its folder holds the project's library tables).
PROJECT* SchProject( int aSch );
} // namespace SHAREDCOPPER

#endif
