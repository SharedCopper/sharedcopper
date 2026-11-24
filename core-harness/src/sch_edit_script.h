/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb: scripted collaborative schematic edits for the core-level test (`core-harness sch edit`).
 * Three copies of one project, as two clients ("a", "b") and the server ("s") hold it: each step is
 * an edit (sch_collab.h) by one client in its own copy; the captured ops go to the server copy
 * (SchCollabApply, as server/src/session.ts applies a group), and the server's canonical result to
 * the other client. Undo/redo invert the client's own groups as app/src/collab/session.ts does.
 *
 * Script: {"seed": n, "steps": [{"by": "a"|"b", "do": "drag"|"delete"|"set"|"undo"|"redo",
 *          "kiids"?, "kiid"?, "pick"?: {"class", "file"?, "index"}, "dx"?, "dy"? (nm), "values"?}]}
 * "pick" names an item by class and index in SchListItems' order (sorted by file and KIID), so a
 * script can be written without knowing the KIIDs. Output: per step the ops, the server's canonical
 * ops and each copy's sheet-file fingerprints; at the end whether the copies agree.
 */

#ifndef KICADWEB_SCH_EDIT_SCRIPT_H
#define KICADWEB_SCH_EDIT_SCRIPT_H

#include <string>

namespace KICADWEB
{
/// Run the script on three loaded copies; returns the result JSON (see above).
std::string RunSchEditScript( int aA, int aS, int aB, const std::string& aScriptJson );

/// Seed KiCad's KIID generator (before loading), so two runs make the same new KIIDs.
void SeedKiids( unsigned aSeed );
} // namespace KICADWEB

#endif
