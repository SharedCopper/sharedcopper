/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper editing basics (plans/prototype.md, M4 increment 4): rotate, flip, box selection, copy and
 * paste in KiCad's clipboard format. Edits return {"ok", "error"?, "ops"} like the rest of the edit API.
 */

#ifndef SHAREDCOPPER_BASICS_H
#define SHAREDCOPPER_BASICS_H

#include <core/mirror.h>

#include <string>

namespace SHAREDCOPPER
{
/// The flip direction of the editor settings (pcbnew's m_FlipDirection).
FLIP_DIRECTION FlipDirectionOf( int aBoard );

/// Rotate items (JSON array of KIIDs: top-level items, footprint fields and texts) by @a aDegrees
/// (counter-clockwise, KiCad's sense) about a lone item's position, else the selection's centre (on
/// the grid).
std::string EditRotate( int aBoard, const std::string& aKiidsJson, double aDegrees );

/// Flip items to the other side (footprints change side), about the same point, in the flip
/// direction of the editor settings.
std::string EditFlip( int aBoard, const std::string& aKiidsJson );

/// The items in KiCad's clipboard format (what pcbnew puts on the clipboard), relative to the centre
/// of the selection: {"ok", "text", "count"}.
std::string EditCopy( int aBoard, const std::string& aKiidsJson );

/// Paste KiCad clipboard text with its reference point at (@a aX, @a aY): new UUIDs, nets matched by
/// name. In the footprint editor what is pasted goes into the footprint, and @a aMode says what it is: "" a paste,
/// "duplicate", or "increment" (a duplicate whose pads get the next numbers). {"ok", "ops", "kiids"}.
std::string EditPaste( int aBoard, const std::string& aText, double aX, double aY, const std::string& aMode );
} // namespace SHAREDCOPPER

#endif
