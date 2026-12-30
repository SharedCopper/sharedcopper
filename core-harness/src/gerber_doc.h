/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper Gerber viewer: the open files (kicad-web-gerber, gerber_embind.cpp), on KiCad's gerbview readers.
 *
 * A module has one set of files, as KiCad has: gerbview keeps its images in one global list. A layer stays in its
 * slot of that list for as long as it is open, and its place among the others is kept here, so that moving one
 * changes only the drawing order (gerber_viewer.cpp).
 *
 * Lengths are nanometres and y points down, as in the other viewers. Json is described where it's made.
 */

#ifndef SHAREDCOPPER_GERBER_DOC_H
#define SHAREDCOPPER_GERBER_DOC_H

#include <gal/color4d.h>
#include <geometry/shape_poly_set.h>
#include <math/box2.h>

#include <nlohmann/json_fwd.hpp>

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

class GERBER_DRAW_ITEM;
class GERBER_FILE_IMAGE;

namespace SHAREDCOPPER
{
/// gerbview's unit (gerbIUScale: 10 nm) in nanometres
constexpr double GERBER_NM_PER_IU = 10.0;

struct OPEN_LAYER
{
    int                id = 0;            ///< never used again, also after the layer is closed
    int                slot = 0;          ///< its place in KiCad's list (GERBER_DRAW_LAYER( slot ))
    GERBER_FILE_IMAGE* image = nullptr;   ///< KiCad's list owns it

    std::string name;      ///< the file's name; in an archive, its path there
    std::string archive;   ///< the archive's name, or ""
    std::string path;      ///< the file in the module's file system
    bool        excellon = false;

    /// What a drill file leaves for KiCad's reader to assume (EXCELLON_DEFAULTS): some of "units", "zeros", "digits"
    std::vector<std::string> assumed;

    /// What the file says it is: X2's file function ("Copper", "L1", "Top"), from the file or the job file
    std::vector<std::string> function;

    /// The board layer it holds (a PCB_LAYER_ID), UNDEFINED_LAYER for holes (as KiCad's export to a board has it),
    /// or UNSELECTED_LAYER when nothing says
    int boardLayer = 0;

    bool           visible = true;
    KIGFX::COLOR4D color;                ///< the color someone chose, or COLOR4D::UNSPECIFIED
    int            palette = -1;         ///< which of gerbview's colors it has when its board layer has none for it
    double         offsetX = 0;          ///< nm
    double         offsetY = 0;
    double         rotation = 0;         ///< degrees, counterclockwise

