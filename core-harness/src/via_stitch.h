/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's via stitching (M11 a4): KiCad's PCB_VIA_STITCH generator, in Stitch mode (vias
 * filling an outline in a pattern) and Guard mode (a via fence along a net inside it). The Draw Via Stitch
 * area tool is pcb_drawing.h's "viaStitch": its outline closes into a stitch that waits for its properties
 * dialog (the host's: pcb_drawing.h's "dialog", kind "viaStitch"). Here: DIALOG_VIA_STITCH_PROPERTIES'
 * TransferDataToWindow() / TransferDataFromWindow() with its controls as JSON, its preview tile, the dialog on
 * a placed stitch (pcbnew's Properties..., as PCB_VIA_STITCH::ShowPropertiesDialog()), and VIA_STITCH_TOOL's
 * Exclude From Stitching and Clear Via Stitching Exclusions (KiCad patch 0119). The dialog's windows are not
 * in the core (plans/core-size.md).
 *
 * The dialog: {"ok", "kind": "viaStitch", "title" (pcbnew's), "controls": {"net", "guardedNet" (net codes;
 * 0 no net), "x", "y" (the outline's first corner, nm: a change moves the outline), "pitch" (nm; 0 pcbnew's
 * default), "mode": "stitch"|"guard", "layout": "plain"|"staggered"|"poisson" (Stitch mode's), "seed"
 * (Poisson's), "viaSize", "viaDrill" (nm: the stitch's via, its dialog's Configure...)}}. Every control is
 * optional on input.
 */

#ifndef SHAREDCOPPER_VIA_STITCH_H
#define SHAREDCOPPER_VIA_STITCH_H

#include <nlohmann/json_fwd.hpp>

#include <string>

class BOARD;
class PCB_VIA_STITCH;

namespace SHAREDCOPPER
{
/// The dialog of @a aStitch.
nlohmann::json ViaStitchDialogOf( BOARD* aBoard, const PCB_VIA_STITCH* aStitch );

/// TransferDataFromWindow() with @a aControls onto @a aStitch (no commit: the caller's); "" or the error
/// the dialog shows (nothing changed). Without @a aApply it only checks them.
std::string ViaStitchDialogApply( BOARD* aBoard, PCB_VIA_STITCH* aStitch, const nlohmann::json& aControls,
                                  bool aApply = true );

/// The dialog's preview tile for {"controls"} (as ViaStitchDialogOf()'s): {"ok", "extent" (the tile's
/// side, nm, from 0), "vias": [[x, y], ...], "viaSize", "viaDrill", "tracks": [[x0, y0, x1, y1], ...] and
/// "trackWidth" (Guard mode's guarded net, drawn as tracks)}.
std::string ViaStitchPreview( int aBoard, const std::string& aJson );

/// The dialog of the via stitch {"kiid"} (or of a via of it).
std::string BoardViaStitchProperties( int aBoard, const std::string& aJson );

/// {"kiid", "controls"}: the dialog's OK on a placed stitch, regenerated, as one commit: {"ok", "ops"} or
/// {"ok": false, "error"} (nothing changes).
std::string BoardSetViaStitchProperties( int aBoard, const std::string& aJson );

/// pcbnew's Exclude From Stitching on {"kiids"} (stitch vias): their positions are left out and their
/// stitches regenerated, one commit. {"ok", "ops"}; "error" when none is a stitch's via.
std::string BoardExcludeStitchVias( int aBoard, const std::string& aJson );

/// pcbnew's Clear Via Stitching Exclusions on {"kiids"} (stitches), one commit. {"ok", "ops"}; "error" when
/// none has exclusions.
std::string BoardClearStitchExclusions( int aBoard, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
