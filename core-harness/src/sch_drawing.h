/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper schematic drawing tools: eeschema's SCH_LINE_WIRE_BUS_TOOL (wires, buses, graphic
 * lines) and SCH_DRAWING_TOOLS (no-connect flags, junctions, wire-to-bus entries, labels, text)
 * registered with the selection tools (sch_selection.h) and driven one UI event per call. KiCad
 * patch 0052 gives the tools' loops host steps (HostDraw*, HostSingle*, HostTwoClick*) around
 * their own code, so what a click draws, where the corners go in each line mode, where a wire ends
 * (a pin, a junction, a label, another wire), which junctions are added and which wires broken or
 * merged, and the label's defaults (a wire's driving name, the last shape and orientation) are
 * eeschema's.
 *
 * The shape tools are EE_GRAPHIC_TOOL's (KiCad patch 0148; sch_shape_events.h), which draws until Esc, each shape a commit
 * of its own: "rectangle", "circle", "ellipse", "arc", "ellipseArc", "bezier", "polygon", and "textBox". "table" and "image"
 * are SCH_DRAWING_TOOLS' (patch 0173). A finished text box or table waits for its properties ("needProps"): SchDrawProps().
 *
 * One tool is active at a time, as in eeschema: "wire" (W), "bus" (B), "lines" (I), "noConnect"
 * (Q), "junction" (J), "busEntry" (Z), "label" (L), "globalLabel" (Ctrl+L), "hierLabel" (H), "ruleArea", "sheetPin",
 * "classLabel" (net class directive), "text" (T), or "" (the selection tool). Points are world
 * coordinates in nm; aSnap is false with Shift held, as eeschema's tools read the modifier.
 *
 * Every call returns {"ok", "tool", "drawing" (a line or shape in progress), "step" (how many of a shape's points are placed), "placing" (a label or text
 * following the pointer), "lineMode", "arcMode"? (the arc tool's), "ops"? (a commit was pushed: its ops, as sch_collab.h's),
 * "message"? (eeschema's status text, e.g. why a junction was refused)}.
 */

#ifndef SHAREDCOPPER_SCH_DRAWING_H
#define SHAREDCOPPER_SCH_DRAWING_H

#include <string>

namespace SHAREDCOPPER
{
/// Make @a aTool the active tool (anything in progress with the previous one is dropped).
std::string SchDrawTool( int aSch, const std::string& aTool );

/// {"lineMode": "free"|"90"|"45"} (eeschema's line mode, Shift+Space cycles it), {"arcMode"} (sch_shape_events.h: what an
/// arc's clicks are): the state.
std::string SchDrawConfigure( int aSch, const std::string& aJson );
std::string SchDrawState( int aSch );

/// Start where the pointer is, as the tool's hotkey or its first click does: a line chain (aProps
/// may name {"source": KIID} of the line a click on its end continues), or a label or text, whose
/// properties are @a aProps as eeschema's dialog takes them: {"text", "shape": "input"|"output"|
/// "bidirectional"|"tristate"|"passive"|"dot"|"round"|"diamond"|"rectangle", "netclass"}. A label
/// without text answers {"needProps": true, "defaults": {...}} (the dialog to show) unless a label
/// drives the wire under it, which names it. An image is {"image": its file as base64, "name": the file's}: it follows
/// the pointer until a click; without it the answer is {"needProps": true} (the file to choose).
/// For the "wire" tool, {"unfold": {"bus": KIID, "net"}} unfolds that member from the bus: a bus entry near the pointer,
/// and the member's label, which the first click places ("unfolding" in the state until then); the tool ends with the
/// wire. For "sheetPin", {"sheet": KIID}: the pins this sheet lacks for its hierarchical labels follow the pointer one
/// after another, along the sheet's edge, until there are no more.
std::string SchDrawBegin( int aSch, double aX, double aY, bool aSnap, const std::string& aProps );

void SchDrawMotion( int aSch, double aX, double aY, bool aSnap );

/// A click (@a aDouble: the second click of a double click): a corner or the end of a line chain,
/// the label placed, a flag, junction or bus entry placed (or a no-connect flag removed).
std::string SchDrawClick( int aSch, double aX, double aY, bool aSnap, bool aDouble );

/// End (finish the lines), Backspace (take back a segment), / (corner posture), Esc (drop what is
/// in progress; with nothing in progress the tool itself ends: "tool" is "").
std::string SchDrawFinish( int aSch );
std::string SchDrawUndoSegment( int aSch );
std::string SchDrawPosture( int aSch );
std::string SchDrawCancel( int aSch );

/// R / Shift+R (@a aRotate, @a aCCWOrVertical: counter-clockwise) or Y / X (mirror vertically /
/// horizontally) on the label, text or bus entry about to be placed, as eeschema does before the
/// click.
std::string SchDrawTransform( int aSch, bool aRotate, bool aCCWOrVertical );

/// The "sheet" tool (eeschema's Draw Sheet, S): the first click starts a hierarchical sheet whose
/// corner follows the pointer, the second answers {"needProps": true, "defaults": {"name", "file",
/// "page", "files": [sheet files the hierarchy has]}} with the sheet still in hand; then this, with
/// what eeschema's sheet dialog takes: {"name", "file", "link"?: true to use a file the hierarchy
/// already has (eeschema asks "Link '<file>' to this file?")}. A new file name gets a new, empty
/// file; one the hierarchy has links the sheet to it (another instance of that sheet, its symbols'
/// and sheets' instances added for it). The sheet is placed and annotated as eeschema's automatic
/// annotation does; {"ok", "ops"} or {"ok": false, "error"} (eeschema's message; the sheet stays in
/// hand to try again or cancel).
std::string SchDrawSheetPlace( int aSch, const std::string& aProps );

/// The properties of what the last click finished: a text box's {"text"}, a table's {"controls"} (sch_table_properties.h;
/// the click's answer has its "dialog"), or null to drop it. {"ok", "ops"}, or {"ok": false, "error"} with the table still
/// waiting.
std::string SchDrawProps( int aSch, const std::string& aProps );

/// Edits were made, and what they removed is still there: a pin in hand whose sheet went is dropped (sch_collab.cpp).
void SchDrawCheck( int aSch );

/// A drawing tool is active.
bool SchDrawActive( int aSch );

/// The tools have a view (sch_selection.cpp).
void SchDrawAttach( int aSch );

/// The sheet shown changed or the viewer goes: drop anything in progress (sch_selection.cpp).
void SchDrawReset( int aSch );
} // namespace SHAREDCOPPER

#endif