    std::vector<std::string> messages;   ///< the reader's
};

/// What draws the layers
struct GERBER_OBSERVER
{
    virtual ~GERBER_OBSERVER() = default;
    virtual void LayerAdded( OPEN_LAYER& aLayer ) = 0;
    virtual void LayerRemoving( OPEN_LAYER& aLayer ) = 0;
    virtual void LayerPlaced( OPEN_LAYER& aLayer ) = 0;      ///< moved or turned on the canvas
    virtual void LayerLooksChanged( OPEN_LAYER& aLayer ) = 0;   ///< visibility or color
    virtual void OrderChanged() = 0;
};

void SetGerberObserver( GERBER_OBSERVER* aObserver );

/// The open layers, the one drawn on top first.
const std::vector<std::unique_ptr<OPEN_LAYER>>& GerberLayers();
OPEN_LAYER* GerberLayer( int aId );
OPEN_LAYER* GerberLayerOfSlot( int aSlot );

/// The color a layer is drawn with on a light or dark canvas.
KIGFX::COLOR4D GerberLayerColor( const OPEN_LAYER& aLayer, const std::string& aTheme );

/// An item as a polygon where it's drawn (KiCad's ConvertGerberToPolySet(), for one item).
SHAPE_POLY_SET GerberItemPolygon( GERBER_DRAW_ITEM* aItem );

/// {"layer": id, "index": the item's place in its file, "shape": "line" | "arc" | "circle" | "region" | "flash",
///  "clear": bool, "bbox": [x, y, w, h], "at": [x, y] (a flash), "start", "end", "width", "length" (a line or an arc),
///  "center", "radius" (an arc or circle), "dcode", "aperture": {…} (see GerberLists()), "function", "net",
///  "component", "pad", "pinFunction"}
nlohmann::json GerberItemJson( const OPEN_LAYER& aLayer, int aIndex );

/// Whether an item is what a highlight asks for: {"net": name} | {"component": ref} | {"function": aperture function} |
/// {"layer": id, "dcode": number}
bool GerberItemMatches( const OPEN_LAYER& aLayer, GERBER_DRAW_ITEM* aItem, const nlohmann::json& aHighlight );

/// Read a file: a Gerber, a drill file (Excellon), a job file, or a zip of them. A layer with the same name (from the
/// same archive) is read again, and keeps its place, color, and visibility.
/// {"opened": [layer ids], "replaced": [layer ids], "messages": [{"file", "kind", "text"?}]}; kinds: "no-room" (128
/// layers are open), "job" (a job file was read), "job-old" (one in the outdated format), "job-bad", "unknown" (neither
/// Gerber nor drill data), "unreadable", "zip-bad", "memory".
/// @a aOptions: {"drill": {"mm": bool, "leadingZeros": bool, "integer": n, "mantissa": n}} for drill files that don't
/// say their format.
std::string GerberOpen( const std::string& aName, const std::vector<uint8_t>& aData, const std::string& aOptions );

/// Read a drill file again with another format ("drill", as above): {"ok"}.
std::string GerberReread( int aLayer, const std::string& aOptions );

/// [{"id", "name", "archive", "drill": bool, "function": [strings], "boardLayer": "F.Cu" | "holes" | null, "visible",
///   "color": "#rrggbb", "alpha", "ownColor": bool, "offset": [x, y], "rotation", "items", "clear": bool (it has clear
///   items), "bbox": [x, y, w, h] | null, "x2": bool, "mm": bool, "format": [integer, mantissa], "md5"?, "part"?,
///   "polarity"?: "negative", "messages": [strings], "missingApertures"?: "some" | "all"}], on top first
std::string GerberLayersJson( const std::string& aTheme );

/// The job file's: {"name", "revision", "size": [w, h] (nm), "copperLayers", "thickness" (nm), "finish",
/// "files": [{"name", "function", "open": bool}]}, or null
std::string GerberJobJson();

/// {"visible"?, "color"?: "#rrggbb" | null (its own again), "offset"?: [x, y], "rotation"?}
void GerberSetLayer( int aLayer, const std::string& aJson );

/// Move a layer to a place in the list (0 is on top).
void GerberMoveLayer( int aLayer, int aTo );
/// Order the layers from the top of the board to its bottom.
void GerberSortLayers();
void GerberCloseLayer( int aLayer );
void GerberCloseAll();

/// {"nets": [{"name", "items"}], "components": [...], "functions": [...],
///  "apertures": [{"layer", "dcode", "type": "circle" | "rect" | "oval" | "polygon" | "macro", "macro"?, "size": [x, y],
///  "hole"?: [x, y], "function", "items"}]}; a drill file's apertures are its tools
std::string GerberLists();

/// {"items", "apertures", "bbox", "area" (mm²)} as `kicad-cli gerber info --area` has them
std::string GerberInfo( int aLayer );

/// The layer as a PNG, drawn by KiCad's plotter as `kicad-cli gerber convert png` does: {"dpi", "width", "height",
/// "antialias", "foreground": "#rrggbb", "background": "#rrggbb" | null}. The file's path, or "".
std::string GerberPng( int aLayer, const std::string& aJson, std::string* aError );

/// Write the layers as a board: {"layers": {"<id>": "F.Cu" | "holes" | null}, "copperLayers": n}. The file's path, or "".
std::string GerberToBoard( const std::string& aJson, std::string* aError );
} // namespace SHAREDCOPPER

#endif
