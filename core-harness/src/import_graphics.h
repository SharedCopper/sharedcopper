/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's Import Graphics, the file half (DIALOG_IMPORT_GRAPHICS with its
 * GRAPHICS_IMPORTER_PCBNEW and common/import_gfx's DXF, SVG, and image plugins): what the dialog reads from
 * the file, and the items TransferDataFromWindow() makes of it. Part of the importer module
 * (kicad-web-import) and the command line harness, not of the core the browsers load: the core
 * places the items (pcb_drawing.h's "importGraphics" tool, KiCad's DRAWING_TOOL IMPORT_RUN).
 */

#ifndef SHAREDCOPPER_IMPORT_GRAPHICS_H
#define SHAREDCOPPER_IMPORT_GRAPHICS_H

#include "image_preview.h"

#include <string>

namespace SHAREDCOPPER
{
/**
 * What DIALOG_IMPORT_GRAPHICS shows of a file once it is chosen (loadSourceFile(),
 * onFilenameChanged()). StartHeadless() first.
 *
 * @param aPath the file (its extension picks the plugin).
 * @param aSettingsJson {"dxfUnits": the DXF default units' index in "units", "permitted": the layer
 *        ids a DXF layer may map to (the board's enabled layers)}.
 * @return JSON {"ok", "error"?, "kind": "dxf" | "svg" | "image", "width", "height": the source's size in mm
 *         (0 when the file has no geometry), "units": the DXF default units' choices,
 *         "sourceLayers": a DXF file's layers [{"name", "auto": the layer DIALOG_MAP_LAYERS maps it to
 *         at first, or -1}]}.
 */
std::string GraphicsInfo( const std::string& aPath, const std::string& aSettingsJson );

/**
 * An image as the dialog previews it (updatePreview()). Of the image GraphicsInfo() read last, as the dialog keeps
 * its m_previewSource.
 *
 * @param aSettingsJson image_preview.h's.
 */
IMAGE_PREVIEW GraphicsPreview( const std::string& aSettingsJson );

/**
 * DIALOG_IMPORT_GRAPHICS::TransferDataFromWindow(): the file's items, as pcbnew makes them.
 *
 * @param aSettingsJson {"target": "board" (footprints too) | "schematic" | "symbol" |
 *        "drawing-sheet", "group" (a schematic's: two or more items in one), "dxfUnits", "lineWidth" (nm, the DXF default line width), "scale", "scaleY" (an image's
 *        own, where its height / width ratio isn't kept), "threshold" and "invert" (an image's), "x", "y" (nm, Place
 *        at), "origin": [x, y] (nm, the From: choice's point), "layerMode": "current" | "single" | "map", "layer" (the
 *        current or chosen layer), "layerMap": {DXF layer: layer id}}.
 * @return JSON {"ok", "error"?, "count", "text": the items as pcbnew's clipboard (absolute
 *         coordinates), "warnings": the importer's messages}.
 */
std::string ImportGraphics( const std::string& aPath, const std::string& aSettingsJson );
} // namespace SHAREDCOPPER

#endif
