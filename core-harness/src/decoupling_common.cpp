/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper decoupling links: the parts the board's and the schematic's links share (see
 * decoupling_common.h, plans/decoupling-links.md).
 */

#include "decoupling_common.h"

#include <gal/graphics_abstraction_layer.h>

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdlib>
#include <string>


std::optional<SHAREDCOPPER::DECOUPLING_CLAIM> SHAREDCOPPER::ParseDecouplingClaim( const wxString& aText,
                                                                                          bool            aNear )
{
    wxString text = aText;
    text.Trim( true ).Trim( false );

    if( text.IsEmpty() )
        return std::nullopt;

    DECOUPLING_CLAIM claim;
    claim.near = aNear;
    claim.part = text.BeforeFirst( ':' ).Trim( true ).Trim( false );

    if( text.Contains( wxS( ":" ) ) )
        claim.pad = text.AfterFirst( ':' ).Trim( true ).Trim( false );

    if( claim.part.IsEmpty() )
        return std::nullopt;

    return claim;
}


std::optional<SHAREDCOPPER::DECOUPLING_CLAIM> SHAREDCOPPER::ClaimOfFields( const wxString& aDecouples,
                                                                           const wxString& aNear )
{
    if( std::optional<DECOUPLING_CLAIM> claim = ParseDecouplingClaim( aDecouples ) )
        return claim;

    return ParseDecouplingClaim( aNear, true );
}


bool SHAREDCOPPER::IsGroundNetName( const wxString& aNetName )
{
    wxString name = aNetName.AfterLast( '/' ).Upper();

    return name.Contains( wxS( "GND" ) ) || name.Contains( wxS( "GROUND" ) ) || name.StartsWith( wxS( "VSS" ) )
           || name == wxS( "0V" );
}


std::optional<double> SHAREDCOPPER::ParseCapacitance( const wxString& aValue )
{
    // Micro signs as "u", lower case: "4µ7F" -> "4u7f"
    std::string s;

    for( wxUniChar c : aValue )
    {
        if( c == 0x00B5 || c == 0x03BC )
            s += 'u';
        else if( c.IsAscii() )
            s += static_cast<char>( std::tolower( static_cast<unsigned char>( c.GetValue() ) ) );
        else
            s += ' ';
    }

    size_t i = s.find_first_not_of( ' ' );

    if( i == std::string::npos || !std::isdigit( static_cast<unsigned char>( s[i] ) ) )
        return std::nullopt;

    auto multiplier = []( char c ) -> double
    {
        switch( c )
        {
        case 'p': return 1e-12;
        case 'n': return 1e-9;
        case 'u': return 1e-6;
        case 'm': return 1e-3;
        default: return 0;
        }
    };

    std::string number;

    for( ; i < s.size() && ( std::isdigit( static_cast<unsigned char>( s[i] ) ) || s[i] == '.' || s[i] == ',' ); ++i )
        number += s[i] == ',' ? '.' : s[i];

    while( i < s.size() && s[i] == ' ' )
        ++i;

    double scale = i < s.size() ? multiplier( s[i] ) : 0;

    if( scale > 0 )
    {
        ++i;

        // RKM code: the multiplier stands for the decimal point ("4u7", "1n0")
        if( number.find( '.' ) == std::string::npos )
        {
            std::string fraction;

            while( i < s.size() && std::isdigit( static_cast<unsigned char>( s[i] ) ) )
                fraction += s[i++];

            if( !fraction.empty() )
                number += "." + fraction;
        }
    }
    else if( i < s.size() && s[i] == 'f' )
    {
        scale = 1;   // farads, written out ("1F")
    }
    else
    {
        return std::nullopt;   // a bare number says nothing about the unit
    }

    char*  end = nullptr;
    double v = std::strtod( number.c_str(), &end );

    if( !end || *end || number.empty() )
        return std::nullopt;

    return v * scale;
}


void SHAREDCOPPER::DrawDecouplingDashes( KIGFX::GAL* aGal, const BOX2D& aViewport, const VECTOR2D& aFrom,
                                         const VECTOR2D& aTo, double aPx )
{
    constexpr double DASH = 8, GAP = 5;   // pixels

    VECTOR2D span = aTo - aFrom;
    double   length = span.EuclideanNorm();

    if( length <= 0 )
        return;

    VECTOR2D dir = span / length;
    double   t0 = 0, t1 = length;
    auto     clip = [&]( double p, double q ) -> bool
    {
        if( p == 0 )
            return q >= 0;

        double r = q / p;

        if( p < 0 )
            t0 = std::max( t0, r );
        else
            t1 = std::min( t1, r );

        return t0 <= t1;
    };

    const double vx0 = aViewport.GetLeft(), vx1 = aViewport.GetRight();
    const double vy0 = aViewport.GetTop(), vy1 = aViewport.GetBottom();

    if( !( clip( -dir.x, aFrom.x - vx0 ) && clip( dir.x, vx1 - aFrom.x ) && clip( -dir.y, aFrom.y - vy0 )
           && clip( dir.y, vy1 - aFrom.y ) ) )
    {
        return;
    }

    const double period = ( DASH + GAP ) * aPx;
    double       t = std::floor( t0 / period ) * period;    // dashes stay put as the view pans

    for( ; t < t1; t += period )
    {
        double s = std::max( t, t0 );
        double e = std::min( t + DASH * aPx, t1 );

        if( e > s )
            aGal->DrawLine( aFrom + dir * s, aFrom + dir * e );
    }
}
