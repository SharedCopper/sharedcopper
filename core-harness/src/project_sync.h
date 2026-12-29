/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: Update PCB from Schematic and Update Schematic from PCB (plans/parity.md M10 a) on a
 * project's board and schematic loaded in the same core, on KiCad's own code: eeschema's netlist
 * (sch_netlist.h) read by pcbnew's KICAD_NETLIST_READER into BOARD_NETLIST_UPDATER, which stages its
 * changes into a capturing commit (KiCad patch 0057), so the update is one op group on the board; and
 * the board's netlist (FormatBoardNetlist(), patch 0059) given to eeschema's BACK_ANNOTATE without its
 * frame (patch 0058), one op group on the schematic.
 *
 * Library footprints come from the project's footprint library table where it names the library
 * (its folder in the core's filesystem), else from @a aLibRoot/<nickname>.pretty (the official
 * libraries the page fetches, footprints.h).
 */

#ifndef SHAREDCOPPER_PROJECT_SYNC_H
#define SHAREDCOPPER_PROJECT_SYNC_H

#include <string>

namespace SHAREDCOPPER
{
/// The Update PCB from Schematic dialog's options as pcbnew starts them (DIALOG_UPDATE_PCB_BASE):
/// {"relink": false, "deleteExtraFootprints": false, "replaceFootprints": true, "transferGroups":
/// false, "applyBlockLayouts": false, "overrideLocks": false, "updateFields": true, "removeExtraFields": false}.
/// applyBlockLayouts (with transferGroups): new groups that come from a design block get its layout.
std::string ProjectUpdatePcbDefaults();

/// The footprint libraries the schematic's symbols name: {"ok", "libs": [{"nickname", "available": bool,
/// "official"? (the served library it is), "error"? (why there is none)}]} or the netlist's error (as below).
std::string ProjectFootprintLibs( int aSch, const std::string& aLibRoot );

/// Update PCB from Schematic: the schematic's netlist into the board through BOARD_NETLIST_UPDATER
/// with the dialog's options (each optional, as above; plus "allowDuplicateSheetNames"). A dry run
/// (the dialog's preview) changes nothing; otherwise the changes, with the new footprints spread as
/// pcbnew's OnNetlistChanged() spreads them, are one op group. {"ok", "dryRun", "options", "report":
/// [{"severity", "text"}], "errors", "warnings", "newFootprints", "added": [KIIDs], "ops"}, or
/// {"ok": false, "error", "annotation"? | "duplicateSheetNames"?}.
std::string ProjectUpdatePcb( int aBoard, int aSch, const std::string& aLibRoot, const std::string& aOptsJson,
                              bool aDryRun );

/// The Update Schematic from PCB dialog's options (sch_netlist.h SchUpdateFromPcbDefaults()).
std::string ProjectUpdateSchematicDefaults();

/// Update Schematic from PCB: the board's netlist through eeschema's BACK_ANNOTATE. {"ok",
/// "dryRun", "options", "report", "ops"} (one op group on the schematic).
std::string ProjectUpdateSchematic( int aSch, int aBoard, const std::string& aOptsJson, bool aDryRun );

/// After the board's references changed (@a aOpsJson: the op group that did it): the schematic takes them
/// (ProjectUpdateSchematic() with @a aOptsJson), and the board's nets the names the schematic has for them
/// then (project_nets.h). {"ok": true, "ops": the board's group with the new names in it, "schOps": the schematic's, "notes": [text]}, or
/// {"ok": false, "error"} with the schematic as it was (taking the board's ops back is the caller's).
std::string ProjectFollowReferences( int aBoard, int aSch, const std::string& aOptsJson, const std::string& aOpsJson );

/// What Update Schematic from PCB with "relink" does to the board after the schematic
/// (MAIL_PCB_UPDATE_LINKS): footprints linked to their symbols by reference, nothing replaced or
/// deleted. {"ok", "report", "ops"} (one op group on the board).
std::string ProjectRelinkFootprints( int aBoard, int aSch, const std::string& aLibRoot );
} // namespace SHAREDCOPPER

#endif
