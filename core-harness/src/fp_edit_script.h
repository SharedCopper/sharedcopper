/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: scripted collaborative edits of a footprint library (library_script.h), for the native and wasm
 * comparison (core-harness `fplib edit`).
 *
 * Steps, footprints by their names:
 *   "new" {"name"}, "duplicate" {"footprint"}, "rename" {"footprint", "name"}, "delete" {"footprint"},
 *   "copy" {"footprint"}, "paste" {"text": "$copied" for the last one copied}: FpLibEdit()'s
 *   "show" {"footprint"}: on the client's canvas, which its later steps keep drawing
 *   "replace" {"footprint", "class", "ref"?, "from", "to"}: a text in an item's state, sent as an edit of the item
 *   "remove" {"footprint", "class", "ref"?}, "group" {"footprint", "name"}: the first item of the class deleted; a new
 *   group of every pad
 *   "move" {"items": [[class, ref ("" for all)], ...], "dx", "dy", "turn"?, "flip"?, "cancel"?}, "turn" {"items", "angle"},
 *   "flip" {"items"}, "erase" {"items"}: what the page's tools do with items of the footprint shown
 *   "place" {"tool" (pcb_drawing.h's), "at": [x, y], "actions": [...]?, "mods"?}: Add Pad's click, after the actions
 *   "draw" {"tool", "layer"? (its id), "events", "ends"? (the tool ends by itself)}: a drawing tool from start to end
 *   "padShapes" {"ref"?}: Edit Pad as Graphic Shapes: that pad, or the end of it; "editing": whether one is, after a step
 *   "padTable" {"steps"}: fp_pads.h's; "of" (what rows have in the Number column, or "last") stands for "pads"
 *   "properties" {"op", "with" (its other keys)}: fp_properties.h's, for the footprint shown, with fields by their names
 *   ("of", and in "removedFields"); "finds": the codes "check" or "cleanup" finds; "has": what "get" then has, "fields"
 *   by name (null for none)
 *   "renumber" {"from", "to" (points), "prefix", "start", "step"}: the pads along the way
 *   "changes": how many items the step changes; "atLeast": or no fewer than that
 *   "reload" {"files": {"<name>.kicad_mod": [["from", "to"], ...] | null (deleted)}}: the library's files as someone else
 *   left them (FpLibExport()'s, each with its texts replaced), read as FpLibLoadLike() does; "same": nothing changes
 */

#ifndef SHAREDCOPPER_FP_EDIT_SCRIPT_H
#define SHAREDCOPPER_FP_EDIT_SCRIPT_H

#include <string>

namespace SHAREDCOPPER
{
/// RunLibraryScript()'s, and "footprints". @a aLibraryJson as FpLibLoad()'s.
std::string RunFpEditScript( const std::string& aLibraryJson, const std::string& aScriptJson );
} // namespace SHAREDCOPPER

#endif
