/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: what the parts of the symbol editor's tools share (sym_tools.cpp: selecting, moving, pins and
 * properties; sym_drawing.cpp: graphics, their edit points, text and the clipboard). sym_tools.h is the API.
 */

#ifndef SHAREDCOPPER_SYM_TOOLS_STATE_H
#define SHAREDCOPPER_SYM_TOOLS_STATE_H

#include "sch_tool_state.h"
#include "sym_library.h"

#include <sch_commit.h>
#include <sch_item.h>
#include <tool/tool_manager.h>
#include <tools/symbol_edit_host.h>

#include <nlohmann/json.hpp>

#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <vector>

class EE_GRAPHIC_TOOL;
class LIB_SYMBOL;
class SCH_POINT_EDITOR;
class SYMBOL_EDITOR_EDIT_TOOL;
class SYMBOL_EDITOR_MOVE_TOOL;
class SYMBOL_EDITOR_PIN_TOOL;

namespace SHAREDCOPPER::SYM_TOOL
{

struct TOOLS : SCH_TOOL_STATE
{
    int                      lib = 0;
    SYMBOL_EDIT_HOST         host;
    SYMBOL_EDITOR_MOVE_TOOL* move = nullptr;
    SYMBOL_EDITOR_EDIT_TOOL* edit = nullptr;
    SYMBOL_EDITOR_PIN_TOOL*  pins = nullptr;
    EE_GRAPHIC_TOOL*         graphics = nullptr;
    SCH_POINT_EDITOR*        points = nullptr;
    KIID                     symbol = niluuid;   ///< the symbol shown (a viewer on its way out no longer says)
    bool                     syncPins = true;    ///< SYMBOL_EDITOR_SETTINGS::m_SyncPinEdit
    bool                     editable = false;   ///< the library can be edited: a selected shape shows its points

    /// A move in progress
    std::unique_ptr<SYM_LIB_EDIT> moveEdit;
    std::unique_ptr<SCH_COMMIT>   moveCommit;

    /// A new pin or text on the pointer
    std::unique_ptr<SCH_ITEM> placing;
    KIID                      lastPin = niluuid;

    /// The drawing tool in use ("": none), and what the text box drawn last still needs
    std::string drawTool;

    /// An edit point's drag, from the press on
    std::unique_ptr<SYM_LIB_EDIT> pointEdit;
    bool                          pointDragged = false;

    /// A tool made the symbol's items anew (SYMBOL_EDIT_HOST::RebuildView): it committed something
    bool rebuilt = false;

    /// KiCad's question about a pin, and whether the user already said yes to it
    std::string question;
    bool        anyway = false;

    std::vector<KIID> kept;                      ///< the selection, while the symbols are changed

    // Declared last, so it (and its tools) goes before what they use
    std::unique_ptr<TOOL_MANAGER> tools;

    ~TOOLS();

    static bool Syncable( const LIB_SYMBOL* s );

    SYMBOL_EDIT_STATE State();
};


using HANDLER = std::function<nlohmann::json( TOOLS&, const nlohmann::json& )>;
using HANDLERS = std::map<std::string, HANDLER>;

inline double x( const nlohmann::json& in ) { return in.value( "x", 0.0 ); }
inline double y( const nlohmann::json& in ) { return in.value( "y", 0.0 ); }
inline int    mods( const nlohmann::json& in ) { return in.value( "mods", 0 ); }

nlohmann::json fail( TOOLS& s, const std::string& aError );
SCH_ITEM*      itemOf( LIB_SYMBOL* aSymbol, const std::string& aKiid );
void           selectAgain( TOOLS& s, const std::vector<KIID>& aKiids );

/// One edit, from @a aRun to its ops, of the selection or the item under the pointer
nlohmann::json runEdit( TOOLS& s, const nlohmann::json& in, const std::function<void()>& aRun );

/// The items follow the pointer from here; @a aAdd puts them there first (false: nothing to add).
nlohmann::json moveBegin( TOOLS& s, const nlohmann::json& in,
                          const std::function<bool( SCH_COMMIT& )>& aAdd = nullptr );
void           cancelMove( TOOLS& s );

/// Put @a aItem on the pointer, until "placeEnd".
nlohmann::json placeItem( TOOLS& s, const nlohmann::json& in, std::unique_ptr<SCH_ITEM> aItem );
void           cancelPlacing( TOOLS& s );


// ---- sym_drawing.cpp

const HANDLERS& drawHandlers();

/// Before anything but an event of the edit points' own: they go, and come back with drawSettle().
void drawEndPoints( TOOLS& s );

/// After an event: the drawing tool in use goes on, a selected shape shows its points. What @a aReply says of both.
void drawSettle( TOOLS& s, nlohmann::json& aReply );

/// The symbol shown is about to be another, or none.
void drawLeave( TOOLS& s );

void drawRedrawn( TOOLS& s );
void drawSuspend( TOOLS& s );
void drawResume( TOOLS& s );

} // namespace SHAREDCOPPER::SYM_TOOL

#endif
