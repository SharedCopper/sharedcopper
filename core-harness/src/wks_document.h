/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a drawing sheet (.kicad_wks) as a collaborative document (docs/design/collab-protocol.md
 * "Drawing sheets"), and what the drawing sheet editor shows of it: pl_editor without its window. One document is one
 * file. It is sym_library.h for KiCad's DS_DATA_ITEM, with the same op JSON.
 *
 * Items, each named by its KIID, are lines, rectangles, texts, imported shapes and images. The page defaults and margins
 * are one more item, "sheet-setup", which is always there.
 *
 * An item's state is JSON (base64 in ops), its keys sorted, so equal states are equal bytes. Every key is always there,
 * and each is one property: two people can change an item's text and its position at once. Lengths are mm.
 *   every item:  type "line" | "rect" | "text" | "polygon" | "bitmap"; name; comment; page "all" | "first" | "later";
 *                start {x, y, corner: "lt" | "rt" | "lb" | "rb" (what x and y are measured from, inwards)};
 *                repeat; stepX; stepY; order (what is drawn over what, and the file's order)
 *   line, rect:  end (as start); lineWidth (0: the default)
 *   text:        text; font ("": KiCad's); width; height; lineWidth (0: the defaults); bold; italic;
 *                h "left" | "center" | "right"; v "top" | "center" | "bottom"; color ("": the sheet's);
 *                maxWidth; maxHeight (0: any); rotation (degrees); labelStep
 *   polygon:     points [[[x, y], ...], ...] (from start); rotation; lineWidth
 *   bitmap:      data (the image file, base64); scale
 *   sheet-setup: left; right; top; bottom (margins); lineWidth; textWidth; textHeight; textThickness
 *
 * KiCad's file has no KIIDs: the canonical save (WksSave()) is of the states, and WksExport() writes the file.
 */

#ifndef SHAREDCOPPER_WKS_DOCUMENT_H
#define SHAREDCOPPER_WKS_DOCUMENT_H

#include <string>

namespace SHAREDCOPPER
{
/// Open a drawing sheet: {"files": {"<file name>": text}}, or a save. @return a handle > 0, or 0 with KiCad's message
/// in WksError().
int         WksLoad( const std::string& aJson );

/// Open the file as changed somewhere else (an import, a git push), its items under the KIIDs of the open document
/// @a aLive where they are the same ones: of the same state, then of the same type, in the file's order.
int         WksLoadLike( int aLive, const std::string& aJson );
std::string WksError();
void        WksFree( int aSheet );

/// The canonical save. Every copy of the document saves the same bytes.
std::string WksSave( int aSheet );

/// KiCad's file: {"ok", "files": {"<file name>": text}}
std::string WksExport( int aSheet );

/// Apply ops (JSON array) atomically, as SchCollabApply().
std::string WksApply( int aSheet, const std::string& aOpsJson, bool aCapture );

/// {"kiid", "type", "parent": "", "state", "fp"}, or "null".
std::string WksStateOf( int aSheet, const std::string& aKiid );

/// [{"kiid", "class", "parent": "", "ref" (its text or name)}], in the file's order
std::string WksItems( int aSheet );

/// An edit, as the editor makes it: {"ok", "ops", "kiids"? (what it added)}, or {"ok": false, "error", "invalid"? (the
/// pointer refused: "/<key>")}. @a aJson: {"op": ...
///  "edit", "set"?: {"<kiid>": {<keys>}}, "add"?: [states, any key left out], "remove"?: [kiids]}   one commit
///  "copy", "kiids"}   replies "text", KiCad's clipboard text
///  "read", "text"}    replies "items": the states of a drawing sheet's, or the clipboard's, to add. Nothing changes.
std::string WksEdit( int aSheet, const std::string& aJson );

/// What the editor draws: KiCad's own draw items, as SVG paths in mm. @a aJson: {"page": {"paper", "title_block"}
/// (drawing_sheets.h PageJson()), "pageNumber", "pageCount", "firstPage", "fileName", "sheetName", "sheetPath",
/// "edit" (${VARIABLES} as they are written), "vars": {name: text} (the project's),
/// "set"?: {"<kiid>": {<keys>}}, "add"?: [states] (a preview: nothing changes),
/// "only"?: [kiids] (those items alone), "known"?: [images the page has]}.
/// @return {"ok", "page": {"width", "height"}, "setup" (its state), "items": [{"kiid" (of an added one, "new-<n>"),
///  "state" (an image's without "data"), "image"? {"key", "width", "height" (pixels), "ppi"}, "shown" (on this page),
///  "copies": [{"n" (which repeat), "x", "y", "box": [x, y, width, height], "paths": [{"d", "width"? (a stroke's; else
///  it is filled), "color"?}]}]}], "images": {"<key>": {"type", "data" (base64)}} (those not known)}
std::string WksDraw( int aSheet, const std::string& aJson );

/// {"papers", "minSize", "maxSize" (drawing_sheets.h PagePapers()), "vars": [KiCad's text variables], "fonts",
/// "defaults" (the setup KiCad's own drawing sheet has)}
std::string WksChoices();
} // namespace SHAREDCOPPER

#endif
