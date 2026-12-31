/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper collaboration layer in the core (docs/design/collab-protocol.md):
 *
 *  - local edits run through a CAPTURE_COMMIT (a BOARD_COMMIT that records what it staged) and
 *    come back as ops: one per top-level board item, with the item's KiCad protobuf state
 *    (SERIALIZABLE::Serialize) before and after, and the names of the properties that changed
 *    (KiCad's merge-engine property differ, KICAD_DIFF::DiffItemProperties)
 *  - remote ops apply through a plain BOARD_COMMIT the way the IPC API's CreateItems /
 *    UpdateItems / DeleteItems handlers do, with SKIP_UNDO | SKIP_TEARDROPS and no frame (no
 *    undo entry, no automatic zone refill, no teardrop regeneration on peers)
 *
 * Every function takes a board handle (harness.h) and speaks JSON; item states are base64 of the
 * serialized google.protobuf.Any. Op JSON (in and out) is documented in collab.cpp.
 */

#ifndef SHAREDCOPPER_COLLAB_H
#define SHAREDCOPPER_COLLAB_H

#include <functional>
#include <string>

namespace SHAREDCOPPER
{
/// Apply ops (JSON array) atomically: all are validated first, nothing changes if one fails.
/// @param aCapture also return the resulting ops (the canonical after-states), as a server does.
/// @return {"ok":true,"ops":[...]} or {"ok":false,"error":"...","index":n}
std::string CollabApply( int aBoard, const std::string& aOpsJson, bool aCapture );

/// An edit made earlier on another state of the board (its captured ops), made again on the board as it is now: what it
/// changed, not what followed from it. Its teardrops and zone fills are made anew, an item that is to go and is gone
/// already is no error, and changes to items that are gone are left out.
/// @return {"ok":true,"ops":[...],"gone": how many items were,"filled": did it fill zones, and with them those it left
/// stale} or {"ok":false,"error"}
std::string CollabRedo( int aBoard, const std::string& aOpsJson );

/// {"kiid","type","state","fp"} of a top-level item, or "null" if there is no such item. KIID
/// "project-file" (project_file.h) is the board's .kicad_pro, type PROJECT_FILE.
std::string CollabStateOf( int aBoard, const std::string& aKiid );

/// The board's .kicad_pro as KiCad saves it now (its "project-file" item's text); "" without a project.
std::string BoardProjectFileText( int aBoard );

/// Board Setup's pieces of the board's project file and board file (board_setup.h): {"ok", "pieces":
/// {"<kiid>": state}, "defaults": KiCad's (Reset to Defaults), "severities": Violation Severity's rows,
/// "choices": the board-file pages' (board_file_setup.h)}; and a change to one,
/// {"kiid", "changes": {"<JSON pointer>": value}} (null inside a parameter removes that key), with KiCad's
/// panels' checks: {"ok", "ops", "state"}.
std::string BoardProjectPieces( int aBoard );
std::string BoardProjectPieceSet( int aBoard, const std::string& aJson );

/// Several of them in order, [{"kiid", "changes"}], as one op group: all, or none (with the page refused as "kiid").
std::string BoardProjectPiecesSet( int aBoard, const std::string& aJson );

/// Embedded Files' Add File ({"name", "data": base64}: a "board-embedded-files" change, as
/// BoardProjectPieceSet()), and a file's bytes ({"ok", "name", "data": base64}).
std::string BoardEmbeddedFileAdd( int aBoard, const std::string& aJson );
std::string BoardEmbeddedFileData( int aBoard, const std::string& aName );

/// What a Board Setup change of the layers ({"kiid", "changes"}) would remove:
/// {"ok", "layers": [{"layer", "items"}], "items", "footprintLayers"}.
std::string BoardSetupRemovals( int aBoard, const std::string& aJson );

/// Physical Stackup for {"state", "copper_layers"}: {"ok", "layers": the stackup with that many copper
/// layers, "report": Export to Clipboard's text of the board's}.
std::string BoardSetupStackup( int aBoard, const std::string& aJson );

/// Fingerprint (hash of KiCad's s-expression for the item) of a live item, "" if absent.
std::string CollabFingerprint( int aBoard, const std::string& aKiid );

/// Interactive move: begin on top-level items or footprint fields and texts (JSON array of KIIDs;
/// what pcbnew's selection tool selects), move by a total offset from the start (nm; the items and
/// the view follow live), then end (commit; returns the ops) or cancel.
std::string EditDragBegin( int aBoard, const std::string& aKiidsJson );
/// Returns where the items are ("[dx, dy]", from where they began) when geometric constraints may hold them
/// short of (@a aDx, @a aDy), else "".
std::string EditDragMove( int aBoard, double aDx, double aDy );

/// The drag follows a pointer from here (move_aim.h: the grid, and other items' points), which is at {"x", "y"} now.
/// "origin": [x, y], or "item" for the item's position, is the point that jumps to it; without one the items keep their
/// distance from it. "pack": the footprints are first put side by side (EDIT_TOOL::PackAndMoveFootprints()).
/// {"ok", "bbox"? (of the packed ones)} or an error.
std::string EditDragAim( int aBoard, const std::string& aJson );
/// The pointer is at (@a aX, @a aY); @a aMods: 1 Shift (no snapping to items), 2 Ctrl (off the grid). Returns where the
/// items are: "[dx, dy]" from where they began, or "" without a drag that has an aim.
std::string EditDragTo( int aBoard, double aX, double aY, int aMods );
/// The board's view goes: what a drag or a picked point draws in it does too.
void DragViewChanged( int aBoard );

/// (Geometric constraints, constraint_solve.h: what is constrained to the items follows within the drag's
/// commit, and the items stop where their constraints hold them. The drop's result then may carry "notice",
/// pcbnew's warning about constraints the edit left unsatisfied, as may the edits below.)

/// R and F during the drag, as in pcbnew's move: the dragged items turn by @a aDegrees
/// (counter-clockwise) about the move's reference point (EditDragAim()'s, or without it the cursor: @a aX,
/// @a aY, nm), or flip about it (several items: about the centre of their box), within the drag's commit; the moving
/// ratsnest is computed again. {"ok", "bbox"} (the items' box less the drag's offset) or an error.
std::string EditDragRotate( int aBoard, double aDegrees, double aX, double aY );
std::string EditDragFlip( int aBoard, double aX, double aY );

std::string EditDragEnd( int aBoard );
void        EditDragCancel( int aBoard );

/// pcbnew's paste (PCB_CONTROL::Paste, then the move tool in the same commit): EditPaste at (@a aX,
/// @a aY), then a drag of the copy that follows the pointer. Nothing is sent until the drop:
/// EditDragEnd returns the paste and the move as one group (the items added where they landed);
/// EditDragCancel takes the copy away. @a aMode as EditPaste()'s. {"ok", "kiids"} or an error.
std::string EditPasteDrag( int aBoard, const std::string& aText, double aX, double aY, const std::string& aMode );

/// The drag half of EditPasteDrag(), of what @a aPlace puts on the board (it answers as EditPaste()).
std::string EditPlaceDrag( int aBoard, const std::function<std::string()>& aPlace );

/// Delete items (JSON array of KIIDs) as EDIT_TOOL::DeleteItems() does: a footprint's field is
/// hidden, its text removed; returns the ops.
std::string EditDelete( int aBoard, const std::string& aKiidsJson );

/// Set properties by KiCad property name, e.g. {"Reference":"R7","Value":"10k"}; returns the ops.
std::string EditSetProps( int aBoard, const std::string& aKiid, const std::string& aValuesJson );

/// pcbnew's Toggle Lock, Lock and Unlock (BOARD_EDITOR_CONTROL::modifyLockSelected()) of the items (JSON array
/// of KIIDs) as one edit; @a aMode: "toggle" (unlocks when any is locked), "lock" or "unlock". Pads are left
/// alone; a generated item takes its generator along; unlocking a footprint unlocks its children.
/// {"ok", "ops", "locked": what they are now, "count"}.
std::string EditLock( int aBoard, const std::string& aKiidsJson, const std::string& aMode );

/// The item's type, reference/value (footprints), position, bounding box and its editable
/// string properties, for the UI's properties panel; for a footprint's pad, field or text also its
/// "parent" and "parentRef", a pad's "number", a text's "text". "null" if absent.
std::string ItemInfo( int aBoard, const std::string& aKiid );

/// What changed in an item from one of its states (an op's) to another, for History: [{"name" (KiCad's property, a field's
/// name, "Net"), "before", "after"}], the values as text (lengths in mm). [] if nothing KiCad has a property for did.
std::string ItemChanges( int aBoard, const std::string& aBefore, const std::string& aAfter );

/// Top-level items of one class ("FOOTPRINT", "PCB_TRACK", "PCB_VIA", "PCB_ARC", "ZONE"; "" for
/// all but zones; "*" for every item an op can name: footprints, tracks, zones, drawings, points,
/// groups, generators), or every footprint's pads ("PAD", with their footprint as "parent"), at most
/// @a aLimit (0: no limit): [{"kiid","class","ref"?,"parent"?,"x","y","bbox","locked"}].
std::string ListItems( int aBoard, const std::string& aClass, int aLimit );

/// New KIIDs for items whose KIID another item already has (when a document is made: ops name items by KIID); how many.
/// As BOARD::RepairDuplicateItemUuids(), which pcbnew runs on the boards it opens, but for every field too, and a new
/// KIID follows from the old one: the same file gives the same board each time it is read.
int BoardReplaceDuplicateKiids( int aBoard );

/// Unrouted connections (the ratsnest's edges), at most @a aLimit (0: all): [{"net","netName",
/// "a":[x,y],"aItem","aTop","aType","aLayer","b":[x,y],"bItem",...,"length"}] (nm, KIIDs).
std::string ListRatsnest( int aBoard, int aLimit );

/// The ratsnest of what is being dragged (CONNECTIVITY_DATA::GetLocalRatsnest; empty when nothing
/// moves): [{"net","a":[x,y],"b":[x,y]}] (nm; net 0 for lines within the moving items).
std::string ListLocalRatsnest( int aBoard );

/// Protobuf round-trip fidelity: for every top-level item, KiCad's s-expression of the item vs of
/// Deserialize(Serialize(item)). JSON summary with per-type counts and the first differences.
std::string FidelityReport( int aBoard, int aMaxExamples );
} // namespace SHAREDCOPPER

#endif
