/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: KiCad's geometric constraint solver (PCB_CONSTRAINT, pcbnew/constraints/) on this client's
 * edits (M11 h). pcbnew solves after a move, a turn, a flip or a property edit (EDIT_TOOL,
 * CONSTRAINT_EDIT_TOOL::SolveAfterMove() / SolveAfterEdit()). Here what the solver moves is staged on the
 * edit's own commit before its push, so an edit and what it moved are one op group and one undo step. Ops that
 * arrive from others, undo and redo are applied as they are: nobody solves someone else's edit.
 */

#ifndef SHAREDCOPPER_CONSTRAINT_SOLVE_H
#define SHAREDCOPPER_CONSTRAINT_SOLVE_H

#include <memory>
#include <string>
#include <vector>

#include <math/vector2d.h>

class BOARD;
class BOARD_COMMIT;
class BOARD_CONSTRAINT_MOVE_SESSION;
class BOARD_ITEM;
class PCB_SHAPE;

namespace SHAREDCOPPER
{
/// Stage @a aItem, which is about to move, on @a aCommit: a group's or a generator's members too, in id order. (pcbnew
/// stages them with RECURSE_MODE::RECURSE, in the order of the group's unordered set: memory order, which differs
/// between copies, and the ops come out in staging order.)
void StageMoving( BOARD_COMMIT& aCommit, BOARD_ITEM* aItem );

/// The shapes among @a aItems and inside them (footprints, groups), as EDIT_TOOL::collectConstraintShapes() (a
/// group's in id order).
std::vector<PCB_SHAPE*> ConstraintShapesOf( const std::vector<BOARD_ITEM*>& aItems );

/// After @a aItems moved, turned or flipped (CONSTRAINT_EDIT_TOOL::SolveAfterMove()): their clusters solved
/// around them, what moves staged on @a aCommit. Returns the items staged.
std::vector<BOARD_ITEM*> SolveAfterMove( BOARD* aBoard, const std::vector<BOARD_ITEM*>& aItems, BOARD_COMMIT& aCommit );

/// After an edit that set exact values (CONSTRAINT_EDIT_TOOL::SolveAfterEdit()): the edited shapes stay as
/// they are, the rest of their clusters follows.
std::vector<BOARD_ITEM*> SolveAfterEdit( BOARD* aBoard, const std::vector<BOARD_ITEM*>& aItems, BOARD_COMMIT& aCommit );

/// CONSTRAINT_EDIT_TOOL::DiagnoseAfterMove()'s warning once the edit is on the board: "" when the constraints
/// of the shapes in @a aItems hold.
std::string ConstraintNotice( BOARD* aBoard, const std::vector<BOARD_ITEM*>& aItems );


/// The solver while items follow the pointer (EDIT_TOOL::doMoveSelection() with a
/// BOARD_CONSTRAINT_MOVE_SESSION): every step is solved from where the move began.
class CONSTRAINT_MOVE
{
public:
    /// Null when the board has no constraints or @a aItems hold no shape.
    static std::unique_ptr<CONSTRAINT_MOVE> Create( BOARD* aBoard, const std::vector<BOARD_ITEM*>& aItems,
                                                    BOARD_COMMIT& aCommit );
    ~CONSTRAINT_MOVE();

    /// The offset from the start nearest to @a aOffset the constraints allow.
    VECTOR2I Reach( const VECTOR2I& aOffset );

    /// Solve with the items already moved to @a aOffset from the start; what the solver changes is staged
    /// and added to @a aChanged. False when there is no solution: the caller takes its step back.
    bool Solve( const VECTOR2I& aOffset, std::vector<BOARD_ITEM*>& aChanged );

    /// The items turned or flipped at @a aOffset: their clusters solved as outside a move, the move going on
    /// from there.
    void Transformed( const VECTOR2I& aOffset, std::vector<BOARD_ITEM*>& aChanged );

private:
    CONSTRAINT_MOVE( BOARD* aBoard, const std::vector<BOARD_ITEM*>& aItems, BOARD_COMMIT& aCommit );

    void start( const VECTOR2I& aOffset );

    BOARD*                                         m_board;
    std::vector<BOARD_ITEM*>                       m_items;
    std::vector<PCB_SHAPE*>                        m_shapes;
    BOARD_COMMIT&                                  m_commit;
    std::unique_ptr<BOARD_CONSTRAINT_MOVE_SESSION> m_session;
    VECTOR2I                                       m_reference; ///< the session's reference point
    VECTOR2I                                       m_origin;    ///< the offset the session began at
};
} // namespace SHAREDCOPPER

#endif
