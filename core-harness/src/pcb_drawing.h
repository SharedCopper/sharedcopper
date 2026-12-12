/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper board drawing tools: pcbnew's DRAWING_TOOL registered in the board's tool manager and
 * driven one UI event per call (KiCad patch 0094 gives its loops host steps: HostStart(),
 * HostEvent()). What a click draws, the angle snap and its Ctrl override, the grid and magnetic
 * snapping, the arc modes and tangent arcs, chained lines and Bezier curves, the line width steps,
 * the auto constraints a shape gets and when a shape is committed are pcbnew's.
 *
 * One tool runs at a time: "line" (Ctrl+Shift+L), "rectangle", "circle" (Ctrl+Shift+C),
 * "ellipse", "arc" (Ctrl+Shift+A), "ellipseArc", "bezier" (Ctrl+Shift+B), "polygon" (graphic
 * polygon, Ctrl+Shift+P), the length tuning tools "tuneSingle" (7), "tuneDiffPair" (8) and
 * "tuneSkew" (9) (PlaceTuningPattern(), with the board's GENERATOR_TOOL: hover a track, click where
 * the pattern starts, click where it ends), or "" (none: the selection tool). Shapes go on the
 * active layer (the viewer's, PcbDrawLayer()); a tuning pattern's first click makes its track's
 * layer the active one. Points are world coordinates in nm; modifier bits (aMods): 1 Shift
 * (no snapping to items), 2 Ctrl (off the grid, and pcbnew's angle snap override), 4 Alt.
 *
 * Every call returns {"ok", "tool", "inProgress" (a shape's first point is placed), "layer",
 * "layerName", "width" (the line width the next shape gets), "arcMode", "preview"?: {"lines":
 * [[[x, y], ...], ...]} (the shape or outline being drawn), "ops"? (what the call committed: one
 * op group, as collab.h's), "retract"? (true: "ops" undo this person's last group, as pcbnew's
 * Backspace after a committed line pops it from the undo list), "selection" (KIIDs: pcbnew selects
 * a drawn arc, rectangle, circle or curve), "error"?, "message"? (pcbnew's info bar warning: a
 * track inside another pattern, a pattern that needed no meanders)}, and while a tuning tool runs
 * "tuning": {"mode": "single"|"diffPair"|"skew", "picked"? (the track's KIID) and "net"?,
 * "settings" (the tool's dialog's: "targetLength" and "targetSkew" {min, opt, max} or null
 * (unconstrained), "spacing", "minAmplitude", "maxAmplitude" (nm), "cornerStyle" ("round"|
 * "chamfer"), "cornerRadius" (%), "singleSided", "overrideRules", "timeDomain"), "placing", and
 * while placing "length" (or "skew") and "target"? (nm; ps in the time domain), "status"
 * ("short"|"long"|"tuned"), "ruleTarget" (the target is a rule's), "tracks" (the tuned path:
 * [{"layer", "width", "pts": [x0, y0, ...]}])}.
 */

#ifndef SHAREDCOPPER_PCB_DRAWING_H
#define SHAREDCOPPER_PCB_DRAWING_H

#include <string>

namespace SHAREDCOPPER
{
/// Make {"tool"} the running tool (anything in progress with the previous one is dropped), with
/// "arcMode"?: "center"|"startEndMid"|"startEndCenter"|"tangent"|"startDirEnd" (the Draw Arc
/// action of that mode; without one, the mode pcbnew last used), "at"?: [x, y] (started by the
/// tool's hotkey with the pointer there, which pcbnew takes as the first point).
std::string PcbDrawTool( int aBoard, const std::string& aJson );

/// One event: {"type": "motion"|"click"|"double", "x", "y", "mods"} or {"type": "action",
/// "action": "cancel" (Esc)|"finish" (End)|"deleteLastPoint" (Backspace)|"closeOutline"|
/// "arcPosture" (/)|"cycleArcMode"|"arcMode" (with "arcMode")|"incWidth" (Ctrl++)|"decWidth"
/// (Ctrl+-)|"spacingIncrease" (1)|"spacingDecrease" (2)|"amplIncrease" (3)|"amplDecrease" (4)},
/// or {"type": "tuning", "settings"} (the tuning tool's settings dialog's OK: any of the "settings"
/// fields, for the pattern being placed and the next ones). A cancel with nothing in progress ends
/// the tool ("tool" is "" after it).
std::string PcbDrawEvent( int aBoard, const std::string& aJson );

/// Make @a aLayer the active layer (the viewer's), as pcbnew's layer selection does while a tool
/// runs (the shape in progress moves to it).
std::string PcbDrawLayer( int aBoard, int aLayer );

std::string PcbDrawState( int aBoard );

/// The board's view is about to change or go: the tool ends.
void PcbDrawViewChanged( int aBoard );

/// The board is freed.
void PcbDrawForget( int aBoard );
} // namespace SHAREDCOPPER

#endif
