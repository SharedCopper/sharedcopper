/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a netlist into a board, through KiCad's BOARD_NETLIST_UPDATER: Import Netlist (a file's text,
 * with or without a schematic), and what Update PCB from Schematic (project_sync.h) shares with it.
 */

#ifndef SHAREDCOPPER_BOARD_NETLIST_H
#define SHAREDCOPPER_BOARD_NETLIST_H

#include "project_libs.h"

#include <nlohmann/json.hpp>

#include <functional>
#include <optional>
#include <string>
#include <vector>

class BOARD_COMMIT;
class BOARD_NETLIST_UPDATER;
class FOOTPRINT;
class PCB_GROUP;

namespace SHAREDCOPPER
{
class REPORT_COLLECTOR;

/// The options as pcbnew's dialogs start them: project_sync.h ProjectUpdatePcbDefaults().
nlohmann::json NetlistUpdateDefaults();

/// Run @a aUpdate on a capturing commit (or none, for a dry run), then @a aThen on another, once the new footprints
/// have their places, and return the merged op group.
nlohmann::json RunNetlistUpdater( int aBoard, bool aDryRun,
                                  const std::function<std::vector<FOOTPRINT*>( std::optional<BOARD_NETLIST_UPDATER>& )>& aUpdate,
                                  const std::function<void( BOARD_COMMIT& )>& aThen = {} );

/// The new groups that come from a design block get its layout: (the groups the update made, where to report, the
/// count of warnings, the commit to do it in).
using LAYOUT_APPLIER = std::function<void( const std::vector<PCB_GROUP*>&, REPORT_COLLECTOR&, int&, BOARD_COMMIT& )>;

/// What the two dialogs do with the netlist they read: @a aNetlist into the board @a aBoard with the options @a aOpts
/// (project_sync.h ProjectUpdatePcb(), and its reply).
nlohmann::json UpdateBoardFromNetlist( int aBoard, NETLIST& aNetlist, const LIBRARY_SOURCE& aSource,
                                       const nlohmann::json& aOpts, bool aDryRun, const LAYOUT_APPLIER& aLayouts = {} );

/// The footprint libraries @a aNetlist names: {"ok", "libs"} (project_sync.h ProjectFootprintLibs()).
nlohmann::json NetlistFootprintLibs( NETLIST& aNetlist, const LIBRARY_SOURCE& aSource );

/// What a netlist file's text holds (KiCad's own format, its older one, or OrCAD PCB2, told apart as KiCad does): the
/// same, and "parts", with how many of them the board has "byId" and "byReference". @a aSch: the project's open
/// schematic, whose library tables count, or 0. {"ok": false, "error"} if it can't be read.
std::string BoardNetlistInfo( int aBoard, int aSch, const std::string& aText, const std::string& aLibRoot );

/// pcbnew's Import Netlist: a netlist file's text into the board, with ProjectUpdatePcb()'s options and reply.
std::string BoardImportNetlist( int aBoard, int aSch, const std::string& aText, const std::string& aLibRoot,
                                const std::string& aOptsJson, bool aDryRun );
} // namespace SHAREDCOPPER

#endif
