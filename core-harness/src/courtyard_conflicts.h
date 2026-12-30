/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the courtyards that overlap while footprints move, shown as pcbnew's move and drag show them
 * (DRC_INTERACTIVE_COURTYARD_CLEARANCE: the "colliding courtyards" shadow of both footprints, and of an area that keeps
 * footprints out). Only this copy's view has it, and nothing of it is saved.
 */

#ifndef SHAREDCOPPER_COURTYARD_CONFLICTS_H
#define SHAREDCOPPER_COURTYARD_CONFLICTS_H

#include <memory>
#include <string>
#include <vector>

class BOARD;
class BOARD_ITEM;
class DRC_INTERACTIVE_COURTYARD_CLEARANCE;

namespace KIGFX
{
class VIEW;
}

namespace SHAREDCOPPER
{
class COURTYARD_CONFLICTS
{
public:
    /// The footprints among @a aItems (and in the groups there) are the ones that move
    COURTYARD_CONFLICTS( BOARD* aBoard, KIGFX::VIEW* aView, const std::vector<BOARD_ITEM*>& aItems );
    ~COURTYARD_CONFLICTS();

    /// Shows what overlaps with the footprints where they are now. Without @a aShowMoving only the others are marked
    /// (pcbnew's drag, whose footprint is drawn as a preview).
    void Update( bool aShowMoving = true );

private:
    KIGFX::VIEW*                                         m_view;
    std::unique_ptr<DRC_INTERACTIVE_COURTYARD_CLEARANCE> m_test;
};

/// The items shown as overlapping now (a JSON array of KIIDs), as a move or drag in progress has marked them
std::string CourtyardConflicts( int aBoard );
} // namespace SHAREDCOPPER

#endif
