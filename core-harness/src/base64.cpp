/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: see base64.h.
 */

#include "base64.h"

#include <algorithm>
#include <cstdint>
#include <iterator>


namespace
{
const char B64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
} // namespace


std::string SHAREDCOPPER::Base64Encode( const std::string& aIn )
{
    std::string out;
    out.reserve( ( aIn.size() + 2 ) / 3 * 4 );
    size_t i = 0;

    for( ; i + 2 < aIn.size(); i += 3 )
    {
        uint32_t n = ( uint8_t( aIn[i] ) << 16 ) | ( uint8_t( aIn[i + 1] ) << 8 ) | uint8_t( aIn[i + 2] );
        out += B64[( n >> 18 ) & 63];
        out += B64[( n >> 12 ) & 63];
        out += B64[( n >> 6 ) & 63];
        out += B64[n & 63];
    }

    if( i + 1 == aIn.size() )
    {
        uint32_t n = uint8_t( aIn[i] ) << 16;
        out += B64[( n >> 18 ) & 63];
        out += B64[( n >> 12 ) & 63];
        out += "==";
    }
    else if( i + 2 == aIn.size() )
    {
        uint32_t n = ( uint8_t( aIn[i] ) << 16 ) | ( uint8_t( aIn[i + 1] ) << 8 );
        out += B64[( n >> 18 ) & 63];
        out += B64[( n >> 12 ) & 63];
        out += B64[( n >> 6 ) & 63];
        out += '=';
    }

    return out;
}


std::string SHAREDCOPPER::Base64Decode( const std::string& aIn )
{
    static int8_t rev[256];
    static bool   init = false;

    if( !init )
    {
        std::fill( std::begin( rev ), std::end( rev ), -1 );

        for( int i = 0; i < 64; ++i )
            rev[uint8_t( B64[i] )] = i;

        init = true;
    }

    std::string out;
    out.reserve( aIn.size() / 4 * 3 );
    uint32_t buf = 0;
    int      bits = 0;

    for( char c : aIn )
    {
        int8_t v = rev[uint8_t( c )];

        if( v < 0 )
            continue; // padding, whitespace

        buf = ( buf << 6 ) | v;
        bits += 6;

        if( bits >= 8 )
        {
            bits -= 8;
            out += char( ( buf >> bits ) & 0xff );
        }
    }

    return out;
}
