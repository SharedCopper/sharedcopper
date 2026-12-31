/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper interactive router: KiCad's own push-and-shove router (PNS::ROUTER behind
 * PNS::TOOL_BASE and PNS_KICAD_IFACE) driven call by call from the web UI, instead of by
 * ROUTER_TOOL's coroutine event loop (plans/prototype.md, M4: approach (b)). Each call is one UI
 * event (pointer moved, click, key); the logic is ROUTER_TOOL's (pcbnew/router/router_tool.cpp:
 * performRouting, prepareInteractive, handleLayerSwitch, updateSizesAfterRouterEvent,
 * performDragging). The route is committed through a capturing BOARD_COMMIT, so it comes back as
 * collaboration ops.
 *
 * Needs a viewer on the board (the router snaps with the view's grid and draws its previews into
 * the view). Coordinates are board nanometres; @a aMods: 1 Shift, 2 Ctrl, 4 Alt.
 *
 * Every call returns JSON: {"ok", "error"?, "state": {...}, "ops"?: [...]}, where state is
 * {"routing", "dragging", "mode", "layer", "layerName", "net", "width", "widthSource", "clearance",
 *  "via": {"diameter", "drill"}, "placingVia", "end": [x, y], "failure"?,
 *  "preview": {"tracks": [{"layer", "width", "pts": [x0, y0, x1, y1, ...]}], "vias": [{"x", "y", "d"}]}}
 * and "ops" (when the call committed) are the captured ops of the whole interaction.
 */

#ifndef SHAREDCOPPER_ROUTER_H
#define SHAREDCOPPER_ROUTER_H

#include <string>

namespace SHAREDCOPPER
{
/// Start routing at a point (click with the route tool): from the item under it (pad, track, via)
/// or from empty space, on @a aLayer (a board copper layer; -1: the active layer) unless the start
/// item is not on that layer.
std::string RouterStart( int aBoard, double aX, double aY, int aLayer, int aMods );

/// The pointer moved: the head follows it (walkaround / shove / highlight collisions).
std::string RouterMove( int aBoard, double aX, double aY, int aMods );

/// Click while routing: fix the route up to here (a via being placed switches layer); finishing on
/// the target ends the route and commits it.
std::string RouterClick( int aBoard, double aX, double aY, int aMods );

/// End the route here and commit (double click, End).
std::string RouterFinish( int aBoard );

/// Abandon the route in progress (Escape): nothing is committed.
std::string RouterCancel( int aBoard );

/// Undo the last fixed segment (Backspace).
std::string RouterUndoSegment( int aBoard );

/// Route From Other End (Ctrl+E): commit what is placed and route on from the net's nearest
/// unrouted end, back to where the route was.
std::string RouterContinueFromEnd( int aBoard );

/// Attempt Finish (F): route on to the net's nearest unrouted end and finish there.
std::string RouterAttemptFinish( int aBoard );

/// Route Selected (pcbnew's Shift+X, Shift+E from the other end, Shift+F attempt finish): the
/// unrouted anchors of the items in @a aKiidsJson (footprints: their pads), one after another.
/// @a aKind 0 route, 1 from the other end, 2 attempt finish. Answers with the first route the user
/// takes (routing), or ops (finished routes; state.routeSelected: more to come), as Next does.
std::string RouterRouteSelected( int aBoard, const std::string& aKiidsJson, int aKind );

/// Route Selected's next anchor, after a route ended (or after ops were answered).
std::string RouterRouteSelectedNext( int aBoard );

/// Cancel Current Item: end this route as Esc would, the sequence goes on.
std::string RouterRouteSelectedSkip( int aBoard );

/// pcbnew's Optimize Selected Track(s): the whole line of each selected track made simpler. Its ops as one change, and
/// "optimized": {"lines", "pairs", "arcs", "locked"}: lines that changed, and tracks left out by reason.
std::string RouterOptimizeSelected( int aBoard, const std::string& aKiidsJson );

/// pcbnew's Spread Tracks, for the tracks given: from now (state.spread) RouterStart() is on the track they move away
/// from, RouterMove() goes along it, and RouterClick() makes the change. RouterCancel() ends it before or after the start.
std::string RouterSpreadTracks( int aBoard, const std::string& aKiidsJson );

/// Switch the route to another copper layer (a via goes in when routing has started), or, idle,
/// make it the active layer. @a aLayer: a board layer id, or -2 next / -3 previous copper layer.
std::string RouterSwitchLayer( int aBoard, int aLayer );

/// Place a via (V): through (0), blind/buried (1) or micro (2), to the other layer of the pair or
/// toward the nearest unrouted connection.
std::string RouterPlaceVia( int aBoard, int aViaType );

/// Place a microvia stack at the track's end, with Board Setup's preset @a aPreset (-1: the current one). Vias on top of
/// each other: the next click places them and the route goes on. A stepped stack: the route ends here ("ops"), and
/// "stack" ({x, y, from, to}: board layer ids) is pcbDrawTool()'s "handover" for "viaStack".
std::string RouterPlaceViaStack( int aBoard, int aPreset );

/// Swap the posture of the head's corner (/).
std::string RouterFlipPosture( int aBoard );

/// Settings, all optional: {"mode": "walkaround|shove|highlight", "trackWidthIndex", "viaSizeIndex",
/// "layerPair": [top, bottom], "freeAngle": bool, "activeLayer", and pcbnew's ways to pick sizes:
/// "autoWidth": bool (Automatically Select Track Width), "sizes": "connected|netclass" (Use Starting Track Width,
/// Use Net Class Values), "custom": {"track","via","drill"} nm (Custom Track/Via Size, checked as its dialog does),
/// "step": {"what": "trackWidth|viaSize", "increase": bool} (W / Shift+W, ' / \; a pair's size in diff pair
/// mode)}, "settings": {name: bool} (Interactive Router Settings; the names are RouterInfo()'s), and "spreadDistance"
/// (nm; 0: as close as the rules allow). Takes effect on a route in progress.
std::string RouterConfigure( int aBoard, const std::string& aJson );

/// The current state plus the choices: {"state", "trackWidths": [nm] (index 0: from the net class),
/// "trackWidthIndex", "viaSizes": [{"diameter","drill"}], "viaSizeIndex", "layerPair",
/// "copperLayers": [{"id","name"}], "activeLayer", "useConnectedWidth", "useCustom", "custom": {"track","via",
/// "drill"}, "settings", "spreadDistance"}.
std::string RouterInfo( int aBoard );

/// pcbnew's Break Track: the track or arc @a aKiid in two, at the point of it nearest to (aX, aY). Its ops.
std::string RouterBreakTrack( int aBoard, const std::string& aKiid, double aX, double aY, int aMods );

/// Drag existing tracks and vias with the router (KiCad's drag 45° / free angle): begin on the
/// track or via under the point, follow the pointer, end (commit, Ctrl: even with violations in
/// highlight mode) or cancel.
std::string RouterDragBegin( int aBoard, double aX, double aY, bool aFreeAngle, int aMods, const std::string& aKiidsJson );
std::string RouterDragMove( int aBoard, double aX, double aY, int aMods );
std::string RouterDragEnd( int aBoard, double aX, double aY, int aMods );
std::string RouterDragCancel( int aBoard );

/// The board's view is about to change (a viewer attached or freed): the router lets go of it.
void RouterViewChanged( int aBoard );
} // namespace SHAREDCOPPER

#endif
