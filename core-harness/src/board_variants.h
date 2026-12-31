/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a board's design variants: which parts are fitted, and what their fields say, in each version of a
 * product. The names and descriptions are one piece, "board-variants" (board_setup.h): {"variants": [{"name",
 * "description"?}]}, in the board file's order. What a variant changes is in the footprints. A project's variants come
 * from its schematic (sch_symbol_edits.h) with Update PCB from Schematic; a board without one has its own.
 *
 * Which variant is shown is this copy's own, not an op: what is changed meanwhile goes into that variant.
 */

#ifndef SHAREDCOPPER_BOARD_VARIANTS_H
#define SHAREDCOPPER_BOARD_VARIANTS_H

#include <string>
#include <vector>

#include <nlohmann/json_fwd.hpp>

class BOARD;
class FOOTPRINT;
class wxString;

namespace SHAREDCOPPER
{
inline constexpr const char* BOARD_VARIANTS_KIID = "board-variants";

nlohmann::json BoardVariantsJson( const BOARD& aBoard );

/// Set what @a aState has; whether anything changed.
bool        BoardVariantsSet( BOARD& aBoard, const nlohmann::json& aState );
std::string BoardVariantsCheck( const nlohmann::json& aState, std::string* aInvalid );

/// {"ok", "variants", "current"}.
std::string BoardVariants( int aBoard );

/// {"action": "add" | "delete" | "rename" | "copy" | "describe", "name", "newName"?, "description"?}: one op group.
/// {"ok", "ops", "variants", "current"} or an error.
std::string BoardVariantEdit( int aBoard, const std::string& aJson );

/// Show the variant @a aName ("" the default) in this copy.
std::string BoardSetCurrentVariant( int aBoard, const std::string& aName );

/// Do not Populate and the exclusions, which a footprint has in each variant: the property @a aName in the variant that
/// is shown (PCB_PROPERTIES_PANEL). False: not one of them, or the default is shown.
bool VariantAttribute( const FOOTPRINT& aFootprint, const wxString& aName, bool& aValue );
bool SetVariantAttribute( FOOTPRINT& aFootprint, const wxString& aName, bool aValue );

/// The variants that @a aBefore and @a aAfter have differently (item_changes.h: each is a property).
std::vector<wxString> ChangedVariants( const FOOTPRINT& aBefore, const FOOTPRINT& aAfter );

/// @a aTarget has in the variant @a aName what @a aSource has.
void     TakeVariant( FOOTPRINT& aTarget, const FOOTPRINT& aSource, const wxString& aName );
wxString VariantSummary( const FOOTPRINT& aFootprint, const wxString& aName );
} // namespace SHAREDCOPPER

#endif
