/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the relative skew of two tracks (pcb_skew.h).
 */

#include "pcb_skew.h"
#include "harness.h"

#include <board.h>
#include <board_design_settings.h>
#include <drc/drc_engine.h>
#include <footprint.h>
#include <pad.h>
#include <pcb_track.h>
#include <router/pns_helpers.h>
#include <router/pns_kicad_iface.h>
#include <router/pns_router.h>
#include <router/pns_routing_settings.h>
#include <string_utils.h>
#include <tool/tool_manager.h>
#include <tools/diff_phase_skew_tool.h>
#include <view/view.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <cmath>
#include <memory>
#include <set>
#include <vector>

using json = nlohmann::json;

namespace
{
/// A track is at most about this many pieces, each of one color
constexpr double MAX_PIECES = 2000.0;


std::string utf8( const wxString& aStr )
{
    return std::string( aStr.ToUTF8() );
}


json err( const std::string& aMessage )
{
    return json{ { "ok", false }, { "error", aMessage } };
}


VECTOR2I pointOf( const json& aIn )
{
    return VECTOR2I( KiROUND( aIn.value( "x", 0.0 ) ), KiROUND( aIn.value( "y", 0.0 ) ) );
}


/// What is after a net's last slash, as NETINFO_ITEM::GetShortNetname() has it
std::string shortName( const std::string& aNet )
{
    const std::string name = aNet.substr( aNet.rfind( '/' ) + 1 );
    return name.empty() ? aNet : name;
}


/// How far a point is from the middle of a track
double distanceTo( const PCB_TRACK* aTrack, const VECTOR2I& aAt )
{
    if( aTrack->Type() == PCB_ARC_T )
    {
        const SHAPE_ARC arc( aTrack->GetStart(), static_cast<const PCB_ARC*>( aTrack )->GetMid(), aTrack->GetEnd(),
                             aTrack->GetWidth() );
        return ( arc.NearestPoint( aAt ) - aAt ).EuclideanNorm();
    }

    return ( SEG( aTrack->GetStart(), aTrack->GetEnd() ).NearestPoint( aAt ) - aAt ).EuclideanNorm();
}


/// KiCad's tool as far as its result: this gives it the tracks, and reads what it would draw
class SKEW : public DIFF_PHASE_SKEW_TOOL
{
public:
    explicit SKEW( BOARD* aBoard )
    {
        m_board = aBoard;
        m_drcEngine = aBoard->GetDesignSettings().m_DRCEngine;

        m_iface = new PNS_KICAD_IFACE;
        m_iface->SetBoard( aBoard );

        m_router = new PNS::ROUTER;
        m_router->SetInterface( m_iface );
        m_router->LoadSettings( &m_settings );
        m_router->SyncWorld();
        m_router->UpdateSizes( m_savedSizes );
    }

    ~SKEW() override
    {
        m_selectedPath.Clear();
        m_coupledPath.Clear();
        delete m_router;
        delete m_iface; // (after the router, whose world asks it for the rules)
    }

    /// The track of @a aNet nearest to @a aAt is the first (or the second) one
    bool Pick( bool aFirst, NETINFO_ITEM* aNet, const VECTOR2I& aAt )
    {
        PCB_TRACK* best = nullptr;
        double     bestDistance = 0;
        bool       bestHidden = false;

        for( PCB_TRACK* track : m_board->Tracks() )
        {
            if( track->Type() == PCB_VIA_T || track->GetNet() != aNet )
                continue;

            const double distance = distanceTo( track, aAt );

            if( best && !bestHidden && bestDistance <= distance )
                continue;

            // A stub from the middle of a pad to a via in it has the whole net at either end: only if there's no other
            const bool hidden = insidePad( track );

            if( best && ( hidden == bestHidden ? bestDistance <= distance : hidden ) )
                continue;

            best = track;
            bestDistance = distance;
            bestHidden = hidden;
        }

        if( !best )
            return false;

        // Its middle, where no other track of the net meets it
        const VECTOR2I middle = best->Type() == PCB_ARC_T ? static_cast<PCB_ARC*>( best )->GetMid()
                                                          : ( best->GetStart() + best->GetEnd() ) / 2;

        ( aFirst ? m_pickerItemFirst : m_pickerItemSecond ) = best;
        ( aFirst ? m_originFirst : m_originSecond ) = middle;
        return true;
    }

