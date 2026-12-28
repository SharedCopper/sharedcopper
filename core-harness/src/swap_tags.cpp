/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper pin swaps, the tag: see swap_tags.h.
 */

#include "swap_tags.h"

#include <algorithm>
#include <cctype>
#include <set>
#include <sstream>


SHAREDCOPPER::SWAP_TAG SHAREDCOPPER::ParseSwapTag( const std::string& aText )
{
    SWAP_TAG              tag;
    std::set<std::string> seen;
    std::set<std::string> twice;
    std::istringstream    text( aText );
    std::string           part;

    while( std::getline( text, part, ';' ) )
    {
        std::istringstream       words( part );
        std::vector<std::string> pins;
        std::string              word;

        while( words >> word )
            pins.push_back( word );

        if( !pins.empty() )
            tag.groups.push_back( std::move( pins ) );
    }

    if( tag.groups.size() == 1 && tag.groups[0].size() == 1 )
    {
        std::string only = tag.groups[0][0];
        std::transform( only.begin(), only.end(), only.begin(), []( unsigned char c ) { return std::tolower( c ); } );

        if( only == "units" )
        {
            tag.groups.clear();
            tag.units = true;
            return tag;
        }
    }

    for( const std::vector<std::string>& pins : tag.groups )
    {
        if( pins.size() == 1 )
        {
            tag.errors.push_back( "pin " + pins[0] + " is alone in its group (use spaces within a group and semicolons between groups)" );
        }

        for( const std::string& pin : pins )
        {
            if( !seen.insert( pin ).second && twice.insert( pin ).second )
                tag.errors.push_back( "pin " + pin + " is listed more than once" );
        }
    }

    return tag;
}
