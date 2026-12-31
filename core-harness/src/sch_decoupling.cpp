/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper decoupling links on the schematic (see sch_decoupling.h, plans/decoupling-links.md).
 * Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sch_decoupling.h"
#include "sch_viewer.h"
#include "schematic.h"

#include <gal/graphics_abstraction_layer.h>
#include <gal/painter.h>
#include <render_settings.h>
#include <connectivity/conn_facade.h>
#include <sch_field.h>
#include <sch_pin.h>
#include <sch_screen.h>
#include <sch_symbol.h>
#include <schematic.h>
#include <string_utils.h>
#include <view/view.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cmath>
#include <map>
#include <set>

using json = nlohmann::json;

namespace
{
/// The schematic's unit (schIUScale) in nanometres, as the viewer's API speaks.
constexpr double NM_PER_IU = 100.0;

struct BOARD_SIDE
{
    int                            board = 0;
    SHAREDCOPPER::SCH_DECOUPLING_BOARD resolve;
};

std::map<int, BOARD_SIDE> g_boards;    ///< by schematic handle


std::string utf8( const wxString& aText )
{
    return aText.ToStdString( wxConvUTF8 );
}


/// One placed unit of a symbol.
struct PLACED
{
    SCH_SYMBOL*    symbol;
    SCH_SHEET_PATH path;
};


/// Every non-power symbol by reference, units in hierarchy order (by KIID within a sheet: an R-tree
/// walk's order is not stable).
std::map<wxString, std::vector<PLACED>> symbolsByRef( SCHEMATIC& aSch )
{
    std::map<wxString, std::vector<PLACED>> out;

    for( const SCH_SHEET_PATH& path : aSch.BuildSheetListSortedByPageNumbers() )
    {
        std::vector<SCH_SYMBOL*> symbols;

        for( SCH_ITEM* item : path.LastScreen()->Items().OfType( SCH_SYMBOL_T ) )
            symbols.push_back( static_cast<SCH_SYMBOL*>( item ) );

        std::sort( symbols.begin(), symbols.end(),
                   []( const SCH_SYMBOL* a, const SCH_SYMBOL* b ) { return a->m_Uuid < b->m_Uuid; } );

        for( SCH_SYMBOL* symbol : symbols )
        {
            if( symbol->IsPower() )
                continue;

            wxString ref = symbol->GetRef( &path );

            if( ref.IsEmpty() || ref.StartsWith( wxS( "#" ) ) )
                continue;

            out[ref].push_back( { symbol, path } );
        }
    }

    return out;
}


wxString netOf( const SCH_PIN* aPin, const SCH_SHEET_PATH& aPath )
{
    const SCHEMATIC* sch = aPin->Schematic();
    const auto       conn = sch ? sch->Connectivity().Connection( aPin->m_Uuid, aPath.PathRef() ) : std::nullopt;
    return conn ? conn->Name() : wxString();
}


VECTOR2I centreOf( const SCH_SYMBOL* aSymbol )
{
    return aSymbol->GetBodyBoundingBox().GetCenter();
}


double distance( const VECTOR2I& aA, const VECTOR2I& aB )
{
    return ( VECTOR2D( aA ) - VECTOR2D( aB ) ).EuclideanNorm();
}


/// A pin of the part with this number: the one on the capacitor's sheet if a unit there has it.
std::optional<std::pair<SCH_PIN*, const PLACED*>> pinNumbered( const std::vector<PLACED>& aUnits,
                                                               const wxString& aNumber,
                                                               const SCH_SHEET_PATH& aNear )
{
    std::optional<std::pair<SCH_PIN*, const PLACED*>> found;

    for( const PLACED& unit : aUnits )
    {
        for( SCH_PIN* pin : unit.symbol->GetPins( &unit.path ) )
        {
            if( pin->GetNumber() != aNumber )
                continue;

            if( unit.path == aNear )
                return std::make_pair( pin, &unit );

            if( !found )
                found = std::make_pair( pin, &unit );
        }
    }

    return found;
}


void endAtPin( SHAREDCOPPER::SCH_DECOUPLING_LINK& aLink, SCH_PIN* aPin, const PLACED& aUnit )
{
    aLink.part = aUnit.symbol;
    aLink.partSheet = aUnit.path;
    aLink.pin = aPin;
    aLink.pinNumber = aPin->GetNumber();
    aLink.net = UnescapeString( netOf( aPin, aUnit.path ) );
    aLink.to = aPin->GetPosition();
}


/// A claim resolved on the schematic alone: the pin it names, else the part's pin on the
/// capacitor's supply net nearest the capacitor.
void resolveOnSchematic( SHAREDCOPPER::SCH_DECOUPLING_LINK& aLink, const SHAREDCOPPER::DECOUPLING_CLAIM& aClaim,
                         const std::map<wxString, std::vector<PLACED>>& aByRef, const PLACED& aCap )
{
    auto it = aByRef.find( aClaim.part );

    if( it == aByRef.end() || aClaim.part == aLink.capRef )
    {
        aLink.problem = "No part " + utf8( aClaim.part ) + " in the schematic";
        return;
    }

    const std::vector<PLACED>& units = it->second;
    aLink.partRef = aClaim.part;
    aLink.part = units.front().symbol;
    aLink.partSheet = units.front().path;
    aLink.to = centreOf( aLink.part );

    std::set<wxString> capNets;

    for( SCH_PIN* pin : aCap.symbol->GetPins( &aCap.path ) )
    {
        wxString net = netOf( pin, aCap.path );

        if( !net.IsEmpty() )
            capNets.insert( net );
    }

    if( !aClaim.pad.IsEmpty() )
    {
        aLink.how = "field";

        if( auto named = pinNumbered( units, aClaim.pad, aCap.path ) )
        {
            endAtPin( aLink, named->first, *named->second );

            if( !capNets.count( netOf( named->first, named->second->path ) ) )
            {
                if( !aClaim.near )
                    aLink.problem = "Pin " + utf8( aClaim.pad ) + " is on " + utf8( aLink.net )
                                + ", which the capacitor is not on";
            }
        }
        else
        {
            aLink.how = "part";
            aLink.problem = utf8( aClaim.part ) + " has no pin " + utf8( aClaim.pad );
        }

        return;
    }

    // The part's pins on a net the capacitor is on that is not a ground ("Near": a ground if they share nothing else)
    std::vector<std::pair<SCH_PIN*, const PLACED*>> choices, grounds;

    for( const PLACED& unit : units )
    {
        for( SCH_PIN* pin : unit.symbol->GetPins( &unit.path ) )
        {
            wxString net = netOf( pin, unit.path );

            if( capNets.count( net ) )
                ( SHAREDCOPPER::IsGroundNetName( UnescapeString( net ) ) ? grounds : choices ).emplace_back( pin, &unit );
        }
    }

    if( aClaim.near )
    {
        if( choices.empty() )
            choices = std::move( grounds );

        // (Two parts that share no net may well go together: the line ends at the part)
        if( choices.empty() )
            return;
    }

    if( choices.empty() )
    {
        aLink.problem = "Shares no supply net with " + utf8( aClaim.part );
        return;
    }

    // Nearest on the capacitor's sheet; on other sheets only, the lowest pin number
    std::optional<std::pair<SCH_PIN*, const PLACED*>> best;
    double                                            bestDist = 0;

    for( const auto& c : choices )
    {
        bool   here = c.second->path == aCap.path;
        double d = here ? distance( c.first->GetPosition(), aLink.from ) : 0;

        if( !best )
        {
            best = c;
            bestDist = d;
            continue;
        }

        bool bestHere = best->second->path == aCap.path;

        if( here != bestHere )
        {
            if( here )
            {
                best = c;
                bestDist = d;
            }

            continue;
        }

        if( here ? d < bestDist : StrNumCmp( c.first->GetNumber(), best->first->GetNumber() ) < 0 )
        {
            best = c;
            bestDist = d;
        }
    }

    endAtPin( aLink, best->first, *best->second );
    aLink.how = "nearest";
}

} // namespace


