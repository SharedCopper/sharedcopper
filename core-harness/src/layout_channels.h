/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's Repeat Layout and its linked layouts, on KiCad's own code (tools/repeat_channels.h, split out
 * of MULTICHANNEL_TOOL by KiCad patch 0185): the layout of one circuit given to the others that repeat it.
 */

#ifndef SHAREDCOPPER_LAYOUT_CHANNELS_H
#define SHAREDCOPPER_LAYOUT_CHANNELS_H

#include <string>

namespace SHAREDCOPPER
{
/// What Repeat Layout's dialog shows for a selection, with the edit it would make: the page holds that as its preview and
/// commits it when it is applied. @a aJson: {"kiids": what is selected, "loose": also circuits that lack an outer part
/// (not for areas), "off": ids of channels not to copy to, "link": keep the channels linked, "options": {"placement",
/// "routing", "connectedOnly", "other", "group", "locked", "anchor": a footprint's KIID}}; without "link" and "options"
/// they are what KiCad starts with.
///
/// {"ok", "from": "selection" | "area", "name": its sheet's or the area's, "parts": [{"kiid", "ref"}] of the reference, "options",
/// "link", "channels": [{"id", "name", "parts": [KIIDs], "refs", "ok", "on", "linked", "error", "reasons": why the
/// circuits differ, "missing": the reference's parts it lacks}], "created": the reference's new group, "ops"}
std::string EditRepeatLayout( int aBoard, const std::string& aJson );

/// The footprints of a selection with the ones next to them, as long as the whole still repeats elsewhere: one step, or
/// with "largest" as far as it goes. {"kiids", "largest"} -> {"ok", "kiids"}
std::string RepeatingParts( int aBoard, const std::string& aJson );

/// What the menu offers for a selection: {"parts": footprints in it, "areas": placement rule areas in it, "linked": linked ones it stands for}
std::string LinkedLayouts( int aBoard, const std::string& aKiidsJson );

/// Update Linked Layouts: the selected area's layout copied onto the ones linked with it. {"ok", "ops", "updated",
/// "skipped": why some weren't}
std::string EditUpdateLinked( int aBoard, const std::string& aKiidsJson );

/// Unlink Layout: the selected areas leave the ones they are linked with. {"ok", "ops"}
std::string EditUnlinkLayouts( int aBoard, const std::string& aKiidsJson );
} // namespace SHAREDCOPPER

#endif
