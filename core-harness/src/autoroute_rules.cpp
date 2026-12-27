/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper autorouting, the rules a design leaves out: see autoroute_rules.h.
 */

#include "autoroute_rules.h"

#include <base_units.h>
#include <board.h>
#include <board_design_settings.h>
#include <drc/drc_engine.h>
#include <drc/drc_rule.h>
#include <footprint.h>
#include <ki_exception.h>
#include <netinfo.h>
#include <pad.h>
#include <pcb_track.h>
#include <zone.h>

#include <algorithm>
#include <map>
#include <memory>
#include <vector>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


double mm( double aIu )
{
    return aIu / pcbIUScale.IU_PER_MM;
}


/// A net's name as the Specctra export writes it (sanitizeForDSNString()).
std::string dsnName( const NETINFO_ITEM* aNet )
{
    wxString name = aNet->GetNetname();
    name.Replace( wxT( "\"" ), wxT( "''" ) );
    return utf8( name );
}


/// The nets the design's network lists: those with pins, "(net <name> (pins ...". A wire's "(net <name>)" is not one.
std::set<std::string> netsOf( const std::string& aDsn )
{
    static const std::string start = "(net ";
    static const std::string space = " \t\r\n";
    std::set<std::string>    nets;

    for( size_t at = aDsn.find( start ); at != std::string::npos; at = aDsn.find( start, at ) )
    {
        at += start.size();

        const bool   quoted = at < aDsn.size() && aDsn[at] == '"';
        const size_t from = quoted ? at + 1 : at;
        const size_t to = quoted ? aDsn.find( '"', from ) : aDsn.find_first_of( space + "()", from );

        if( to == std::string::npos )
            break;

        const size_t next = aDsn.find_first_not_of( space, quoted ? to + 1 : to );

        if( next != std::string::npos && aDsn.compare( next, 5, "(pins" ) == 0 )
            nets.insert( aDsn.substr( from, to - from ) );

        at = to;
    }

    return nets;
}


json pointsOf( const SHAPE_LINE_CHAIN& aChain )
{
    json points = json::array();

    for( int i = 0; i < aChain.PointCount(); ++i )
        points.push_back( json::array( { mm( aChain.CPoint( i ).x ), mm( aChain.CPoint( i ).y ) } ) );

    return points;
}


struct SKEW_NETS
{
    const DRC_RULE*            rule;
    DRC_CONSTRAINT             constraint;
    std::vector<NETINFO_ITEM*> nets;
};

} // namespace


