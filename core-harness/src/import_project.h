/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: another tool's whole project (Altium, Eagle, DipTrace, EasyEDA, ...) converted to a KiCad project, as
 * KiCad's project manager imports one (kicad/import_proj.cpp), without its windows: the schematic first, then the board
 * with the schematic's references, net names, and libraries. A schematic or a board alone is converted the same way,
 * and a KiCad project from before KiCad 6 is brought up to date (import_kicad.h). Part of the importer module and the
 * command line harness.
 */

#ifndef SHAREDCOPPER_IMPORT_PROJECT_H
#define SHAREDCOPPER_IMPORT_PROJECT_H

#include <string>

namespace SHAREDCOPPER
{
/**
 * Convert the design in @p aInDir. StartHeadless() first.
 *
 * @param aInDir the other tool's files, in their folders as they were; a zip among them is opened, unless it is itself
 *        a design (EasyEDA).
 * @param aOptions JSON {"choice"?: the id of the design to convert, when there are several}.
 * @param aOutDir an empty directory for the KiCad project.
 * @return JSON {"ok", "error"?, "messages": [{"severity", "text"}], "choices"?: [{"id", "name", "files", "schematic",
 *         "board"}] (several designs: none converted, ask which), "name", "sources": the files converted, "unused": other
 *         designs' files left out, "schematic" and "board": null, or {"ok", "error"?, "report": kicad-cli's import report
 *         or null}, "files": [{"name", "data" (base64)}]}. "ok" when at least one of the two was converted.
 */
std::string ImportProject( const std::string& aInDir, const std::string& aOptions, const std::string& aOutDir );
} // namespace SHAREDCOPPER

#endif
