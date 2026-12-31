/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a symbol library as a collaborative document (plans/symbol-editor.md;
 * docs/design/collab-protocol.md "Libraries"). One document is one library: a .kicad_sym file, or a
 * .kicad_symdir folder of them. It is sch_collab.h for eeschema's LIB_SYMBOL, with the same op JSON.
 *
 * Items, each named by its KIID:
 *  - a symbol ("LIB_SYMBOL", parent ""): its name, flags, units, body styles, keywords, filters, pin maps and
 *    embedded files, without what is drawn. An add, and a remove as captured, carries what is in it: "files":
 *    {"<item's kiid>": state}. Removing a symbol removes the symbols derived from it, as KiCad does.
 *  - a field, pin, shape, text or text box, its "parent" the symbol's KIID.
 *
 * Item states (base64) are KiCad's s-expression, by its library writer and parser:
 *  - an item: a symbol holding that item alone, which gives it its unit and body style:
 *    (symbol "S" (symbol "S_1_1" (pin ...))), or for a field (symbol "F42" (property ...)), 42 its ordinal
 *  - a symbol: (library_symbol {"file", "parent" (a KIID; "" for a base symbol), "symbol": s-expression})
 *
 * KiCad's library files hold no KIIDs. The canonical save (SymLibSave()) has them beside the files' text, by
 * the symbol's name and a hash of the item's state: two items with one state are interchangeable, so which
 * gets which KIID doesn't matter. An item with no KIID in a save that has them is an error (its copies would
 * part ways), never a new KIID.
 */

#ifndef SHAREDCOPPER_SYM_LIBRARY_H
#define SHAREDCOPPER_SYM_LIBRARY_H

#include <functional>
#include <memory>
#include <set>
#include <string>
#include <utility>
#include <vector>

#include <nlohmann/json_fwd.hpp>

class KIID;
class LIB_SYMBOL;
class SCH_ITEM;
class wxString;

namespace SHAREDCOPPER
{
/// Open a library: {"files": {"<file name>": text}, "folder"?: bool (a .kicad_symdir), "ids"? (a save's)}.
/// @return a handle > 0, or 0 with KiCad's message in SymLibError(). A library KiCad reads only in part isn't
/// opened: saving it would lose the symbols KiCad skipped.
int         SymLibLoad( const std::string& aJson );

/// Open the library's files as changed somewhere else (an import, a git push), its items under the KIIDs of the
/// open document @a aLive where they are the same ones: symbols by name; in a symbol, items of the same state, then
/// fields by name and pins by unit, body style and number. @return as SymLibLoad().
int         SymLibLoadLike( int aLive, const std::string& aJson );
std::string SymLibError();
bool        SymLibOpen( int aLib );
void        SymLibFree( int aLib );

/// The canonical save: {"files", "folder"?, "ids"}. Every copy of the document saves the same bytes.
std::string SymLibSave( int aLib );

/// The library's files for an older KiCad (kicad-cli `sym downgrade`), or as this KiCad writes them ("" target):
/// {"ok", "files", "lossy", "entries": [{"bucket", "feature", "detail", "count"}], "error"?}. A lossy export has
/// "files" only with @a aForce.
std::string SymLibExport( int aLib, const std::string& aTarget, bool aForce );

/// Apply ops (JSON array) atomically, as SchCollabApply().
std::string SymLibApply( int aLib, const std::string& aOpsJson, bool aCapture );

/// {"kiid","type","parent","state","fp","files"? (a symbol's items)}, or "null".
std::string SymLibStateOf( int aLib, const std::string& aKiid );

/// {"<a symbol's KIID>": hash of its state and its items'}: equal in every copy of the document
std::string SymLibFingerprints( int aLib );

/// Every item's state parsed and written again: {"ok", "items", "differ": [{"kiid","class","state","again"}]}
std::string SymLibFidelity( int aLib );

/// Every item, symbols first: [{"kiid","class","parent","ref" (a symbol's name, a pin's number, a field's name)}]
std::string SymLibItems( int aLib );

/// The symbols, by name, for the list: [{"kiid","name","parent" (a KIID), "description","keywords","units",
/// "unitNames","bodyStyles","bodyStyleNames","power","pins"}]
std::string SymLibSymbols( int aLib );

/// An edit of whole symbols, as the symbol editor's library tree makes it: {"ok","ops","kiid"? (the symbol to
/// show)} or {"ok": false, "error"}. @a aJson: {"op": ...
///  "new", "name", "reference"?, "parent"? (a KIID: a derived symbol)}   SYMBOL_EDIT_FRAME::CreateNewSymbol()
///  "duplicate", "kiid"}                                                 DuplicateSymbol(): "<name>_1"
///  "rename", "kiid", "name"}                                            SYMBOL_EDITOR_CONTROL::RenameSymbol()
///  "delete", "kiid"}                                                    with the symbols derived from it
///  "copy", "kiid"}       replies "text", KiCad's clipboard text          CopySymbolToClipboard()
///  "paste", "text"}      its symbols, under names of their own           DuplicateSymbol( true )
std::string SymLibEdit( int aLib, const std::string& aJson );

LIB_SYMBOL* SymLibSymbol( int aLib, const KIID& aKiid );

/// Every symbol, by name.
std::vector<LIB_SYMBOL*> SymLibAll( int aLib );

/// Run @a aEdit, which changes @a aSymbols in place: its ops.
nlohmann::json SymLibCapture( int aLib, const std::set<KIID>& aSymbols, const std::function<void()>& aEdit );

/// What is wrong with @a aName (escaped, CTX_LIBID) for the symbol @a aSelf, or for a new one (niluuid): "" if nothing
std::string SymLibNameError( int aLib, const wxString& aName, const KIID& aSelf );

/// Rename a symbol, within an edit that holds the symbols derived from it too.
void SymLibRename( int aLib, const KIID& aKiid, const wxString& aName );

/// The symbols @a aKiid could be derived from, by name: none that is derived from it
std::vector<std::pair<KIID, wxString>> SymLibParentsFor( int aLib, const KIID& aKiid );

/// An edit of one symbol by the symbol editor's tools, over one event or several, whatever way they change it: the
/// symbol and its items are compared with what they were.
class SYM_LIB_EDIT
{
public:
    /// @a aDerived: with the symbols derived from it
    SYM_LIB_EDIT( int aLib, const KIID& aSymbol, bool aDerived = false );
    ~SYM_LIB_EDIT();

    /// The edit is over: its ops.
    nlohmann::json Finish();

private:
    struct BEFORE;
    std::unique_ptr<BEFORE> m_before;
    int                     m_lib;
};
} // namespace SHAREDCOPPER

#endif
