/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: driving eeschema's shape tools and point editor (see sch_shape_events.h). Derived from KiCad sources
 * (Copyright The KiCad Developers, GPL-3.0-or-later).
 *
 * Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sch_shape_events.h"

#include <sch_shape.h>
#include <tool/actions.h>
#include <tool/edit_points.h>
#include <tools/sch_actions.h>
#include <tools/sch_point_editor.h>

#include <map>

using json = nlohmann::json;
using namespace SHAREDCOPPER;

namespace
{

/// By ARC_DRAW_MODE
const char* const ARC_MODES[] = { "center", "startEndMid", "startEndCenter", "tangent", "startDirEnd" };

/// By ARC_EDIT_MODE
const char* const ARC_EDIT_MODES[] = { "center", "endpoints", "angle" };


template <class MODE, size_t N>
std::optional<MODE> modeOf( const char* const ( &aNames )[N], const std::string& aName )
{
    for( size_t i = 0; i < N; ++i )
    {
        if( aName == aNames[i] )
            return (MODE) i;
    }

    return std::nullopt;
}


const TOOL_ACTION* arcAction( const std::string& aMode )
{
    const std::optional<ARC_DRAW_MODE> mode = modeOf<ARC_DRAW_MODE>( ARC_MODES, aMode );
    return mode ? &SCH_ACTIONS::DrawArcForMode( *mode ) : nullptr;
}

} // namespace


const TOOL_ACTION* SCH_TOOL::shapeAction( const std::string& aTool, bool aSymbol, const std::string& aArcMode )
{
    static const std::map<std::string, const TOOL_ACTION*> both = {
        { "rectangle", &SCH_ACTIONS::drawRectangle },   { "circle", &SCH_ACTIONS::drawCircle },
        { "ellipse", &SCH_ACTIONS::drawEllipse },       { "arc", &SCH_ACTIONS::drawArc },
        { "ellipseArc", &SCH_ACTIONS::drawEllipseArc }, { "bezier", &SCH_ACTIONS::drawBezier },
    };

    static const std::map<std::string, const TOOL_ACTION*> symbols = {
        { "lines", &SCH_ACTIONS::drawSymbolLines },
        { "polygon", &SCH_ACTIONS::drawSymbolPolygon },
        { "textBox", &SCH_ACTIONS::drawSymbolTextBox },
    };

    static const std::map<std::string, const TOOL_ACTION*> sheets = {
        { "polygon", &SCH_ACTIONS::drawPolygon },
        { "textBox", &SCH_ACTIONS::drawTextBox },
    };

    if( aTool == "arc" )
    {
        if( const TOOL_ACTION* inMode = arcAction( aArcMode ) )
            return inMode;
    }

    for( const auto* actions : { &both, aSymbol ? &symbols : &sheets } )
    {
        if( auto it = actions->find( aTool ); it != actions->end() )
            return it->second;
    }

    return nullptr;
}


const TOOL_ACTION* SCH_TOOL::shapeKey( const std::string& aKey, const std::string& aArcMode )
{
    static const std::map<std::string, const TOOL_ACTION*> keys = {
        { "finish", &ACTIONS::finishInteractive }, { "back", &ACTIONS::deleteLastPoint },
        { "posture", &ACTIONS::arcPosture },       { "cycle", &ACTIONS::cycleArcDrawMode },
        { "cancel", &ACTIONS::cancelInteractive },
    };

    if( aKey == "mode" )
        return arcAction( aArcMode );

    auto it = keys.find( aKey );
    return it == keys.end() ? nullptr : it->second;
}


const char* SCH_TOOL::arcModeName( ARC_DRAW_MODE aMode )
{
    return ARC_MODES[(int) aMode];
}


const char* SCH_TOOL::arcEditModeName( ARC_EDIT_MODE aMode )
{
    return ARC_EDIT_MODES[(int) aMode];
}


std::optional<ARC_EDIT_MODE> SCH_TOOL::arcEditModeFrom( const std::string& aName )
{
    return modeOf<ARC_EDIT_MODE>( ARC_EDIT_MODES, aName );
}


TOOL_EVENT SCH_TOOL::mouseEvent( SCH_TOOL_STATE& s, double aX, double aY, int aMods, TOOL_ACTIONS aAction, int aButton )
{
    const int kicad = ( aMods & 1 ? MD_SHIFT : 0 ) | ( aMods & 2 ? MD_CTRL : 0 ) | ( aMods & 4 ? MD_ALT : 0 );

    s.PointAt( aX, aY );

    TOOL_EVENT evt( TC_MOUSE, aAction, aButton | kicad );
    evt.SetMousePosition( VECTOR2D( aX / 100.0, aY / 100.0 ) );
    return evt;
}


json SCH_TOOL::pointsJson( SCH_POINT_EDITOR& aPoints, ARC_EDIT_MODE aMode )
{
    json at = json::array();
    bool arc = false;

    if( const EDIT_POINTS* points = aPoints.HostPoints() )
    {
        auto add = [&]( const EDIT_POINT& aPoint )
        {
            at.push_back( { (double) aPoint.GetPosition().x * 100, (double) aPoint.GetPosition().y * 100 } );
        };

        for( unsigned i = 0; i < points->PointsSize(); ++i )
            add( points->Point( i ) );

        for( unsigned i = 0; i < points->LinesSize(); ++i )
            add( points->Line( i ) );

        const SCH_SHAPE* shape = dynamic_cast<const SCH_SHAPE*>( points->GetParent() );
        arc = shape && shape->GetShape() == SHAPE_T::ARC;
    }

    json j = { { "at", at },
               { "hovered", aPoints.HasPoint() },
               { "dragging", aPoints.IsDragging() },
               { "corners",
                 { { "add", aPoints.HostCanCorner( SCH_ACTIONS::pointEditorAddCorner ) },
                   { "remove", aPoints.HostCanCorner( SCH_ACTIONS::pointEditorRemoveCorner ) } } } };

    if( arc )
        j["arcEditMode"] = arcEditModeName( aMode );

    return j;
}
