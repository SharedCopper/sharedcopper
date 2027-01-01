/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper autorouting, the rules a design leaves out: see autoroute_rules.h.
 */

#include "autoroute_rules.h"
#include "autoroute_shapes.h"

#include <board.h>
#include <board_design_settings.h>
#include <board_stackup_manager/board_stackup.h>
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

using namespace SHAREDCOPPER;

namespace
{

/// How a zone joins pads, "" if it does not say.
std::string jointOf( ZONE_CONNECTION aKind )
{
    switch( aKind )
    {
    case ZONE_CONNECTION::NONE: return "none";
    case ZONE_CONNECTION::THERMAL: return "thermal";
    case ZONE_CONNECTION::THT_THERMAL: return "thermal_holes";
    case ZONE_CONNECTION::FULL: return "solid";
    default: return "";
    }
}


struct SKEW_NETS
{
    const DRC_RULE*            rule;
    DRC_CONSTRAINT             constraint;
    std::vector<NETINFO_ITEM*> nets;
};

} // namespace


json SHAREDCOPPER::AutorouteRules( BOARD* aBoard, const std::string& aDsn, const std::set<int>& aLeftOut,
                                   bool aSkipBroken )
{
    BOARD_DESIGN_SETTINGS&      bds = aBoard->GetDesignSettings();
    std::shared_ptr<DRC_ENGINE> engine = bds.m_DRCEngine;

    if( !engine )
        return { { "error", "the board has no DRC engine" } };

    std::string customRules = CustomRulesText( aBoard );
    std::string broken;

    if( !engine->RulesValid() )
    {
        try
        {
            engine->InitEngine( aBoard->GetDesignRulesPath() );
        }
        catch( PARSE_ERROR& e )
        {
            // DRC_ENGINE::loadRules() puts an empty line after each of the file's
            broken = CustomRulesError( customRules, e.ParseProblem(), ( e.lineNumber + 1 ) / 2 );

            if( !aSkipBroken )
                return { { "error", broken } };

            // The engine has the board's own constraints then, and reads the rules again when it is next asked to
            customRules.clear();
        }
    }

    const ROUTER_DESIGN         design( aBoard, engine.get(), aDsn, aLeftOut );
    const LSET&                 copper = design.copper;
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

    auto isRouted = [&]( const NETINFO_ITEM* aNet ) { return design.IsRouted( aNet ); };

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
        if( !design.Net( net->GetNetCode() ) )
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
                leaveOut( "length rule \"" + DsnUtf8( length.GetName() ) + "\": it is a delay" );
            }
            else if( value.HasMin() || value.HasMax() )
            {
                const double die = static_cast<double>( dieLength[net->GetNetCode()] );
                json         entry = { { "net", DsnName( net ) } };

                if( value.HasMin() )
                    entry["min"] = DsnMm( std::max( 0.0, value.Min() - die ) );

                if( value.HasMax() )
                    entry["max"] = DsnMm( std::max( 0.0, value.Max() - die ) );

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

        coupled.SetNet( negative );

        // As the interactive router sizes a pair (updateSizesAfterRouterEvent); no value: the net class decides
        auto sizesOn = [&]( PCB_LAYER_ID aLayer )
        {
            track.SetLayer( aLayer );
            coupled.SetLayer( aLayer );

            json           sizes = json::object();
            DRC_CONSTRAINT width = engine->EvalRules( TRACK_WIDTH_CONSTRAINT, &track, &coupled, aLayer );
            DRC_CONSTRAINT gap = engine->EvalRules( DIFF_PAIR_GAP_CONSTRAINT, &track, &coupled, aLayer );
            DRC_CONSTRAINT clearance = engine->EvalRules( CLEARANCE_CONSTRAINT, &track, &coupled, aLayer );

            if( !width.IsNull() && width.GetValue().HasOpt() )
                sizes["width"] = DsnMm( std::max( bds.m_TrackMinWidth, width.GetValue().PinnedOpt() ) );

            if( !gap.IsNull() && gap.GetValue().HasOpt() )
            {
                int apart = std::max( bds.m_MinClearance, gap.GetValue().PinnedOpt() );

                // The gap holds for all copper of the two, so a custom rule on their clearance that asks for more does too
                if( IsCustomRule( clearance ) && clearance.GetValue().HasMin() )
                    apart = std::max( apart, clearance.GetValue().Min() );

                sizes["gap"] = DsnMm( apart );
            }

            return sizes;
        };

        json pair = sizesOn( F_Cu );
        json on = json::array();

        for( PCB_LAYER_ID layer : design.layers )
        {
            json its = sizesOn( layer );

            if( its == pair )
                continue;

            its["layers"] = design.LayerNames( LSET( { layer } ) );
            on.push_back( its );
        }

        if( !on.empty() )
            pair["on"] = on;

        pair["positive"] = DsnName( net );
        pair["negative"] = DsnName( negative );
        diffPairs.push_back( pair );
    }

    // ---- skew: a rule's nets are one group, or one per pair (DRC_PROVIDER_MATCHED_LENGTH::checkSkews)
    for( const SKEW_NETS& skew : skews )
    {
        const std::string name = DsnUtf8( skew.constraint.GetName() );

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
                names.push_back( DsnName( net ) );

            skewGroups.push_back( { { "name", name },
                                    { "nets", names },
                                    { "maxSkew", DsnMm( skew.constraint.GetValue().Max() ) } } );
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
        if( zone->GetIsRuleArea() || !zone->IsOnCopperLayer() || !design.Net( zone->GetNetCode() ) )
            continue;

        // FromBOARD() leaves out a zone whose outline is not one piece, such as one that crosses itself
        SHAPE_POLY_SET outline( *zone->Outline() );
        outline.Fracture();

        if( outline.OutlineCount() != 1 || outline.FullPointCount() < 3 )
            continue;

        json layers = design.LayerNames( zone->GetLayerSet() );

        if( layers.empty() )
            continue;

        const BOX2I       box = zone->Outline()->BBox();
        const std::string joint = jointOf( zone->GetPadConnection() );
        json              its = { { "net", DsnName( zone->GetNet() ) },
                                  { "layers", layers },
                                  { "clearance", DsnMm( zone->GetLocalClearance().value_or( 0 ) ) },
                                  { "minWidth", DsnMm( zone->GetMinThickness() ) },
                                  { "priority", zone->GetAssignedPriority() },
                                  { "thermalGap", DsnMm( zone->GetThermalReliefGap() ) },
                                  { "thermalWidth", DsnMm( zone->GetThermalReliefSpokeWidth() ) },
                                  { "bounds", { DsnMm( box.GetLeft() ), DsnMm( box.GetTop() ), DsnMm( box.GetRight() ),
                                                DsnMm( box.GetBottom() ) } } };

        if( !joint.empty() )
            its["pads"] = joint;

        zones.push_back( its );
    }

    // ---- where no zone fills: rule areas, those in footprints too
    auto addNoPour = [&]( const ZONE* aArea )
    {
        if( !aArea->GetIsRuleArea() || !aArea->GetDoNotAllowZoneFills() )
            return;

        json layers = design.LayerNames( aArea->GetLayerSet() );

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
                    holes.push_back( DsnPoints( outline.CHole( i, h ).CPoints() ) );
            }

            noPour.push_back(
                    { { "layers", layers }, { "outline", DsnPoints( outline.COutline( i ).CPoints() ) }, { "holes", holes } } );
        }
    };

    for( const ZONE* area : RuleAreas( aBoard ) )
        addNoPour( area );

    json out = { { "minViaDiameter", DsnMm( minVia ) },
                 { "diffPairs", diffPairs },
                 { "lengths", lengths },
                 { "skewGroups", skewGroups },
                 { "zones", zones },
                 { "noPour", noPour } };

    // ---- what the board's constraints ask, and what is on it
    json notKept = json::array();

    CUSTOM_LIMITS limits( design, customRules,
                          [&]( const std::string& aText )
                          {
                              if( told.insert( aText ).second )
                                  notKept.push_back( aText );
                          } );

    limits.AddLimits( out );
    limits.AddNetRules( out );
    limits.NoteNotKept();
    AddRouterShapes( design, limits, out );

    // ---- how deep each copper layer lies, unless vias count for no length here
    json depths = json::array();

    if( bds.m_UseHeightForLengthCalcs )
    {
        const BOARD_STACKUP stackup = aBoard->GetStackupOrDefault();

        for( PCB_LAYER_ID layer : design.layers )
            depths.push_back( DsnMm( layer == F_Cu ? 0 : stackup.GetLayerDistance( F_Cu, layer ) ) );
    }

    out["layerDepths"] = depths;
    out["customRules"] = limits.RuleCount();
    out["notSent"] = notSent;
    out["notKept"] = notKept;

    if( !broken.empty() )
        out["brokenRules"] = broken;

    return out;
}
