/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb decoupling links (see decoupling.h, plans/decoupling-links.md).
 * Adding a footprint field follows BOARD_NETLIST_UPDATER::updateFootprintParameters (KiCad,
 * Copyright CERN and The KiCad Developers, GPL-3.0-or-later).
 */

#include "decoupling.h"
#include "capture.h"
#include "harness.h"

#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <footprint.h>
#include <gal/graphics_abstraction_layer.h>
#include <pad.h>
#include <gal/painter.h>
#include <pcb_field.h>
#include <render_settings.h>
#include <string_utils.h>
#include <template_fieldnames.h>
#include <tool/tool_manager.h>
#include <view/view.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cmath>
#include <limits>
#include <map>
#include <set>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


std::string kiidStr( const KIID& aId )
{
    return utf8( aId.AsString() );
}


json errorJson( const std::string& aWhy )
{
    return { { "ok", false }, { "error", aWhy } };
}


/// A capacitor's centre: the middle of its pads (its origin need not be).
VECTOR2I padsCenter( const FOOTPRINT& aFootprint )
{
    std::optional<BOX2I> box;

    for( const PAD* pad : aFootprint.Pads() )
    {
        if( box )
            box->Merge( pad->GetPosition() );
        else
            box = BOX2I( pad->GetPosition(), VECTOR2I( 0, 0 ) );
    }

    return box ? box->GetCenter() : aFootprint.GetPosition();
}


double distance( const VECTOR2I& aA, const VECTOR2I& aB )
{
    return ( VECTOR2D( aA ) - VECTOR2D( aB ) ).EuclideanNorm();
}


/// The least-cost assignment of rows to columns (Hungarian algorithm, potentials form), for at most
/// as many rows as columns. @return the column of each row.
std::vector<int> assignRows( const std::vector<std::vector<double>>& aCost )
{
    const int n = static_cast<int>( aCost.size() );
    const int m = n ? static_cast<int>( aCost[0].size() ) : 0;
    const double inf = std::numeric_limits<double>::infinity();

    std::vector<double> u( n + 1, 0 ), v( m + 1, 0 );
    std::vector<int>    p( m + 1, 0 ), way( m + 1, 0 );

    for( int i = 1; i <= n; ++i )
    {
        p[0] = i;
        int                 j0 = 0;
        std::vector<double> minv( m + 1, inf );
        std::vector<bool>   used( m + 1, false );

        do
        {
            used[j0] = true;
            int    i0 = p[j0];
            int    j1 = 0;
            double delta = inf;

            for( int j = 1; j <= m; ++j )
            {
                if( used[j] )
                    continue;

                double cur = aCost[i0 - 1][j - 1] - u[i0] - v[j];

                if( cur < minv[j] )
                {
                    minv[j] = cur;
                    way[j] = j0;
                }

                if( minv[j] < delta )
                {
                    delta = minv[j];
                    j1 = j;
                }
            }

            for( int j = 0; j <= m; ++j )
            {
                if( used[j] )
                {
                    u[p[j]] += delta;
                    v[j] -= delta;
                }
                else
                {
                    minv[j] -= delta;
                }
            }

            j0 = j1;
        } while( p[j0] != 0 );

        do
        {
            int j1 = way[j0];
            p[j0] = p[j1];
            j0 = j1;
        } while( j0 );
    }

    std::vector<int> col( n, -1 );

    for( int j = 1; j <= m; ++j )
    {
        if( p[j] )
            col[p[j] - 1] = j - 1;
    }

    return col;
}


/// A cost no real pairing reaches (a pad off the capacitor's supply nets), kept finite for the sums.
constexpr double FORBIDDEN = 1e15;


/// One link being worked out.
struct PENDING
{
    KICADWEB::DECOUPLING_LINK link;
    std::set<int>             supply;    ///< net codes the capacitor shares with its part, grounds aside
    std::vector<const PAD*>   choices;   ///< the part's pads it may end at
    bool                      small = false;
};


const PAD* nearestPad( const std::vector<const PAD*>& aPads, const VECTOR2I& aFrom )
{
    const PAD* best = nullptr;
    double     bestDist = 0;

    for( const PAD* pad : aPads )
    {
        double d = distance( pad->GetPosition(), aFrom );

        if( !best || d < bestDist )
        {
            best = pad;
            bestDist = d;
        }
    }

    return best;
}


