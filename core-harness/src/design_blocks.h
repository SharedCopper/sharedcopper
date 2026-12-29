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

class EDA_GROUP;

namespace SHAREDCOPPER
{
/// The blocks of the library at @a aLibDir in KiCad's order: [name, description, keywords, has a sheet, has a layout,
/// {field: value}]. null with @a aError if the folder can't be read; a block that can't be is left out, with
/// @a aError.
nlohmann::ordered_json DesignBlockRows( const std::string& aLibDir, std::string* aError );

/// The project's and the user's design block libraries, as LibFootprintCatalog(): {"ok", "libs": [{"nickname", "scope",
/// "uri", "error"?, "blocks": DesignBlockRows()}], "tableErrors"}. @a aSch: 0 without a project.
std::string LibDesignBlockCatalog( int aSch );

/// What a block says about itself, as DESIGN_BLOCK_IO::DesignBlockSave() writes it: @a aJson is {"name", "description",
/// "keywords", "fields": [[name, value], ...]}; the reply {"ok", "text"}, or what KiCad's Design Block Properties
/// dialog refuses: {"ok": false, "error"}.
std::string DesignBlockMeta( const std::string& aJson );

/// A block of a library the project or the user has.
struct DESIGN_BLOCK_REF
{
    std::string lib;  ///< the library's nickname
    std::string name; ///< the block's

    /// "library:block", what a group made from the block is linked to (a LIB_ID)
    std::string Id() const { return lib + ":" + name; }
};

/// {"lib", "name"} of @a aJson; false if it names no block.
bool ParseDesignBlockRef( const nlohmann::json& aJson, DESIGN_BLOCK_REF* aRef );

/// The text of a block's sheet (@a aExt "kicad_sch") or layout ("kicad_pcb"); false with @a aError, in words for the
/// user, if the library, the block, or that part of it isn't there. @a aSch: as LibDesignBlockCatalog()'s.
bool DesignBlockText( int aSch, const DESIGN_BLOCK_REF& aRef, const std::string& aExt, std::string* aText,
                      std::string* aError );

/// What a group that is saved as a block says about it, into @a aReply: "name", the group's, and "block", the {"lib",
/// "name"} it is linked to; neither if it has none.
void DescribeBlockGroup( const EDA_GROUP& aGroup, nlohmann::json* aReply );

/// The fields a block gives the sheet it is placed as, in its order: [[name, value], ...].
nlohmann::ordered_json DesignBlockFields( int aSch, const DESIGN_BLOCK_REF& aRef );
} // namespace SHAREDCOPPER

#endif
