/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper groups (plans/roadmap-push.md, M12 e): pcbnew's GROUP_TOOL and PCB_GROUP_TOOL actions, without
 * their dialog. Entering and leaving a group are the selection tool's (selection.h).
 */

#ifndef SHAREDCOPPER_GROUPS_H
#define SHAREDCOPPER_GROUPS_H

#include <string>

namespace SHAREDCOPPER
{
/// Change the groups of a board, or of the footprint in the footprint editor. @a aAction:
///   "group"    the items (two or more) become a group named @a aName; items of other groups leave those
///   "ungroup"  the groups among the items go, their members stay
///   "add"      the items join the one group among them
///   "remove"   the items leave their groups; a group that loses its last member goes
///   "block"    the items were saved as the design block @a aName ("library:block"): a single group is linked to it,
///              unless it is linked already; others become a group of that name, linked to it
/// {"ok", "ops", "kiids": what is selected after it, "notice"?: what was left out} or an error.
std::string EditGroup( int aBoard, const std::string& aAction, const std::string& aKiidsJson, const std::string& aName );
} // namespace SHAREDCOPPER

#endif
