/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: eeschema's symbol edits beyond the selection tools (M10 g):
 *  - Change Symbols / Update Symbols from Library: DIALOG_CHANGE_SYMBOLS' logic, which KiCad patch 0070
 *    moved into CHANGE_SYMBOLS, with the dialog's choices as JSON, library symbols from the project's
 *    symbol library table first (as KiCad's project table hides a global library of the same name),
 *    then the official libraries the page fetched (<libRoot>/<nickname>.kicad_symdir), one capturing
 *    commit (one op group) and KiCad's report lines.
 *  - a pin's alternate function (SCH_EDIT_FRAME::SetAltPinFunction(), the pin's context menu).
 *  - design variants: the variant set and descriptions are the project's (the "variants" project
 *    item, KiCad's schematic.variants in the .kicad_pro); a symbol's per-variant values are the
 *    symbol's own (its state). Adding, removing, renaming, copying and describing a variant is
 *    SCHEMATIC's own code (as the IPC API's handlers call it): one op group with the symbols it
 *    changed and the project item. Which variant a person views and edits is theirs alone (eeschema
 *    keeps it per frame): SchSetCurrentVariant() changes only this copy.
 *  - the Annotate dialog's "Reused Sheets" choice (SCHEMATIC_SETTINGS' annotation.reused_sheet_suffixes,
 *    a project setting every copy draws references with): the "annotation" project item, since M10 d
 *    Schematic Setup's Annotation page (sch_setup.h).
 */

#ifndef SHAREDCOPPER_SCH_SYMBOL_EDITS_H
#define SHAREDCOPPER_SCH_SYMBOL_EDITS_H

#include <string>

#include <nlohmann/json_fwd.hpp>

class SCHEMATIC;

namespace SHAREDCOPPER
{
inline constexpr const char* VARIANTS_KIID = "variants";
inline constexpr const char* ANNOTATION_KIID = "annotation";

/// The Change Symbols / Update Symbols dialog's state for these choices: {"mode": "update"|"change",
/// "match": "all"|"selected"|"reference"|"value"|"libId", "reference"?, "value"?, "matchId"?, "newId"?
/// (change), "kiid"? (the symbol the dialog was opened on), "libRoot"? (default "/symlib")}. Replies
/// {"ok", "symbol"?: {"kiid", "reference", "value", "libId"} (the dialog's prefill), "options": the
/// dialog's defaults for the mode, "fields": [{"name", "mandatory", "checked"}] (its field list),
/// "matches": [{"kiid", "references", "libId"}], "libraries": [{"nickname", "project", "available"}]
/// (what the matches and the new symbol need; an official one not available is for the page to fetch)}.
std::string SchChangeSymbolsInfo( int aSch, const std::string& aJson );

/// Change or update: the same choices plus "fields": [names to update] and "options": {"removeExtraFields",
/// "resetEmptyFields", "resetFieldText", "resetFieldVisibilities", "resetFieldEffects",
/// "resetFieldPositions", "resetAttributes", "resetPinTextVisibility", "resetAlternatePin",
/// "resetPinMapOverrides", "resetCustomPower"} (any left out: the dialog's default). {"ok", "ops",
/// "processed", "messages": [{"severity", "text"}]}.
std::string SchChangeSymbols( int aSch, const std::string& aJson );

/// eeschema's Edit Symbol Library Links: the library symbols the schematic's symbols name, by library and name: {"ok",
/// "links": [{"libId", "symbols": how many, "references", "found"?: the library has it (left out while the page still
/// has to fetch the library)}], "libraries": what they need (LibNeed())}.
std::string SchSymbolLinks( int aSch, const std::string& aLibRoot );

/// Point symbols to other library symbols, whose drawing and pins they take: {"links": [{"from", "to"}], "updateFields"
/// (their fields' texts too), "libRoot"?}. Replies as SchChangeSymbols(). One that isn't found, or has too few units, is
/// in "messages" and changes nothing.
std::string SchEditSymbolLinks( int aSch, const std::string& aJson );

/// The library symbols that the schematic's symbols are (eeschema's Export Symbols): {"power": power symbols too, "selected"?
/// (ids: only these)}. {"ok", "parts": [{"name", "from": [library ids], "count", "changed": [references of the ones that differ
/// from "text"], "text"}], "power": the power symbols left out}.
std::string SchLibraryParts( int aSch, const std::string& aJson );

/// Give the schematic's symbols other library ids, and keep what they are: {"links": [{"from", "to"}], "selected"?}. {"ok",
/// "ops", "count"}.
std::string SchLinkParts( int aSch, const std::string& aJson );

/// eeschema's Compare Symbol with Library: {"ok", "reference", "lib", "name", "library"?: what the page has to fetch first
/// (LibNeed()), "missing"?: why there is nothing to compare it with, "same", "fieldsOnly": only its fields differ, "differences":
/// [{"severity", "text"}] (KiCad's words), "placed", "saved": the unit and body style in the schematic and in the library, as SVGs of one size}.
std::string SchCompareSymbol( int aSch, const std::string& aKiid, const std::string& aLibRoot );

/// Set a symbol pin's alternate function ("" or the pin's own name: the default). The ops.
std::string SchEditSetPinAlt( int aSch, const std::string& aPinKiid, const std::string& aAlt );

/// eeschema's Set Variant Symbol and Clear Variant Symbol, for the variant that is shown: {"kiid", "libId": the library
/// symbol it has there ("": its own again), "libRoot"?}. {"ok", "ops"}, or {"ok": false, "error", "issues"?: why its pins
/// don't fit, a sentence each}.
std::string SchSetVariantSymbol( int aSch, const std::string& aJson );

/// {"ok", "variants": [{"name", "description"}], "current"} ("" is KiCad's default variant).
std::string SchVariants( int aSch );

/// {"action": "add"|"delete"|"rename"|"copy"|"describe", "name", "newName"? (rename, copy),
/// "description"?}: {"ok", "ops"} or {"ok": false, "error"} (the IPC API's messages).
std::string SchVariantEdit( int aSch, const std::string& aJson );

/// The variant this copy shows and edits ("" the default); the viewers and the open Symbol Fields
/// Table follow. Not an op. Replies as SchVariants().
std::string SchSetCurrentVariant( int aSch, const std::string& aName );

/// The "variants" project item's state (sch_project_items.h), and the "annotation" item's (Schematic
/// Setup's Annotation page, sch_setup.h).
std::string SchVariantsState( SCHEMATIC& aSch );
bool        SchVariantsSetState( SCHEMATIC& aSch, const std::string& aState, std::string* aError );
std::string SchAnnotationState( SCHEMATIC& aSch );

/// A modify op on a project item whose state was @a aBefore, if it changed.
void SchAppendProjectItemOp( SCHEMATIC& aSch, const char* aKiid, const std::string& aBefore, nlohmann::json& aOps );
} // namespace SHAREDCOPPER

#endif