void endAt( PENDING& aPending, const PAD* aPad, KICADWEB::DECOUPLING_PIN aPin )
{
    aPending.link.pad = aPad;
    aPending.link.pin = aPin;
    aPending.link.to = aPad->GetPosition();
}


/// Match a part's small capacitors one to one with its supply pads, least total distance; the ones
/// left over (more capacitors than pads) take the nearest.
void matchSmall( std::vector<PENDING*>& aCaps, const std::set<const PAD*>& aTaken )
{
    std::vector<const PAD*> pads;

    for( const PENDING* p : aCaps )
    {
        for( const PAD* pad : p->choices )
        {
            if( !aTaken.count( pad ) && std::find( pads.begin(), pads.end(), pad ) == pads.end() )
                pads.push_back( pad );
        }
    }

    // Stable input order (pad number, then position) keeps ties from flickering between frames
    std::sort( pads.begin(), pads.end(),
               []( const PAD* a, const PAD* b )
               {
                   if( a->GetNumber() != b->GetNumber() )
                       return a->GetNumber() < b->GetNumber();

                   if( a->GetPosition().x != b->GetPosition().x )
                       return a->GetPosition().x < b->GetPosition().x;

                   return a->GetPosition().y < b->GetPosition().y;
               } );

    auto cost = [&]( const PENDING* aCap, const PAD* aPad )
    {
        return std::find( aCap->choices.begin(), aCap->choices.end(), aPad ) == aCap->choices.end()
                       ? FORBIDDEN
                       : distance( aCap->link.from, aPad->GetPosition() );
    };

    std::vector<const PAD*> assigned( aCaps.size(), nullptr );

    if( !pads.empty() )
    {
        const bool byCap = aCaps.size() <= pads.size();
        const size_t rows = byCap ? aCaps.size() : pads.size();
        const size_t cols = byCap ? pads.size() : aCaps.size();
        std::vector<std::vector<double>> matrix( rows, std::vector<double>( cols ) );

        for( size_t r = 0; r < rows; ++r )
        {
            for( size_t c = 0; c < cols; ++c )
                matrix[r][c] = byCap ? cost( aCaps[r], pads[c] ) : cost( aCaps[c], pads[r] );
        }

        std::vector<int> col = assignRows( matrix );

        for( size_t r = 0; r < rows; ++r )
        {
            if( col[r] < 0 )
                continue;

            size_t capIdx = byCap ? r : col[r];
            size_t padIdx = byCap ? col[r] : r;

            if( cost( aCaps[capIdx], pads[padIdx] ) < FORBIDDEN )
                assigned[capIdx] = pads[padIdx];
        }
    }

    for( size_t i = 0; i < aCaps.size(); ++i )
    {
        if( assigned[i] )
            endAt( *aCaps[i], assigned[i], KICADWEB::DECOUPLING_PIN::MATCHED );
        else if( const PAD* pad = nearestPad( aCaps[i]->choices, aCaps[i]->link.from ) )
            endAt( *aCaps[i], pad, KICADWEB::DECOUPLING_PIN::NEAREST );
    }
}


const char* pinName( KICADWEB::DECOUPLING_PIN aPin )
{
    switch( aPin )
    {
    case KICADWEB::DECOUPLING_PIN::FIELD: return "field";
    case KICADWEB::DECOUPLING_PIN::MATCHED: return "matched";
    case KICADWEB::DECOUPLING_PIN::NEAREST: return "nearest";
    case KICADWEB::DECOUPLING_PIN::PART: return "part";
    }

    return "part";
}


/// The fields a footprint always has, which only their own edits change.
bool isMandatoryName( const wxString& aName )
{
    for( FIELD_T id : { FIELD_T::REFERENCE, FIELD_T::VALUE, FIELD_T::FOOTPRINT, FIELD_T::DATASHEET,
                        FIELD_T::DESCRIPTION } )
    {
        if( aName.CmpNoCase( GetDefaultFieldName( id, UNTRANSLATED ) ) == 0 )
            return true;
    }

    return false;
}

} // namespace


