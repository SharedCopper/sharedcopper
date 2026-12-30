/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * What a drag's start says besides the keys held (1 Shift, 2 Ctrl, 4 Alt): a finger's drag doesn't follow the Left drag
 * setting (app/src/touch.ts).
 */

#ifndef SHAREDCOPPER_DRAG_MODS_H
#define SHAREDCOPPER_DRAG_MODS_H

namespace SHAREDCOPPER
{
/// It takes only what is selected already; anywhere else it moves the view ("area" is answered, and none begins).
constexpr int DRAG_HELD = 0x100;
/// It draws a selection box, whatever is under it.
constexpr int DRAG_BOX = 0x200;
} // namespace SHAREDCOPPER

#endif