    /// The first track is one of a pair: the second is the other
    bool PickPair()
    {
        m_pickerItemFirstIsDiffPair =
                m_drcEngine && m_drcEngine->IsNetADiffPair( m_board, m_pickerItemFirst->GetNet(), m_netcodeP, m_netcodeN );
        return m_pickerItemFirstIsDiffPair;
    }

    json Calculate( bool aTurned )
    {
        m_turned = aTurned;

        bool done = calculateSkew();

        // KiCad finds the other track of a pair beside the place that was picked. Where nothing runs along it (a short
        // stub at a pad), the nearest track of the other net is the one, and the way through either is the same.
        if( !done && m_pickerItemFirstIsDiffPair && !m_selectedPath.Size() )
        {
            const int code = m_pickerItemFirst->GetNetCode() == m_netcodeP ? m_netcodeN : m_netcodeP;

            if( !Pick( false, m_board->FindNet( code ), m_originFirst ) )
                return err( utf8( m_board->FindNet( code )->GetShortNetname() ) + " has no tracks." );

            m_pickerItemFirstIsDiffPair = false;
            done = calculateSkew();
        }

        if( !done )
        {
            if( m_selectedPath.Size() && m_coupledPath.Size() )
            {
                const bool selected = padOf( m_selectedStartPad ) && padOf( m_selectedEndPad );

                if( !selected || !padOf( m_coupledStartPad ) || !padOf( m_coupledEndPad ) )
                {
                    const NETINFO_ITEM* net = selected ? m_coupledNetinfo : m_selectedNetinfo;
                    return err( utf8( net->GetShortNetname() ) + " has no complete track between two pads." );
                }
            }

            return err( "Couldn't calculate the skew of these tracks." );
        }

        // On a long track, longer pieces: as many as a picture of it can use
        const double longest = std::max( lengthOf( m_selectedCumulative ), lengthOf( m_coupledCumulative ) );

        if( longest / MAX_PIECES > m_targetDiffSegmentSize )
            buildDiffOverlaySegments( longest / MAX_PIECES );

        json out = { { "ok", true }, { "delay", m_timeDomain }, { "max", m_maxSkew.value_or( 0 ) } };

        out["tracks"] = json::array();
        out["tracks"].push_back( track( m_selectedNetinfo, m_selectedStartPad, m_selectedEndPad, m_selectedCumulative,
                                        m_selectedStartEndDetails, m_selectedDiffs ) );
        out["tracks"].push_back( track( m_coupledNetinfo, m_coupledStartPad, m_coupledEndPad, m_coupledCumulative,
                                        m_coupledStartEndDetails, m_coupledDiffs ) );
        return out;
    }

protected:
    void showError( const wxString& ) const override {} // (Calculate() says it in terms of what was picked)

    bool isSourcePad( const PAD* aPad ) const override
    {
        if( m_sources.empty() )
            chooseSources();

        return m_sources.count( aPad ) > 0;
    }

private:
    using ENDS = std::array<const PAD*, 2>;

    bool insidePad( const PCB_TRACK* aTrack ) const
    {
        for( const FOOTPRINT* fp : m_board->Footprints() )
        {
            if( !fp->GetBoundingBox( false ).Contains( aTrack->GetStart() ) )
                continue;

            for( const PAD* pad : fp->Pads() )
            {
                if( pad->GetNet() == aTrack->GetNet() && pad->IsOnLayer( aTrack->GetLayer() )
                    && pad->HitTest( aTrack->GetStart() ) && pad->HitTest( aTrack->GetEnd() ) )
                {
                    return true;
                }
            }
        }

        return false;
    }