bool KICADWEB::IsGroundNetName( const wxString& aNetName )
{
    wxString name = aNetName.AfterLast( '/' ).Upper();

    return name.Contains( wxS( "GND" ) ) || name.Contains( wxS( "GROUND" ) ) || name.StartsWith( wxS( "VSS" ) )
           || name == wxS( "0V" );
}


std::optional<double> KICADWEB::ParseCapacitance( const wxString& aValue )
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


std::optional<KICADWEB::DECOUPLING_CLAIM> KICADWEB::FIELD_DECOUPLING_SOURCE::Parse( const wxString& aText )
{
    wxString text = aText;
    text.Trim( true ).Trim( false );

    if( text.IsEmpty() )
        return std::nullopt;

    DECOUPLING_CLAIM claim;
    claim.part = text.BeforeFirst( ':' ).Trim( true ).Trim( false );

    if( text.Contains( wxS( ":" ) ) )
        claim.pad = text.AfterFirst( ':' ).Trim( true ).Trim( false );

    if( claim.part.IsEmpty() )
        return std::nullopt;

    return claim;
}


std::optional<KICADWEB::DECOUPLING_CLAIM>
KICADWEB::FIELD_DECOUPLING_SOURCE::ClaimOf( const FOOTPRINT& aFootprint ) const
{
    const PCB_FIELD* field = aFootprint.GetField( wxString::FromUTF8( DECOUPLES_FIELD ) );

    if( !field )
        return std::nullopt;

    return Parse( field->GetText() );
}


std::vector<KICADWEB::DECOUPLING_LINK> KICADWEB::DecouplingLinks( const BOARD& aBoard,
                                                                  const DECOUPLING_SOURCE& aSource )
{
    std::map<wxString, const FOOTPRINT*> byRef;

    for( const FOOTPRINT* fp : aBoard.Footprints() )
        byRef.emplace( fp->GetReference(), fp );

    std::vector<PENDING> pending;

    for( const FOOTPRINT* fp : aBoard.Footprints() )
    {
        std::optional<DECOUPLING_CLAIM> claim = aSource.ClaimOf( *fp );

        if( !claim )
            continue;

        PENDING p;
        p.link.cap = fp;
        p.link.from = padsCenter( *fp );
        p.link.to = p.link.from;
        p.link.claim = claim->pad.IsEmpty() ? claim->part : claim->part + wxS( ":" ) + claim->pad;

        auto it = byRef.find( claim->part );

        if( it == byRef.end() || it->second == fp )
        {
            p.link.problem = "No part " + utf8( claim->part ) + " on the board";
            pending.push_back( std::move( p ) );
            continue;
        }

        const FOOTPRINT* part = it->second;
        p.link.part = part;
        p.link.to = part->GetBoundingBox( false ).GetCenter();

        std::set<int> capNets;

        for( const PAD* pad : fp->Pads() )
        {
            if( pad->GetNetCode() > 0 )
                capNets.insert( pad->GetNetCode() );
        }

        for( const PAD* pad : part->Pads() )
        {
            if( capNets.count( pad->GetNetCode() ) && !IsGroundNetName( pad->GetNetname() ) )
                p.supply.insert( pad->GetNetCode() );
        }

        if( !claim->pad.IsEmpty() )
        {
            std::vector<const PAD*> named;

            for( const PAD* pad : part->Pads() )
            {
                if( pad->GetNumber() == claim->pad )
                    named.push_back( pad );
            }

            if( named.empty() )
            {
                p.link.problem = utf8( claim->part ) + " has no pin " + utf8( claim->pad );
            }
            else
            {
                endAt( p, nearestPad( named, p.link.from ), DECOUPLING_PIN::FIELD );

                if( !capNets.count( p.link.pad->GetNetCode() ) )
                {
                    p.link.problem = "Pin " + utf8( claim->pad ) + " is on "
                                     + utf8( UnescapeString( p.link.pad->GetNetname() ) )
                                     + ", which the capacitor is not on";
                }
            }

            pending.push_back( std::move( p ) );
            continue;
        }

        if( p.supply.empty() )
        {
            p.link.problem = "Shares no supply net with " + utf8( claim->part );
            pending.push_back( std::move( p ) );
            continue;
        }

        for( const PAD* pad : part->Pads() )
        {
            if( p.supply.count( pad->GetNetCode() ) )
                p.choices.push_back( pad );
        }

        std::optional<double> farads = ParseCapacitance( fp->GetValue() );
        p.small = farads && *farads < SMALL_CAP_FARADS;
        pending.push_back( std::move( p ) );
    }

    // Pads a field names are spoken for; each part's small capacitors share out the rest
    std::map<const FOOTPRINT*, std::set<const PAD*>>    taken;
    std::map<const FOOTPRINT*, std::vector<PENDING*>> smallByPart;

    for( PENDING& p : pending )
    {
        if( p.link.pin == DECOUPLING_PIN::FIELD )
            taken[p.link.part].insert( p.link.pad );
    }

    for( PENDING& p : pending )
    {
        if( p.choices.empty() || p.link.pin != DECOUPLING_PIN::PART )
            continue;

        if( p.small )
            smallByPart[p.link.part].push_back( &p );
        else if( const PAD* pad = nearestPad( p.choices, p.link.from ) )
            endAt( p, pad, DECOUPLING_PIN::NEAREST );
    }

    for( auto& [part, caps] : smallByPart )
        matchSmall( caps, taken[part] );

    std::vector<DECOUPLING_LINK> links;
    links.reserve( pending.size() );

    for( PENDING& p : pending )
        links.push_back( std::move( p.link ) );

    return links;
}


