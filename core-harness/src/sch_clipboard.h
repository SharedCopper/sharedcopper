/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper schematic clipboard: eeschema's Copy, Cut, Paste and Duplicate on its own code
 * (SCH_PASTE_OPS, KiCad patch 0055: SCH_EDITOR_CONTROL's doCopy() and Paste() without the frame).
 * The clipboard text is KiCad's own clipboard format (the selection as KiCad's s-expression, symbols
 * with their library definitions), so it pastes into desktop eeschema and from it, between sheets
 * and between projects. What a paste does to what it pastes is eeschema's: new KIIDs, symbols
 * annotated as eeschema's automatic annotation does (or their references cleared), pasted sheets
 * linked to the file the project already has, uniquely named and numbered; then the pasted items
 * follow the pointer as eeschema's move does until a click drops them (SchMoveTo, SchMoveEnd and
 * SchMoveCancel of sch_selection.h), and the paste is one commit.
 *
 * A pasted sheet whose file the hierarchy does not have takes the file as it was when it was copied
 * here (cut and paste of a sheet keeps its contents), else an empty one, as eeschema does when the
 * sheet's file cannot be found. Points are world coordinates in nm.
 */

#ifndef SHAREDCOPPER_SCH_CLIPBOARD_H
#define SHAREDCOPPER_SCH_CLIPBOARD_H

#include <string>

namespace SHAREDCOPPER
{
/// Copy (Ctrl+C) the selection, or the item under (aX, aY) when nothing is selected (a hover
/// selection, dropped after, as eeschema): {"ok", "text", "count"}; {"ok": false} with nothing to copy.
std::string SchClipboardCopy( int aSch, double aX, double aY );

/// Cut (Ctrl+X): Copy, then eeschema's Delete of what was copied (one commit): {"ok", "text", "ops"}.
std::string SchClipboardCut( int aSch, double aX, double aY );

/// Paste (Ctrl+V) @a aText (KiCad's clipboard format; other text becomes a text item, as eeschema):
/// the pasted items follow the pointer from (aX, aY) as a move: {"ok", "items", "selection", ...,
/// "messages"?} or {"ok": false, "error"}. @a aAnnotations (Paste Special): "unique", "keep", or "remove" the symbols'
/// reference designators; "": as eeschema's Paste, by its automatic annotation.
std::string SchClipboardPaste( int aSch, const std::string& aText, double aX, double aY, const std::string& aAnnotations );

/// Import Graphics (import_graphics.h): @a aText pasted, and held by the drawing's origin as it follows the pointer; or
/// where its items say they are, to be dropped there at once.
std::string SchGraphicsPlace( int aSch, const std::string& aText, double aX, double aY, bool aByOrigin );

/// Duplicate (Ctrl+D): the selection (or the item under the pointer) copied aside and pasted, its
/// connection point nearest the pointer under the pointer, following it as Paste's.
std::string SchClipboardDuplicate( int aSch, double aX, double aY );

/// Place a design block's schematic (sch_design_blocks.h) as SchClipboardPaste() places its text, held by its top left
/// connection. @a aJson: {"lib", "name", "group": bool (one group, linked to the block), "keepAnnotations": bool}.
std::string SchBlockPlace( int aSch, const std::string& aJson, double aX, double aY );

/// The schematic goes: forget what was copied from it.
void SchClipboardForget( int aSch );
} // namespace SHAREDCOPPER

#endif
