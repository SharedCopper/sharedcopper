/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper ECAD-MCAD exchange, the board side (plans/mcad-sync.md). The board's mechanical and
 * copper geometry goes out as one neutral model (JSON), and a mechanical tool's changes come back in
 * as one capturing commit: one op group, one undo step. The exchange formats (EDMD/IDX, the
 * SolidWorks add-in's protocol) live outside the core (server/src/mcad/), so any MCAD tool plugs in
 * behind the same two calls, as routers do behind autoroute.h.
 *
 * Coordinates are KiCad's: nanometres, Y down, angles in degrees counter-clockwise as KiCad shows
 * them. A backend converts to its own frame.
 *
 * A path is a closed contour: [[x, y], [x, y, mx, my], ...]. A vertex with four numbers ends an arc
 * from the previous vertex through (mx, my); the last vertex joins the first with a straight edge
 * (or an arc, if the first vertex has four numbers). A full circle is one vertex with four numbers
 * whose end is its own start: [[x, y, mx, my]] (the mid is the point opposite the start).
 * A region is {"outer": path, "holes": [path, ...]}.
 *
 * Export options JSON (every key optional):
 *   {"copper": "all" | "editable" | "none"   copper items (default "all"; "editable": zones and
 *                                            copper shapes only, no tracks, vias or pads),
 *    "maxError": nm                          arc-to-segment error where KiCad approximates (default
 *                                            the board's)}
 *
 * Export result:
 *   {"ok", "board": {"thickness", "outline": [region], "valid", "error"?, "edgeItems": [kiid]},
 *    "stackup": [{"name", "type": "copper"|"dielectric"|"mask"|"paste"|"silk", "layer"?, "thickness",
 *                 "material"?}],
 *    "components": [{"kiid", "ref", "value", "fpid", "x", "y", "rot", "side": "top"|"bottom",
 *                    "locked", "dnp", "outline": [region], "models": [{"file", "offset"
 *                    [mm], "rot" [deg], "scale", "show"}], "fp"}],
 *    "holes": [{"kiid", "owner"?, "kind": "pad"|"via", "x", "y", "w", "h", "rot", "plated", "net"?}],
 *    "copper": [{"kiid", "class", "layer", "net"?, "editable", "fp", ...geometry}],
 *        zone:  "outline": region, "fill": [region] (this layer's filled polygons), "layers"
 *        shape: "region": [region] (its copper on the layer), "kind": KiCad's shape type
 *        track: "width", "start", "end", "mid"? (an arc)
 *        via:   "x", "y", "d", "drill", "layers"
 *        pad:   "owner", "name", "region": [region]
 *    "keepouts": [{"kiid", "name", "layers", "outline": region, "noTracks", "noVias", "noPads",
 *                  "noCopper", "noFootprints", "fp"}],
 *    "ms"}
 * "fp" is the item's fingerprint (KiCad's s-expression of it, hashed): what the backend compares to
 * know whether the ECAD side changed an item since the MCAD side last saw it.
 *
 * Changes JSON: {"changes": [change, ...]}. Each change has an "id" (the caller's, echoed back) and an
 * "op":
 *   place     {"kiid", "x"?, "y"?, "rot"?, "side"?}   move, rotate or flip a footprint
 *   outline   {"outline": [region]}                     the board's shape: outer edges, cutouts and
 *             round holes, as board-level Edge.Cuts shapes. Edges that stay keep their items.
 *   copper    {"kiid"?, "kind"?: "region"|"zone", "layer", "net"?, "outline": region}
 *             a copper region (a filled polygon shape) or a zone's outline; no kiid: a new one
 *             ("kind" default "region"). A net must exist on the board ("" or none: no net).
 *   keepout   {"kiid"?, "name"?, "layers", "outline": region, "noTracks"?, "noVias"?, "noPads"?,
 *              "noCopper"?, "noFootprints"?}            a rule area; flags default true
 *   remove    {"kiid"}                                  a copper region, zone or keepout
 *
 * Apply result: {"ok", "ops", "results": [{"id", "ok", "error"?, "kiids"?}], "ms"}. Changes are
 * checked first; one that fails is reported and left out, the rest go in as one commit.
 */

#ifndef SHAREDCOPPER_MCAD_H
#define SHAREDCOPPER_MCAD_H

#include <string>

namespace SHAREDCOPPER
{
/// The board's mechanical and copper geometry (see above), or {"ok": false, "error"}.
std::string McadExport( int aBoard, const std::string& aOptionsJson );

/// Apply an MCAD tool's changes (see above) to the board as one capturing commit.
std::string McadApply( int aBoard, const std::string& aChangesJson );
} // namespace SHAREDCOPPER

#endif