KICADWEB::DECOUPLING_VIEW_ITEM::DECOUPLING_VIEW_ITEM( const BOARD* aBoard ) :
        EDA_ITEM( NOT_USED ),
        m_board( aBoard )
{
}


const BOX2I KICADWEB::DECOUPLING_VIEW_ITEM::ViewBBox() const
{
    // Lines run between any two parts: always in view, culled per line in ViewDraw
    BOX2I bbox;
    bbox.SetMaximum();
    return bbox;
}


void KICADWEB::DECOUPLING_VIEW_ITEM::ViewDraw( int aLayer, KIGFX::VIEW* aView ) const
{
    std::vector<DECOUPLING_LINK> links = DecouplingLinks( *m_board, FIELD_DECOUPLING_SOURCE() );

    if( links.empty() )
        return;

    KIGFX::GAL*             gal = aView->GetGAL();
    KIGFX::RENDER_SETTINGS* rs = aView->GetPainter()->GetSettings();
    const double            px = 1.0 / gal->GetWorldScale();    // world units per pixel

    const bool    darkBackground = rs->GetBackgroundColor().GetBrightness() < 0.5;
    const COLOR4D problemColor( 0.95, 0.25, 0.25, 0.9 );

    BOX2D viewport = aView->GetViewport();
    viewport.Inflate( 10 * px );

    gal->SetIsFill( false );
    gal->SetIsStroke( true );

    constexpr double DASH = 8, GAP = 5, RING = 5;   // pixels

    for( const DECOUPLING_LINK& link : links )
    {
        const bool selected = link.cap->IsSelected() || ( link.part && link.part->IsSelected() );
        COLOR4D    color = link.problem.empty() ? DECOUPLING_COLOR : problemColor;

        if( !darkBackground )
            color = color.Darkened( 0.25 );

        color.a = selected ? 1.0 : color.a;
        gal->SetStrokeColor( color );
        gal->SetLineWidth( ( selected ? 3.0 : 2.0 ) * px );

        if( !link.part )
        {
            // Nothing to point at: a ring on the capacitor says its claim is wrong
            gal->DrawCircle( link.from, 3 * RING * px );
            continue;
        }

        VECTOR2D a( link.from );
        VECTOR2D b( link.to );
        BOX2D    bounds( a );
        bounds.Merge( b );

        if( !viewport.Intersects( bounds ) )
            continue;

        VECTOR2D span = b - a;
        double   length = span.EuclideanNorm();

        if( length > 0 )
        {
            VECTOR2D dir = span / length;

            // Dashes along the part of the line in view only (a long line zoomed far in has millions)
            double t0 = 0, t1 = length;
            auto   clip = [&]( double p, double q ) -> bool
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

            const double vx0 = viewport.GetLeft(), vx1 = viewport.GetRight();
            const double vy0 = viewport.GetTop(), vy1 = viewport.GetBottom();

            if( clip( -dir.x, a.x - vx0 ) && clip( dir.x, vx1 - a.x ) && clip( -dir.y, a.y - vy0 )
                && clip( dir.y, vy1 - a.y ) )
            {
                const double period = ( DASH + GAP ) * px;
                double       t = std::floor( t0 / period ) * period;    // dashes stay put as the view pans

                for( ; t < t1; t += period )
                {
                    double s = std::max( t, t0 );
                    double e = std::min( t + DASH * px, t1 );

                    if( e > s )
                        gal->DrawLine( a + dir * s, a + dir * e );
                }
            }
        }

        if( link.pad )
            gal->DrawCircle( b, RING * px );
    }
}


