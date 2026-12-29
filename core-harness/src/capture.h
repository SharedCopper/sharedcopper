/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the capturing commit (collab.cpp) for KiCad code that creates and pushes its own
 * commits, such as the router's interface (router.cpp).
 */

#ifndef SHAREDCOPPER_CAPTURE_H
#define SHAREDCOPPER_CAPTURE_H

#include <functional>
#include <memory>
#include <vector>

#include <nlohmann/json.hpp>

#include <wx/string.h>

class BOARD_COMMIT;
class BOARD_ITEM;
class TOOL_MANAGER;
class ZONE;

namespace SHAREDCOPPER
{
/// A BOARD_COMMIT (board editor, no frame) whose Push() captures ops, as the edit API's commits
/// do: each push appends its ops (a JSON array, one op group) to @a aGroups and the items it
/// removed, which nothing owns after a frameless push, to @a aOrphans for the caller to free.
std::unique_ptr<BOARD_COMMIT> MakeCaptureCommit( TOOL_MANAGER* aMgr, std::vector<nlohmann::json>* aGroups,
                                                 std::vector<BOARD_ITEM*>* aOrphans );

/// Merge op groups captured in order (several commits of one interaction) into one group: per
/// KIID, add then remove cancels, the first before-state and the last after-state win.
nlohmann::json MergeOpGroups( int aBoard, const std::vector<nlohmann::json>& aGroups );

/// The zones an op group (already applied to the board) leaves stale, in the board's order: pcbnew's
/// rule for "Automatically refill zones" (BOARD_COMMIT::propagateDamage) on each op's before-state
/// and the item as it is now.
std::vector<ZONE*> StaleZones( int aBoard, const nlohmann::json& aOps );

/// Run @a aEdit on a capturing commit of the board, push it as @a aMessage if it staged anything (one
/// op group, one undo step), free what it removed and refresh the board's viewers. {"ok": true, "ops"}.
/// @a aThen runs after the push on a commit of its own, merged into the edit's group (KiCad's APPEND_UNDO):
/// for what needs the edit on the board, such as solving a constraint it added.
nlohmann::json PushEdit( int aBoard, const std::function<void( BOARD_COMMIT& )>& aEdit, const wxString& aMessage,
                         const std::function<void( BOARD_COMMIT& )>& aThen = {} );

/// What reading a board file does for its zones (BOARD::CacheTriangulation()), for an item made from its state or a
/// clipboard's text: a fill comes as outlines only, and the connectivity finds what it joins through its triangles.
void TriangulateFills( BOARD_ITEM& aItem );

/// Is it in the footprint of a footprint holder (the footprint editor's board)? There the footprint's items are
/// edited, one by one, and ops name them.
bool InFootprintEditor( const BOARD_ITEM* aItem );

/// The item an edit of @a aItem stages and its op names: on a board, a footprint for what is in it.
BOARD_ITEM* EditedItem( BOARD_ITEM* aItem );

/// Are @a aMgr's tools the footprint editor's? (For their SetIsFootprintEditor())
bool ForFootprintEditor( TOOL_MANAGER* aMgr );
} // namespace SHAREDCOPPER

#endif
