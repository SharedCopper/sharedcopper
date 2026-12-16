/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Alternate canvas color themes for SharedCopper's board and schematic viewers:
 *   - PCB default ("dark"): KiCad's built-in DEFAULT_THEME (darkfield, #001023 background).
 *   - PCB brightfield ("light"): high-contrast drafting palette on warm light paper (#f6f6f3).
 *   - Schematic default ("light"): KiCad's built-in DEFAULT_THEME (brightfield, #f5f4ef background).
 *   - Schematic darkfield ("dark"): low-glare dark slate palette (#12161c background).
 *
 * Returning KiCad's own DEFAULT_THEME untouched for both defaults keeps every plot comparison and
 * existing visual test byte-for-byte identical.
 */

#ifndef SHAREDCOPPER_COLOR_THEMES_H
#define SHAREDCOPPER_COLOR_THEMES_H

class COLOR_SETTINGS;

namespace SHAREDCOPPER
{
/// Color settings for the board viewer: KiCad's DEFAULT_THEME (darkfield) or SharedCopper's
/// brightfield PCB theme when @a aLight is true.
COLOR_SETTINGS* PcbColorSettings( bool aLight );

/// Color settings for the schematic viewer: KiCad's DEFAULT_THEME (brightfield) or SharedCopper's
/// darkfield schematic theme when @a aDark is true.
COLOR_SETTINGS* SchColorSettings( bool aDark );
} // namespace SHAREDCOPPER

#endif