json SHAREDCOPPER::AutorouteRules( BOARD* aBoard, const std::string& aDsn, const std::set<int>& aLeftOut )
{
    BOARD_DESIGN_SETTINGS&      bds = aBoard->GetDesignSettings();
    std::shared_ptr<DRC_ENGINE> engine = bds.m_DRCEngine;

    if( !engine )
        return { { "error", "the board has no DRC engine" } };

    if( !engine->RulesValid() )
    {
        try
        {
            engine->InitEngine( aBoard->GetDesignRulesPath() );
        }
        catch( const PARSE_ERROR& e )
        {
            return { { "error", utf8( e.What() ) } };
        }
    }

    const std::set<std::string> inDesign = netsOf( aDsn );
    const LSET                  copper = LSET::AllCuMask( aBoard->GetCopperLayerCount() );
    json                        diffPairs = json::array();
    json                        lengths = json::array();
    json                        skewGroups = json::array();
    json                        zones = json::array();
    json                        noPour = json::array();
    json                        notSent = json::array();
    std::set<std::string>       told;

    auto leaveOut = [&]( const std::string& aText )
    {
        if( told.insert( aText ).second )
            notSent.push_back( aText );
    };

    auto layerNames = [&]( const ZONE* aZone )
    {
        json names = json::array();

        for( PCB_LAYER_ID layer : LSET( aZone->GetLayerSet() & copper ) )
            names.push_back( utf8( aBoard->GetLayerName( layer ) ) );

        return names;
    };

    auto isRouted = [&]( const NETINFO_ITEM* aNet )
    {
        return aNet && !aLeftOut.count( aNet->GetNetCode() ) && inDesign.count( dsnName( aNet ) );
    };

    /// The other net of the pair whose positive net is @a aNet, or null. KiCad's pairs: names that differ in P and N, or + and -.
    auto negativeOf = [&]( const NETINFO_ITEM* aNet ) -> NETINFO_ITEM*
    {
        wxString other;
        return aBoard->MatchDpSuffix( aNet->GetNetname(), other ) > 0 ? aBoard->FindNet( other ) : nullptr;
    };

    std::map<int, long long> dieLength;

    for( FOOTPRINT* fp : aBoard->Footprints() )
    {
        for( PAD* pad : fp->Pads() )
            dieLength[pad->GetNetCode()] += pad->GetPadToDieLength();
    }

    // ---- nets: rules are asked for a track of the net, as KiCad's router and length tuning ask
    PCB_TRACK track( aBoard );
    PCB_TRACK coupled( aBoard );
    PCB_VIA   via( aBoard );
    int       minVia = bds.m_ViasMinSize;
    bool      anyLength = false;

    std::vector<SKEW_NETS> skews;

    // A rule may be for some layers only: the first copper layer where there is one
    auto ruleFor = [&]( DRC_CONSTRAINT_T aType )
    {
        for( PCB_LAYER_ID layer : copper )
        {
            track.SetLayer( layer );
            DRC_CONSTRAINT c = engine->EvalRules( aType, &track, nullptr, layer );

            if( !c.IsNull() && c.GetSeverity() != RPT_SEVERITY_IGNORE )
                return c;
        }

        return DRC_CONSTRAINT();
    };

    for( NETINFO_ITEM* net : aBoard->GetNetInfo() )
    {
        if( net->GetNetCode() <= 0 || !inDesign.count( dsnName( net ) ) )
            continue;

        track.SetNet( net );

        DRC_CONSTRAINT skew = ruleFor( SKEW_CONSTRAINT );

        if( !skew.IsNull() )
        {
            auto it = std::find_if( skews.begin(), skews.end(),
                                    [&]( const SKEW_NETS& g ) { return g.rule == skew.GetParentRule(); } );

            if( it == skews.end() )
                it = skews.insert( skews.end(), SKEW_NETS{ skew.GetParentRule(), skew, {} } );

            it->nets.push_back( net );
        }

        DRC_CONSTRAINT length = ruleFor( LENGTH_CONSTRAINT );
        anyLength = anyLength || !length.IsNull();

        if( !isRouted( net ) )
            continue;

        if( !length.IsNull() )
        {
            const MINOPTMAX<int>& value = length.GetValue();

            if( length.GetOption( DRC_CONSTRAINT::OPTIONS::TIME_DOMAIN ) )
            {
                leaveOut( "length rule \"" + utf8( length.GetName() ) + "\": it is a delay" );
            }
            else if( value.HasMin() || value.HasMax() )
            {
                const double die = static_cast<double>( dieLength[net->GetNetCode()] );
                json         entry = { { "net", dsnName( net ) } };

                if( value.HasMin() )
                    entry["min"] = mm( std::max( 0.0, value.Min() - die ) );

                if( value.HasMax() )
                    entry["max"] = mm( std::max( 0.0, value.Max() - die ) );

                lengths.push_back( entry );
            }
        }

        via.SetNet( net );
        DRC_CONSTRAINT diameter = engine->EvalRules( VIA_DIAMETER_CONSTRAINT, &via, nullptr, F_Cu );

        if( !diameter.IsNull() && diameter.GetValue().HasMin() )
            minVia = std::max( minVia, diameter.GetValue().Min() );

        NETINFO_ITEM* negative = negativeOf( net );

        if( !isRouted( negative ) )
            continue;

        track.SetLayer( F_Cu );
        coupled.SetLayer( F_Cu );
        coupled.SetNet( negative );

        // As the interactive router sizes a pair (updateSizesAfterRouterEvent); no value: the net class decides
        json           pair = { { "positive", dsnName( net ) }, { "negative", dsnName( negative ) } };
        DRC_CONSTRAINT width = engine->EvalRules( TRACK_WIDTH_CONSTRAINT, &track, &coupled, F_Cu );
        DRC_CONSTRAINT gap = engine->EvalRules( DIFF_PAIR_GAP_CONSTRAINT, &track, &coupled, F_Cu );

        if( !width.IsNull() && width.GetValue().HasOpt() )
            pair["width"] = mm( std::max( bds.m_TrackMinWidth, width.GetValue().PinnedOpt() ) );

        if( !gap.IsNull() && gap.GetValue().HasOpt() )
            pair["gap"] = mm( std::max( bds.m_MinClearance, gap.GetValue().PinnedOpt() ) );

        diffPairs.push_back( pair );
    }

    // ---- skew: a rule's nets are one group, or one per pair (DRC_PROVIDER_MATCHED_LENGTH::checkSkews)
    for( const SKEW_NETS& skew : skews )
    {
        const std::string name = utf8( skew.constraint.GetName() );

        if( skew.constraint.GetOption( DRC_CONSTRAINT::OPTIONS::TIME_DOMAIN ) )
        {
            leaveOut( "skew rule \"" + name + "\": it is a delay" );
            continue;
        }

        if( !skew.constraint.GetValue().HasMax() )
        {
            leaveOut( "skew rule \"" + name + "\": it has no maximum" );
            continue;
        }

        std::vector<std::vector<NETINFO_ITEM*>> groups;

        if( skew.constraint.GetOption( DRC_CONSTRAINT::OPTIONS::SKEW_WITHIN_DIFF_PAIRS ) )
        {
            for( NETINFO_ITEM* net : skew.nets )
            {
                NETINFO_ITEM* negative = negativeOf( net );

                if( negative && std::find( skew.nets.begin(), skew.nets.end(), negative ) != skew.nets.end() )
                    groups.push_back( { net, negative } );
            }
        }
        else
        {
            groups.push_back( skew.nets );
        }

        for( const std::vector<NETINFO_ITEM*>& group : groups )
        {
            if( group.size() < 2 || std::none_of( group.begin(), group.end(), isRouted ) )
                continue;

            // The router makes the tracks as long as each other, which is wrong by what the packages add
            const long long die = dieLength[group.front()->GetNetCode()];

            if( std::any_of( group.begin(), group.end(),
                             [&]( NETINFO_ITEM* n ) { return dieLength[n->GetNetCode()] != die; } ) )
            {
                leaveOut( "skew rule \"" + name + "\": its nets have different pad-to-die lengths" );
                continue;
            }

            json names = json::array();

            for( NETINFO_ITEM* net : group )
                names.push_back( dsnName( net ) );

            skewGroups.push_back( { { "name", name },
                                    { "nets", names },
                                    { "maxSkew", mm( skew.constraint.GetValue().Max() ) } } );
        }
    }

    // A rule for something other than a net's tracks (from-to paths, net chains) matches none of the above
    if( !anyLength && engine->HasUserDefinedConstraint( LENGTH_CONSTRAINT ) )
        leaveOut( "length rules: they match no net's tracks" );

    if( skews.empty() && engine->HasUserDefinedConstraint( SKEW_CONSTRAINT ) )
        leaveOut( "skew rules: they match no net's tracks" );

    if( engine->HasUserDefinedConstraint( NET_CHAIN_LENGTH_CONSTRAINT ) )
        leaveOut( "net chain length rules" );

    // ---- the zones the design has (SPECCTRA_DB::FromBOARD(): the board's own, not those in footprints)
    for( ZONE* zone : aBoard->Zones() )
    {
        if( zone->GetIsRuleArea() || !zone->IsOnCopperLayer() || !zone->GetNet() || zone->GetNetCode() <= 0
            || !inDesign.count( dsnName( zone->GetNet() ) ) || zone->Outline()->FullPointCount() < 3 )
        {
            continue;
        }

        json layers = layerNames( zone );

        if( layers.empty() )
            continue;

        zones.push_back( { { "net", dsnName( zone->GetNet() ) },
                           { "layers", layers },
                           { "clearance", mm( zone->GetLocalClearance().value_or( 0 ) ) },
                           { "minWidth", mm( zone->GetMinThickness() ) } } );
    }

    // ---- where no zone fills: rule areas, those in footprints too
    auto addNoPour = [&]( const ZONE* aArea )
    {
        if( !aArea->GetIsRuleArea() || !aArea->GetDoNotAllowZoneFills() )
            return;

        json layers = layerNames( aArea );

        if( layers.empty() )
            return;

        const SHAPE_POLY_SET outline = aArea->GetBoardOutline();

        for( int i = 0; i < outline.OutlineCount(); ++i )
        {
            if( outline.COutline( i ).PointCount() < 3 )
                continue;

            json holes = json::array();

            for( int h = 0; h < outline.HoleCount( i ); ++h )
            {
                if( outline.CHole( i, h ).PointCount() >= 3 )
                    holes.push_back( pointsOf( outline.CHole( i, h ) ) );
            }

            noPour.push_back(
                    { { "layers", layers }, { "outline", pointsOf( outline.COutline( i ) ) }, { "holes", holes } } );
        }
    };

    for( const ZONE* area : aBoard->Zones() )
        addNoPour( area );

    for( FOOTPRINT* fp : aBoard->Footprints() )
    {
        for( const ZONE* area : fp->Zones() )
            addNoPour( area );
    }

    return { { "minViaDiameter", mm( minVia ) },
             { "diffPairs", diffPairs },
             { "lengths", lengths },
             { "skewGroups", skewGroups },
             { "zones", zones },
             { "noPour", noPour },
             { "notSent", notSent } };
}
