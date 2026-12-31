/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper autorouting, the design a router gets: see autoroute_design.h.
 */

#include "autoroute_design.h"

#include <base_units.h>
#include <board_design_settings.h>
#include <footprint.h>
#include <netclass.h>
#include <project/net_settings.h>
#include <zone.h>

#include <algorithm>
#include <cstdlib>

using json = nlohmann::json;

namespace SHAREDCOPPER
{
namespace
{
/// The design's edge is rounded to 0.1 um; a drawn edge this near to it is that edge. Not much more: the design has few
/// corners for an arc, and copper beside the middle of a piece between them is nearer to the arc than to the piece.
constexpr int ON_EDGE = 500;

const std::string SPACE = " \t\r\n";


/// The name after each @a aStart ("(net ", "(place "), if @a aNext follows it.
std::set<std::string> namesAfter( const std::string& aDsn, const std::string& aStart, const std::string& aNext )
{
    std::set<std::string> names;

    for( size_t at = aDsn.find( aStart ); at != std::string::npos; at = aDsn.find( aStart, at ) )
    {
        at += aStart.size();

        const bool   quoted = at < aDsn.size() && aDsn[at] == '"';
        const size_t from = quoted ? at + 1 : at;
        const size_t to = quoted ? aDsn.find( '"', from ) : aDsn.find_first_of( SPACE + "()", from );

        if( to == std::string::npos )
            break;

        const size_t next = aDsn.find_first_not_of( SPACE, quoted ? to + 1 : to );

        if( next != std::string::npos && aDsn.compare( next, aNext.size(), aNext ) == 0 )
            names.insert( aDsn.substr( from, to - from ) );

        at = to;
    }

    return names;
}


/// The design's outline, "(boundary (path pcb 0 x y ...) ...)", in um with y up, as closed lines on the board.
std::vector<SHAPE_LINE_CHAIN> boundaryOf( const std::string& aDsn )
{
    static const std::string      path = "(path pcb 0";
    std::vector<SHAPE_LINE_CHAIN> out;
    size_t                        at = aDsn.find( "(boundary" );

    while( at != std::string::npos )
    {
        at = aDsn.find_first_of( "()", at + 1 );

        if( at == std::string::npos || aDsn.compare( at, path.size(), path ) != 0 )
            break;

        const char*         p = aDsn.c_str() + at + path.size();
        std::vector<double> numbers;

        for( char* end = nullptr;; p = end )
        {
            const double v = std::strtod( p, &end );

            if( end == p )
                break;

            numbers.push_back( v );
        }

        SHAPE_LINE_CHAIN line;

        for( size_t i = 0; i + 1 < numbers.size(); i += 2 )
            line.Append( KiROUND( numbers[i] * 1000 ), KiROUND( -numbers[i + 1] * 1000 ) );

        out.push_back( line );
        at = aDsn.find( ')', at );
    }

    return out;
}

} // namespace


std::string DsnUtf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


double DsnMm( double aIu )
{
    return aIu / pcbIUScale.IU_PER_MM;
}


std::string DsnName( const NETINFO_ITEM* aNet )
{
    wxString name = aNet->GetNetname();
    name.Replace( wxT( "\"" ), wxT( "''" ) );
    return DsnUtf8( name );
}


json DsnPoints( const std::vector<VECTOR2I>& aPoints )
{
    json points = json::array();

    for( const VECTOR2I& p : aPoints )
        points.push_back( json::array( { DsnMm( p.x ), DsnMm( p.y ) } ) );

    return points;
}


std::vector<const ZONE*> RuleAreas( const BOARD* aBoard )
{
    std::vector<const ZONE*> areas;

    auto add = [&]( const ZONE* aZone )
    {
        if( aZone->GetIsRuleArea() )
            areas.push_back( aZone );
    };

    for( const ZONE* zone : aBoard->Zones() )
        add( zone );

    for( const FOOTPRINT* fp : aBoard->Footprints() )
    {
        for( const ZONE* zone : fp->Zones() )
            add( zone );
    }

    return areas;
}


ROUTER_DESIGN::ROUTER_DESIGN( BOARD* aBoard, DRC_ENGINE* aEngine, const std::string& aDsn,
                              const std::set<int>& aLeftOut ) :
        board( aBoard ),
        engine( aEngine ),
        copper( LSET::AllCuMask( aBoard->GetCopperLayerCount() ) ),
        parts( namesAfter( aDsn, "(place ", "" ) ),
        boundary( boundaryOf( aDsn ) ),
        m_leftOut( aLeftOut )
{
    // A wire's "(net <name>)" is not a net of the network
    const std::set<std::string> nets = namesAfter( aDsn, "(net ", "(pins" );

    for( const NETINFO_ITEM* net : aBoard->GetNetInfo() )
    {
        if( net->GetNetCode() > 0 && nets.count( DsnName( net ) ) )
            m_nets[net->GetNetCode()] = net;
    }

    for( PCB_LAYER_ID layer : copper.CuStack() )
        layers.push_back( layer );

    for( const SHAPE_LINE_CHAIN& line : boundary )
        box.Merge( line.BBox() );
}


const NETINFO_ITEM* ROUTER_DESIGN::Net( int aNetCode ) const
{
    auto it = m_nets.find( aNetCode );
    return it == m_nets.end() ? nullptr : it->second;
}


bool ROUTER_DESIGN::IsRouted( const NETINFO_ITEM* aNet ) const
{
    return aNet && Net( aNet->GetNetCode() ) && !m_leftOut.count( aNet->GetNetCode() );
}


int ROUTER_DESIGN::Clearance( const NETINFO_ITEM* aNet ) const
{
    const BOARD_DESIGN_SETTINGS& bds = board->GetDesignSettings();
    const NETCLASS*              nc = aNet ? const_cast<NETINFO_ITEM*>( aNet )->GetNetClass() : nullptr;

    if( !nc )
        nc = bds.m_NetSettings->GetDefaultNetclass().get();

    return std::max( nc->HasClearance() ? nc->GetClearance() : 0, bds.m_MinClearance );
}


int ROUTER_DESIGN::Width( const NETINFO_ITEM* aNet ) const
{
    const BOARD_DESIGN_SETTINGS& bds = board->GetDesignSettings();
    const NETCLASS*              nc = aNet ? const_cast<NETINFO_ITEM*>( aNet )->GetNetClass() : nullptr;

    if( !nc )
        nc = bds.m_NetSettings->GetDefaultNetclass().get();

    return std::max( nc->HasTrackWidth() ? nc->GetTrackWidth() : 0, bds.m_TrackMinWidth );
}


json ROUTER_DESIGN::LayerNames( const LSET& aLayers ) const
{
    json names = json::array();

    for( PCB_LAYER_ID layer : layers )
    {
        if( aLayers.test( layer ) )
            names.push_back( DsnUtf8( board->GetLayerName( layer ) ) );
    }

    return names;
}


bool ROUTER_DESIGN::OnBoundary( const VECTOR2I& aPoint ) const
{
    for( const SHAPE_LINE_CHAIN& line : boundary )
    {
        for( int i = 0; i < line.SegmentCount(); ++i )
        {
            if( line.CSegment( i ).Distance( aPoint ) <= ON_EDGE )
                return true;
        }
    }

    return false;
}
} // namespace SHAREDCOPPER
