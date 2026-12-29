/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * SharedCopper core harness: the engine calls behind both the CLI and the Embind API.
 */

#ifndef SHAREDCOPPER_HARNESS_H
#define SHAREDCOPPER_HARNESS_H

#include <memory>
#include <string>

#include <project.h>

#include <wx/string.h>
#include <wx/utils.h>

class BOARD;
class GENERATOR_TOOL;
class TOOL_MANAGER;

namespace KIGFX
{
class VIEW;
}

namespace SHAREDCOPPER
{
/// Load a .kicad_pcb (and its .kicad_pro, if present) the way kicad-cli does.
/// @return a handle > 0, or 0 on failure with @a aError set.
int LoadBoard( const wxString& aPath, wxString* aError );

/// A handle for a board made here rather than loaded (a footprint library's, fp_library.h).
int AdoptBoard( std::unique_ptr<BOARD> aBoard );

/// `kicad-cli pcb upgrade --force`: refresh generated tables and save in the current format.
/// @param aReloadOrder write tracks in the order a reload would number their nets (KiCad patch
///        0023), so copies of a board loaded at different times save identical files (collaboration)
bool UpgradeSave( int aHandle, const wxString& aOutPath, wxString* aError, bool aReloadOrder = false );

/// KiCad's "Export for Older KiCad Version" (`kicad-cli pcb downgrade --target <id>`): classify
/// what the target loses; unless @a aDryRun, save the board (canonical save) to @a aSrcPath (its
/// .kicad_pro should sit next to it, for project variables) and write @a aOutPath in the target's
/// format through ExportBoardToOlderVersion, which fails closed. @a aTarget is "10.0", "9.0", or
/// empty for the newest target. A lossy export needs @a aForce (as `--force`).
/// @return JSON: {"ok", "target", "boardVersion", "lossy", "blocked", "entries": [{"bucket",
///         "feature", "detail", "count"}], "error"?, "unsupportedToken"?}
std::string ExportOlder( int aHandle, const wxString& aTarget, bool aDryRun, bool aForce,
                         const wxString& aSrcPath, const wxString& aOutPath );

/// Save with BOARD_LOADER::SaveBoard (what `pcb drc --save-board` does).
bool SaveBoard( int aHandle, const wxString& aOutPath, wxString* aError );

/// `kicad-cli pcb drc --format json --units mm --severity-all [--refill-zones]`: writes the
/// report to @a aJsonPath (if not empty) and returns a JSON summary with counts and timings. @a aLibRoot: the board's
/// footprints are compared with its project's libraries and the official ones there (drc_libraries.h); empty: with
/// those of KiCad's own configuration, as kicad-cli does.
std::string RunDrc( int aHandle, bool aRefillZones, const wxString& aJsonPath, const std::string& aLibRoot = {} );

/// Fill every zone as ZONE_FILLER_TOOL::FillAllZones does for the CLI; returns a JSON summary.
std::string FillZones( int aHandle );

/// Item counts and the timings recorded so far, as JSON.
std::string Stats( int aHandle );

void FreeBoard( int aHandle );

/// The loaded board behind a handle (owned by the session), or nullptr.
BOARD* GetBoard( int aHandle );

/// ${KIPRJMOD} names @a aBoard's project folder while this lives (its earlier value after). KiCad expands it from the
/// process environment, which only the project made active sets (LoadBoard: only the first one is; later ones are
/// passive), so a later board's own files (its models at `${KIPRJMOD}/lib/3d/...`) would be looked for in the first
/// board's folder.
class PROJECT_DIR_ENV
{
public:
    /// @a aProjectDir: the folder, without a trailing separator (as SETTINGS_MANAGER::LoadProject sets it)
    explicit PROJECT_DIR_ENV( const wxString& aProjectDir ) : m_had( wxGetEnv( PROJECT_VAR_NAME, &m_was ) )
    {
        wxSetEnv( PROJECT_VAR_NAME, aProjectDir );
    }

    ~PROJECT_DIR_ENV()
    {
        if( m_had )
            wxSetEnv( PROJECT_VAR_NAME, m_was );
        else
            wxUnsetEnv( PROJECT_VAR_NAME );
    }

    PROJECT_DIR_ENV( const PROJECT_DIR_ENV& ) = delete;
    PROJECT_DIR_ENV& operator=( const PROJECT_DIR_ENV& ) = delete;

private:
    wxString m_was; // (before m_had: its initializer fills this)
    bool     m_had;
};

/// The session's headless TOOL_MANAGER (kicad-cli's CLI branch), created on first use; its view is
/// the board's viewer, if one is attached (SetSessionView), so commits update the canvas as in pcbnew.
TOOL_MANAGER* GetToolManager( int aHandle );

/// Attach (or detach, with nullptr) the view that commits on this board update.
void SetSessionView( int aHandle, KIGFX::VIEW* aView );

/// The board's GENERATOR_TOOL, registered on first use and set up for the board and its view: the
/// tuning tools lay their patterns out with its router, and its property listeners regenerate a
/// generator whose properties change in a managed commit (PROPERTY_COMMIT_HANDLER), as pcbnew's
/// properties panel does.
GENERATOR_TOOL* GetGeneratorTool( int aHandle );

class WEB_VIEW_CONTROLS;

/// The pointer input of the board's interactive tools (exists while a view is attached).
WEB_VIEW_CONTROLS* GetSessionControls( int aHandle );

/// Proof that the self-registering objects were linked and ran: DRC providers, generators, IO
/// plugins. JSON with counts and names, plus "ok".
std::string SelfCheck();

std::string Version();
} // namespace SHAREDCOPPER

#endif
