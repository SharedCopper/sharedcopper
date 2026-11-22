/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb editing basics (plans/prototype.md, M4 increment 4): rotate, flip, box selection, copy and
 * paste in KiCad's clipboard format. Edits return {"ok", "error"?, "ops"} like the rest of the edit API.
 */

#ifndef KICADWEB_BASICS_H
#define KICADWEB_BASICS_H

#include <string>

namespace KICADWEB
{
/// Rotate top-level items (JSON array of KIIDs) by @a aDegrees (counter-clockwise, KiCad's sense)
/// about a lone footprint's or via's anchor, else the selection's centre (on the grid).
std::string EditRotate( int aBoard, const std::string& aKiidsJson, double aDegrees );

/// Flip items to the other side (footprints change side), about the same point, in the flip
/// direction of the editor settings.
std::string EditFlip( int aBoard, const std::string& aKiidsJson );

/// KIIDs of the top-level items a selection box takes: inside it (window), or touching it
/// (@a aCrossing). JSON array.
std::string ListInBox( int aBoard, double aX0, double aY0, double aX1, double aY1, bool aCrossing );

/// The items in KiCad's clipboard format (what pcbnew puts on the clipboard), relative to the centre
/// of the selection: {"ok", "text", "count"}.
std::string EditCopy( int aBoard, const std::string& aKiidsJson );

/// Paste KiCad clipboard text with its reference point at (@a aX, @a aY): new UUIDs, nets matched by
/// name. {"ok", "ops", "kiids"}.
std::string EditPaste( int aBoard, const std::string& aText, double aX, double aY );
} // namespace KICADWEB

#endif
