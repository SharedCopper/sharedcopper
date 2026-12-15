/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's board statistics and inspection reports without a frame (M11 f3).
 *
 * Board Statistics is DIALOG_BOARD_STATISTICS's figures: ComputeBoardStatistics() on the live board with the
 * dialog's three options, the dialog's rows (components by side, pads, vias, board, drill holes) with its
 * labels, and KiCad's report text and JSON (FormatBoardStatisticsReport / Json, as kicad-cli's
 * `pcb export stats` writes them). Lengths and areas are in mm, as the page's.
 *
 * The inspection reports are BOARD_INSPECTION_TOOL's (KiCad's board_inspection_reports.h, split from the tool
 * by our patch): Clearance Resolution for two items, Constraints Resolution for one, and the DRC dialog's
 * Inspect for a violation, each the dialog's pages ({"title", "lines"}: WX_HTML_REPORT_BOX's lines, each a
 * line of KiCad's report HTML; a page with the layer chooser has "layers": [{"layer", "name", "lines"}],
 * the first shown). "layer" is the page's active layer (a PCB_LAYER_ID), as the frame's.
 *
 * Nothing here changes the board: no ops.
 */

#ifndef SHAREDCOPPER_PCB_INSPECT_H
#define SHAREDCOPPER_PCB_INSPECT_H

#include <string>

namespace SHAREDCOPPER
{
/// Options (JSON): {"excludeNoPads" (Exclude footprints with no pads), "subtractHoles" (Subtract holes from
/// board area), "subtractHolesCopper" (Subtract holes from copper areas)}, all false by default as the
/// dialog's. Reply: {"ok", "components": [{"title", "front", "back", "total"}] (the last "Total:"),
/// "pads": [{"title", "count"}] (through "Total:", then the pad properties), "vias": [{"title", "count"}]
/// (the last "Total:"), "board": [{"title", "value"}] (the dialog's rows and texts), "drills": [{"count",
/// "shape", "xSize", "ySize", "plated", "source", "startLayer", "stopLayer"}], "report" (KiCad's text report),
/// "json" (KiCad's JSON report, parsed), "fileName" (the report's default name, <board>_report.txt)}.
std::string PcbBoardStatistics( int aBoard, const std::string& aJson );

/// Clearance Resolution: {"a", "b" (KIIDs), "layer"?} -> {"ok", "pages"} or {"ok": false, "error"}.
std::string PcbInspectClearance( int aBoard, const std::string& aJson );

/// Constraints Resolution: {"item" (a KIID), "layer"?} -> {"ok", "pages"} or {"ok": false, "error"}.
std::string PcbInspectConstraints( int aBoard, const std::string& aJson );

/// The DRC panel's Inspect: {"key" (the violation's, pcb_drc.h), "layer"?} -> {"ok", "pages"} or {"ok": false,
/// "error"} (the marker gone, or a violation with no report).
std::string PcbInspectDrcItem( int aBoard, const std::string& aJson );

/// Which violations have an Inspect entry: {settings key: "clearance" | "constraints"} (InspectDRCErrorMenuText).
std::string PcbInspectDrcCodes();
} // namespace SHAREDCOPPER

#endif
