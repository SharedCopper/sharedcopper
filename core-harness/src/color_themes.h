/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The canvas color themes of SharedCopper's viewers, by name:
 *   - PCB default ("dark"): KiCad's built-in DEFAULT_THEME (darkfield, #001023 background).
 *   - PCB brightfield ("light"): high-contrast drafting palette on warm light paper (#f6f6f3).
 *   - Schematic default ("light"): KiCad's built-in DEFAULT_THEME (brightfield, #f5f4ef background).
 *   - Schematic darkfield ("dark"): low-glare dark slate palette (#12161c background).
 *
 *   - "own:<id>": a KiCad color theme file that a person chose, given to AddColorTheme() first.
 *
 * Returning KiCad's own DEFAULT_THEME untouched for both defaults keeps every plot comparison and
 * existing visual test byte-for-byte identical.
 */

#ifndef SHAREDCOPPER_COLOR_THEMES_H
#define SHAREDCOPPER_COLOR_THEMES_H

#include <string>

class COLOR_SETTINGS;

namespace SHAREDCOPPER
{
/// Color settings for the board and Gerber viewers: KiCad's DEFAULT_THEME (darkfield), SharedCopper's brightfield PCB
/// theme for "light", or an own one.
COLOR_SETTINGS* PcbColorSettings( const std::string& aTheme );

/// Color settings for the schematic viewer: KiCad's DEFAULT_THEME (brightfield), SharedCopper's darkfield schematic theme
/// for "dark", or an own one.
COLOR_SETTINGS* SchColorSettings( const std::string& aTheme );

/// Whether @a aTheme draws a board on a light canvas.
bool IsLightPcbTheme( const std::string& aTheme );

/// Take a KiCad color theme (@a aJson: a file from its colors folder) as "own:<aId>": letters, digits, and "-". What it
/// leaves out has KiCad's default color. An id's colors never change: a second call does nothing. "", or why it can't be.
std::string AddColorTheme( const std::string& aId, const std::string& aJson );

/// Make @a aTheme one that KiCad's plot jobs find, and give the name they find it by: "light" or "dark" (a canvas's), or
/// with @a aColors that color theme file. Any other is KiCad's own name already. Empty, with why in @a aError: it can't be.
std::string PlotThemeName( const std::string& aTheme, const std::string& aColors, bool aSchematic, std::string* aError );
} // namespace SHAREDCOPPER

#endif
