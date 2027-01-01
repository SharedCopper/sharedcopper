/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper selection: KiCad's own PCB_SELECTION_TOOL, registered in the board's tool manager and
 * driven one UI event at a time, as PCB_SELECTION_TOOL::Main() handles each mouse event (KiCad patch
 * 0029 makes the tool run without an edit frame and splits Main()'s steps out). Which item a click
 * takes, the modifiers, the selection area, the selection filter, locked items and what the edit
 * tools take from the selection are all KiCad's code; this file only ports the event dispatch.
 *
 * The tool needs the board's viewer (its selection is drawn in the view, as pcbnew draws it). Points
 * are world coordinates in nm. Modifier bits (aMods): 1 Shift, 2 Ctrl (the Cmd key on macOS, as wx
 * maps it there), 4 Alt.
 *
 * Every call returns JSON with at least {"ok", "selection": [KIIDs]}, and where it applies:
 *   "pending": {"candidates": [{"kiid","text","class"}], "more": bool}   the clarification menu:
 *              more than one candidate is left, nothing changed yet; answer with SelectionChoose()
 *   "rejected": ["lockedItems", "footprints", ...]   the selection filter took everything at the
 *              point (pcbnew flashes those boxes in its selection filter panel)
 *   "lockedFiltered": true   an edit's selection held locked items, so it does nothing (pcbnew's
 *              "Selection contains locked items" bar)
 */

#ifndef SHAREDCOPPER_SELECTION_H
#define SHAREDCOPPER_SELECTION_H

#include <string>

class EDA_GROUP;
class PCB_SELECTION;

class EDA_ITEM;

