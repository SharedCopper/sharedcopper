/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * KiCadWeb core harness: the engine calls behind both the CLI and the Embind API.
 */

#ifndef KICADWEB_HARNESS_H
#define KICADWEB_HARNESS_H

#include <string>

#include <wx/string.h>

class BOARD;

namespace KICADWEB
{
/// Load a .kicad_pcb (and its .kicad_pro, if present) the way kicad-cli does.
/// @return a handle > 0, or 0 on failure with @a aError set.
int LoadBoard( const wxString& aPath, wxString* aError );

/// `kicad-cli pcb upgrade --force`: refresh generated tables and save in the current format.
bool UpgradeSave( int aHandle, const wxString& aOutPath, wxString* aError );

/// Save with BOARD_LOADER::SaveBoard (what `pcb drc --save-board` does).
bool SaveBoard( int aHandle, const wxString& aOutPath, wxString* aError );

/// `kicad-cli pcb drc --format json --units mm --severity-all [--refill-zones]`: writes the
/// report to @a aJsonPath (if not empty) and returns a JSON summary with counts and timings.
std::string RunDrc( int aHandle, bool aRefillZones, const wxString& aJsonPath );

/// Fill every zone as ZONE_FILLER_TOOL::FillAllZones does for the CLI; returns a JSON summary.
std::string FillZones( int aHandle );

/// Item counts and the timings recorded so far, as JSON.
std::string Stats( int aHandle );

void FreeBoard( int aHandle );

/// The loaded board behind a handle (owned by the session), or nullptr.
BOARD* GetBoard( int aHandle );

/// Proof that the self-registering objects were linked and ran: DRC providers, generators, IO
/// plugins. JSON with counts and names, plus "ok".
std::string SelfCheck();

std::string Version();
} // namespace KICADWEB

#endif
