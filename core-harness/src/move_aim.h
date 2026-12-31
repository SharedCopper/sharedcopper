/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: where the pointer takes something, as KiCad's tools have it (PCB_GRID_HELPER): on the grid,
 * at the points of other items, and along alignment guides. For the interactive move
 * (EDIT_TOOL::doMoveSelection()) and for picking a point (PCB_PICKER_TOOL).
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#ifndef SHAREDCOPPER_MOVE_AIM_H
#define SHAREDCOPPER_MOVE_AIM_H

#include <memory>
#include <optional>
#include <string>
#include <vector>

#include <layer_ids.h>
#include <lset.h>
#include <math/vector2d.h>
#include <tool/grid_helper.h>

class BOARD_ITEM;
class PCB_GRID_HELPER;
class TOOL_MANAGER;

namespace SHAREDCOPPER
{
/// How far the moved items go for a pointer. pcbnew puts the pointer on the items' nearest point (their center, a pad, a
/// line's end) and moves that point; a page can't move the pointer, so the point keeps its distance from it instead.
class MOVE_AIM
{
public:
    /// @a aItems follow a pointer that is at @a aFrom. The point that lands on the grid is @a aOrigin, which jumps to
    /// the pointer, or without one the items' point nearest to @a aFrom, which doesn't.
    MOVE_AIM( TOOL_MANAGER* aTools, const std::vector<BOARD_ITEM*>& aItems, const VECTOR2I& aFrom,
              const std::optional<VECTOR2I>& aOrigin );
    ~MOVE_AIM();

    /// The items' offset from where they began for a pointer at @a aPointer. @a aMods: 1 Shift (no snapping to
    /// items), 2 Ctrl (off the grid).
    VECTOR2I OffsetTo( const VECTOR2I& aPointer, int aMods );

    /// The point that lands on the grid, from where the items began.
    const VECTOR2I& Origin() const { return m_origin; }

private:
    TOOL_MANAGER*                    m_tools;
    std::unique_ptr<PCB_GRID_HELPER> m_grid;
    std::vector<BOARD_ITEM*>         m_skip; ///< What moves: nothing to snap to
    LSET                             m_layers;
    GRID_HELPER_GRIDS                m_gridOf = GRID_CURRENT; ///< The grid for these items (pcbnew's grid overrides)
    VECTOR2I                         m_from;
    VECTOR2I                         m_origin;
    VECTOR2I                         m_lead; ///< From the pointer to the origin
    VECTOR2I                         m_at;   ///< Where the origin is now
    bool                             m_moved = false;
};

/// A point picked on the board, snapped to the pads, tracks, and shapes that show: {"x", "y", "mods", "from"?: [x, y]
/// (a line is drawn from there through the point), "angle45"?: with Ctrl, that line is at a multiple of 45 degrees}. The
/// snap point shows until EditPickEnd(). {"ok", "x", "y"}.
std::string EditPickPoint( int aBoard, const std::string& aJson );
void        EditPickEnd( int aBoard );

/// Where a new footprint goes for a pointer at {"x", "y", "mods", "angle"?}: the grid's point there, a sub-grid's
/// included. {"ok", "x", "y", "angle": of that sub-grid's points, "turn": what turns a footprint placed for "angle" with
/// them, "subGrids": whether the board has any}, angles in degrees.
std::string EditGridPoint( int aBoard, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
