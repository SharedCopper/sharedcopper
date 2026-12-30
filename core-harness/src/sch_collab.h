/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper collaboration layer for schematics (docs/design/collab-protocol.md, "Schematics"): the
 * board's collab.h for eeschema's model. One document is a project's whole sheet hierarchy.
 *
 *  - local edits run through a capturing SCH_COMMIT (SCH_CAPTURE_COMMIT) and come back as ops: one
 *    per top-level item of a sheet file (a symbol, sheet, wire, junction, label, text, ...), with
 *    the item's state before and after and the names of the properties that changed. An edit of a
 *    symbol's field or pin, or of a sheet's pin, is an edit of the symbol or sheet (as KiCad's undo).
 *    The commit's own clean-up (wire merging and breaking, junctions added or removed, as eeschema's
 *    SCHEMATIC::CleanUpConnections does it) is captured with the edit.
 *  - remote ops apply through a plain SCH_COMMIT with SKIP_UNDO, the way the IPC API's schematic
 *    handlers do (eeschema/api/api_handler_sch.cpp): adds append to the op's sheet file, modifies
 *    swap the item's data (SCH_ITEM::SwapItemData), removes remove.
 *
 * Item states (base64): KiCad's IPC-API protobuf (SCH_ITEM::Serialize, a google.protobuf.Any) for
 * the types whose round trip is lossless on the corpus, else KiCad's own s-expression item format
 * (SCH_IO_KICAD_SEXPR::Format of a one-item selection, with the symbol's library definition: what
 * eeschema's clipboard and its file hold). Symbols and sheet symbols use the s-expression: their
 * protobuf (SchematicSymbolInstance, SheetSymbol) describes one placement, while the item in a
 * shared sheet file carries every placement's reference, unit and page. The decision per type and
 * the fidelity numbers are in plans/parity.md (M9). A state's first byte tells them apart: '(' is
 * the s-expression, a protobuf Any starts with its type URL's tag (0x0a).
 *
 * Every op names its item by KIID and its sheet file ("parent", the .kicad_sch path relative to the
 * project directory), which is where an add goes.
 */

#ifndef SHAREDCOPPER_SCH_COLLAB_H
#define SHAREDCOPPER_SCH_COLLAB_H

#include <functional>
#include <memory>
#include <string>

#include <nlohmann/json_fwd.hpp>

class SCHEMATIC;
class SCH_COMMIT;
class SCH_ITEM;
class SCH_SCREEN;
class SCH_SHEET;
class wxString;

namespace SHAREDCOPPER
{
/// A capturing SCH_COMMIT on the schematic (for KiCad code that stages its edits in a commit it is
/// given, as eeschema's tools do), and its push: the ops of one group, the removed items freed,
/// the viewers and the selection brought up to date.
std::unique_ptr<SCH_COMMIT> SchMakeCaptureCommit( int aSch );
nlohmann::json              SchPushCaptured( int aSch, SCH_COMMIT& aCommit, const wxString& aMessage );

/// Apply ops (JSON array) atomically: all are validated first, nothing changes if one fails.
/// Op JSON: {"kind": "add" | "modify" | "props" | "remove", "kiid", "state"?, "parent"? (add: the
/// sheet file), "props"? (props: names)}. @a aCapture also returns the resulting ops (the canonical
/// after-states, including the commit's clean-up), as the server does.
/// @return {"ok":true,"ops":[...]} or {"ok":false,"error":"...","index":n}
std::string SchCollabApply( int aSch, const std::string& aOpsJson, bool aCapture );

/// {"kiid","type","parent","state","fp"} of a top-level item, or "null". Two pseudo items are always
/// there: "erc-exclusions" (sch_erc.h) and "project-file", the whole .kicad_pro (project_file.h).
std::string SchCollabStateOf( int aSch, const std::string& aKiid );

/// The sheet files of the hierarchy, in KiCad's order, and one's path relative to the project ('/' separators).
std::vector<SCH_SCREEN*> SchSheetFiles( SCHEMATIC& aSch );
std::string              SchSheetFileRel( SCHEMATIC& aSch, SCH_SCREEN* aScreen );

/// The project file as KiCad saves it (the ERC settings stored into it first): what the save holds
/// for the .kicad_pro, and the "project-file" item's text.
std::string SchProjectFileText( SCHEMATIC& aSch );

/// Every sheet file of the hierarchy as KiCad saves it now: {"<path relative to the project>": text}.
/// What every copy of the document saves, and what a client loads.
std::string SchCollabSave( int aSch );

/// Fingerprint of KiCad's s-expression of every sheet file, {"<path>": hash} (convergence checks).
std::string SchCollabFingerprints( int aSch );

/// Round-trip fidelity of both encodings for every top-level item of every sheet file: KiCad's
/// s-expression of the item vs of Deserialize(Serialize(item)) (protobuf) and of the item parsed
/// back from its s-expression. Per-class counts, where the first differences are, examples.
std::string SchFidelityReport( int aSch, int aMaxExamples );

/// The project's schematic for an older KiCad (kicad-cli `sch downgrade`, KiCad's Export for Older
/// KiCad Version, on the sheets as they are now): {"ok", "target", "targetName", "schVersion", "lossy",
/// "blocked", "entries": [{"bucket","feature","detail","count"}], "error"?, "files": {"<path>": text}}
/// (the sheet files and the .kicad_pro). A lossy export needs @a aForce; a dry run only classifies.
/// @a aBoardProject, when the project has a board, is the board's .kicad_pro: its sections are the ones
/// exported (project_file.h ProjectFileWithBoard()).
std::string SchExportOlder( int aSch, const std::string& aTarget, bool aDryRun, bool aForce,
                            const std::string& aBoardProject );

/// Apply-path fidelity on this copy (changes it): every top-level item set to its own state
/// (modify), then every item but sheets removed and added back from its state (add); each time the
/// sheet files are compared with the save before. {"modify": {"same", "files"}, "readd": {...}}.
std::string SchApplyRoundTrip( int aSch );

/// Set properties by KiCad property name on a top-level item, e.g. {"Value":"10k"}; returns the ops.
std::string SchEditSetProps( int aSch, const std::string& aKiid, const std::string& aValuesJson );

/// Give items whose KIID another item of the hierarchy already has a new one (KiCad's
/// SCH_SCREENS::ReplaceDuplicateTimeStamps, which eeschema runs on legacy files and annotation):
/// ops name items by KIID. Run once where a document is made; returns how many changed.
int SchReplaceDuplicateKiids( int aSch );

/// The top-level items of a sheet file ("" for all files): [{"kiid","class","parent","x","y","bbox",
/// "ref"?, "pins"?, "power"?}] (nm; "ref": a symbol's reference on the first sheet showing it, a sheet's name;
/// "pins": a symbol's unit's pins there; "power": a power symbol), at most @a aLimit (0: all).
std::string SchListItems( int aSch, const std::string& aFile, int aLimit );

/// One item as History lists it: {"type" (KiCad's class; a project piece's: its type), "label" ("R5", "GND",
/// "Wire"; "" for a project piece, which the server names), "bbox"?: [x, y, w, h] (nm), "parent": its sheet file,
/// "kiid": the item's (a symbol's, asked for one of its fields)}, or "null" if there is none.
std::string SchItemInfo( int aSch, const std::string& aKiid );

/// What changed in an item from one of its states to another, as ItemChanges() (collab.h) has it.
std::string SchItemChanges( int aSch, const std::string& aBefore, const std::string& aAfter );

/// A top-level item of the sheet file @a aRel, and nullptr if the file has none of that KIID.
SCH_ITEM* SchItemIn( SCHEMATIC& aSch, const std::string& aRel, const std::string& aKiid );

/// A sheet file's path in the project, with '/' separators (an op's "parent").
std::string SchSheetFileOf( SCHEMATIC& aSch, SCH_SCREEN* aScreen );

/// A commit for the tools that push their edits themselves (SCH_TOOL_BASE::HostSetCommits()): Push() is SchPushCaptured(),
/// and its ops go to @a aPushed.
std::unique_ptr<SCH_COMMIT> SchMakeToolCommit( int aSch, std::function<void( const nlohmann::json& )> aPushed );


/// The sheet files under @a aSheet (its own and its sub-sheets', recursively) as KiCad saves them,
/// {"<path in the project>": base64}: what a sheet's add carries when the files are new to the
/// hierarchy, and what eeschema's clipboard remembers of a copied sheet (sch_clipboard.h).
std::string SchSheetFiles( int aSch, SCH_SHEET* aSheet );

/// Give @a aSheet (which has no file yet, in @a aParentScreen) the file named by its file name from
/// @a aFilesJson (SchSheetFiles()), its sub-sheets resolved the same way (the hierarchy's files
/// first): false, and nothing done, when @a aFilesJson does not have it.
bool SchAttachSheetFile( int aSch, SCH_SHEET* aSheet, SCH_SCREEN* aParentScreen, const std::string& aFilesJson );
} // namespace SHAREDCOPPER

#endif
