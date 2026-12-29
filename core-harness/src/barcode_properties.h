/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's Barcode Properties dialog (DIALOG_BARCODE_PROPERTIES) without the frame: what it shows for a
 * barcode of the board or for a new one, its picture, and what its OK applies, as one commit.
 *
 * The controls: {"text", "kind": "code39" | "code128" | "dataMatrix" | "qr" | "microQr", "errorCorrection": "L" | "M" |
 * "Q" | "H" (QR codes only), "layer", "locked", "x", "y", "width", "height" (nm), "rotation" (degrees), "showText",
 * "textSize" (nm), "knockout", "marginX", "marginY" (nm, around a knockout)}.
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#ifndef SHAREDCOPPER_BARCODE_PROPERTIES_H
#define SHAREDCOPPER_BARCODE_PROPERTIES_H

#include <string>

namespace SHAREDCOPPER
{
/// The dialog for {"kiid"}, or for a new barcode {"x", "y", "layer"}: {"ok", "footprintHolder" (no Locked), "layers" (as
/// text_properties.h's), "controls"}, or {"ok": false, "error"}.
std::string BoardBarcodeProperties( int aBoard, const std::string& aJson );

/// What {"controls"} draw, around the barcode's middle: {"ok", "path" (SVG's, nm), "box": [x, y, w, h]}, or why nothing.
std::string BoardBarcodePreview( int aBoard, const std::string& aJson );

/// The dialog's OK: {"kiid"?, "controls"} changes the barcode, or without a KIID adds one: {"ok", "ops" (one group),
/// "kiid"}, or {"ok": false, "error"}: what the text can't be, or what is wrong with the controls.
std::string BoardSetBarcodeProperties( int aBoard, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
