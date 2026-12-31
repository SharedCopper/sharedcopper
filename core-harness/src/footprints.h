/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper footprints from libraries (plans/prototype.md, M4 increment 3): KiCad's official footprint
 * libraries, fetched one library at a time into the core's virtual filesystem by the web app
 * (<root>/<Library>.pretty/<footprint>.kicad_mod, the layout of KiCad's global library table with
 * KICAD10_FOOTPRINT_DIR = <root>), loaded with KiCad's own s-expression reader. Placing a footprint
 * and changing or updating footprints from libraries are capturing commits (collaboration ops carry
 * the footprint's whole state, so collaborators need no library).
 */

#ifndef SHAREDCOPPER_FOOTPRINTS_H
#define SHAREDCOPPER_FOOTPRINTS_H

#include <memory>
#include <string>

#include <math/vector2d.h>
#include <wx/string.h>

class FOOTPRINT;

namespace SHAREDCOPPER
{
/// KiCad's s-expression reader on one library directory (@a aLibDir, a .pretty folder): the footprint
/// as the library has it, or nullptr with @a aError set.
std::unique_ptr<FOOTPRINT> LoadLibraryFootprint( const std::string& aLibDir, const std::string& aName, std::string* aError );

/// A library footprint for the chooser's preview: {"ok", "lib", "name", "descr", "tags", "pads",
/// "bbox": [x, y, w, h] (around its origin, nm), "layers": {"copper"|"silk"|"fab"|"courtyard"|
/// "back"|"hole": [[x0, y0, x1, y1, ...] polygon outlines]}}. @a aLibDir is the .pretty directory.
std::string FootprintPreview( const std::string& aLibDir, const std::string& aName );

/// The same of a footprint at hand (without "lib" and "name").
std::string FootprintShapes( FOOTPRINT& aFootprint );

/// Put a new footprint on the board at @a aAt, with EditAddFootprint()'s "side" and "rotation": its answer.
std::string PlaceNewFootprint( int aBoard, std::unique_ptr<FOOTPRINT> aFootprint, const VECTOR2I& aAt,
                               const std::string& aOptsJson, const wxString& aMessage );

/// pcbnew's Compare Footprint with Library for the footprint @a aKiid: {"ok", "reference", "lib", "name", "placed": it as
/// FootprintPreview() has one, turned and flipped back, "library": what the page has to fetch first (LibNeed()), "missing"?:
/// why there is nothing to compare it with, "same", "differences": [{"severity", "text"}] (KiCad's words), "saved": the
/// library's, as "placed"}. @a aSch: the project's open schematic, whose library tables count, or 0.
std::string CompareFootprint( int aBoard, int aSch, const std::string& aKiid, const std::string& aLibRoot );

/// The library footprints that the board's footprints are (pcbnew's Export Footprints): {"selected"? (ids: only these)}.
/// {"ok", "parts": [{"name", "from": [library ids], "count", "changed": [references of the ones that differ from "text"],
/// "text"}], "unnamed": the footprints without a name}. They have what a library's footprint has: no reference, value,
/// or fields of a part on the board, and the 3D models the board keeps for them.
std::string BoardLibraryParts( int aBoard, const std::string& aJson );

/// Give the board's footprints other library ids, and nothing else: {"links": [{"from", "to"}], "selected"?}. {"ok", "ops",
/// "count"}.
std::string BoardLinkParts( int aBoard, const std::string& aJson );

/// Place a library footprint at (@a aX, @a aY), as pcbnew's Add Footprint: JSON options
/// {"lib": nickname, "side": "front"|"back", "rotation": degrees}. Returns {"ok", "ops", "kiid"}.
std::string EditAddFootprint( int aBoard, const std::string& aLibDir, const std::string& aName, double aX,
                              double aY, const std::string& aOptsJson );

/// pcbnew's Change Footprints / Update Footprints (KiCad's footprint_exchange.h): every footprint
/// the request names, in one commit (one op group, one undo step). @a aLibRoot holds the
/// libraries as <root>/<nickname>.pretty. Request JSON:
///   {"mode": "change" (default) | "update",
///    "exchanges": [{"ref" | "kiid", "libId": "Lib:Name" (change)}]          an explicit list, or
///    "match": {"by": "all" (update) | "selected" | "reference" | "value" | "libId",
///              "spec": pattern or lib id, "current": kiid}, "libId": "Lib:Name" (change)
///    "options": {matchPadPositions, removeExtraTexts, resetTextLayers, resetTextEffects,
///                resetTextPositions, resetTextContent, resetFabricationAttrs,
///                resetClearanceOverrides, reset3DModels, resetTransform}   (each optional; the
///                default is the dialog's initial value for the mode),
///    "sch": the project's schematic open in this core (optional): its footprint library table
///           is searched first, as pcbnew's project table (project_libs.h LIBRARY_SOURCE)}
/// All or nothing: an unknown or ambiguous footprint or a missing library footprint changes
/// nothing. Returns {"ok", "ops", "mode", "options" (as used), "results": [{"ref", "kiid", "from",
/// "to", "message" (the dialog's report line), "severity", "updated", "shifted", "padChanges",
/// "before", "after" (FootprintInfo of the old and the new footprint)}]}.
std::string EditExchangeFootprints( int aBoard, const std::string& aLibRoot, const std::string& aRequestJson );

/// A board footprint (by KIID or reference) in detail, for checks: library id, placement, side,
/// fields and texts (footprint-relative), pads with nets and zone connections, overrides; "null"
/// if there is none.
std::string FootprintInfo( int aBoard, const std::string& aKiidOrRef );

/// The library a board footprint came from: {"lib", "name"} of its LIB_ID ("null" if absent).
std::string FootprintLibId( int aBoard, const std::string& aKiid );

/// Copy Courtyard to Edge.Cuts (M11 c5c, a board outline from courtyards; pcbnew has no such command): copies of the courtyard shapes
/// (F.Courtyard and B.Courtyard) of the footprints named, request {"kiids": [footprint KIIDs]}, as board shapes
/// on Edge.Cuts with the board's Edge.Cuts line width, unfilled and unlocked. One commit. {"ok", "ops", "count"};
/// an error if none of the footprints has a courtyard shape.
std::string BoardOutlineFromCourtyards( int aBoard, const std::string& aRequestJson );
} // namespace SHAREDCOPPER

#endif
