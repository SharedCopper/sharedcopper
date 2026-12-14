/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's global edit dialogs without their windows (M11 d2): Edit Text and Graphics
 * Properties (DIALOG_GLOBAL_EDIT_TEXT_AND_GRAPHICS), the items it picks by scope and filters, set to
 * given values or to the board's layer defaults, as one commit.
 */

#ifndef SHAREDCOPPER_GLOBAL_EDIT_H
#define SHAREDCOPPER_GLOBAL_EDIT_H

#include <string>
#include <vector>

namespace SHAREDCOPPER
{
/// What the dialog shows before a change: {"ok", "layers": [{"id", "name"}] (enabled, in pcbnew's
/// order), "fonts": [names] ("KiCad Font" first), "defaults": [{"name", "lineThickness", "textWidth"?,
/// "textHeight"?, "textThickness"?, "italic"?, "upright"?}] (the layer classes; nm)}.
std::string BoardTextAndGraphicsInfo( int aBoard );

/// Edit Text and Graphics Properties: {"scope": {"references", "values", "otherFields",
/// "footprintTexts", "footprintGraphics", "footprintDimensions", "boardTexts", "boardGraphics",
/// "boardDimensions"} (booleans), "filter": {"layer"?, "reference"?, "footprint"? (wildcards),
/// "selected"? (ids)}, "action": "specified" | "defaults", "values": {"layer"?, "lineWidth"?,
/// "textWidth"?, "textHeight"?, "thickness"?, "autoThickness"?, "bold"?, "italic"?, "keepUpright"?,
/// "visible"?, "font"?, "centerOnFootprint"?} (left out: unchanged; nm)}. One commit: {"ok", "ops",
/// "count"} (the items the scope and filters picked).
std::string BoardEditTextAndGraphics( int aBoard, const std::string& aJson );

/// The fonts a dialog's font choice lists (FONT_CHOICE::RefreshFonts(): KiCad's, then the system's,
/// sorted).
std::vector<std::string> FontNames();
} // namespace SHAREDCOPPER

#endif