namespace SHAREDCOPPER
{
/// What kind of item it is, for people: KiCad's name, and "Sub-grid" for the grid items its actions call that.
std::string ItemTypeName( const EDA_ITEM& aItem );

/// Settings, every key optional: {"platform": "windows"|"mac"|"linux" (Alt disambiguates except on
/// Windows, as KiCad's MSW build), "dragAction": "select"|"dragSelected"|"dragAny" (pcbnew's left
/// button drag preference), "filter": {"lockedItems", "footprints", "text", "tracks", "vias", "pads",
/// "graphics", "zones", "keepouts", "dimensions", "points", "otherItems": bool}}. Returns the settings
/// in effect: {"ok", "platform", "dragAction", "filter": {...}, "selection"}.
std::string SelectionConfigure( int aBoard, const std::string& aJson );

/// A left click (PCB_SELECTION_TOOL::Main(), IsClick( BUT_LEFT )).
std::string SelectionClick( int aBoard, double aX, double aY, int aMods );

/// The long click: the disambiguation timer expired with the button still down at the press point.
/// Like pcbnew, nothing happens when two or more items are selected and no modifier is held (a
/// paused drag is more likely than a long click).
std::string SelectionDisambiguate( int aBoard, double aX, double aY, int aMods );

/// The answer to a clarification menu, for the same event again: {"x", "y", "mods", "kind":
/// "click"|"disambiguate"|"double"|"drag"|"action"|"command", "action"?: as SelectionForAction (or
/// SelectionCommand) takes it, "choice":
/// KIID | "all" | "", "more": bool (the full list, after "Show More Choices")}. An empty choice with
/// "more" lists every candidate again (a new "pending").
std::string SelectionChoose( int aBoard, const std::string& aJson );

/// Brighten these items (JSON array of KIIDs; empty clears) as the clarification menu brightens the
/// entry under the pointer.
std::string SelectionBrighten( int aBoard, const std::string& aKiidsJson );

/// A left double click: {"properties": true} when pcbnew would open the properties dialog.
std::string SelectionDoubleClick( int aBoard, double aX, double aY, int aMods );

/// A left drag starts at (aX, aY): {"action": "area"|"move"|"drag45"|"dragFree", "hover"} and, for a
/// move, "items": what EDIT_TOOL::Move takes from the selection (pads promoted to their footprints,
/// locked items filtered with "lockedFiltered").
std::string SelectionDragStart( int aBoard, double aX, double aY, int aMods );

/// The selection area dragged from the drag start to (aX, aY): {"mode": "inside"|"touching",
/// "additive", "subtractive"} (what pcbnew's SELECTION_AREA draws). The first call clears the
/// selection unless the modifiers add to or remove from it.
std::string SelectionAreaMove( int aBoard, double aX, double aY );

/// The button went up: select what the area takes.
std::string SelectionAreaEnd( int aBoard, double aX, double aY );

/// A lasso in place of the box, after the same drag start: @a aPoints is the outline drawn so far (JSON [x, y, ...]), and
/// @a aEnd selects what it takes.  Clockwise is "inside", counterclockwise "touching".  Answers as SelectionAreaMove().
std::string SelectionLasso( int aBoard, const std::string& aPoints, bool aEnd );

/// Esc: {"cleared": "selection"|"group"|"highlight"|""} ("highlight": clear the net highlight, as
/// pcbnew's Esc does with an empty selection).
std::string SelectionCancel( int aBoard );

/// Enter the selected group (as a double click does): until it is left, a click takes its members one by one.
/// Leaving selects the group. Every reply has "group": {"kiid", "name"} while one is entered, and "grouped": true
/// while something selected is in a group.
std::string SelectionEnterGroup( int aBoard );
std::string SelectionLeaveGroup( int aBoard );

/// Replace the selection with these items (JSON array of KIIDs), e.g. what a paste added.
std::string SelectionSet( int aBoard, const std::string& aKiidsJson );

std::string SelectionGet( int aBoard );

/// PCB_SELECTION_TOOL::SelectAllItemsOnNet() for each net named (a JSON array of net names), the selection
/// cleared first: Find's net hit and the net inspector's Select All Items on Net. The selection's reply.
std::string SelectionSelectNets( int aBoard, const std::string& aNamesJson );

/// Altium's Tab (KiCad patch 0112, PCB_SELECTION_TOOL::ExpandConnectionByLayer()): the selection
/// grows along its copper, on its own layers first, then across vias. {"grew": bool}.
std::string SelectionExpandConnection( int aBoard );

/// The items an edit acts on, as the EDIT_TOOL action takes them with RequestSelection() and its
/// client filter: aAction "move", "drag", "rotate", "flip", "delete", "duplicate", "copy", and the
/// placement tools' "align", "distribute", "moveExact", "positionRelative", "createArray"
/// (placement.h); "distribute", "positionRelative", and "outset" take nothing when locked items were
/// filtered out (those tools stop there, as pcbnew's do). For board_commands.h: "swap" (in the order they
/// were selected), "mirror", "tracks", "breakTrack", "lines", "simplify", "heal", "polygons" (the last one
/// selected first), "outset", "convert", "toLines", "toArc". With an
/// empty selection, the item under (aX, aY) is taken (pcbnew's hover selection; "hover": true, and
/// it is cleared after the edit, as the edit tools do). {"items", "hover", "lockedFiltered",
/// "promoted" (delete: pads became their footprints and nothing is deleted this time)}.
std::string SelectionForAction( int aBoard, const std::string& aAction, double aX, double aY );

/// The selection tool's own commands on what is selected (or, for the first four, on the item under (aX, aY)):
/// "selectConnection", "selectNet", "deselectNet", "selectNetChain", "selectUnconnected", "selectSameSheet";
/// "unrouteSelected" and "unrouteSegment" delete tracks. The selection's reply, and "ops".
std::string SelectionCommand( int aBoard, const std::string& aCommand, double aX, double aY );

/// What is selected, or nullptr without a viewer.
const PCB_SELECTION* CurrentSelection( int aBoard );

/// After an edit: drop a hover selection (the edit tools' selectionClear).
std::string SelectionEndAction( int aBoard );

/// What a click at (aX, aY) would consider, best first, without changing anything
/// (PCB_SELECTION_TOOL::CollectPoint()): [{"type","uuid","layer","layerName","net","netName","ref",
/// "top","topType","topClass","bbox"}].
std::string SelectionCandidates( int aBoard, double aX, double aY );

/// pcbnew's Interactive Delete Tool (PCB_CONTROL::InteractiveDelete()): what a click there deletes, brightened until the
/// next call. @a aJson: {"x", "y"}, or {} for nothing. {"ok", "kiid", "locked"}, without a kiid where nothing is.
std::string SelectionDeletable( int aBoard, const std::string& aJson );

/// After a commit on the board: items that a commit replaced (remote footprint edits are a remove
/// and an add) are selected again by KIID; items that went are dropped.
void SelectionAfterCommit( int aBoard );

/// Before @a aGroup's members leave it: a group is selected with all its members, so it (or the group around it) is let
/// go first, or they would stay marked as selected for good. SelectionAfterCommit() selects it again if it is still there.
void SelectionReleaseGroup( int aBoard, EDA_GROUP* aGroup );

/// The board's view is about to go (the viewer is freed) / a new view was attached.
void SelectionViewDetach( int aBoard );
void SelectionViewAttach( int aBoard );

/// The board is freed.
void SelectionForget( int aBoard );
} // namespace SHAREDCOPPER

#endif
