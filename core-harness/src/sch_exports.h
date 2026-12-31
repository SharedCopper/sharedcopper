/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: kicad-cli's schematic plots and netlist exports in the core (M10 f), for the server's export jobs.
 *
 * Each fills kicad-cli's job as its command does (CLI::SCH_EXPORT_PLOT_COMMAND::doPerform(),
 * CLI::SCH_EXPORT_NETLIST_COMMAND::doPerform(): the same option names and defaults) and runs KiCad's own job
 * (KiCad patch 0077: RunSchPlotJob(), RunSchNetlistJob(), moved unchanged out of EESCHEMA_JOBS_HANDLER) on the
 * loaded schematic, into scratch files that come back as data. The variant is put back after, as for the BOM
 * (sch_fields_table.h).
 */

#ifndef SHAREDCOPPER_SCH_EXPORTS_H
#define SHAREDCOPPER_SCH_EXPORTS_H

#include <string>

namespace SHAREDCOPPER
{
/// `kicad-cli sch export <format>`: {"format": "pdf"|"svg"|"dxf"|"ps"|"png", kicad-cli's options by their names
/// ("theme", "black-and-white", "exclude-drawing-sheet", "default-font", "draw-hop-over", "pages", "drawing-sheet",
/// "variant", "exclude-pdf-property-popups", "exclude-pdf-hierarchical-links", "exclude-pdf-metadata",
/// "no-background-color", "dpi", "no-antialias")} -> {"ok", "exitCode", "report", "files": [{"name", "data"
/// (base64)}]} (PDF: one file; the others one per sheet, as kicad-cli writes them into a folder).
std::string SchPlotJob( int aSch, const std::string& aOptionsJson );

/// `kicad-cli sch export netlist`: {"format": "kicadsexpr"|"kicadxml"|"cadstar"|"orcadpcb2"|"spice"|"spicemodel"|
/// "pads"|"allegro", "variant"} -> {"ok", "exitCode", "report", "name" (the netlist's file name), "text", "files":
/// [{"name" (relative path), "data" (base64)}] (every file written: Allegro's comes with a folder of devices)}.
std::string SchNetlistJob( int aSch, const std::string& aOptionsJson );

/// A job of a KiCad jobset (`.kicad_jobset`) on the schematic, as PcbJobsetJob() (pcb_exports.h): {"type", "settings"},
/// and for an ERC what SchErcRun() takes.
std::string SchJobsetJob( int aSch, const std::string& aJson );

/// An export's options as a jobset has them, as PcbJobsetSettings(): "plot" (SchPlotJob()), "netlist" (SchNetlistJob()),
/// or "bom" (sch_fields_table.h SchBomJob()).
std::string SchJobsetSettings( int aSch, const std::string& aKind, const std::string& aOptionsJson );
} // namespace SHAREDCOPPER

#endif
