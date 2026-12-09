/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: scripted collaborative schematic edits for the core-level test (`core-harness sch edit`).
 * Three copies of one project, as two clients ("a", "b") and the server ("s") hold it: each step is
 * an edit by one client in its own copy, with eeschema's tools (sch_selection.h: the item is selected
 * on its sheet in that client's viewer, then moved (eeschema's Move), dragged (Drag: the wires follow),
 * rotated, mirrored or deleted) or its properties set (sch_collab.h); the captured ops go to the server copy
 * (SchCollabApply, as server/src/session.ts applies a group), and the server's canonical result to
 * the other client. Undo/redo invert the client's own groups as app/src/collab/session.ts does.
 *
 * Script: {"seed": n, "steps": [{"by": "a"|"b", "do": "move"|"drag"|"rotate"|"mirror"|"delete"|"set"|
 *          "draw"|"undo"|"redo"|"clicks", "kiids"?, "kiid"?, "pick"?: {"class", "file"?, "index"}, "dx"?,
 *          "dy"? (nm), "clockwise"?, "vertical"?, "values"?, "grid"?}]}
 * "clicks" clicks a grid of points on every sheet with the selection tool and records what each took
 * (no edit; for comparing native and wasm).
 * "move"/"drag" with "rotate": n press R n times halfway through (eeschema turns the moving items).
 * "draw" uses a drawing tool (sch_drawing.h) on the picked item's sheet: {"tool", "at": "pos"|"mid"
 * (the item's position or its box's centre, on the 50 mil grid), "clicks": [[dx, dy], ...] (nm from
 * there; the first starts, the others click), "end": "double"|"finish"|"click" (lines: a double
 * click, End, or the last click ends them on a pin, wire or label), "props"? (a label's or text's,
 * as its dialog), "transform"?: [["rotate"|"mirror", bool], ...] (before the placing click)}.
 * M10 g's steps (sch_symbol_edits.h, sch_selection.h): "swap" {"kind", "select"}, "attribute" {"name",
 * "select"}, "pinAlt" {"select" (a pin), "alt"?: name | "next"}, "changeSymbols" {"request", "fields"?,
 * "options"?, "select"?} (the official libraries it needs written from KICAD_WEB_SYMLIB), "variant"
 * {"request", "expectFail"?}, "setVariant" {"name"} (that copy only), "variants" (every copy lists the
 * same). "select": {"refs": [...]} | {"sameLib": true} | {"pinsOf": ref | "auto", "numbers"? | "count"?,
 * "withAlternates"?}.
 * "pick" names an item by class and index in SchListItems' order (sorted by file and KIID), so a
 * script can be written without knowing the KIIDs. Output: per step the ops, the server's canonical
 * ops and each copy's sheet-file fingerprints; at the end whether the copies agree.
 */

#ifndef SHAREDCOPPER_SCH_EDIT_SCRIPT_H
#define SHAREDCOPPER_SCH_EDIT_SCRIPT_H

#include <string>

namespace SHAREDCOPPER
{
/// Run the script on three loaded copies; returns the result JSON (see above).
std::string RunSchEditScript( int aA, int aS, int aB, const std::string& aScriptJson );

/// Seed KiCad's KIID generator (before loading), so two runs make the same new KIIDs.
void SeedKiids( unsigned aSeed );
} // namespace SHAREDCOPPER

#endif