void SHAREDCOPPER::SchDecouplingSetBoard( int aSch, int aBoard, SCH_DECOUPLING_BOARD aResolve )
{
    if( !aBoard || !aResolve )
        g_boards.erase( aSch );
    else
        g_boards[aSch] = { aBoard, std::move( aResolve ) };

    SchViewerDecouplingChanged( aSch );
}


void SHAREDCOPPER::SchDecouplingBoardChanged( int aBoard )
{
    for( const auto& [sch, side] : g_boards )
    {
        if( side.board == aBoard )
            SchViewerDecouplingChanged( sch );
    }
}


std::vector<SHAREDCOPPER::SCH_DECOUPLING_LINK> SHAREDCOPPER::SchDecouplingLinks( int aSch )
{
    std::vector<SCH_DECOUPLING_LINK> links;
    SCHEMATIC*                       sch = GetSchematic( aSch );

    if( !sch )
        return links;

    std::map<wxString, std::vector<PLACED>> byRef = symbolsByRef( *sch );

    // The symbols' own claims (the first unit with the field)
    std::map<wxString, DECOUPLING_CLAIM> symbolClaims;

    for( const auto& [ref, units] : byRef )
    {
        for( const PLACED& unit : units )
        {
            auto text = [&]( const char* aName )
            {
                const SCH_FIELD* field = unit.symbol->GetField( wxString::FromUTF8( aName ) );
                return field ? field->GetText() : wxString();
            };

            if( std::optional<DECOUPLING_CLAIM> claim = ClaimOfFields( text( DECOUPLES_FIELD ), text( NEAR_FIELD ) ) )
            {
                symbolClaims[ref] = *claim;
                break;
            }
        }
    }

    // The board's resolution of them (and of the footprints' own claims), by capacitor
    std::map<wxString, SCH_DECOUPLING_BOARD_LINK> boardLinks;

    if( auto it = g_boards.find( aSch ); it != g_boards.end() )
    {
        if( auto resolved = it->second.resolve( symbolClaims ) )
        {
            for( SCH_DECOUPLING_BOARD_LINK& l : *resolved )
                boardLinks.emplace( l.capRef, std::move( l ) );
        }
    }

    std::set<wxString> caps;

    for( const auto& [ref, claim] : symbolClaims )
        caps.insert( ref );

    for( const auto& [ref, l] : boardLinks )
        caps.insert( ref );

    for( const wxString& capRef : caps )
    {
        auto capIt = byRef.find( capRef );

        if( capIt == byRef.end() )
            continue;    // a footprint the schematic has no symbol for

        const PLACED&       cap = capIt->second.front();
        SCH_DECOUPLING_LINK link;
        link.capRef = capRef;
        link.cap = cap.symbol;
        link.capSheet = cap.path;
        link.from = centreOf( cap.symbol );
        link.to = link.from;

        auto                    boardIt = boardLinks.find( capRef );
        const bool              fromSymbol = symbolClaims.count( capRef ) > 0;
        link.claim = fromSymbol ? symbolClaims[capRef] : boardIt->second.claim;
        link.source = fromSymbol ? "symbol" : "footprint";

        // The board's end when it has one the schematic's part has too (the board matches small
        // capacitors to pins one to one); otherwise the schematic's own resolution
        bool done = false;

        if( boardIt != boardLinks.end() && boardIt->second.partOnBoard && !boardIt->second.pin.IsEmpty() )
        {
            const SCH_DECOUPLING_BOARD_LINK& b = boardIt->second;
            auto                             partIt = byRef.find( b.partRef );

            if( partIt != byRef.end() )
            {
                if( auto pin = pinNumbered( partIt->second, b.pin, cap.path ) )
                {
                    link.partRef = b.partRef;
                    endAtPin( link, pin->first, *pin->second );
                    link.how = b.how;
                    link.problem = b.problem;
                    done = true;
                }
            }
        }

        if( !done )
            resolveOnSchematic( link, link.claim, byRef, cap );

        links.push_back( std::move( link ) );
    }

    std::sort( links.begin(), links.end(),
               []( const SCH_DECOUPLING_LINK& a, const SCH_DECOUPLING_LINK& b )
               { return StrNumCmp( a.capRef, b.capRef ) < 0; } );

    return links;
}