std::string KICADWEB::ListDecouplingLinks( int aBoard )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return "[]";

    json out = json::array();

    for( const DECOUPLING_LINK& link : DecouplingLinks( *board, FIELD_DECOUPLING_SOURCE() ) )
    {
        json j;
        j["cap"] = kiidStr( link.cap->m_Uuid );
        j["capRef"] = utf8( link.cap->GetReference() );
        j["claim"] = utf8( link.claim );
        j["part"] = link.part ? json( kiidStr( link.part->m_Uuid ) ) : json();
        j["partRef"] = link.part ? json( utf8( link.part->GetReference() ) ) : json();
        j["pad"] = link.pad ? json( utf8( link.pad->GetNumber() ) ) : json();
        j["net"] = link.pad ? json( utf8( UnescapeString( link.pad->GetNetname() ) ) ) : json();
        j["pin"] = pinName( link.pin );
        j["from"] = { link.from.x, link.from.y };
        j["to"] = { link.to.x, link.to.y };

        if( !link.problem.empty() )
            j["problem"] = link.problem;

        out.push_back( j );
    }

    return out.dump();
}


std::string KICADWEB::DecouplingCandidates( int aBoard )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errorJson( "bad board handle" ).dump();

    // The parts on each net: footprints with three pads or more (not other passives)
    std::map<int, std::vector<const FOOTPRINT*>> partsOnNet;

    for( const FOOTPRINT* fp : board->Footprints() )
    {
        if( fp->Pads().size() < 3 )
            continue;

        std::set<int> nets;

        for( const PAD* pad : fp->Pads() )
        {
            if( pad->GetNetCode() > 0 )
                nets.insert( pad->GetNetCode() );
        }

        for( int net : nets )
            partsOnNet[net].push_back( fp );
    }

    FIELD_DECOUPLING_SOURCE fieldSource;
    json                    caps = json::array();

    for( const FOOTPRINT* fp : board->Footprints() )
    {
        const wxString& ref = fp->GetReference();

        if( ref.length() < 2 || ref[0] != 'C' || !wxIsdigit( ref[1] ) || fp->Pads().size() != 2 )
            continue;

        const PAD* a = fp->Pads()[0];
        const PAD* b = fp->Pads()[1];

        if( a->GetNetCode() <= 0 || b->GetNetCode() <= 0 || a->GetNetCode() == b->GetNetCode() )
            continue;

        const bool groundA = IsGroundNetName( a->GetNetname() );
        const bool groundB = IsGroundNetName( b->GetNetname() );

        if( groundA == groundB )
            continue;

        const PAD* supply = groundA ? b : a;
        const PAD* ground = groundA ? a : b;
        auto       parts = partsOnNet.find( supply->GetNetCode() );

        if( parts == partsOnNet.end() )
            continue;

        json candidates = json::array();

        for( const FOOTPRINT* part : parts->second )
        {
            json pads = json::array();

            for( const PAD* pad : part->Pads() )
            {
                if( pad->GetNetCode() == supply->GetNetCode() )
                    pads.push_back( utf8( pad->GetNumber() ) );
            }

            candidates.push_back( { { "ref", utf8( part->GetReference() ) },
                                    { "kiid", kiidStr( part->m_Uuid ) },
                                    { "pads", pads } } );
        }

        std::optional<double> farads = ParseCapacitance( fp->GetValue() );
        const PCB_FIELD*      field = fp->GetField( wxString::FromUTF8( DECOUPLES_FIELD ) );

        json cap;
        cap["kiid"] = kiidStr( fp->m_Uuid );
        cap["ref"] = utf8( ref );
        cap["value"] = utf8( fp->GetValue() );
        cap["small"] = farads ? json( *farads < SMALL_CAP_FARADS ) : json();
        cap["supplyNet"] = utf8( UnescapeString( supply->GetNetname() ) );
        cap["supplyPad"] = utf8( supply->GetNumber() );
        cap["groundPad"] = utf8( ground->GetNumber() );
        cap["claim"] = field ? json( utf8( field->GetText() ) ) : json();
        cap["candidates"] = candidates;
        caps.push_back( cap );
    }

    return json( { { "caps", caps } } ).dump();
}


