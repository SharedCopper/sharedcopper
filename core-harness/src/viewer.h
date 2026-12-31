/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper board viewer: KiCad's own VIEW + PCB_PAINTER drawing a loaded board through a GAL that
 * renders into a memory buffer (no window, no wx canvas). The browser Worker copies the buffer into
 * an OffscreenCanvas. One viewer per (board, canvas); all calls on the thread that owns the core.
 *
 * Coordinates: "screen" is canvas pixels, origin top left; "world" is board nanometres.
 */

#ifndef SHAREDCOPPER_VIEWER_H
#define SHAREDCOPPER_VIEWER_H

#include <cstdint>
#include <set>
#include <string>
#include <vector>

class BOARD_ITEM;
class FOOTPRINT;

namespace SHAREDCOPPER
{
/// Create a viewer of the board behind @a aBoardHandle, @a aWidth x @a aHeight pixels, zoomed to
/// fit. @return a viewer handle > 0, or 0 if there is no such board.
int ViewerCreate( int aBoardHandle, int aWidth, int aHeight );

/// Create a viewer that draws with KiCad's GPU canvas (GAL_MODERN on WebGPU) straight into the page's
/// canvas registered as Module.sharedCopperGpu.canvases[@a aCanvasKey] (RhiCreateWebGpuDevice()), the
/// page having created the GPUDevice first. @return a viewer handle > 0, or 0 if there is no such
/// board or the GPU canvas cannot be made (ViewerGpuError() says why); the board's other viewers
/// are left alone then, so the caller can fall back to ViewerCreate().
int ViewerCreateGpu( int aBoardHandle, int aWidth, int aHeight, int aCanvasKey );

/// Why the last ViewerCreateGpu() failed, or "".
std::string ViewerGpuError();

/// "cairo", "webgpu", or "webgpu-lost" once the GPU canvas's device is lost (it draws nothing more;
/// the host falls back to a Cairo viewer).
std::string ViewerBackend( int aViewer );

void ViewerFree( int aViewer );

/// Free every viewer of a board (before the board itself goes).
void ViewerFreeAllOf( int aBoardHandle );

void ViewerResize( int aViewer, int aWidth, int aHeight );

/// Fit the board (all items; the page if the board is empty) into the canvas.
void ViewerZoomFit( int aViewer );

/// Move the view by a screen-space delta (drag by @a aDx, @a aDy pixels).
void ViewerPan( int aViewer, double aDx, double aDy );

/// Multiply the zoom by @a aFactor, keeping the world point under (@a aSx, @a aSy) in place.
void ViewerZoom( int aViewer, double aFactor, double aSx, double aSy );

/// Put world point (@a aX0, @a aY0) at the canvas's top-left corner at @a aNmPerPixel nanometres
/// per pixel (the mapping kicad-cli's PNG plotter uses at scale 1: nm/px = 25.4e6 / dpi).
void ViewerSetViewport( int aViewer, double aX0, double aY0, double aNmPerPixel );

/// JSON: {"centerX","centerY","scale","nmPerPixel","width","height"}.
std::string ViewerCamera( int aViewer );

/// Draw a frame if anything changed (or always, with @a aForce). @return true if it drew. A GPU
/// viewer submits the frame to the GPU and presents it into its canvas, which shows it when the
/// calling task returns; it has no pixels to read here (ViewerPixels() is null).
bool ViewerRender( int aViewer, bool aForce );

/// The last frame: RGBA8, straight alpha, width*height*4 bytes, rows top to bottom.
const uint8_t* ViewerPixels( int aViewer );
int            ViewerWidth( int aViewer );
int            ViewerHeight( int aViewer );

/// JSON with the last frame's timings in ms: {"total","update","draw","composite","convert"}.
std::string ViewerFrameStats( int aViewer );

/// JSON array of the board's layers (stackup order) and the viewer's object toggles:
/// [{"id","name","canonical","kind":"copper|tech|user|object","color":"#rrggbbaa","visible","preview"}]
/// ("name" is the board's name for the layer, "canonical" KiCad's, e.g. "F.Cu"; "preview": whether
/// ViewerPreviewLayer can show it while hidden).
std::string ViewerLayers( int aViewer );

/// Show or hide a layer, as pcbnew's appearance panel: the view and the board's visibility (which
/// the selection tool reads). Ends a preview of that layer.
void ViewerSetLayerVisible( int aViewer, int aLayer, bool aVisible );

/// Draw a hidden layer faintly (the layer list's hover), or nothing with -1. Only the drawing
/// changes: the layer stays hidden for selection, and a layer that is shown, isolated or not
/// previewable (ViewerLayers' "preview") draws as before.
void ViewerPreviewLayer( int aViewer, int aLayer );

/// The item a click at the screen point would take first (KiCad's selection tool, selection.h:
/// SelectionCandidates()), as JSON (or "null"): {"type","uuid","class","layer","layerName","text",
/// "net","netName","ref","top","topType","topClass","bbox":[x,y,w,h]} ("top" is the top-level item:
/// the footprint of a pad or field, else the item).
std::string ViewerHitTest( int aViewer, double aSx, double aSy );

/// pcbnew's net highlight: {"nets": [net codes], "chain"?: with every net of the first one's net chain, "color"?: the
/// chain's}; none clears it. {"chain": the first one's net chain, or "", "nets"}.
std::string ViewerHighlightNet( int aViewer, const std::string& aJson );

/// The net highlight as drawn, and the nets left out of the ratsnest: {"enabled": bool,
/// "nets": [net codes], "hidden": [net codes]}.
std::string ViewerHighlight( int aViewer );

/// Options as JSON, every key optional:
///   "isolateLayer": <board layer id>  show only that layer's own geometry (copper: tracks, pads,
///                    vias and zones on it; no holes, net names, drawing sheet or ratsnest), for
///                    comparing against kicad-cli's single-layer plots; -1 restores the defaults
///   "background": "#rrggbb"            canvas colour
///   "theme": "dark" | "light" | "own:<id>"   color_themes.h (default "dark": KiCad's darkfield)
///   "drawingSheet": bool, "ratsnest": bool
///   "opacity": {"tracks", "vias", "pads", "zones", "images", "shapes": 0..1}   pcbnew's object opacities
///   "highContrast": "normal" | "dimmed" | "hidden"   inactive layers (pcbnew's high contrast mode)
///   "ratsnestMode": "all" | "visible" | "selected"   ratsnest on all layers, the visible ones only, or only of what
///                    is selected
///   "snap": {"pads", "tracks", "graphics", "allLayers", "guides": bool}   what moves and drawing snap to besides the
///                    grid (pcbnew's magnetic options), and alignment guides
///   "hiddenNets": [net names]                        nets left out of the ratsnest (Hide Net in Ratsnest)
///   "netColorMode": "all" | "ratsnest" | "off"       where the nets' and net classes' colors show (pcbnew's
///                    Net colors: copper and ratsnest, the ratsnest only (the default, as pcbnew's), nowhere).
///                    The colors are the project's (project_pieces.h "net-settings": "net_colors" and each
///                    class's "pcb_color"), loaded when the viewer is made and whenever they change
void ViewerConfigure( int aViewer, const std::string& aJson );

/// After a commit on the board: refresh the ratsnest item on every viewer of the board and select
/// replaced items again (commits move items in the view themselves, through the session's tool
/// manager).
void ViewerAfterCommit( int aBoardHandle );

/// Draw @a aItems again (VIEW::Update() with KiCad's @a aFlags) on every viewer of the board.
void ViewerUpdateItems( int aBoardHandle, const std::vector<BOARD_ITEM*>& aItems, int aFlags );

/// A footprint put on a footprint library's board (fp_library.h), drawn on every viewer of it.
void ViewerAddFootprint( int aBoardHandle, FOOTPRINT* aFootprint );

/// The board's project settings changed (project_pieces.h): every viewer of it loads the nets' colors again and
/// draws every item again.
void ViewerProjectSettingsChanged( int aBoardHandle );

/// Drawing sheet files changed (drawing_sheets.h): every board's viewers draw theirs again.
void ViewerDrawingSheetsChanged();

/// The board's local ratsnest (the lines of items being moved, CONNECTIVITY_DATA::GetLocalRatsnest)
/// changed: redraw it on every viewer of the board.
void ViewerLocalRatsnestChanged( int aBoardHandle );

/// Items of the board moved without a commit (a drag step): redraw what follows them on every viewer
/// of the board (the decoupling links).
void ViewerItemsMoved( int aBoardHandle );

/// A part drag highlights the nets of its pads (@a aNets; empty: nothing to highlight) on every
/// viewer of the board, as the router highlights the net it routes; null when the drag ends puts
/// back the highlight from before it.
void ViewerMoveHighlight( int aBoardHandle, const std::set<int>* aNets );

/// Grid (KiCad's GAL grid: what snapping and the router align to), nm: size, origin, whether
/// positions snap to it, whether it is drawn.
///
/// ViewerSetGridOverrides(): grids of their own for kinds of items (pcbnew's grid overrides, for every board of this
/// core): {"connected"|"wires"|"vias"|"text"|"graphics": [x, y] nm}; a kind left out has the grid above.
void ViewerSetGridOverrides( const std::string& aJson );
void ViewerSetGrid( int aViewer, double aSizeX, double aSizeY, double aOriginX, double aOriginY, bool aSnap,
                    bool aVisible );

/// JSON {"size":[x,y],"origin":[x,y],"snap","visible","activeLayer"}.
std::string ViewerGrid( int aViewer );

/// The active layer (pcbnew's SetActiveLayer for the canvas): drawn on top with what belongs to it.
void ViewerSetActiveLayer( int aViewer, int aLayer );

/// The history's visual diff (B1b) on this viewer's canvas, as KiCad's diff viewer draws one
/// (KICAD_DIFF::RenderSceneToOverlay with DIFF_COLOR_THEME's colours: green added, red removed, amber
/// changed, magenta conflict, as KiCad's diff canvas draws them): @a aJson {"added", "changed", "conflict",
/// "removed": [KIIDs]}. The viewer's board is the board after; @a aBefore is the board before: removed
/// items are drawn from it as ghosts (their KiCad shapes), and changed items' old shapes outlined.
/// @a aBefore 0 clears it. {"ok", "shapes", "bbox"?: [x, y, w, h]} (nm).
std::string ViewerShowDiff( int aViewer, int aBefore, const std::string& aJson );

/// The viewer showing a board (0 if none).
int ViewerOfBoard( int aBoardHandle );
} // namespace SHAREDCOPPER

#endif
