/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb collaboration layer for schematics (docs/design/collab-protocol.md, "Schematics"): the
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

#ifndef KICADWEB_SCH_COLLAB_H
#define KICADWEB_SCH_COLLAB_H

#include <string>

namespace KICADWEB
{
/// Apply ops (JSON array) atomically: all are validated first, nothing changes if one fails.
/// Op JSON: {"kind": "add" | "modify" | "props" | "remove", "kiid", "state"?, "parent"? (add: the
/// sheet file), "props"? (props: names)}. @a aCapture also returns the resulting ops (the canonical
/// after-states, including the commit's clean-up), as the server does.
/// @return {"ok":true,"ops":[...]} or {"ok":false,"error":"...","index":n}
std::string SchCollabApply( int aSch, const std::string& aOpsJson, bool aCapture );

/// {"kiid","type","parent","state","fp"} of a top-level item, or "null".
std::string SchCollabStateOf( int aSch, const std::string& aKiid );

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
std::string SchExportOlder( int aSch, const std::string& aTarget, bool aDryRun, bool aForce );

/// Apply-path fidelity on this copy (changes it): every top-level item set to its own state
/// (modify), then every item but sheets removed and added back from its state (add); each time the
/// sheet files are compared with the save before. {"modify": {"same", "files"}, "readd": {...}}.
std::string SchApplyRoundTrip( int aSch );

/// Interactive move of top-level items (JSON array of KIIDs), by a total offset from the start
/// (nm), then end (one commit, its ops; eeschema's clean-up runs at the push) or cancel.
std::string SchEditDragBegin( int aSch, const std::string& aKiidsJson );
void        SchEditDragMove( int aSch, double aDx, double aDy );
std::string SchEditDragEnd( int aSch );
void        SchEditDragCancel( int aSch );

/// Delete items (JSON array of KIIDs) in one commit; returns the ops.
std::string SchEditDelete( int aSch, const std::string& aKiidsJson );

/// Set properties by KiCad property name on a top-level item, e.g. {"Value":"10k"}; returns the ops.
std::string SchEditSetProps( int aSch, const std::string& aKiid, const std::string& aValuesJson );

/// Give items whose KIID another item of the hierarchy already has a new one (KiCad's
/// SCH_SCREENS::ReplaceDuplicateTimeStamps, which eeschema runs on legacy files and annotation):
/// ops name items by KIID. Run once where a document is made; returns how many changed.
int SchReplaceDuplicateKiids( int aSch );

/// The top-level items of a sheet file ("" for all files): [{"kiid","class","parent","x","y","bbox"}]
/// (nm), at most @a aLimit (0: all).
std::string SchListItems( int aSch, const std::string& aFile, int aLimit );
} // namespace KICADWEB

#endif
