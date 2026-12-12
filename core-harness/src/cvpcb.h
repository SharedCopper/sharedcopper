/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: Assign Footprints (plans/parity.md M10 b), CvPcb's model on KiCad's own code without its
 * frame. The symbols are CvPcb's: the schematic's netlist as eeschema sends it to CvPcb
 * (MAIL_EESCHEMA_NETLIST, after ReadyToNetlist()'s checks) read by KICAD_NETLIST_READER, each with its
 * footprint filters and pin count. The footprint list is KiCad's FOOTPRINT_LIST: one FOOTPRINT_INFO
 * per library footprint with the fields FOOTPRINT_INFO_IMPL::load() fills (description, keywords,
 * numbered pad count), from the official libraries' footprint info (fp-info.json, made by
 * FootprintInfoRows() when the image is built: KiCad's fp-info-cache, which the browser cannot build
 * without every library) and from the project's own libraries (its fp-lib-table, read here). It is
 * filtered by FOOTPRINT_FILTER, set up as CvPcb's list box does (KiCad patch 0064). The assignments
 * are applied the way CvPcb hands them to eeschema (NETLIST::FormatCvpcbNetlist() into
 * SCH_EDITOR_CONTROL::AssignFootprints(), patches 0065/0066): one op group on the schematic.
 */

#ifndef SHAREDCOPPER_CVPCB_H
#define SHAREDCOPPER_CVPCB_H

#include <string>

namespace SHAREDCOPPER
{
/// FOOTPRINT_INFO_IMPL::load()'s fields for every footprint of one library folder (@a aLibDir, a
/// .pretty), read with KiCad's reader: {"ok", "footprints": [[name, description, keywords,
/// numberedPadCount], ...]} in KiCad's footprint order, or {"ok": false, "error"}.
std::string FootprintInfoRows( const std::string& aLibDir );

/// The official libraries' footprint info, as fp-info.json has it ({"version", "footprints":
/// [[library, name, description, keywords, numberedPadCount], ...]}). Kept for every schematic.
/// {"ok", "count"}.
std::string CvpcbSetFootprintInfo( const std::string& aJson );

/// CvPcb's symbol list for the schematic (re-read on each call; it also rebuilds the footprint list
/// with the project's own libraries): {"ok", "symbols": [{"ref", "value", "fpid", "filters": [...],
/// "pinCount", "known": bool (the footprint list has fpid)}], "libraries": [{"nickname", "project"}],
/// "footprints": n} or the netlist's error ({"ok": false, "error", "annotation"? |
/// "duplicateSheetNames"?}, KiCad's "Assigning footprints requires a fully annotated schematic.").
/// @a aAllowDuplicateSheetNames is the answer to KiCad's duplicate sheet names question.
std::string CvpcbSymbols( int aSch, const std::string& aLibRoot, bool aAllowDuplicateSheetNames );

/// The footprint list for a symbol, as CvPcb's list box filters it: request {"ref"? (the symbol;
/// none: no symbol criteria), "filters": {"fpFilters", "pinCount", "library"} (CvPcb's toggles),
/// "library" (the selected library), "pattern" (the search text), "limit"?}. {"ok", "total",
/// "footprints": [[library, name, numberedPadCount, description], ...] (the first "limit")}.
std::string CvpcbFootprints( int aSch, const std::string& aRequestJson );

/// Apply assignments as CvPcb's Apply does: request {"assignments": [{"ref", "fpid"}]} (an empty
/// fpid removes the assignment); every other symbol keeps its footprint. One op group:
/// {"ok", "ops", "changed": n}.
std::string CvpcbAssign( int aSch, const std::string& aRequestJson );

/// The library folder of a footprint library for this schematic's project (its own table first).
std::string CvpcbLibraryDir( int aSch, const std::string& aLibRoot, const std::string& aNickname );

/// The project's own footprint libraries, for the board's footprint chooser and Change Footprint
/// (pcbnew's project table): {"ok", "libs": [{"nickname", "uri" (as the table writes it), "error"?
/// (missing or unreadable), "footprints": [[name, description, keywords, numberedPadCount, kind
/// ("smd" | "tht" | "mixed" | "")], ...]}]}, in the table's nickname order. Each hides the official
/// library of the same nickname, as KiCad's project table hides a global row.
std::string ProjectFootprintCatalog( int aSch, const std::string& aLibRoot );
} // namespace SHAREDCOPPER

#endif
