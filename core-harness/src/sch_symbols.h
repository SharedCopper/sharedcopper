/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: symbols from KiCad's libraries for the schematic (the symbol chooser's side of
 * eeschema). A library is a .kicad_symdir (KiCad 10's one file per symbol) or a .kicad_sym in the
 * core's filesystem, written there by the host (the browser fetches one library at a time from the
 * server's /symlib/, scripts/symlib/); KiCad's own s-expression library plugin reads it, and the
 * symbol is flattened (a derived symbol takes its parent's drawing) as eeschema loads it to place.
 * Placing it is the drawing tools' "symbol" tool (sch_drawing.h, KiCad's PlaceSymbol()).
 */

#ifndef SHAREDCOPPER_SCH_SYMBOLS_H
#define SHAREDCOPPER_SCH_SYMBOLS_H

#include <memory>
#include <string>

#include <math/box2.h>

class LIB_SYMBOL;

namespace SHAREDCOPPER
{
/// The flattened library symbol @a aName of the library @a aLib (its nickname) at @a aLibPath, or
/// null with *aError set. Cached by path and name until LibFilesChanged().
const LIB_SYMBOL* SchLibSymbol( const std::string& aLibPath, const std::string& aLib, const std::string& aName,
                                std::string* aError );

/// The library files changed: read them again.
void LibFilesChanged();

/// The project's and the user's own symbol libraries with their symbols, as LibFootprintCatalog()
/// (fp_catalog.h) gives footprints: "libs": [{"nickname", "scope", "uri", "hidden", "error"?, "symbols": [[name,
/// description, keywords, units, power]]}].
std::string LibSymbolCatalog( int aSch, const std::string& aLibRoot );

/// What the symbols of those libraries say about footprints, for the footprint editor's Find Symbols (KiCad's Footprint
/// Users): {"ok", "libs": [{"nickname", "hidden", "symbols": [[name, pins, [footprint filters], footprint field,
/// derived, [[pin map, the footprint it is for]]]]}]}. What a derived symbol leaves out is its parent's.
std::string LibSymbolUses( int aSch, const std::string& aLibRoot );

/// What the chooser shows of a symbol: {"ok", "lib", "name", "description", "keywords", "value",
/// "footprint", "datasheet", "units", "unitNames": [...], "bodyStyles", "bodyStyleNames": [...] (De
/// Morgan's "Standard" / "Alternate" or the symbol's own names), "power", "pins", "svg"} (the
/// unit and body style drawn by eeschema's SVG plotter, PlotSymbolToSVG()).
std::string SchLibSymbolPreview( const std::string& aLibPath, const std::string& aLib, const std::string& aName,
                                 int aUnit, int aBodyStyle );

/// A unit and body style of @a aSymbol as SchLibSymbolPreview() draws it, in @a aBox; and the box around it.
std::string SchSymbolSvg( const LIB_SYMBOL& aSymbol, int aUnit, int aBodyStyle, const BOX2I& aBox );
BOX2I       SchSymbolBox( const LIB_SYMBOL& aSymbol, int aUnit, int aBodyStyle );

/// Write a library bundle (scripts/symlib/: {"symbols": {"<name>": "<file text>"}}) as a
/// .kicad_symdir under @a aRoot: the path to load it from (hosts without a browser's fetch: the
/// CLI's edit script).
std::string SchWriteSymbolLibrary( const std::string& aRoot, const std::string& aLib, const std::string& aBundleJson );
} // namespace SHAREDCOPPER

#endif
