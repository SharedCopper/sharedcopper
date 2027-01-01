/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: what the schematic's selection (sch_selection.cpp) and the symbol editor's (sym_tools.cpp) share:
 * eeschema's SCH_SELECTION_TOOL with no frame, asked one UI event at a time, and its state as the replies' JSON
 * (sch_selection.h describes them).
 */

#ifndef SHAREDCOPPER_SCH_TOOL_STATE_H
#define SHAREDCOPPER_SCH_TOOL_STATE_H

#include "view_controls.h"

#include <kiid.h>
#include <math/box2.h>
#include <math/vector2d.h>
#include <mouse_drag_action.h>
#include <project/sch_project_settings.h>

#include <nlohmann/json.hpp>

#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

class EDA_ITEM;
class SCH_SELECTION_TOOL;
class UNITS_PROVIDER;
class wxString;

namespace SHAREDCOPPER
{
/// The answer to a clarification menu
struct SCH_TOOL_CHOICE
{
    std::string kiid;
    bool        more = false;
};


/// A clarification menu waiting for its answer
struct SCH_TOOL_PENDING
{
    nlohmann::json candidates = nlohmann::json::array();
    bool           more = false;
};


/// What an item is, in the page's words: KiCad's description but for a closed polygon and a rectangle, whose own count the
/// corner that closes it, or lack a comma.
std::string describeItem( const EDA_ITEM& aItem, bool aFull );

/// Whether a shape ends where it starts (a drawn polygon repeats its first corner, which KiCad's IsClosed() leaves out).
bool closedOutline( const EDA_ITEM& aItem );


struct SCH_TOOL_STATE
{
    SCH_SELECTION_TOOL*                         sel = nullptr;
    KIGFX::VIEW*                                view = nullptr;
    std::unique_ptr<WEB_VIEW_CONTROLS>          controls;
    std::vector<KIID>                           kiids;
    MOUSE_DRAG_ACTION                           dragAction = MOUSE_DRAG_ACTION::DRAG_SELECTED;
    std::optional<SCH_TOOL_CHOICE>              choice;
    std::optional<SCH_TOOL_PENDING>             pending;
    std::optional<SCH_SELECTION_FILTER_OPTIONS> rejected;
    VECTOR2I                                    areaOrigin;
    bool                                        areaActive = false;

    /// The selection tool's questions (which of several items) and refusals (the filter) come to this state, which
    /// must stay where it is from now on.
    void AttachHandlers();

    void SyncKiids();

    /// The selection, and what the last event asked or refused
    nlohmann::json Reply();

    /// Latch the event's modifiers and put the pointer there, as the tool dispatcher does.
    VECTOR2I StartEvent( double aX, double aY, int aMods );
    void     PointAt( double aX, double aY );

    nlohmann::json DragStart( double aX, double aY, int aMods );
    nlohmann::json AreaMove( double aX, double aY );
    nlohmann::json AreaEnd( double aX, double aY );
    void           AreaCancel();

    /// In place of the rectangle: the outline drawn so far ([x, y, ...] in nm), and at the end what it takes. Drawn
    /// clockwise it is what is inside, else what it touches.
    nlohmann::json Lasso( const nlohmann::json& aPoints, bool aEnd );
    nlohmann::json Cancel();

    /// eeschema's Interactive Delete Tool (SCH_TOOL_BASE::InteractiveDelete()): what a click there deletes, bright until
    /// the next call; with "take" it is selected instead, for the edit tool. @a aIn: {"x", "y", "take"}, or {} for
    /// nothing. {"ok", "kiid", "locked"}, without a kiid where nothing is. @a aPins: pins too (the symbol editor's;
    /// KiCad's list of what can be deleted leaves them out).
    nlohmann::json Deletable( const nlohmann::json& aIn, const std::function<EDA_ITEM*( const KIID& )>& aResolve,
                              bool aPins = false );

private:
    KIID m_bright = niluuid;
};


namespace SCH_TOOL
{
std::string utf8( const wxString& aStr );
std::string kiidStr( const KIID& aId );

/// nm (the API's unit) to schematic IU (100 nm) and back
VECTOR2I        toIU( double aX, double aY );
nlohmann::json  boxNm( const BOX2I& aBox );
UNITS_PROVIDER& unitsProvider();

nlohmann::json    filterJson( const SCH_SELECTION_FILTER_OPTIONS& f );
void              filterFrom( SCH_SELECTION_FILTER_OPTIONS& f, const nlohmann::json& j );
const char*       dragActionName( MOUSE_DRAG_ACTION a );
MOUSE_DRAG_ACTION dragActionFrom( const std::string& aName, MOUSE_DRAG_ACTION aElse );
} // namespace SCH_TOOL
} // namespace SHAREDCOPPER

#endif
