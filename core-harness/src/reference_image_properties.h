/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's Reference Image Properties dialog (DIALOG_REFERENCE_IMAGE_PROPERTIES with its
 * PANEL_IMAGE_EDITOR) without the frame: what it shows for a board's reference image and what its OK applies,
 * as one commit.
 *
 * The dialog: {"kind": "referenceImage", "title", "footprintHolder" (no Locked), "pixels": [w, h], "ppi",
 * "unitSize": [w, h] (nm at scale 1: the page's Width and Height are the scale times these), "layers" (as
 * text_properties.h's), "controls": {"x", "y" (nm), "rotation" (degrees), "opacity" (0..1), "layer",
 * "locked", "scale"}}. The controls OK takes add "edits"?: the image editor's buttons in the order pressed:
 * "greyscale" (Convert to Greyscale), "invert" (Invert Colors), {"removeBackground": "#rrggbb"} (Remove
 * Background's colour), and "confirmLarge"?: true (the person said yes to pcbnew's "very large" question).
 * And its Convert to Outlines (DRAWING_TOOL::ConvertImageToOutlines()) without the dialog: the picture as the dialog
 * previews it, and what its OK does.
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#ifndef SHAREDCOPPER_REFERENCE_IMAGE_PROPERTIES_H
#define SHAREDCOPPER_REFERENCE_IMAGE_PROPERTIES_H

#include "image_preview.h"

#include <string>

namespace SHAREDCOPPER
{
/// The dialog for {"kiid"} (a PCB_REFERENCE_IMAGE), or {"ok": false, "error"}.
std::string BoardReferenceImageProperties( int aBoard, const std::string& aJson );

/// The dialog's OK: {"kiid", "controls"} → {"ok", "ops" (one group)} or {"ok": false, "error"}, or
/// {"ok": false, "confirm": pcbnew's question} when the image would be very large and "confirmLarge"
/// isn't set (nothing changed).
std::string BoardSetReferenceImageProperties( int aBoard, const std::string& aJson );

/// {"kiid", and image_preview.h's settings}
IMAGE_PREVIEW BoardImagePreview( int aBoard, const std::string& aJson );

/// {"kiid", "threshold", "invert", "layer"}: the image becomes a group of filled polygons on the layer. {"ok", "ops",
/// "kiids": the group, "count": how many polygons, "warnings": what could not be traced}, or an error.
std::string BoardImageToOutlines( int aBoard, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
