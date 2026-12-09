/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The project file (.kicad_pro) as a collaboration item (B3a, docs/design/collab-protocol.md,
 * "Project settings"): a pseudo item with KIID "project-file", type PROJECT_FILE, in a board and in a
 * project's schematic, whose state is the base64 of the whole .kicad_pro as KiCad's PROJECT_FILE
 * writes it. Setting it is what opening the project does: the text becomes the project's file and
 * PROJECT_FILE::LoadFromFile() reads it (SETTINGS_MANAGER::loadProjectFile), with every settings
 * object nested in it: the board's design settings and net classes, the schematic's settings and
 * ERC settings. Board design rules and net classes thereby travel as an op: sequenced, journaled,
 * broadcast, undone and restored like any edit.
 */

#ifndef SHAREDCOPPER_PROJECT_FILE_H
#define SHAREDCOPPER_PROJECT_FILE_H

#include <project.h>
#include <project/project_file.h>

#include <nlohmann/json.hpp>
#include <wx/ffile.h>
#include <wx/filename.h>

#include <string>

namespace SHAREDCOPPER
{
inline constexpr const char* PROJECT_FILE_KIID = "project-file";

/// The project file's sections pcbnew's settings live in: the board document's copy has them as the board
/// is now (Board Setup's pages, board_setup.h); the schematic's copy never changes them.
inline constexpr const char* BOARD_PROJECT_KEYS[] = { "board", "pcbnew", "tuning_profiles",
                                                      "component_class_settings" };

/// @a aFrom's values into @a aInto: objects key by key, anything else replaced. Keys only @a aInto has stay
/// (a copy KiCad saved holds every parameter; a project file never saved since its upload may not).
inline void OverlayJson( nlohmann::json& aInto, const nlohmann::json& aFrom )
{
    if( !aInto.is_object() || !aFrom.is_object() )
    {
        aInto = aFrom;
        return;
    }

    for( const auto& [key, value] : aFrom.items() )
        OverlayJson( aInto[key], value );
}


/// The one .kicad_pro a project's download (or git commit) writes: the schematic's copy (@a aSchematic),
/// with the values of the board's sections from the board's copy (@a aBoard), as KiCad's single file holds
/// what both editors set. Written as KiCad writes it. Empty when either text is not a JSON object.
inline std::string ProjectFileWithBoard( const std::string& aSchematic, const std::string& aBoard )
{
    nlohmann::json doc = nlohmann::json::parse( aSchematic, nullptr, false, true );
    nlohmann::json board = nlohmann::json::parse( aBoard, nullptr, false, true );

    if( !doc.is_object() || !board.is_object() )
        return std::string();

    for( const char* key : BOARD_PROJECT_KEYS )
    {
        if( board.contains( key ) )
            OverlayJson( doc[key], board[key] );
    }

    // (JSON_SETTINGS::FormatAsString(): two spaces and a newline)
    return doc.dump( 2 ) + "\n";
}

/// Make @a aText (a .kicad_pro) the project's file and load it as KiCad opens a project. False, with
/// @a aError, when the text is not a JSON object or the file cannot be written (nothing changed).
inline bool ReloadProjectFile( PROJECT& aProject, const std::string& aText, std::string* aError )
{
    nlohmann::json parsed = nlohmann::json::parse( aText, nullptr, false, true );

    if( !parsed.is_object() )
    {
        *aError = "project-file: the state is not a KiCad project file (a JSON object)";
        return false;
    }

    wxFileName fn( aProject.GetProjectFullName() );

    {
        wxFFile file( fn.GetFullPath(), wxS( "wb" ) );

        if( !file.IsOpened() || file.Write( aText.data(), aText.size() ) != aText.size() )
        {
            *aError = "project-file: cannot write " + std::string( fn.GetFullPath().utf8_str() );
            return false;
        }
    }

    // SETTINGS_MANAGER::loadProjectFile(): the file's directory; nested settings load with it
    aProject.GetProjectFile().LoadFromFile( fn.GetPath() );
    return true;
}

/// A .kicad_pro alone for an older KiCad (a board downloaded without a project: KiCad's
/// DowngradeProjectFileJson(), as `kicad-cli project downgrade`): {"ok", "text", "targetName", "lossy",
/// "blocked", "entries": [{"bucket","feature","detail","count"}], "error"?}. Defined in harness.cpp.
std::string ProjectFileDowngrade( const std::string& aText, const std::string& aTarget );
} // namespace SHAREDCOPPER

#endif
