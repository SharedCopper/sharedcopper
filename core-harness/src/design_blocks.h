/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper design blocks (plans/roadmap-push.md, M12 e): the blocks in the libraries of a project and a user, as
 * KiCad's DESIGN_BLOCK_IO reads them. A library is a folder, <name>.kicad_blocks, with a folder for each block,
 * <block>.kicad_block: its sheet (<block>.kicad_sch), its layout (<block>.kicad_pcb), or both, and what it says about
 * itself (<block>.json). KiCad has no official ones.
 *
 * Common code only (no pcbnew or eeschema headers): both halves use it.
 */

#ifndef SHAREDCOPPER_DESIGN_BLOCKS_H
#define SHAREDCOPPER_DESIGN_BLOCKS_H

#include <string>

#include <nlohmann/json.hpp>

namespace SHAREDCOPPER
{
/// The blocks of the library at @a aLibDir in KiCad's order: [name, description, keywords, has a sheet, has a layout,
/// {field: value}]. null with @a aError if the folder can't be read; a block that can't be is left out, with
/// @a aError.
nlohmann::ordered_json DesignBlockRows( const std::string& aLibDir, std::string* aError );

/// The project's and the user's design block libraries, as LibFootprintCatalog(): {"ok", "libs": [{"nickname", "scope",
/// "uri", "error"?, "blocks": DesignBlockRows()}], "tableErrors"}. @a aSch: 0 without a project.
std::string LibDesignBlockCatalog( int aSch );
} // namespace SHAREDCOPPER

#endif
