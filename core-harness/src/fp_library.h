/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a footprint library as a collaborative document (plans/footprint-editor.md;
 * docs/design/collab-protocol.md "Libraries"). One document is one .pretty folder. It is sym_library.h for
 * pcbnew's FOOTPRINT, with the same op JSON.
 *
 * Items, each named by its KIID:
 *  - a footprint ("FOOTPRINT", parent ""): its name, description, keywords, attributes, clearances, stackup, 3D
 *    models and embedded files, without what is drawn. An add, and a remove as captured, carries what is in it:
 *    "files": {"<item's kiid>": state}.
 *  - a field, pad, shape, text, text box, table, barcode, dimension, zone, group, point, image or constraint, its
 *    "parent" the footprint's KIID.
 *
 * Item states (base64) are KiCad's s-expression, by its library writer and parser:
 *  - an item: a footprint holding that item alone: (footprint "S" (version ...) (layer "F.Cu") (pad ...)). A
 *    field's footprint is named "F42", 42 its ordinal. A group's also has a point for each member, with the
 *    member's KIID, because KiCad's parser drops the members it doesn't find.
 *  - a footprint: it, without its items and with its mandatory fields blank
 *
 * KiCad's files name every item, but not the footprint. The canonical save (FpLibSave()) has that beside them.
 * Two footprints whose items share KIIDs (a file copied by hand) get new ones when the library is first opened.
 *
 * The footprint shown is on a board of its own, KiCad's "footprint holder", behind a board handle (FpLibBoard()):
 * the viewer and pcbnew's tools take it as they take a board.
 */

#ifndef SHAREDCOPPER_FP_LIBRARY_H
#define SHAREDCOPPER_FP_LIBRARY_H

#include <nlohmann/json_fwd.hpp>

#include <functional>
#include <set>
#include <string>
#include <vector>

class BOARD;
class FOOTPRINT;
class KIID;

namespace SHAREDCOPPER
{
/// Open a library: {"files": {"<footprint>.kicad_mod": text}, "ids"? (a save's)}.
/// @return a handle > 0, or 0 with KiCad's message in FpLibError(). A library KiCad reads only in part isn't
/// opened: saving it would lose the rest.
int         FpLibLoad( const std::string& aJson );

/// Open the library's files as changed somewhere else (an import, a git push), its items under the KIIDs of the
/// open document @a aLive where they are the same ones: footprints by name; in a footprint, items by KIID, then
/// by what they are, then pads by number and fields by name. @return as FpLibLoad().
int         FpLibLoadLike( int aLive, const std::string& aJson );
std::string FpLibError();
bool        FpLibOpen( int aLib );

/// Close the library, its board and what is open on it.
void        FpLibFree( int aLib );

/// The canonical save: {"files", "ids"}. Every copy of the document saves the same bytes.
std::string FpLibSave( int aLib );

/// The library's files for the KiCad @a aTarget names (kicad-cli `fp downgrade`), or as this KiCad writes them (""
/// target). A footprint that would lose something in @a aTarget is written in this KiCad's format instead, and
/// named in "newer". @a aCurrent: {"<file>": text} as the files are now: one that already holds the footprint as it
/// is stays as it is, byte for byte.
/// {"ok", "files", "newer": [name], "entries": [{"bucket", "feature", "detail", "count"}], "error"?}
std::string FpLibExport( int aLib, const std::string& aTarget, const std::string& aCurrent );

/// Apply ops (JSON array) atomically, as CollabApply().
std::string FpLibApply( int aLib, const std::string& aOpsJson, bool aCapture );

/// {"kiid","type","parent","state","fp","files"? (a footprint's items)}, or "null".
std::string FpLibStateOf( int aLib, const std::string& aKiid );

/// {"<a footprint's KIID>": hash of its state and its items'}: equal in every copy of the document
std::string FpLibFingerprints( int aLib );

/// Every item's state parsed and written again: {"ok", "items", "differ": [{"kiid","class","state","again"}]}
std::string FpLibFidelity( int aLib );

/// Every item, footprints first: [{"kiid","class","parent","ref" (a footprint's name, a pad's number, a field's or an area's name)}]
std::string FpLibItems( int aLib );

/// The footprints, by name, for the list: [{"kiid","name","description","keywords","pads","type" ("smd", "tht" or "")}]
std::string FpLibFootprints( int aLib );

/// An edit of whole footprints, as the footprint editor's library tree makes it: {"ok","ops","kiid"? (the footprint
/// to show)} or {"ok": false, "error"}. @a aJson: {"op": ...
///  "new", "name"}             PCB_BASE_FRAME::CreateNewFootprint()
///  "add", "text"}             FOOTPRINT_EDITOR_CONTROL::CreateFootprint(), the wizard's: from its file, its name must be free
///  "duplicate", "kiid"}       DuplicateFootprint(): "<name>_copy"
///  "rename", "kiid", "name"}  FOOTPRINT_EDITOR_CONTROL::RenameFootprint()
///  "delete", "kiid"}          the library's last footprint stays: a .pretty folder with no file is nothing
///  "copy", "kiid"}            replies "text", KiCad's own for a footprint
///  "paste", "text"}           PasteFootprint(): under a name of its own
std::string FpLibEdit( int aLib, const std::string& aJson );

/// What a footprint looks like that no library has yet, from its file: as FootprintShapes().
std::string FpTextPreview( const std::string& aText );

/// A footprint of no board as KiCad's clipboard text, which "paste" takes.
std::string FpLibraryText( const FOOTPRINT& aFootprint );

/// The board that holds the footprint shown (made on first use): a board handle for viewer.h, selection.h, ...
int         FpLibBoard( int aLib );

/// Show a footprint of the library on its board ("" for none).
bool        FpLibShow( int aLib, const std::string& aKiid );

/// The footprint shown: its KIID, or "".
std::string FpLibShown( int aLib );

FOOTPRINT*  FpLibFootprint( int aLib, const KIID& aKiid );

/// Every footprint, by name.
std::vector<FOOTPRINT*> FpLibAll( int aLib );

/// Run @a aEdit on each of @a aFootprints, whose fields (and what isn't an item) it changes in place: the ops.
nlohmann::json FpLibCaptureFields( int aLib, const std::set<KIID>& aFootprints,
                                   const std::function<void( FOOTPRINT& )>& aEdit );

/// A tool or dialog pushed an edit of the footprint shown on @a aBoard (collab.cpp's commit): its ops. What the
/// footprint was is what the document last knew of it.
nlohmann::json FpLibCaptured( BOARD* aBoard );

/// The "props" and "complete" of a modify op on @a aBoard's footprint, from its "before" to how the item is now
/// (several commits' ops made one).
void           FpLibChange( BOARD* aBoard, nlohmann::json& aOp );

/// What is wrong with @a aName for the footprint @a aSelf, or for a new one (niluuid): "" if nothing
std::string FpLibNameError( int aLib, const std::string& aName, const KIID& aSelf );
} // namespace SHAREDCOPPER

#endif
