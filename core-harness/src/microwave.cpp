/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

#include "microwave.h"

#include "harness.h"
#include "footprints.h"

#include <board.h>
#include <board_design_settings.h>
#include <footprint.h>
#include <microwave/microwave_shapes.h>
#include <richio.h>

#include <nlohmann/json.hpp>

using json = nlohmann::json;

namespace
{

json errorJson( const std::string& aError )
{
    return { { "ok", false }, { "error", aError } };
}


/// A coordinate or a length; 0 for one that isn't a number, or is past what KiCad's boards hold
int nm( const json& aValue )
{
    const double value = aValue.is_number() ? aValue.get<double>() : 0;
    return std::abs( value ) < 2e9 ? KiROUND( value ) : 0;
}


int length( const json& aIn, const char* aName )
{
    return nm( aIn.value( aName, json() ) );
}


VECTOR2I point( const json& aIn, const char* aName )
{
    const json p = aIn.value( aName, json() );
    return p.is_array() && p.size() == 2 ? VECTOR2I( nm( p[0] ), nm( p[1] ) ) : VECTOR2I();
}


/// The footprint of @a aIn, or null with the reason; @a aOut gets what the dialog shows of it.
std::unique_ptr<FOOTPRINT> make( BOARD& aBoard, const json& aIn, json& aOut, std::string& aError )
{
    const std::string shape = aIn.value( "shape", "" );
    const int         width = aIn.contains( "width" ) ? length( aIn, "width" ) : aBoard.GetDesignSettings().GetCurrentTrackWidth();
    const int         size = length( aIn, "size" );

    auto refuse = [&]( const char* aWhy )
    {
        aError = aWhy;
        return nullptr;
    };

    aOut["width"] = width;

    if( width <= 0 )
        return refuse( "The track width must be more than 0." );

    if( shape == "gap" )
        return size > 0 ? MakeMicrowaveGap( aBoard, width, size ) : refuse( "The gap must be more than 0." );

    if( shape == "stub" )
        return size > 0 ? MakeMicrowaveStub( aBoard, width, size ) : refuse( "The stub's length must be more than 0." );

    if( shape == "arcStub" )
    {
        const json   given = aIn.value( "angle", json() );
        const double angle = given.is_number() ? given.get<double>() : 0;

        if( size <= 0 )
            return refuse( "The radius must be more than 0." );

        if( angle <= 0 || angle > 180 )
            return refuse( "The angle must be more than 0° and at most 180°." );

        return MakeMicrowaveArcStub( aBoard, width, size, EDA_ANGLE( angle, DEGREES_T ) );
    }

    if( shape == "polygon" )
    {
        STRING_LINE_READER    reader( aIn.value( "file", "" ), wxS( "shape" ) );
        MICROWAVE_SHAPE_DESCR descr = ReadMicrowaveShapeDescr( reader );
        const std::string     type = aIn.value( "type", "normal" );

        if( descr.m_Points.empty() )
            return refuse( "The file has no points between $COORD and $ENDCOORD." );

        if( aIn.contains( "scale" ) )
            descr.m_Size = point( aIn, "scale" );

        aOut["scale"] = { descr.m_Size.x, descr.m_Size.y };

        if( descr.m_Size.x <= 0 || descr.m_Size.y <= 0 )
            return refuse( "Size X and Size Y must both be more than 0." );

        return MakeMicrowavePolygon( aBoard, width, descr,
                                     type == "symmetrical" ? MICROWAVE_POLYGON_TYPE::SYMMETRICAL
                                     : type == "mirrored"  ? MICROWAVE_POLYGON_TYPE::MIRRORED
                                                           : MICROWAVE_POLYGON_TYPE::NORMAL );
    }

    if( shape == "inductor" )
    {
        const MICROWAVE_INDUCTOR_PATTERN pattern{ point( aIn, "start" ), point( aIn, "end" ), length( aIn, "length" ), width };
        const wxString                   value = wxString::FromUTF8( aIn.value( "value", "" ) );
        wxString                         error;

        if( pattern.m_Start == pattern.m_End )
            return refuse( "The two ends are at the same place. Cancel, and click two different points." );

        std::unique_ptr<FOOTPRINT> footprint =
                MakeMicrowaveInductor( aBoard, pattern, value.IsEmpty() ? wxString( wxS( "L" ) ) : value, error );
        aError = error.utf8_string();
        return footprint;
    }

    return refuse( "This isn't a microwave shape." );
}

} // namespace


std::string SHAREDCOPPER::BoardMicrowaveShape( int aBoard, const std::string& aJson )
{
    BOARD*     board = GetBoard( aBoard );
    const json in = json::parse( aJson, nullptr, false );

    if( !board || !in.is_object() )
        return errorJson( "bad request" ).dump();

    json        out = { { "ok", true } };
    std::string error;

    if( std::unique_ptr<FOOTPRINT> footprint = make( *board, in, out, error ) )
        out["preview"] = json::parse( FootprintShapes( *footprint ) );
    else
        out.update( errorJson( error ) );

    return out.dump();
}


std::string SHAREDCOPPER::BoardAddMicrowaveShape( int aBoard, const std::string& aJson )
{
    BOARD*     board = GetBoard( aBoard );
    const json in = json::parse( aJson, nullptr, false );

    if( !board || !in.is_object() )
        return errorJson( "bad request" ).dump();

    json                       out;
    std::string                error;
    std::unique_ptr<FOOTPRINT> footprint = make( *board, in, out, error );

    if( !footprint )
        return errorJson( error ).dump();

    const VECTOR2I at = in.value( "shape", "" ) == "inductor" ? footprint->GetPosition() : VECTOR2I( length( in, "x" ), length( in, "y" ) );
    return PlaceNewFootprint( aBoard, std::move( footprint ), at, aJson, wxS( "Place Microwave Shape" ) );
}
