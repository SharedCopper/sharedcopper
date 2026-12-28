/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: scripted Update PCB / Update Schematic from PCB for the core-level test (`core-harness
 * project sync`). Three copies of one project (board and schematic), as two clients ("a", "b") and the
 * server ("s") hold them; each step is one client's edit in its own copies, its op groups applied by
 * the server copy (CollabApply / SchCollabApply, as server/src/session.ts) and the server's canonical
 * result by the other client. After each step every copy's board (canonical save) and sheet files
 * (fingerprints) are compared.
 *
 * Script: {"steps": [
 *   {"do": "sch", "script": {...}}             schematic edits (sch_edit_script.h's steps) on the three copies
 *   {"do": "updatePcb", "by", "options"?, "dryRun"?, "matchPreview"?}   project_sync.h ProjectUpdatePcb;
 *                                                         matchPreview: its dry run first, which must list
 *                                                         no action the update doesn't report (verbs and
 *                                                         the items' references aside)
 *   {"do": "updateSch", "by", "options"?, "dryRun"?, "matchPreview"?}   ProjectUpdateSchematic
 *   {"do": "boardSet", "by", "ref", "values"}             a footprint's properties (EditSetProps)
 *   {"do": "boardDelete", "by", "ref"}                    a footprint deleted
 *   {"do": "cvpcbSymbols", "by"}                          cvpcb.h CvpcbSymbols (nothing changes)
 *   {"do": "cvpcbFootprints", "by", "index"?, "request"}  CvpcbFootprints for the index-th symbol
 *   {"do": "assign", "by", "assignments": [{"ref" | "index", "fpid" | "first": request}]}   CvpcbAssign
 *   {"do": "decouplingLinks", "by"}                       sch_decoupling.h's links (every copy's must agree)
 *   {"do": "decouplingSet", "by", "ref", "claim"}         a symbol's "Decouples" field (SchEditSetField), or
 *   {"do": "decouplingSet", "by", "candidate": n, "pin"?: bool | "bad", "clear"?}   for the n-th of the
 *                                                         board's DecouplingCandidates and its first part
 *   {"do": "boardFields", "by", "ref" | "candidate", "fields"?}   footprint fields (EditSetFields)
 *   {"do": "fieldsTable", "by", "open"?, "actions"?, "apply"?, "export"?}   sch_fields_table.h: the Symbol
 *                                                         Fields Table opened (request) or as it is, its
 *                                                         actions ({"row": n} names a row), Apply (one
 *                                                         op group), the Export tab's text (a format)
 *   {"do": "bom", "by", "options"?}                       SchBomJob (kicad-cli's options) on every copy
 *   {"do": "bomXml", "by"}                                SchBomXml on every copy (they must agree)
 *   {"do": "bomPreset", "by", "preset"}                   SchBomPresetSave (one op on the presets item)
 *   {"do": "swap", "by", "tags": {"<ref>": text}, "expectSwaps"?, "expectErrors"?, "expectNotes"?, "shift"?,
 *    "spoil"?}                                            project_swap.h: Swap fields set and read, every swap's
 *                                                         nets moved "shift" units on through a session, and
 *                                                         the schematic following ("spoil": refusing); then
 *                                                         Update PCB has nothing new to do
 *   {"do": "undo", "by"}                                  the client's last group(s) inverted
 * ]}
 * Output: per step the report, the ops, the server's canonical ops, the copies' fingerprints and
 * whether they agree; "ok" when every step worked and converged.
 */

#ifndef SHAREDCOPPER_PROJECT_SYNC_SCRIPT_H
#define SHAREDCOPPER_PROJECT_SYNC_SCRIPT_H

#include <string>

namespace SHAREDCOPPER
{
/// Run the script on three loaded copies (board and schematic handles of each); returns JSON.
std::string RunProjectSyncScript( const int aBoards[3], const int aSchs[3], const std::string& aLibRoot,
                                  const std::string& aScriptJson );
} // namespace SHAREDCOPPER

#endif
