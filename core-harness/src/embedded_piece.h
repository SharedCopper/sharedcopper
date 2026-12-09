/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: KiCad's embedded files (PANEL_EMBEDDED_FILES) as a piece's state, for the schematic's root
 * (sch_setup.cpp) and the board (board_setup.cpp): {"embedded_fonts", "files": {"<name>": {"type",
 * "checksum", "data"}}}, the data as the files keep it (zstd, base64). The page's view has the size in
 * place of the data. Common headers only.
 */

#ifndef SHAREDCOPPER_EMBEDDED_PIECE_H
#define SHAREDCOPPER_EMBEDDED_PIECE_H

#include <set>
#include <string>

#include <nlohmann/json.hpp>

class EMBEDDED_FILES;

namespace SHAREDCOPPER
{
nlohmann::json EmbeddedJson( EMBEDDED_FILES& aFiles );

/// @a aState as the page shows it: each file's size instead of its data.
nlohmann::json EmbeddedView( EMBEDDED_FILES& aFiles, nlohmann::json aState );

/// Set the files and "embed fonts" to @a aState; what changed ("files", "embedded_fonts").
std::set<std::string> EmbeddedSet( EMBEDDED_FILES& aFiles, const nlohmann::json& aState );

/// PANEL_EMBEDDED_FILES::AddEmbeddedFile(): @a aBytes as a file named @a aName, as
/// EMBEDDED_FILES::AddFile() reads it from disk: its entry for "files", or null with @a aError.
nlohmann::json EmbeddedEntry( const std::string& aName, const std::string& aBytes, std::string* aError );

/// The file's bytes, or false.
bool EmbeddedBytes( EMBEDDED_FILES& aFiles, const std::string& aName, std::string* aBytes );

/// The panel's checks of a state; KiCad's message, @a aInvalid the pointer refused.
std::string EmbeddedCheck( const nlohmann::json& aState, std::string* aInvalid );
} // namespace SHAREDCOPPER

#endif
