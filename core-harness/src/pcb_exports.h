/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: kicad-cli's board exports in the core (M11 g), for the server's fabrication-output jobs.
 *
 * kicad-cli's own `pcb export <command>` objects (kicad/cli/command_pcb_export_*.cpp) read the options, with
 * their names, defaults, choices and refusals, and fill the job as kicad-cli does; the job reaches the headless
 * pcbnew kiface (KIWAY::ProcessJob), which runs it with KiCad's own export code (KiCad patch 0081:
 * PCB_EXPORT_JOBS, moved unchanged out of PCBNEW_JOBS_HANDLER) on the loaded board, into a scratch folder whose
 * files come back as data. A job may change the board it runs on as kicad-cli's does (a refill with
 * check-zones, a variant, text variables from define-var): run it on a copy (the server's job worker loads a
 * snapshot for each).
 */

#ifndef SHAREDCOPPER_PCB_EXPORTS_H
#define SHAREDCOPPER_PCB_EXPORTS_H

#include <functional>
#include <memory>
#include <string>

class JOB;
class PCB_EXPORT_JOBS;
class PROGRESS_REPORTER;
class REPORTER;

namespace CLI
{
class COMMAND;
}

namespace SHAREDCOPPER
{
/// The `kicad-cli pcb export` commands the core runs: gerbers, gerber, drill, pos, ipc2581, odb, ipcd356, gencad,
/// hyperlynx, svg, dxf, pdf, ps, png, stats, stackup (and hpgl, refused as kicad-cli refuses it), and `kicad-cli
/// pcb render` as "render" (the 3D raytracer, writing render.png; its models come from the host's scenes:
/// model_scenes.h). kicad-cli's parser takes a value starting with "-" for an option: give angles as 0-360.
/// Three more are pcbnew's File > Export: specctra (the DSN for an external autorouter), footprint-report (.rpt,
/// "units": mm or in) and footprint-associations (.cmp).
/// @param aOptionsJson kicad-cli's options by their long names, without the dashes: a switch as true (false or
///        absent: off), a value as a string or number, a repeated option (variant) as an array of strings,
///        define-var as an object {"NAME": "value"}. The board is the input and the output is a scratch folder,
///        so "input" and "output" are not options.
/// @return JSON {"ok", "exitCode", "report": [{"severity", "text"}], "error"? (kicad-cli's refusal of the
///         options), "files": [{"name" (relative path), "data" (base64)}]} (every file the job wrote, by path)
std::string PcbExportJob( int aBoard, const std::string& aCommand, const std::string& aOptionsJson );

/// A job of a KiCad jobset (`.kicad_jobset`) on the board: {"type", "settings"} as the file has them, and "libRoot" (as
/// PcbDrcRun() takes it) for a DRC, which compares with the schematic @a aSch (0: none). Its files have the names that
/// they have in the jobset's output folder.
/// @return as PcbExportJob(); "exitCode" 5 is a check that found something, when that shall fail the job
std::string PcbJobsetJob( int aBoard, int aSch, const std::string& aJson );

/// PcbExportJob()'s @a aCommand with its options as a jobset has them: {"ok", "type", "settings"}, or with "error".
std::string PcbJobsetSettings( int aBoard, const std::string& aCommand, const std::string& aOptionsJson );

/// The headless pcbnew kiface's HandleJob(): a job kicad-cli's command sent through KIWAY::ProcessJob, run on
/// the board of the PcbExportJob() call in progress.
int RunPcbJob( JOB* aJob, REPORTER* aReporter, PROGRESS_REPORTER* aProgressReporter );

/// Adds a warning to what the PcbExportJob() call in progress reports, if there is one
void WarnPcbExport( const std::string& aText );

/// An export a build adds to PcbExportJob()'s, from a static object of its own: kicad-web-core-mcad's 3D model
/// exports (pcb_exports_3d.cpp: step, stpz, stl, glb, vrml, idf, and the others), which need OpenCASCADE, so the browsers'
/// core leaves them out. kicad-cli's command by its name, and the PCB_EXPORT_JOBS function that runs its job, by
/// the job's type.
void AddPcbExport( const std::string& aCommand, std::function<std::unique_ptr<CLI::COMMAND>()> aMake,
                   const std::string& aJobType, int ( PCB_EXPORT_JOBS::*aRun )( JOB* ) );
} // namespace SHAREDCOPPER

#endif
