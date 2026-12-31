/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper schematic viewer: eeschema's own SCH_VIEW + SCH_PAINTER drawing one sheet of a loaded
 * schematic (schematic.h) through the same GALs as the board viewer (viewer.h): KiCad's Cairo GAL
 * into a pixel buffer, or GAL_MODERN on WebGPU into the page's canvas. One viewer shows one sheet
 * path at a time, as eeschema's canvas shows the current sheet.
 *
 * Coordinates: "screen" is canvas pixels, origin top left; "world" is nanometres (the schematic's
 * own unit is 100 nm; the API converts, so the page's camera code is the board viewer's).
 * Sheet paths are KIID paths as text ("/" is the root sheet, "/<sheet uuid>/..." below it).
 */

#ifndef SHAREDCOPPER_SCH_VIEWER_H
#define SHAREDCOPPER_SCH_VIEWER_H

#include <cstdint>
#include <set>
#include <string>

class SCH_ITEM;
class SCH_SCREEN;

namespace SHAREDCOPPER
{
/// Viewer handles start here, so one handle space can serve both viewers (embind.cpp dispatches).
constexpr int SCH_VIEWER_FIRST_HANDLE = 1 << 20;

inline bool IsSchViewer( int aViewer )
{
    return aViewer >= SCH_VIEWER_FIRST_HANDLE;
}

/// A viewer of the schematic behind @a aSchHandle, @a aWidth x @a aHeight pixels, showing the root
/// sheet zoomed to fit. @a aCanvasKey > 0 draws with KiCad's GPU canvas on WebGPU (as
/// ViewerCreateGpu); 0 with Cairo. @return a handle, or 0 (SchViewerGpuError() says why for WebGPU).
int SchViewerCreate( int aSchHandle, int aWidth, int aHeight, int aCanvasKey );

std::string SchViewerGpuError();

/// "cairo", "webgpu", or "webgpu-lost".
std::string SchViewerBackend( int aViewer );

void SchViewerFree( int aViewer );

/// Free every viewer of a schematic (before the schematic itself goes).
void SchViewerFreeAllOf( int aSchHandle );

/// Edits (sch_collab.h): an item is about to leave its sheet file (and may be freed): out of the
/// schematic's viewer now. A commit is done:
/// viewers showing a touched sheet file show it again (dangling ends, junctions, references).
void SchViewerForgetItem( int aSchHandle, SCH_ITEM* aItem );
void SchViewerAfterEdit( int aSchHandle, const std::set<SCH_SCREEN*>& aTouched );

/// Something in the view moved (an interactive tool's step): draw the next frame.
void SchViewerRefresh( int aSchHandle );

/// The project's drawing settings changed (Schematic Setup, sch_setup.h; a project file op): the viewers
/// take them again (SCH_EDIT_FRAME::ApplyProjectFileSettings()) and redraw every item
/// (RefreshProjectSettings()).
void SchViewerSettingsChanged( int aSchHandle );

/// Drawing sheet files changed (drawing_sheets.h): every schematic's viewers draw theirs again.
void SchViewerDrawingSheetsChanged();

/// The decoupling links changed without a schematic edit (the project's board changed, or another
/// board was attached; sch_decoupling.h): the viewers draw them again.
void SchViewerDecouplingChanged( int aSchHandle );

void        SchViewerResize( int aViewer, int aWidth, int aHeight );
void        SchViewerZoomFit( int aViewer );
void        SchViewerPan( int aViewer, double aDx, double aDy );
void        SchViewerZoom( int aViewer, double aFactor, double aSx, double aSy );
void        SchViewerSetViewport( int aViewer, double aX0, double aY0, double aNmPerPixel );
std::string SchViewerCamera( int aViewer );
bool        SchViewerRender( int aViewer, bool aForce );
const uint8_t* SchViewerPixels( int aViewer );
std::string SchViewerFrameStats( int aViewer );

/// The schematic's sheets in eeschema's hierarchy order (page numbers), as JSON:
/// [{"path","name","file","page","depth","parent","symbols","pageMils":[w,h]}] ("name" is "" for the
/// root; "symbols" leaves out power symbols).
std::string SchSheets( int aSchHandle );

/// eeschema's grid, @a aNm: for shapes and images, that is. (Symbols, wires, and labels keep to 50 mil and text to 10, as
/// eeschema's own settings have it: its grid overrides.)
void SchViewerSetGrid( int aViewer, double aNm );

/// Show another sheet (its path from SchSheets), zoomed to fit; false if there is no such sheet.
bool SchViewerShowSheet( int aViewer, const std::string& aPath );

/// History's changes drawn on the sheets (ViewerShowDiff's counterpart, viewer.h): @a aJson {"added", "changed",
/// "conflict", "removed": [KIIDs]}. The viewer's schematic is the one after; @a aBefore is the one before: what it
/// had and this one doesn't is drawn from it, under its mark. Kept for every sheet shown until @a aBefore 0 clears
/// it. {"ok", "shapes" (on the sheet shown), "bbox"?: [x, y, w, h] (nm)}.
std::string SchViewerShowDiff( int aViewer, int aBefore, const std::string& aJson );

/// The sheet shown: {"path","name","file","page"}.
std::string SchViewerSheet( int aViewer );

/// The item at a screen point, as JSON or "null": {"type","uuid","bbox":[x,y,w,h] (nm),
/// "net" (the connection a highlight there would take, as eeschema's highlight tool finds it, or ""),
/// "symbol": {"ref","value","libId","footprint","uuid","unit"} (for a symbol, its field or pin),
/// "pin": {"number","name","type"}, "text", "sheet": {"path","name","file"} (a sheet: what entering
/// it shows)}.
std::string SchViewerHitTest( int aViewer, double aSx, double aSy );

/// Highlight a net by name on the sheet shown (and on any sheet shown later), as eeschema's
/// net highlight; "" clears it. {"chain": the net chain it is in, or ""}.
std::string SchViewerHighlightNet( int aViewer, const std::string& aNet );

/// Highlight the net chain that @a aJson names (SchNetChainOf()) instead: all of its nets, its two ends ringed.
/// {"ok", "nets": [names], "color"?, "ends": [{"sheet", "bbox"} of each end's pin]}.
std::string SchViewerHighlightChain( int aViewer, const std::string& aJson );

/// {"net": the highlighted net or ""}.
std::string SchViewerHighlight( int aViewer );

/// Where symbols with these references are: [{"ref","uuid","path","unit","bbox":[x,y,w,h]}],
/// one per placed unit, in hierarchy order. @a aRefsJson: ["R1", ...].
std::string SchFindSymbols( int aSchHandle, const std::string& aRefsJson );

/// The sheets a net is drawn on, in hierarchy order: {"net","sheets":[paths]} (none if the
/// schematic has no such net; for cross-probing a board net to the schematic).
std::string SchNetSheets( int aSchHandle, const std::string& aNet );

/// Options as JSON, every key optional:
///   "print": bool          as kicad-cli's plots (eeschema's printing mode: no page limits, dangling
///                          ends, selection shadows or alternate pin icons), for the plot comparison
///   "background": "#rrggbb", "drawingSheet": bool, "antialias": "none" | "fast" | "good"
///   "theme": "light" | "dark" | "own:<id>"   color_themes.h (default "light": KiCad's brightfield)
///   "decoupling": bool     the decoupling links overlay (sch_decoupling.h; on by default)
///   "hiddenPins", "hiddenFields": bool   draw what is hidden, faded (off by default; every schematic open here)
///   "directiveLabels", "pinAltIcons", "simExclusions", "ercErrors", "ercWarnings": bool   (on by default) and
///   "ercExclusions": bool (off by default)   eeschema's other View choices (every schematic open here)
void SchViewerConfigure( int aViewer, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
