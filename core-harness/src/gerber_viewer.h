/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper Gerber viewer: the canvas. KiCad's GERBVIEW_PAINTER draws the open layers (gerber_doc.h) through the
 * same two canvases as the board's viewer (viewer.h), with the same calls for the frame loop. There is one viewer at a
 * time: the files' items belong to it. Points and sizes are nanometres, y down.
 */

#ifndef SHAREDCOPPER_GERBER_VIEWER_H
#define SHAREDCOPPER_GERBER_VIEWER_H

#include <cstdint>
#include <string>

namespace SHAREDCOPPER
{
/// @a aCanvasKey > 0 draws with KiCad's GPU canvas on WebGPU (as ViewerCreateGpu); 0 with Cairo. @return a handle, or
/// 0 (GerberViewerGpuError() says why for WebGPU). The viewer before it goes, unless this one can't be made.
int         GerberViewerCreate( int aWidth, int aHeight, int aCanvasKey );
std::string GerberViewerGpuError();
std::string GerberViewerBackend( int aViewer );
void        GerberViewerFree( int aViewer );

void GerberViewerResize( int aViewer, int aWidth, int aHeight );
/// Fit the visible layers.
void GerberViewerZoomFit( int aViewer );
void GerberViewerPan( int aViewer, double aDx, double aDy );
void GerberViewerZoom( int aViewer, double aFactor, double aSx, double aSy );
void GerberViewerSetViewport( int aViewer, double aX0, double aY0, double aNmPerPixel );
/// viewer.h's, and "mirrored": bool
std::string    GerberViewerCamera( int aViewer );
bool           GerberViewerRender( int aViewer, bool aForce );
const uint8_t* GerberViewerPixels( int aViewer );
std::string    GerberViewerFrameStats( int aViewer );

/// How the layers are drawn, every key optional (gerbview's display options and layer settings):
///   "theme": "dark" | "light" | "own:<id>" (color_themes.h), "background": "#rrggbb", "antialias": "none" | "fast" | "good"
///   "fillFlashes", "fillLines", "fillRegions": bool   off: outlines only
///   "showClear": bool      draw what clear items take away, in a color of its own
///   "dcodes": bool         the D-code of each item, when it's large enough to read
///   "opacity": 0..1        of every layer (KiCad's forced opacity); 1: each layer's own
///   "xor": bool            layers drawn over each other cancel out
///   "flip": bool           seen from behind
///   "active": layer id | null   drawn on top
///   "inactive": "normal" | "dimmed" | "hidden"        the layers that aren't active
///   "highlight": {…} | null     GerberItemMatches()'; the rest is dimmed
void GerberViewerConfigure( int aViewer, const std::string& aJson );

/// The items at a point of the canvas, as GerberItemJson() has them: the layer drawn on top first, and in a layer the
/// smallest first. At most @a aMost.
std::string GerberViewerPick( int aViewer, double aSx, double aSy, int aMost );

/// Outline an item ("layer", "index" of GerberItemJson()), or nothing with layer 0.
void GerberViewerSelect( int aViewer, int aLayer, int aIndex );

/// The nearest point of what's drawn worth measuring from, within a few pixels of a point of the canvas:
/// {"at": [x, y], "kind": "center" | "end" | "corner" | "free", "layer"?, "index"?}
std::string GerberViewerSnap( int aViewer, double aSx, double aSy );

/// KiCad's ruler between two points: {"from": [x, y], "to": [x, y], "units": "mm" | "in" | "mils"}, or null for none.
/// Returns {"dx", "dy", "distance", "angle"} (nm and degrees; dy up), or null.
std::string GerberViewerMeasure( int aViewer, const std::string& aJson );

/// Show what differs between two layers instead of the layers: {"from": layer id, "to": layer id, "align": bool}, or
/// null for the layers again. Returns {"same", "added", "removed" (mm²), "addedPercent", "removedPercent",
/// "shift": [x, y] (nm, of "to")}, or null.
std::string GerberViewerCompare( int aViewer, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