std::string KICADWEB::EditSetFields( int aBoard, const std::string& aChangesJson )
{
    BOARD*        board = GetBoard( aBoard );
    TOOL_MANAGER* tools = GetToolManager( aBoard );

    if( !board || !tools )
        return errorJson( "bad board handle" ).dump();

    json changes = json::parse( aChangesJson, nullptr, false );

    if( !changes.is_array() )
        return errorJson( "fields: changes must be an array" ).dump();

    // Check everything before changing anything: the edit is all or nothing
    std::vector<std::pair<FOOTPRINT*, json>> work;

    for( const json& change : changes )
    {
        if( !change.is_object() || !change.contains( "kiid" ) || !change["kiid"].is_string()
            || !change.contains( "fields" ) || !change["fields"].is_object() )
        {
            return errorJson( "fields: each change needs a kiid and a fields object" ).dump();
        }

        BOARD_ITEM* item = board->ResolveItem( KIID( wxString::FromUTF8( change["kiid"].get<std::string>() ) ), true );
        FOOTPRINT*  fp = dynamic_cast<FOOTPRINT*>( item );

        if( !fp )
            return errorJson( "fields: no footprint " + change["kiid"].get<std::string>() ).dump();

        for( const auto& [name, value] : change["fields"].items() )
        {
            if( name.empty() || isMandatoryName( wxString::FromUTF8( name ) ) )
                return errorJson( "fields: '" + name + "' is not a free field" ).dump();

            if( !value.is_string() && !value.is_null() )
                return errorJson( "fields: '" + name + "' must be text or null" ).dump();
        }

        work.emplace_back( fp, change["fields"] );
    }

    KIGFX::VIEW* view = tools->GetView();

    json r = PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& aCommit )
            {
                for( auto& [fp, fields] : work )
                {
                    bool staged = false;

                    auto stage = [&]()
                    {
                        if( !staged )
                            aCommit.Modify( fp );

                        staged = true;
                    };

                    for( const auto& [name, value] : fields.items() )
                    {
                        wxString   fieldName = wxString::FromUTF8( name );
                        PCB_FIELD* field = fp->GetField( fieldName );

                        // Empty text clears the field, as null does: no empty fields left in the file
                        wxString text = value.is_string() ? wxString::FromUTF8( value.get<std::string>() ) : wxString();

                        if( text.IsEmpty() )
                        {
                            if( !field )
                                continue;

                            stage();

                            if( view )
                                view->Remove( field );

                            fp->Remove( field );
                            delete field;
                        }
                        else if( field )
                        {
                            if( field->GetText() == text )
                                continue;

                            stage();
                            field->SetText( text );
                        }
                        else
                        {
                            stage();

                            // As BOARD_NETLIST_UPDATER adds a field the symbol has
                            PCB_FIELD* newField = new PCB_FIELD( fp, FIELD_T::USER );
                            fp->Add( newField );

                            newField->SetName( fieldName );
                            newField->SetText( text );
                            newField->SetVisible( false );
                            newField->SetLayer( fp->GetLayer() == F_Cu ? F_Fab : B_Fab );
                            newField->SetPosition( fp->GetPosition() );
                            newField->Rotate( fp->GetPosition(), fp->GetOrientation() );
                            newField->StyleFromSettings( board->GetDesignSettings(), true );

                            if( view )
                                view->Add( newField );
                        }
                    }
                }
            },
            wxS( "Edit fields" ) );

    return r.dump();
}
