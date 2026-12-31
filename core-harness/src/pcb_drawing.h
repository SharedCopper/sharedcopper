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
 * polygon, Ctrl+Shift+P), "text" (Ctrl+Shift+T), "textBox", "table", the dimension tools (M11 c4)
 * "alignedDimension", "orthogonalDimension" (Ctrl+Shift+H), "centerDimension", "radialDimension" and "leader"
 * (a click sets the origin, the next the end, and for aligned and orthogonal ones a third the height; a center
 * mark and a radial dimension take two clicks, a leader two and then its dialog), the length tuning tools
 * "tuneSingle" (7), "tuneDiffPair" (8) and "tuneSkew" (9) (PlaceTuningPattern(), with the board's
 * GENERATOR_TOOL: hover a track, click where the pattern starts, click where it ends), "via"
 * (Place Vias, Ctrl+Shift+X: a via in the current via size follows the pointer, snapping to tracks,
 * pads and graphics; each click places one on the net of what it lands on, splitting a track
 * there; a place that violates DRC is refused with a "message"), "viaStack" (Place Microvia Stack, via_stack.h: with the
 * "preset" of Board Setup's asked for, or what its dialog says when there are none), or "" (none: the selection tool). Shapes go on the active layer (the viewer's, PcbDrawLayer()); a tuning
 * pattern's first click makes its track's layer the active one. Points are world coordinates in nm;
 * modifier bits (aMods): 1 Shift (no snapping to items), 2 Ctrl (off the grid, and pcbnew's angle
 * snap override), 4 Alt.
 *
 * Every call returns {"ok", "tool", "inProgress" (a shape's first point is placed), "step" (how many are), "layer",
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
 * [{"layer", "width", "pts": [x0, y0, ...]}])}, "dialog"? (a new text's, text box's or table's
 * properties dialog, as text_properties.h describes it, or a new leader's, as dimension_properties.h: the tool
 * waits for PcbDrawDialog()). A dimension being drawn is "inProgress" too ("preview": its lines and text).
 * A text or table being placed is "inProgress" too ("preview": its strokes or cells). Place Vias'
 * via is "preview" too (with "via": {"x", "y", "size", "drill"}), and so is a microvia stack ("stack": its vias, in
 * order; "viaStack": {"preset", "presets", "staggered"} says what can be placed), and where pcbnew asks which net
 * a via takes (it lands on several nets' zone fills and nothing else) "choices": [{"code", "name"}]
 * is its "Select Net:" menu: the tool waits for a "choose" event. "image" (Place Reference Images,
 * PlaceReferenceImage()): a click asks for the image's file, "wantsImage": true, as pcbnew opens
 * its file dialog there; the tool waits for an "image" event, then the image (embedded in the
 * board, as KiCad keeps it) follows the pointer ("inProgress") and the next click places it.
 *
 * "trim" and "extend" (pcbnew's Trim Shape and Extend Line or Arc, KiCad patch 0181): the graphic shape under the
 * pointer lights up with what bounds it, and shows what a click removes or adds. A click does it, or says why not as
 * "message". They stay on until a cancel.
 *
 * "subGrid" (Place Sub-Grid): a click for the center, one for a corner. The canvas draws the grid while it is sized
 * (PcbDrawGrid()): its "preview" has no lines.
 *
 * The text tool's first click makes a text (with a hotkey's "at", or from the toolbar with pcbnew's
 * immediate actions, the tool's start does) and opens its dialog; after OK the text follows the
 * pointer and the next click places it (at once if the dialog moved it). A text box is drawn as a
 * rectangle, then its dialog. A table's first click starts it, the pointer sizes it, the second
 * click opens its dialog.
 */

#ifndef SHAREDCOPPER_PCB_DRAWING_H
#define SHAREDCOPPER_PCB_DRAWING_H

#include <string>

class PCB_GRID_ITEM;

namespace SHAREDCOPPER
{
/// Make {"tool"} the running tool (anything in progress with the previous one is dropped), with
/// "arcMode"?: "center"|"startEndMid"|"startEndCenter"|"tangent"|"startDirEnd" (the Draw Arc
/// action of that mode; without one, the mode pcbnew last used), "at"?: [x, y] (started by the
/// tool's hotkey with the pointer there, which pcbnew takes as the first point), "layerPair"?:
/// [top, bottom] (layer ids, as router.h's RouterConfigure(): the person's current pair, two
/// different copper layers of the board; kept for later starts, F.Cu and B.Cu until one is given):
/// Place Vias' blind and micro vias span from the active layer to the pair's top, or to its bottom
/// when the active layer is the top (KiCad patch 0128; pcbnew's frame keeps the pair on its screen).
/// Through vias span the board whatever the pair. "import"?: Import Graphics' ("importGraphics",
/// M11 c5; KiCad's IMPORT_RUN): {"text": the items as pcbnew's clipboard (the importer module's
/// import_graphics.h ImportGraphics()), "group", "fixDiscontinuities", "tolerance" (nm),
/// "interactive"} as pcbnew's dialog gives them; the items follow the pointer from their top left
/// item and a click places them, or with "interactive" false they are placed as they are by the
/// start (the answer's group; the tool does not run). No items: pcbnew's "No graphic items found
/// in file.".
std::string PcbDrawTool( int aBoard, const std::string& aJson );

/// What pcbnew's Import Graphics dialog takes from the board (M11 c5): {"ok", "origins": {"page", "aux",
/// "grid"}: its From: choices as [x, y] (nm), "layers": [{"id", "name"}] its layer box lists}.
std::string PcbImportGraphicsSetup( int aBoard );

/// One event: {"type": "motion"|"click"|"double", "x", "y", "mods"} or {"type": "action",
/// "action": "cancel" (Esc)|"finish" (End)|"deleteLastPoint" (Backspace)|"closeOutline"|
/// "arcPosture" (/)|"cycleArcMode"|"arcMode" (with "arcMode")|"incWidth" (Ctrl++)|"decWidth"
/// (Ctrl+-)|"spacingIncrease" (1)|"spacingDecrease" (2)|"amplIncrease" (3)|"amplDecrease" (4)|
/// "trackViaSizeChanged" (the via size changed: Place Vias' via takes it)|"changeDimensionArrows" (a dimension
/// being drawn: its arrows inward or outward)}, {"type": "choose",
/// "net": a code from "choices" or null (the menu cancelled: the via is not placed)},
/// {"type": "image", "data": the file's bytes as base64, or null (cancelled), "name"?: the file's
/// name} (the answer to "wantsImage"; pcbnew's "Could not load image from '<name>'." as "error"
/// when KiCad can't read it: the tool waits for another click),
/// or {"type": "tuning", "settings"} (the tuning tool's settings dialog's OK: any of the "settings"
/// fields, for the pattern being placed and the next ones). A cancel with nothing in progress ends
/// the tool ("tool" is "" after it).
std::string PcbDrawEvent( int aBoard, const std::string& aJson );

/// Make @a aLayer the active layer (the viewer's), as pcbnew's layer selection does while a tool
/// runs (the shape in progress moves to it).
std::string PcbDrawLayer( int aBoard, int aLayer );

/// The dialog the tool waits for closed: {"ok": true, "controls"} (its OK: an error leaves it
/// open, "warnings"? is what it showed and went on with) or {"ok": false} (Cancel). A new leader's dialog
/// (dimension_properties.h) comes after the leader is committed: its OK is a commit of its own.
std::string PcbDrawDialog( int aBoard, const std::string& aJson );

std::string PcbDrawState( int aBoard );

/// Place Sub-Grid: the grid whose size follows the pointer (it isn't on the board yet), or nullptr.
const PCB_GRID_ITEM* PcbDrawGrid( int aBoard );

/// The board's view is about to change or go: the tool ends.
void PcbDrawViewChanged( int aBoard );

/// The board is freed.
void PcbDrawForget( int aBoard );
} // namespace SHAREDCOPPER

#endif