std::string SHAREDCOPPER::SchListDecouplingLinks( int aSch )
{
    json out = json::array();
    auto pt = []( const VECTOR2I& p ) { return json::array( { p.x * NM_PER_IU, p.y * NM_PER_IU } ); };

    for( const SCH_DECOUPLING_LINK& link : SchDecouplingLinks( aSch ) )
    {
        json j;
        j["capRef"] = utf8( link.capRef );
        j["cap"] = utf8( link.cap->m_Uuid.AsString() );
        j["capSheet"] = utf8( link.capSheet.Path().AsString() );
        j["kind"] = link.claim.Kind();
        j["claim"] = utf8( link.claim.Text() );
        j["source"] = link.source;
        j["partRef"] = link.partRef.IsEmpty() ? json() : json( utf8( link.partRef ) );
        j["part"] = link.part ? json( utf8( link.part->m_Uuid.AsString() ) ) : json();
        j["partSheet"] = link.part ? json( utf8( link.partSheet.Path().AsString() ) ) : json();
        j["pin"] = link.pin ? json( utf8( link.pinNumber ) ) : json();
        j["net"] = utf8( link.net );
        j["how"] = link.how;
        j["from"] = pt( link.from );
        j["to"] = pt( link.to );

        if( !link.problem.empty() )
            j["problem"] = link.problem;

        out.push_back( j );
    }

    return out.dump();
}


