/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * SharedCopper core harness: eeschema's engine (schematic load/save, connectivity, ERC, netlists),
 * on kicad-cli's code paths (eeschema/eeschema_jobs_handler.cpp).
 */

#ifndef SHAREDCOPPER_SCHEMATIC_H
#define SHAREDCOPPER_SCHEMATIC_H

#include <string>

#include <wx/string.h>

class DS_PROXY_VIEW_ITEM;
class KIFACE;
class SCHEMATIC;
class TOOL_MANAGER;

namespace SHAREDCOPPER
{
/// The statically linked headless eeschema KIFACE (settings registered as eeschema's IFACE does),
/// started by StartHeadless(); and the cvpcb KIFACE that serves ERC its footprint checks.
KIFACE* SchKiface();
KIFACE* CvpcbKiface();

/// Load a schematic hierarchy from its root file the way kicad-cli's eeschema job handler does
/// (EESCHEMA_HELPERS::LoadSchematic, with connectivity). @a aRequireRoot runs the root-sheet
/// checks kicad-cli runs for ERC and netlist export (not for `sch upgrade`).
/// @return a handle > 0, or 0 on failure with @a aError set.
int SchLoad( const wxString& aPath, bool aRequireRoot, wxString* aError );

/// `kicad-cli sch upgrade --force`: read the root file again with a fresh KiCad plugin and save
/// that sheet (only the root file, as kicad-cli) to @a aOutPath.
bool SchUpgradeSave( int aHandle, const wxString& aOutPath, wxString* aError );

/// `kicad-cli sch erc --format json --units mm --severity-all`: writes the report to @a aJsonPath
/// (if not empty); returns a JSON summary with counts and timings.
std::string SchErc( int aHandle, const wxString& aJsonPath );

/// `kicad-cli sch export netlist --format kicadsexpr`: writes the netlist to @a aOutPath and
/// returns a JSON summary.
std::string SchNetlist( int aHandle, const wxString& aOutPath );

/// Sheet, symbol and net counts (from the connection graph) and the timings recorded so far.
std::string SchStats( int aHandle );

/// The schematic's nets as the netlist exporters see them: [{"name", "nodes": ["REF-PIN", ...]}]
/// sorted by name, nodes sorted.
std::string SchNets( int aHandle );

/// JSON {"eeschema_settings", "kicad_plugin", "legacy_plugin", "ok"}: the eeschema face is up.
std::string SchSelfCheck();

SCHEMATIC* GetSchematic( int aHandle );

/// The drawing sheet ERC checks (kicad-cli's ERC job's, eeschema_jobs_handler.cpp); the caller owns it.
DS_PROXY_VIEW_ITEM* SchDrawingSheetProxy( SCHEMATIC* aSch );

/// The schematic's tool manager (model: the schematic; no frame): what its commits run in.
TOOL_MANAGER* SchToolManager( int aHandle );

/// The handle of a loaded schematic (0: none).
int SchHandleOf( const SCHEMATIC* aSch );

void SchFree( int aHandle );
} // namespace SHAREDCOPPER

#endif
