/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

#include "board_origins.h"
#include "board_setup.h"
#include "harness.h"

#include <board.h>
#include <board_design_settings.h>

#include <nlohmann/json.hpp>

#include <cmath>
#include <limits>

using json = nlohmann::json;

namespace
{

json pointJson( const VECTOR2I& aPoint )
{
    return { aPoint.x, aPoint.y };
}


/// The point @a aKey of @a aState, or @a aNow if it has none.
VECTOR2I pointOf( const json& aState, const char* aKey, const VECTOR2I& aNow )
{
    const auto it = aState.find( aKey );
    return it == aState.end() ? aNow : VECTOR2I( ( *it )[0].get<int>(), ( *it )[1].get<int>() );
}


std::string refused( const std::string& aWhy )
{
    return json{ { "ok", false }, { "error", aWhy }, { "ops", json::array() } }.dump();
}

} // namespace


json SHAREDCOPPER::BoardOriginsJson( BOARD& aBoard )
{
    const BOARD_DESIGN_SETTINGS& bds = aBoard.GetDesignSettings();
    json                         j = json::object();
    j["drill"] = pointJson( bds.GetAuxOrigin() );
    j["grid"] = pointJson( bds.GetGridOrigin() );
    return j;
}


json SHAREDCOPPER::BoardOriginsDefault()
{
    json j = json::object();
    j["drill"] = pointJson( VECTOR2I() );
    j["grid"] = pointJson( VECTOR2I() );
    return j;
}


bool SHAREDCOPPER::BoardOriginsSet( BOARD& aBoard, const json& aState )
{
    if( !BoardOriginsCheck( aState, nullptr ).empty() )
        return false;

    BOARD_DESIGN_SETTINGS& bds = aBoard.GetDesignSettings();
    const VECTOR2I         drill = pointOf( aState, "drill", bds.GetAuxOrigin() );
    const VECTOR2I         grid = pointOf( aState, "grid", bds.GetGridOrigin() );

    if( drill == bds.GetAuxOrigin() && grid == bds.GetGridOrigin() )
        return false;

    bds.SetAuxOrigin( drill );
    bds.SetGridOrigin( grid );
    return true;
}


std::string SHAREDCOPPER::BoardOriginsCheck( const json& aState, std::string* aInvalid )
{
    if( !aState.is_object() )
        return "The origins are an object.";

    for( const char* key : { "drill", "grid" } )
    {
        const auto it = aState.find( key );

        if( it == aState.end() )
            continue;

        if( !it->is_array() || it->size() != 2 || !( *it )[0].is_number_integer() || !( *it )[1].is_number_integer() )
        {
            if( aInvalid )
                *aInvalid = std::string( "/" ) + key;

            return "An origin is a point: [x, y], in nm.";
        }
    }

    return "";
}


std::string SHAREDCOPPER::BoardOrigins( int aBoard )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return R"({"ok":false,"error":"bad board handle"})";

    json j = BoardOriginsJson( *board );
    j["ok"] = true;
    return j.dump();
}


std::string SHAREDCOPPER::EditBoardOrigin( int aBoard, const std::string& aWhich, double aX, double aY )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return refused( "bad board handle" );

    if( aWhich != "drill" && aWhich != "grid" )
        return refused( "There is no origin named " + aWhich + "." );

    constexpr double LIMIT = std::numeric_limits<int>::max() / 2;

    if( !( std::abs( aX ) <= LIMIT && std::abs( aY ) <= LIMIT ) )
        return refused( "That point is too far from the board. Click closer to it." );

    const json before = BoardOriginsJson( *board );
    json       state = json::object();
    json       ops = json::array();
    state[aWhich] = pointJson( VECTOR2I( (int) std::lround( aX ), (int) std::lround( aY ) ) );

    if( BoardOriginsSet( *board, state ) )
        ops.push_back( BoardPieceOp( *board, BOARD_ORIGINS_KIID, before ) );

    return json{ { "ok", true }, { "ops", ops } }.dump();
}
