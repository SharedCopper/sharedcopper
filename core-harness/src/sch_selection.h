/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper schematic selection and editing tools: eeschema's own SCH_SELECTION_TOOL, SCH_MOVE_TOOL,
 * SCH_EDIT_TOOL and SCH_LINE_WIRE_BUS_TOOL registered in the schematic's tool manager and driven one
 * UI event at a time, as the board's selection (selection.h) drives PCB_SELECTION_TOOL. KiCad patch
 * 0047 lets the selection tool run without an edit frame or event loop and splits Main()'s steps
 * out; 0048 lets the move, edit and wire tools' editing steps run without a frame (the move loop one
 * pointer event at a time). Which item a click takes, the clarification menu's candidates, the
 * selection filter, what a drag moves and which wires follow it, the junctions and wire clean-up
 * after a move, rotation and mirroring centres and what delete removes are all eeschema's code.
 *
 * The tools need the schematic's viewer (the selection is drawn in its view, as eeschema draws it);
 * they act on the sheet it shows. Points are world coordinates in nm. Modifier bits (aMods): 1 Shift,
 * 2 Ctrl (Cmd on macOS), 4 Alt.
 *
 * Every selection call returns JSON {"ok", "selection": [KIIDs], "boxes": [[x,y,w,h]], "description"?}
 * and where it applies "pending": {"candidates": [{"kiid","text","class"}], "more"} (the
 * clarification menu: answer with SchSelectionChoose()), "rejected": [filter names] (the selection
 * filter took everything at the point), "autostart": {"tool": "wire"|"bus"|"lines", "x", "y",
 * "source"?: KIID of the line whose end was clicked} (eeschema starts drawing there: a click on a
 * pin end or a line end; sch_drawing.h's SchDrawBegin() does it). Edits return
 * {"ok", "ops"} as sch_collab.h's.
 */

#ifndef SHAREDCOPPER_SCH_SELECTION_H
#define SHAREDCOPPER_SCH_SELECTION_H

#include <nlohmann/json_fwd.hpp>

#include <memory>
#include <string>

namespace KIGFX
{
class VIEW;
class VIEW_CONTROLS;
}

class EDA_GROUP;
class SCH_COMMIT;
class SCH_SELECTION_TOOL;
class SCH_MOVE_TOOL;
class SCH_EDIT_TOOL;
class SCH_LINE_WIRE_BUS_TOOL;
class SCH_DRAWING_TOOLS;
class EE_GRAPHIC_TOOL;
class SCH_POINT_EDITOR;
class SCH_ALIGN_TOOL;
class SCH_EDIT_TABLE_TOOL;

namespace SHAREDCOPPER
{
struct SCH_TOOL_STATE;

/// eeschema's tools registered on a schematic with a viewer (sch_drawing.cpp drives the drawing
/// ones); all null without a viewer.
struct SCH_TOOL_SET
{
    SCH_SELECTION_TOOL*     sel = nullptr;
    SCH_MOVE_TOOL*          move = nullptr;
    SCH_EDIT_TOOL*          edit = nullptr;
    SCH_LINE_WIRE_BUS_TOOL* wire = nullptr;
    SCH_DRAWING_TOOLS*      draw = nullptr;
    EE_GRAPHIC_TOOL*        graphics = nullptr;
    SCH_POINT_EDITOR*       points = nullptr;
    SCH_ALIGN_TOOL*         align = nullptr;
    SCH_EDIT_TABLE_TOOL*    table = nullptr;
    KIGFX::VIEW_CONTROLS*   controls = nullptr;
    SCH_TOOL_STATE*         state = nullptr;
};

SCH_TOOL_SET SchTools( int aSch );

/// The selection as every selection call reports it (JSON), with "points" where it has some (sch_points.h).
std::string    SchSelectionReply( int aSch );
nlohmann::json SchSelectionReplyJson( int aSch );

/// Note what is selected now, for SchSelectionAfterCommit().
void SchSelectionSync( int aSch );

/// Settings, every key optional: {"dragAction": "select"|"dragSelected"|"dragAny" (KiCad's left
/// button drag preference; eeschema's default is drag any), "dragIsMove": bool (eeschema's "drag
/// is move" preference, default off: a drag of a selected item drags, wires following), "filter":
/// {"lockedItems", "symbols", "text", "wires", "labels", "pins", "graphics", "images", "ruleAreas",
/// "otherItems": bool}, "editPoints": bool (the points of what is selected, to drag: for who can edit; default
/// off)}. Returns the settings in effect and the selection.
std::string SchSelectionConfigure( int aSch, const std::string& aJson );

std::string SchSelectionClick( int aSch, double aX, double aY, int aMods );
std::string SchSelectionDisambiguate( int aSch, double aX, double aY, int aMods );

/// The answer to a clarification menu: {"x", "y", "mods", "kind": "click"|"disambiguate"|"double",
/// "choice": KIID | "all" | "", "more": bool}.
std::string SchSelectionChoose( int aSch, const std::string& aJson );

/// A left double click: {"action": "properties"|"enterSheet"|"enterGroup", "sheet"?: path of the
/// sheet to enter}.
std::string SchSelectionDoubleClick( int aSch, double aX, double aY, int aMods );

/// A left drag starts: {"action": "area"|"move"|"drag"|"tableCells"|"none"}; for "move"
/// and "drag" the selection is what the move tool takes (pins promoted to their symbols).
std::string SchSelectionDragStart( int aSch, double aX, double aY, int aMods );

/// The selection rectangle from the drag start to (aX, aY): {"mode": "inside"|"touching", "box"}.
std::string SchSelectionAreaMove( int aSch, double aX, double aY );
std::string SchSelectionAreaEnd( int aSch, double aX, double aY );

/// A lasso in place of the rectangle, after the same drag start: @a aPoints is the outline drawn so far (JSON [x, y, ...]).
/// Clockwise it takes what is inside, else what it touches.
std::string SchSelectionLasso( int aSch, const std::string& aPoints, bool aEnd );

/// Esc: clears the selection, or with nothing selected leaves the entered group ({"cleared": "selection"|"group"|""}).
std::string SchSelectionCancel( int aSch );

/// Enter the selected group (as a double click does): until it is left, a click takes its members one by one.
/// Leaving selects the group. Every reply has "group": {"kiid", "name"} while one is entered, "groups" and "loose":
/// how many selected items are groups or could go into one, and "grouped": true while something selected is in one.
std::string SchSelectionEnterGroup( int aSch );
std::string SchSelectionLeaveGroup( int aSch );

/// Replace the selection with these items (JSON array of KIIDs on the sheet shown).
std::string SchSelectionSet( int aSch, const std::string& aKiidsJson );
std::string SchSelectionGet( int aSch );

/// eeschema's Move (M; @a aKind "move") or Drag (G; "drag": wires follow and bend) of the selection or
/// the item under (aX, aY), or its Break ("break") or Slice ("slice") of the selected wires, where the wire is split at
/// (aX, aY) and the new end moves: {"ok", "items"} or {"ok": false} when there is nothing to move. Then the
/// pointer moves (snapped to the grid unless @a aSnap is false), and the move ends (one commit, its
/// ops: what moved, the wires that followed or were added, junctions, clean-up) or is cancelled.
std::string SchMoveBegin( int aSch, const std::string& aKind, double aX, double aY );

/// SchMoveBegin() where what is under the pointer was ambiguous (its reply had "pending": eeschema's
/// clarification menu): again, with the user's choice (a candidate's KIID, "all", or "" with @a aMore
/// for the full list, which replies "pending" again). The item chosen is selected and moves.
std::string SchMoveChoose( int aSch, const std::string& aKind, double aX, double aY, const std::string& aChoice,
                           bool aMore );

/// A move of new items @a aCommit holds and the selection tool has selected, with the selection's
/// reference point set (a paste: sch_clipboard.h): they jump to the pointer and follow it; the
/// commit becomes the move's (pushed by SchMoveEnd(), reverted by SchMoveCancel()).
std::string SchMoveBeginCommit( int aSch, std::unique_ptr<SCH_COMMIT> aCommit, double aX, double aY );
void        SchMoveTo( int aSch, double aX, double aY, bool aSnap );
std::string SchMoveEnd( int aSch );
void        SchMoveCancel( int aSch );

/// eeschema's Rotate (R: counter-clockwise; @a aClockwise for Shift+R... as its rotateCW action),
/// Mirror (X: around the horizontal axis, Y: vertical; @a aVertical), Delete: on the selection, or
/// the item under (aX, aY). One commit each; the ops. During a move (SchMoveBegin()) Rotate and
/// Mirror turn the moving items, as eeschema's move loop passes those keys to the edit tool; the
/// move goes on ({"ok", "moving": true, "ops": []}).
std::string SchEditRotate( int aSch, bool aClockwise, double aX, double aY );
std::string SchEditMirror( int aSch, bool aVertical, double aX, double aY );
std::string SchEditDeleteSelection( int aSch, double aX, double aY );

/// eeschema's Swap (Alt+S: the selected items trade places), Swap Pins (a symbol's pins trade places;
/// eeschema's "allow unconstrained pin swaps" preference, SchSelectionConfigure()'s "allowPinSwaps"),
/// Swap Pin Labels and Swap Unit Labels (the net labels on the selected pins or units trade texts): @a
/// aKind "swap" | "swapPins" | "swapPinLabels" | "swapUnitLabels" (KiCad patch 0071 runs them without a
/// frame). One commit; the ops, and "message" when the tool refuses with eeschema's info-bar message.
/// During a move, Swap swaps the moving items and the move goes on.
std::string SchEditSwap( int aSch, const std::string& aKind, double aX, double aY );

/// The Attributes menu's toggles (SCH_EDIT_TOOL::SetAttribute()): @a aName "dnp" | "excludeFromSim" |
/// "excludeFromBOM" | "excludeFromBoard" | "excludeFromPosFiles" on the selection's symbols (with their
/// other units), sheets and rule areas, for the current variant. One commit; the ops.
std::string SchEditToggleAttribute( int aSch, const std::string& aName, double aX, double aY );

/// eeschema's Interactive Delete Tool: what a click there deletes (SCH_TOOL_STATE::Deletable()).
std::string SchSelectionDeletable( int aSch, const std::string& aJson );

/// What the selection's context menus offer: {"ok", "swap", "swapPins", "swapPinLabels",
/// "swapUnitLabels", "image" (one image: Convert to Outlines): bool, "table" (the table Table Properties is for: its
/// KIID, or ""), "attributes": {"<name>": checked} (only when the Attributes menu shows),
/// "symbols": n (a selection of symbols only: Change / Update Symbol(s)), "commands", "justify" (sch_commands.h)}.
std::string SchSelectionActions( int aSch );

/// After a commit on the schematic: items it replaced are selected again by KIID, items that went
/// are dropped (sch_collab.cpp calls it).
void SchSelectionAfterCommit( int aSch );

/// Before @a aGroup's members leave it, as SelectionReleaseGroup() (selection.h).
void SchSelectionReleaseGroup( int aSch, EDA_GROUP* aGroup );

/// The schematic's viewer was created (its view, which the tools draw into) / is about to go; the
/// sheet shown changed (eeschema clears the selection).
void SchToolsViewAttached( int aSch, KIGFX::VIEW* aView );
void SchToolsViewDetached( int aSch );
void SchToolsSheetChanged( int aSch );

/// The sheet was shown again: what the tools draw over it goes back into the view.
void SchToolsRedrawn( int aSch );
} // namespace SHAREDCOPPER

#endif