    static const PAD* padOf( const PNS::SOLID* aSolid )
    {
        return aSolid ? dynamic_cast<const PAD*>( aSolid->BoardItem() ) : nullptr;
    }

    static double lengthOf( const std::vector<CUMULATIVE_ENTRY>& aTrack )
    {
        return aTrack.empty() ? 0.0 : static_cast<double>( aTrack.back().m_Length );
    }

    /// The pad that is its net's source, if one end alone is
    static const PAD* declared( const ENDS& aPads )
    {
        const bool first = aPads[0]->GetSimElectricalType() == PAD_SIM_ELECTRICAL_TYPE::SOURCE;
        const bool second = aPads[1]->GetSimElectricalType() == PAD_SIM_ELECTRICAL_TYPE::SOURCE;

        return first == second ? nullptr : aPads[first ? 0 : 1];
    }

    static const PAD* other( const ENDS& aPads, const PAD* aPad ) { return aPads[aPads[0] == aPad ? 1 : 0]; }

    /// The pad at the same end as @a aPad: of its footprint, or else the nearer one
    static const PAD* beside( const ENDS& aPads, const PAD* aPad )
    {
        const bool first = aPads[0]->GetParentFootprint() == aPad->GetParentFootprint();
        const bool second = aPads[1]->GetParentFootprint() == aPad->GetParentFootprint();

        if( first != second )
            return aPads[first ? 0 : 1];

        const auto distance = [&]( const PAD* p )
        {
            return ( p->GetPosition() - aPad->GetPosition() ).SquaredEuclideanNorm();
        };

        return distance( aPads[1] ) < distance( aPads[0] ) ? aPads[1] : aPads[0];
    }

    static wxString nameOf( const PAD* aPad )
    {
        const FOOTPRINT* fp = aPad->GetParentFootprint();
        return ( fp ? fp->GetReference() : wxString() ) + wxS( " " ) + aPad->GetNumber();
    }

    /// Where each net's signal starts. (Asked once both paths have a pad at each end.)
    void chooseSources() const
    {
        const ENDS a = { padOf( m_selectedStartPad ), padOf( m_selectedEndPad ) };
        const ENDS b = { padOf( m_coupledStartPad ), padOf( m_coupledEndPad ) };
        const PAD* fromA = declared( a );
        const PAD* fromB = declared( b );

        if( !fromA && fromB )
            fromA = beside( a, fromB );

        if( !fromA )
            fromA = StrNumCmp( nameOf( a[1] ), nameOf( a[0] ) ) < 0 ? a[1] : a[0];

        if( !fromB )
            fromB = beside( b, fromA );

        m_sources = { m_turned ? other( a, fromA ) : fromA, m_turned ? other( b, fromB ) : fromB };
    }

    json track( const NETINFO_ITEM* aNet, const PNS::SOLID* aStart, const PNS::SOLID* aEnd,
                const std::vector<CUMULATIVE_ENTRY>& aTrack, const START_END_DETAILS& aEnds,
                const std::vector<OUTPUT_SEGMENT>& aPieces ) const
    {
        const auto end = [&]( const PNS::SOLID* aSolid )
        {
            const PAD*       pad = padOf( aSolid );
            const FOOTPRINT* fp = pad->GetParentFootprint();
            return json{ { "ref", fp ? utf8( fp->GetReference() ) : "" },
                         { "pad", utf8( pad->GetNumber() ) },
                         { "x", pad->GetPosition().x },
                         { "y", pad->GetPosition().y } };
        };

        json pieces = json::array();

        for( const OUTPUT_SEGMENT& p : aPieces )
        {
            for( double v : { p.Start.x, p.Start.y, p.End.x, p.End.y } )
                pieces.push_back( KiROUND( v ) );

            pieces.push_back( p.Width );
            pieces.push_back( p.RelativeValueKnown ? json( KiROUND( p.RelativeValueAtMid ) ) : json( nullptr ) );
        }

        const int64_t pads = m_timeDomain ? aEnds.StartPadDelay + aEnds.EndPadDelay
                                          : aEnds.StartPadLength + aEnds.EndPadLength;
        const int64_t way = aTrack.empty() ? 0 : m_timeDomain ? aTrack.back().m_Delay : aTrack.back().m_Length;

        return json{ { "net", utf8( aNet->GetNetname() ) },
                     { "from", end( aStart ) },
                     { "to", end( aEnd ) },
                     { "total", way + pads },
                     { "segments", std::move( pieces ) } };
    }

