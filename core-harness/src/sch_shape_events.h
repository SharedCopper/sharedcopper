/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: what the schematic (sch_drawing.cpp, sch_points.cpp) and the symbol editor (sym_drawing.cpp) share in
 * driving eeschema's EE_GRAPHIC_TOOL and SCH_POINT_EDITOR: the page's names for their actions and modes, the events a
 * tool dispatcher would make, and an item's edit points as JSON.
 */

#ifndef SHAREDCOPPER_SCH_SHAPE_EVENTS_H
#define SHAREDCOPPER_SCH_SHAPE_EVENTS_H

#include "sch_tool_state.h"

#include <settings/app_settings.h>
#include <tool/tool_event.h>

#include <nlohmann/json_fwd.hpp>

#include <optional>
#include <string>

class SCH_POINT_EDITOR;
class TOOL_ACTION;

namespace SHAREDCOPPER::SCH_TOOL
{

/// The action of a shape tool: "rectangle", "circle", "ellipse", "arc" (with one of the arc modes, or as it was last),
/// "ellipseArc", "bezier", "polygon", "textBox", and in the symbol editor (@a aSymbol) "lines"; nullptr for another name.
const TOOL_ACTION* shapeAction( const std::string& aTool, bool aSymbol, const std::string& aArcMode = "" );

/// The action of a key while drawing: "finish", "back", "posture", "cycle", "cancel", or "mode" with @a aArcMode.
const TOOL_ACTION* shapeKey( const std::string& aKey, const std::string& aArcMode = "" );

/// "center", "startEndMid", "startEndCenter", "tangent", "startDirEnd"
const char* arcModeName( ARC_DRAW_MODE aMode );

/// "center", "endpoints", "angle": what an arc keeps while one of its points is dragged
const char*                  arcEditModeName( ARC_EDIT_MODE aMode );
std::optional<ARC_EDIT_MODE> arcEditModeFrom( const std::string& aName );

/// A mouse event at the pointer, which goes there (nm; @a aMods as sch_selection.h's).
TOOL_EVENT mouseEvent( SCH_TOOL_STATE& s, double aX, double aY, int aMods, TOOL_ACTIONS aAction, int aButton );

/// {"at": [[x, y]] (nm), "hovered", "dragging", "corners": {"add", "remove"}, "arcEditMode"? (an arc's)}
nlohmann::json pointsJson( SCH_POINT_EDITOR& aPoints, ARC_EDIT_MODE aMode );

} // namespace SHAREDCOPPER::SCH_TOOL

#endif