SHAREDCOPPER::SCH_DECOUPLING_VIEW_ITEM::SCH_DECOUPLING_VIEW_ITEM( int aSch, const SCH_SHEET_PATH* aSheet ) :
        EDA_ITEM( NOT_USED ),
        m_sch( aSch ),
        m_sheet( aSheet )
{
}


const BOX2I SHAREDCOPPER::SCH_DECOUPLING_VIEW_ITEM::ViewBBox() const
{
    // Lines run between any two parts of the sheet: always in view, culled per line in ViewDraw
    BOX2I bbox;
    bbox.SetMaximum();
    return bbox;
}


void SHAREDCOPPER::SCH_DECOUPLING_VIEW_ITEM::ViewDraw( int aLayer, KIGFX::VIEW* aView ) const
{
    if( !m_links )
        m_links = SchDecouplingLinks( m_sch );

    if( m_links->empty() )
        return;

    KIGFX::GAL*             gal = aView->GetGAL();
    KIGFX::RENDER_SETTINGS* rs = aView->GetPainter()->GetSettings();
    const double            px = 1.0 / gal->GetWorldScale();    // world units per pixel
    const bool              darkBackground = rs->GetBackgroundColor().GetBrightness() < 0.5;

    BOX2D viewport = aView->GetViewport();
    viewport.Inflate( 10 * px );

    gal->SetIsFill( false );
    gal->SetIsStroke( true );

    constexpr double RING = 5;   // pixels

    for( const SCH_DECOUPLING_LINK& link : *m_links )
    {
        if( link.capSheet != *m_sheet )
            continue;

        const bool selected = link.cap->IsSelected() || ( link.part && link.part->IsSelected() );
        KIGFX::COLOR4D color = !link.problem.empty() ? DECOUPLING_PROBLEM_COLOR
                               : link.claim.near     ? NEAR_COLOR
                                                     : DECOUPLING_COLOR;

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

        // The other end is on another sheet: the page lists the link
        if( link.partSheet != *m_sheet )
            continue;

        VECTOR2D a( link.from );
        VECTOR2D b( link.to );
        BOX2D    bounds( a );
        bounds.Merge( b );

        if( !viewport.Intersects( bounds ) )
            continue;

        DrawDecouplingDashes( gal, viewport, a, b, px );

        if( link.pin )
            gal->DrawCircle( b, RING * px );
    }
}
