/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: Board Setup's pages whose settings are in the board file itself (M11 e3), as pieces of the
 * board document beside the project file's (board_setup.h, which dispatches to these). A piece's state
 * is our JSON of KiCad's objects (lengths in mm), canonical as KiCad's save and load give it back, so a
 * copy that applied the ops and one that loaded the saved file hold the same state:
 *   "board-stackup"     Physical Stackup: copper layer count, the stackup's layers, impedance control
 *   "board-layers"      Board Editor Layers: layer names, copper types, technical and user layers
 *   "board-finish"      Board Finish: copper finish, edge connector and plating, via protection
 *   "board-mask-paste"  Solder Mask/Paste (the mask to copper clearance is the project file's)
 *   "board-drill-chart" Drill Chart (the drill symbol profile)
 * and the board file's values of three project-file pieces: "board-formatting"'s dashed line ratios,
 * "board-zones"' hatch offsets and "board-teardrops"' legacy teardrops flag (Edit Teardrops clears it).
 *
 * Fewer layers remove what was on them (PANEL_SETUP_LAYERS::TransferDataFromWindow()): the editing copy
 * removes it in a commit whose item ops travel with the pieces' (one group, one undo step), and every
 * copy applying a group that disables layers removes what is left there (RemoveItemsOffLayers()).
 */

#ifndef SHAREDCOPPER_BOARD_FILE_SETUP_H
#define SHAREDCOPPER_BOARD_FILE_SETUP_H

#include <set>
#include <string>
#include <vector>

#include <nlohmann/json.hpp>

#include <lset.h>

class BOARD;
class BOARD_COMMIT;
class BOARD_ITEM;

namespace SHAREDCOPPER
{
/// The board-file pieces, in the order a group applies them.
const std::vector<std::string>& BoardFilePieceKiids();
bool BoardFilePieceIs( const std::string& aKiid );
const char* BoardFilePieceType( const std::string& aKiid );
nlohmann::json BoardFilePieceJson( BOARD& aBoard, const std::string& aKiid );
/// KiCad's defaults for this board (Reset to Defaults).
nlohmann::json BoardFilePieceDefault( BOARD& aBoard, const std::string& aKiid );
void BoardFilePieceSet( BOARD& aBoard, const std::string& aKiid, const nlohmann::json& aState );
/// The JSON pointers a change of the piece may name are under these.
std::vector<std::string> BoardFilePiecePointers( const std::string& aKiid );
/// The panel's checks: KiCad's message, @a aInvalid the pointer refused; empty when the state is fine.
std::string BoardFilePieceCheck( const std::string& aKiid, const nlohmann::json& aState, std::string* aInvalid );

// ---- the board file's values inside "board-formatting", "board-zones" and "board-teardrops" (empty for
// other pieces)

void BoardFileExtraJson( BOARD& aBoard, const std::string& aKiid, nlohmann::json& aState );
void BoardFileExtraDefault( const std::string& aKiid, nlohmann::json& aState );
void BoardFileExtraSet( BOARD& aBoard, const std::string& aKiid, const nlohmann::json& aState );
std::vector<std::string> BoardFileExtraPointers( const std::string& aKiid );
std::string BoardFileExtraCheck( const std::string& aKiid, const nlohmann::json& aState, std::string* aInvalid );

// ---- what fewer layers remove

/// The layers @a aState of "board-stackup" or "board-layers" would leave enabled.
LSET BoardLayersAfter( BOARD& aBoard, const std::string& aKiid, const nlohmann::json& aState );

/// What disabling @a aRemoved layers removes: {"layers": [{"layer", "items"}], "items": n,
/// "footprintLayers": [layers footprints keep items on]}.
nlohmann::json BoardRemovals( BOARD& aBoard, const LSET& aRemoved );

/// BOARD::RemoveAllItemsOnLayer() through @a aCommit for each of @a aRemoved (items in @a aSkip left).
void RemoveItemsOffLayers( BOARD& aBoard, BOARD_COMMIT& aCommit, const LSET& aRemoved,
                           const std::set<BOARD_ITEM*>& aSkip );

/// PANEL_SETUP_LAYERS::transferDataFromWindow(): through holes get every inner layer when the enabled
/// layers change.
void HolesOnInnerLayers( BOARD& aBoard, BOARD_COMMIT& aCommit );

/// Whether a track, arc or blind or buried via is on a copper layer the board does not have (what
/// routing on a layer someone removed meanwhile would add; KiCad itself keeps other items on
/// disabled layers).
bool ItemOffBoardLayers( BOARD& aBoard, const BOARD_ITEM& aItem );

// ---- the pages' choices

/// Board Finish's finishes, the stackup's materials and colours, the user layers there are.
nlohmann::json BoardFileChoices();

/// The stackup @a aState would have with @a aCopperLayers copper layers: {"layers"}.
nlohmann::json BoardStackupPreview( BOARD& aBoard, const nlohmann::json& aState, int aCopperLayers );

/// Physical Stackup's Export to Clipboard (BuildStackupReport(), mm).
std::string BoardStackupText( BOARD& aBoard );
} // namespace SHAREDCOPPER

#endif
