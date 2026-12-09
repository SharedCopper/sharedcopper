/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: other tools' boards (Altium, Eagle, CADSTAR, PADS, Allegro, ...) converted to KiCad
 * with KiCad's own importers, as `kicad-cli pcb import` does (import_board.cpp). Part of the importer
 * module (kicad-web-import) and the command line harness, not of the core the browsers load.
 */

#ifndef SHAREDCOPPER_IMPORT_BOARD_H
#define SHAREDCOPPER_IMPORT_BOARD_H

#include <string>

namespace SHAREDCOPPER
{
/**
 * `kicad-cli pcb import <input> -o <outDir>/<stem>.kicad_pcb --format <format> --report-format json`,
 * then the project file KiCad's editor keeps after an import (the imported net classes and design
 * settings). StartHeadless() first.
 *
 * @param aInput the other tool's file, a path.
 * @param aFormat "auto" or kicad-cli's --format value.
 * @param aOutDir an empty directory for the converted files.
 * @return JSON {"ok", "exitCode", "messages": [{"severity", "text"}], "report": kicad-cli's import
 *         report or null, "error"?, "files": [{"name", "data" (base64)}]}: the board, the project file,
 *         the design rules when the importer has them, and the footprint library it makes.
 */
std::string ImportBoard( const std::string& aInput, const std::string& aFormat, const std::string& aOutDir );
} // namespace SHAREDCOPPER

#endif
