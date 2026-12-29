/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper groups on a sheet (plans/roadmap-push.md, M12 e): eeschema's GROUP_TOOL and SCH_GROUP_TOOL actions,
 * without their dialog. Entering and leaving a group are the selection tool's (sch_selection.h); a board's groups are
 * in groups.h.
 */

#ifndef SHAREDCOPPER_SCH_GROUPS_H
#define SHAREDCOPPER_SCH_GROUPS_H

#include <string>

namespace SHAREDCOPPER
{
/// Change the groups of the sheet shown. @a aAction:
///   "group"    the items (two or more) become a group named @a aName; items of other groups leave those
///   "ungroup"  the groups among the items go, their members stay
///   "add"      the items join the one group among them
///   "remove"   the items leave their groups; a group that loses its last member goes
///   "block"    the items were saved as the design block @a aName ("library:block"): a single group is linked to it,
///              unless it is linked already; others become a group of that name, linked to it
/// {"ok", "ops", "kiids": what is selected after it, "notice"?: what was left out} or an error.
std::string SchEditGroup( int aSch, const std::string& aAction, const std::string& aKiidsJson, const std::string& aName );
} // namespace SHAREDCOPPER

#endif
