/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb: eeschema's Schematic Setup (DIALOG_SCHEMATIC_SETUP) as project-settings ops (M10 d).
 *
 * Every page is a piece of the project file (.kicad_pro), a project item of the schematic's document
 * (sch_project_items.h) whose state is KiCad's own JSON for the page's parameters, nested as KiCad
 * stores them in the settings object that owns them:
 *   "sch-formatting"   Formatting (PANEL_SETUP_FORMATTING): SCHEMATIC_SETTINGS' drawing.*, connection_grid_size
 *   "annotation"       Annotation (PANEL_EESCHEMA_ANNOTATION_OPTIONS): unit notation, order, numbering,
 *                      reference reuse, reused sheets, pasted sheets (M10 g's item, extended)
 *   "field-templates"  Field Name Templates (PANEL_TEMPLATE_FIELDNAMES): PROJECT_FILE's
 *                      schematic.drawing.field_names
 *   "erc-severities"   Violation Severity (PANEL_SETUP_SEVERITIES): ERC_SETTINGS' rule_severities
 *   "symbol-parity"    Compare Symbol with Library (PANEL_SETUP_SYMBOL_PARITY): compare_symbols.*
 *   "erc-pin-map"      Pin Conflicts Map (PANEL_SETUP_PINMAP): ERC_SETTINGS' pin_map
 * (BOM Presets is c's "bom-presets" item.) The values are read and set through KiCad's own PARAM objects
 * (each parameter's Store() and Load(), as the settings' file load and save do), so a state is exactly
 * what KiCad writes for those parameters, and the schematic's save writes them as KiCad does.
 *
 * Each change is one modify op on the page's item, with `props` (JSON pointers of the parameters that
 * changed, objects descended into, arrays and values whole) and `complete`: two people changing
 * different settings of one page both keep theirs (the server's per-property merge), and undo puts back
 * only what the op changed.
 */

#ifndef KICADWEB_SCH_SETUP_H
#define KICADWEB_SCH_SETUP_H

#include <optional>
#include <string>
#include <vector>

#include <nlohmann/json_fwd.hpp>

class SCHEMATIC;

namespace KICADWEB
{
inline constexpr const char* FORMATTING_KIID = "sch-formatting";
inline constexpr const char* FIELD_TEMPLATES_KIID = "field-templates";
inline constexpr const char* ERC_SEVERITIES_KIID = "erc-severities";
inline constexpr const char* SYMBOL_PARITY_KIID = "symbol-parity";
inline constexpr const char* PIN_MAP_KIID = "erc-pin-map";

/// Schematic Setup's pages: {"ok", "pages": {kiid: state}, "defaults": {kiid: state} (KiCad's, for each
/// page's Reset to Defaults), "severities": [{"key", "title", "heading"?, "pinMap"?}] (the Violation
/// Severity page's rows in KiCad's order), "pinTypes": [names] (the Pin Conflicts Map's rows)}.
std::string SchSetup( int aSch );

/// Change a page: {"kiid", "changes": {"<JSON pointer>": value}} with KiCad's checks (the panels'
/// validators). {"ok", "ops", "state"} or {"ok": false, "error", "invalid"? (the pointer refused)}.
std::string SchSetupSet( int aSch, const std::string& aJson );

/// Whether @a aKiid is one of Setup's pieces (the annotation item included).
bool SchSetupIsPiece( const std::string& aKiid );

/// A piece's state (base64 of its JSON) and setting it (a state from an op; parameters it leaves out
/// stay as they are). False with @a aError when it is not one.
std::string SchSetupPieceState( SCHEMATIC& aSch, const std::string& aKiid );
bool        SchSetupPieceSetState( SCHEMATIC& aSch, const std::string& aKiid, const std::string& aState,
                                   std::string* aError );

/// Write the pieces that live in the schematic's settings into the project file's JSON, as KiCad's
/// save would (each parameter the file has, or one that is not KiCad's default). SchProjectFileText().
void SchSetupStoreToProjectFile( SCHEMATIC& aSch );

/// The JSON pointers of the values that differ between two states (objects descended into).
std::vector<std::string> SchSettingsDiff( const nlohmann::json& aBefore, const nlohmann::json& aAfter );

/// A project item's state with only @a aProps (JSON pointers) taken from @a aState, the rest as the
/// item is now: the per-property merge of a `props` op. Empty when the states are not JSON objects.
std::optional<std::string> SchProjectItemMergeState( const std::string& aNow, const std::string& aState,
                                                     const std::vector<std::string>& aProps );
} // namespace KICADWEB

#endif
