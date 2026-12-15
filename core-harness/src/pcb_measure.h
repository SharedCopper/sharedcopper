/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper board Measure tool (M11 f4): pcbnew's PCB_VIEWER_TOOLS::MeasureTool registered in the board's
 * tool manager and driven one UI event per call (KiCad patch 0126 gives its loop host steps: HostStart(),
 * HostEvent()). What a click or drag measures from, the snapping (PCB_GRID_HELPER with pcbnew's magnetic
 * settings, the grid; Shift: no snapping to items and the end in 45° steps; Ctrl: off the grid), when a
 * measurement ends and what Esc does are pcbnew's. KiCad's RULER_ITEM is in the board's view while the tool
 * runs (the viewer draws it on its overlay, with its ticks and labels, on both renderers).
 *
 * A click (or the left button's drag, "down") sets the origin; "motion" moves the end; a second click (or
 * "up" after a drag) ends the measurement, the ruler staying shown; "cancel" (Esc) clears the ruler, and
 * with nothing set ends the tool. Nothing here changes the board: no ops, and nobody else sees the ruler.
 *
 * Points are world coordinates in nm; modifier bits ("mods"): 1 Shift, 2 Ctrl, 4 Alt, as pcb_drawing.h.
 * Every call returns {"ok", "active" (the tool runs), "originSet" (a measurement is in progress),
 * "visible" (the ruler is shown), "origin"?: [x, y] and "end"?: [x, y] (nm), "strings"?: the ruler's
 * figures as KiCad writes them (RULER_ITEM::GetDimensionStrings(): "x: …", "y: …", "r: …", "θ: …"), the
 * last three while the ruler is shown or a measurement is in progress}, or {"ok": false, "error"}.
 * pcbnew's Copy (Ctrl+C) copies "strings", one per line, only while "originSet".
 */

#ifndef SHAREDCOPPER_PCB_MEASURE_H
#define SHAREDCOPPER_PCB_MEASURE_H

#include <string>

namespace SHAREDCOPPER
{
/// Start the tool: {"units": "mm"|"in"|"mils"} (the ruler's; "mm" by default). While it runs, only the
/// units change (pcbnew's updateUnits), as pcbnew ignores a second Measure Tool action.
std::string PcbMeasureStart( int aBoard, const std::string& aJson );

/// One event: {"type": "motion"|"click"|"down"|"up"|"cancel", "x", "y", "mods"}. "down" is the left
/// button dragging from (x, y) (pcbnew's first drag event, at the press), "up" its release.
std::string PcbMeasureEvent( int aBoard, const std::string& aJson );

/// End the tool (the ruler goes).
std::string PcbMeasureStop( int aBoard );

/// The board's view is about to change or go: the tool ends.
void PcbMeasureViewChanged( int aBoard );

/// The board is freed.
void PcbMeasureForget( int aBoard );
} // namespace SHAREDCOPPER

#endif
