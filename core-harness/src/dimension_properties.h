/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's Dimension Properties dialog (M11 c4), DIALOG_DIMENSION_PROPERTIES with its controls
 * as JSON: what TransferDataToWindow() shows, and TransferDataFromWindow() onto the dimension, as one commit
 * (pcbnew's Properties..., E, and the dialog a new leader opens). The dialog's window is not in the core
 * (plans/core-size.md).
 *
 * The dialog: {"ok", "kind": "dimension", "type": "aligned"|"orthogonal"|"center"|"radial"|"leader", "title",
 * "layers": [{"id", "name"}], "fonts": [...], "valueModes"? (aligned, orthogonal, radial: ["driven", "driving"?,
 * "arbitrary"]; driving only when both ends are bound to geometry), "preview" (the text it shows),
 * "units" (the value field's: "mm"|"in"|"mils"), "controls"} with {"value" (the Value field; a leader's Text),
 * "valueMode"? ("driven": the value follows the geometry; "driving": the geometry follows the value, a length in
 * "units"; "arbitrary": the value is the text), "prefix", "suffix", "layer", "unitsMode": "in"|"mils"|"mm"|"auto",
 * "unitsFormat": 0-2 (1234, 1234 mm, 1234 (mm)), "precision": 0-9 (the choice's index), "suppressZeroes",
 * "font" (null: a font that is not found, kept), "width", "height", "autoThickness", "thickness", "x", "y" (the
 * text's position, nm), "textPosition": "outside"|"inline"|"manual" (x and y count only for manual),
 * "keepAligned", "orientation" (degrees; with keepAligned the dimension's), "bold", "italic", "hAlign":
 * "left"|"center"|"right", "mirrored", "lineThickness", "arrowLength", "extensionOffset",
 * "extensionOvershoot"? (aligned, orthogonal), "arrowDirection": "inward"|"outward", "textFrame"? (leader: 0 none,
 * 1 rectangle, 2 circle)}. Which groups pcbnew shows depends on "type": a leader has no Dimension Format group,
 * a center mark only its layer and line thickness.
 */

#ifndef SHAREDCOPPER_DIMENSION_PROPERTIES_H
#define SHAREDCOPPER_DIMENSION_PROPERTIES_H

#include <nlohmann/json_fwd.hpp>

#include <functional>
#include <memory>
#include <string>

class BOARD;
class BOARD_COMMIT;
class PCB_DIMENSION_BASE;

namespace SHAREDCOPPER
{
/// The dialog of the dimension {"kiid"}.
std::string BoardDimensionProperties( int aBoard, const std::string& aJson );

/// {"kiid", "controls"}: TransferDataFromWindow() as one commit: {"ok", "ops"} or {"ok": false, "error"} (what
/// the dialog refuses: nothing changes). With "preview": true nothing changes: {"ok", "preview"} is the text the
/// dialog's Preview shows for those controls.
std::string BoardSetDimensionProperties( int aBoard, const std::string& aJson );

/// The dialog of @a aDimension.
nlohmann::json DimensionDialogOf( BOARD* aBoard, PCB_DIMENSION_BASE* aDimension );

/// TransferDataFromWindow() with @a aControls: "" or the error the dialog shows (nothing changed). With
/// @a aCommits (the dimension is on the board) the change is pushed on its commits, a driving length's solve
/// folded into it as pcbnew's APPEND_UNDO; without, the controls are only set on @a aDimension (a copy, to try
/// them).
std::string DimensionDialogApply( BOARD* aBoard, PCB_DIMENSION_BASE* aDimension, const nlohmann::json& aControls,
                                  const std::function<std::unique_ptr<BOARD_COMMIT>()>& aCommits );
} // namespace SHAREDCOPPER

#endif
