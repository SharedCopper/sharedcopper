/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the footprints of a library, for the lists that show them: the official libraries' index
 * (scripts/fplib/), the footprint chooser, Change Footprint and Assign Footprints. Its own object: the board
 * module has no schematic, which Assign Footprints (cvpcb.cpp) needs.
 */

#ifndef SHAREDCOPPER_FP_CATALOG_H
#define SHAREDCOPPER_FP_CATALOG_H

#include "lib_tables.h"

#include <nlohmann/json.hpp>

#include <string>

namespace SHAREDCOPPER
{
/// FOOTPRINT_INFO_IMPL::load() on every footprint of a library folder, one reader for the folder: rows of
/// [name, description, keywords, numbered pad count], in KiCad's footprint order. @a aKind: each row also has
/// its pads' kind, as the official index names it ("smd", "tht", "mixed" or ""). null with @a aError set if the
/// library can't be read.
nlohmann::json FootprintRows( const std::string& aLibDir, std::string* aError, bool aKind = false );

/// FootprintRows() as a reply: {"ok", "footprints": rows} or {"ok": false, "error"}.
std::string FootprintInfoRows( const std::string& aLibDir );

/// The project's and the user's own footprint libraries with their footprints, read again on each call (they
/// change under the page), and how the tables list the official ones: {"ok", "libs": [{"nickname", "scope":
/// "project" | "org" | "user", "uri", "error"?, "footprints": [[name, description, keywords, pads, kind]]}],
/// "official": LIBRARIES::OfficialJson(), "pinned": LIBRARIES::PinnedJson(), "tableErrors": [message]}. @a aSch: 0 without a project.
std::string LibFootprintCatalog( int aSch, const std::string& aLibRoot );
} // namespace SHAREDCOPPER

#endif
