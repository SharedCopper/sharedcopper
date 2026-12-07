/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb: kicad-cli's board exports in the core (M11 g), for the server's fabrication-output jobs.
 *
 * kicad-cli's own `pcb export <command>` objects (kicad/cli/command_pcb_export_*.cpp) read the options, with
 * their names, defaults, choices and refusals, and fill the job as kicad-cli does; the job reaches the headless
 * pcbnew kiface (KIWAY::ProcessJob), which runs it with KiCad's own export code (KiCad patch 0081:
 * PCB_EXPORT_JOBS, moved unchanged out of PCBNEW_JOBS_HANDLER) on the loaded board, into a scratch folder whose
 * files come back as data. A job may change the board it runs on as kicad-cli's does (a refill with
 * check-zones, a variant, text variables from define-var): run it on a copy (the server's job worker loads a
 * snapshot for each).
 */

#ifndef KICADWEB_PCB_EXPORTS_H
#define KICADWEB_PCB_EXPORTS_H

#include <string>

class JOB;
class PROGRESS_REPORTER;
class REPORTER;

namespace KICADWEB
{
/// The `kicad-cli pcb export` commands the core runs: gerbers, gerber, drill, pos, ipc2581, odb, ipcd356, gencad,
/// hyperlynx, svg, dxf, pdf, ps, png, stats, stackup (and hpgl, refused as kicad-cli refuses it), and `kicad-cli
/// pcb render` as "render" (the 3D raytracer, writing render.png; its models come from the host's scenes:
/// model_scenes.h). kicad-cli's parser takes a value starting with "-" for an option: give angles as 0-360.
/// @param aOptionsJson kicad-cli's options by their long names, without the dashes: a switch as true (false or
///        absent: off), a value as a string or number, a repeated option (variant) as an array of strings,
///        define-var as an object {"NAME": "value"}. The board is the input and the output is a scratch folder,
///        so "input" and "output" are not options.
/// @return JSON {"ok", "exitCode", "report": [{"severity", "text"}], "error"? (kicad-cli's refusal of the
///         options), "files": [{"name" (relative path), "data" (base64)}]} (every file the job wrote, by path)
std::string PcbExportJob( int aBoard, const std::string& aCommand, const std::string& aOptionsJson );

/// The headless pcbnew kiface's HandleJob(): a job kicad-cli's command sent through KIWAY::ProcessJob, run on
/// the board of the PcbExportJob() call in progress.
int RunPcbJob( JOB* aJob, REPORTER* aReporter, PROGRESS_REPORTER* aProgressReporter );
} // namespace KICADWEB

#endif