    PNS::ROUTING_SETTINGS        m_settings{ nullptr, "" };
    bool                         m_turned = false;
    mutable std::set<const PAD*> m_sources;
};
} // namespace


std::string SHAREDCOPPER::PcbSkewAt( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "No board is open." ).dump();

    const json in = json::parse( aJson, nullptr, false );

    if( !in.is_object() )
        return err( "bad request" ).dump();

    const VECTOR2I              at = pointOf( in );
    const int                   reach = KiROUND( in.value( "reach", 0.0 ) );
    const int                   active = in.value( "layer", (int) UNDEFINED_LAYER );
    const wxString              after = wxString::FromUTF8( in.value( "after", std::string() ) );
    TOOL_MANAGER*               tools = GetToolManager( aBoard );
    KIGFX::VIEW*                view = tools ? tools->GetView() : nullptr;
    std::shared_ptr<DRC_ENGINE> rules = board->GetDesignSettings().m_DRCEngine;

    const PCB_TRACK* best = nullptr;
    int              bestP = 0;
    int              bestN = 0;
    double           bestDistance = 0;

    for( const PCB_TRACK* track : board->Tracks() )
    {
        if( track->Type() == PCB_VIA_T || track->GetNetCode() <= 0 || !track->HitTest( at, reach ) )
            continue;

        if( view && !view->IsLayerVisible( track->GetLayer() ) )
            continue;

        int        p = 0;
        int        n = 0;
        const bool pair = rules && rules->IsNetADiffPair( board, track->GetNet(), p, n );

        if( !after.IsEmpty() && ( pair || track->GetNetname() == after ) )
            continue;

        const double distance = distanceTo( track, at );
        const bool   onActive = track->GetLayer() == active;
        const bool   bestActive = best && best->GetLayer() == active;

        if( best && ( onActive == bestActive ? bestDistance <= distance : bestActive ) )
            continue;

        best = track;
        bestP = pair ? p : 0;
        bestN = pair ? n : 0;
        bestDistance = distance;
    }

    if( !best )
        return json{ { "ok", true }, { "hit", nullptr } }.dump();

    json hit = { { "net", utf8( best->GetNetname() ) }, { "nets", json::array( { best->GetNetCode() } ) } };

    if( bestP )
    {
        hit["nets"] = json::array( { bestP, bestN } );
        hit["pair"] = json::array( { utf8( board->FindNet( bestP )->GetNetname() ),
                                     utf8( board->FindNet( bestN )->GetNetname() ) } );
    }

    return json{ { "ok", true }, { "hit", hit } }.dump();
}


std::string SHAREDCOPPER::PcbSkew( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "No board is open." ).dump();

    const json in = json::parse( aJson, nullptr, false );

    if( !in.is_object() || !in.contains( "a" ) || !in["a"].is_object() )
        return err( "bad request" ).dump();

    const bool two = in.contains( "b" ) && in["b"].is_object();
    SKEW       skew( board );

    for( const char* key : { "a", "b" } )
    {
        const bool first = key[0] == 'a';

        if( !first && !two )
            continue;

        const std::string name = in[key].value( "net", std::string() );
        NETINFO_ITEM*     net = board->FindNet( wxString::FromUTF8( name ) );

        if( !net || net->GetNetCode() <= 0 || !skew.Pick( first, net, pointOf( in[key] ) ) )
            return err( shortName( name ) + " has no tracks." ).dump();
    }

    if( !two && !skew.PickPair() )
        return err( shortName( in["a"].value( "net", std::string() ) ) + " isn't part of a differential pair." ).dump();

    return skew.Calculate( in.value( "turned", false ) ).dump();
}
