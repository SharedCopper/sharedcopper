/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper autorouting, what a board's constraints ask of tracks, vias, and pads: see autoroute_custom.h.
 */

#include "autoroute_custom.h"

#include <base_units.h>
#include <board_design_settings.h>
#include <common.h>
#include <drc/drc_engine.h>
#include <drc/drc_item.h>
#include <drc/drc_rule_condition.h>
#include <drc/drc_rule_parser.h>
#include <footprint.h>
#include <pcb_barcode.h>
#include <pcb_shape.h>
#include <pcb_track.h>
#include <string_utils.h>
#include <zone.h>

#include <wx/ffile.h>
#include <wx/filename.h>

#include <algorithm>
#include <regex>
#include <sstream>
#include <tuple>

using json = nlohmann::json;

namespace SHAREDCOPPER
{
namespace
{
/// Kinds of rules that the router has nothing for. Those that say nothing about tracks and vias are not here.
const std::map<DRC_CONSTRAINT_T, const char*> NOT_KEPT = {
    { ASSERTION_CONSTRAINT, "assertion" },
    { CONNECTION_WIDTH_CONSTRAINT, "connection_width" },
    { CREEPAGE_CONSTRAINT, "creepage" },
    { MAX_UNCOUPLED_CONSTRAINT, "diff_pair_uncoupled" },
    { MIN_RESOLVED_SPOKES_CONSTRAINT, "min_resolved_spokes" },
    { PHYSICAL_CLEARANCE_CONSTRAINT, "physical_clearance" },
    { PHYSICAL_HOLE_CLEARANCE_CONSTRAINT, "physical_hole_clearance" },
    { TRACK_ANGLE_CONSTRAINT, "track_angle" },
    { TRACK_SEGMENT_LENGTH_CONSTRAINT, "track_segment_length" },
    { VIA_COUNT_CONSTRAINT, "via_count" },
};

/// Kinds that go to the router for a net, whatever the place.
const std::set<DRC_CONSTRAINT_T> BY_NET = {
    TRACK_WIDTH_CONSTRAINT,   VIA_DIAMETER_CONSTRAINT, HOLE_SIZE_CONSTRAINT,      ANNULAR_WIDTH_CONSTRAINT,
    HOLE_CLEARANCE_CONSTRAINT, HOLE_TO_HOLE_CONSTRAINT, EDGE_CLEARANCE_CONSTRAINT, DIFF_PAIR_GAP_CONSTRAINT,
};


std::string expression( const DRC_RULE& aRule )
{
    return aRule.m_Condition ? DsnUtf8( aRule.m_Condition->GetExpression() ) : std::string();
}


/// Whether a condition asks for nothing but nets, so that it holds for a pad as for a track.
bool isAboutNets( const std::string& aCondition )
{
    static const std::regex quoted( "'[^']*'" );
    static const std::regex item( "\\b[AB]\\.(?!(?:NetName|NetClass|Net|hasNetclass|hasExactNetclass|inDiffPair)\\b)" );
    return !std::regex_search( std::regex_replace( aCondition, quoted, "''" ), item );
}


std::string ruleName( const DRC_RULE* aRule )
{
    return "rule \"" + ( aRule ? DsnUtf8( aRule->m_Name ) : std::string() ) + "\"";
}


/// The other net of a pair, and what their names have in common; no other: "".
std::pair<wxString, wxString> pairOf( const NETINFO_ITEM* aNet )
{
    wxString other, base;

    if( DRC_ENGINE::MatchDpSuffix( aNet->GetNetname(), other, base ) == 0 )
        return {};

    return { other, base };
}


/// Pairs of groups as few times two sides, each group of one with each of the other.
std::vector<std::pair<std::vector<size_t>, std::vector<size_t>>>
sidesOf( const std::vector<std::pair<size_t, size_t>>& aPairs )
{
    std::map<size_t, std::set<size_t>> with;

    for( const auto& [a, b] : aPairs )
    {
        with[a].insert( b );
        with[b].insert( a );
    }

    std::vector<std::pair<std::vector<size_t>, std::vector<size_t>>> out;

    while( !with.empty() )
    {
        auto                  most = std::max_element( with.begin(), with.end(), []( const auto& a, const auto& b )
                                                       { return a.second.size() < b.second.size(); } );
        const std::set<size_t> other = most->second;
        std::vector<size_t>    one;

        for( const auto& [g, its] : with )
        {
            if( its == other )
                one.push_back( g );
        }

        for( size_t g : one )
            with.erase( g );

        for( size_t h : other )
        {
            auto it = with.find( h );

            if( it == with.end() )
                continue;

            for( size_t g : one )
                it->second.erase( g );

            if( it->second.empty() )
                with.erase( it );
        }

        out.emplace_back( one, std::vector<size_t>( other.begin(), other.end() ) );
    }

    return out;
}

} // namespace


bool IsCustomRule( const DRC_CONSTRAINT& aConstraint )
{
    const DRC_RULE* rule = aConstraint.GetParentRule();
    return !aConstraint.IsNull() && rule && !rule->IsImplicit() && aConstraint.GetSeverity() != RPT_SEVERITY_IGNORE;
}


std::string CustomRulesText( const BOARD* aBoard )
{
    const wxString path = aBoard->GetDesignRulesPath();

    if( !wxFileName::FileExists( path ) )
        return std::string();

    wxFFile     file( path, wxS( "rb" ) );
    std::string text( file.IsOpened() ? file.Length() : 0, '\0' );

    if( !file.IsOpened() || file.Read( text.data(), text.size() ) != text.size() )
        return std::string();

    return text;
}


std::string CustomRulesError( const std::string& aText, const wxString& aProblem, int aLine )
{
    // The last rule that starts at or before the line. A condition that does not compile has no line: KiCad then
    // names the rule itself, in aProblem's place
    std::istringstream lines( aText );
    std::string        line, name;
    const std::regex   start( "\\(\\s*rule\\s+(?:\"([^\"]*)\"|([^\\s()]+))" );

    for( int at = 1; at <= aLine && std::getline( lines, line ); ++at )
    {
        std::smatch m;

        if( std::regex_search( line, m, start ) )
            name = m[1].matched ? m[1].str() : m[2].str();
    }

    // KiCad goes on to list every word it knows
    std::string problem = DsnUtf8( aProblem );
    problem = problem.substr( 0, problem.find( " Expected " ) );

    if( problem.rfind( "ERROR: ", 0 ) == 0 )
        problem = problem.substr( 7 );

    while( !problem.empty() && ( problem.back() == '.' || problem.back() == ' ' ) )
        problem.pop_back();

    std::string out;

    if( !name.empty() )
        out += "rule \"" + name + "\", ";

    if( aLine > 0 )
        out += "line " + std::to_string( aLine ) + ": ";

    return out + problem;
}


CUSTOM_LIMITS::CUSTOM_LIMITS( const ROUTER_DESIGN& aDesign, const std::string& aRules,
                              std::function<void( const std::string& )> aNote ) :
        m_design( aDesign ),
        m_note( std::move( aNote ) )
{
    if( !aRules.empty() )
    {
        // As the engine reads them (DRC_ENGINE::loadRules), which has them already: they parse
        BOARD* board = aDesign.board;

        std::function<bool( wxString* )> resolver = [&]( wxString* token ) -> bool
        {
            return !IsComponentClassSelector( *token ) && board->ResolveTextVar( token, 0 );
        };

        wxString text = board->ConvertCrossReferencesToKIIDs( wxString::FromUTF8( aRules ) );
        text = ExpandTextVars( text, &resolver, INTERNAL );

        std::vector<std::shared_ptr<DRC_RULE>> rules;
        DRC_RULES_PARSER( text, wxS( "DRC rules" ) ).Parse( rules, nullptr );

        for( const std::shared_ptr<DRC_RULE>& rule : rules )
        {
            if( rule->m_Severity == RPT_SEVERITY_IGNORE )
                continue;

            if( rule->m_Condition && !rule->m_Condition->GetExpression().IsEmpty() )
                rule->m_Condition->Compile( nullptr );

            m_rules.push_back( rule );
        }
    }

    for( int i = 0; i < 2; ++i )
    {
        // As the interactive router's: KiCad caches nothing for them, so they can move and change nets
        m_tracks.push_back( std::make_unique<PCB_TRACK>( aDesign.board ) );
        m_tracks.back()->SetFlags( ROUTER_TRANSIENT );
        m_vias.push_back( std::make_unique<PCB_VIA>( aDesign.board ) );
        m_vias.back()->SetFlags( ROUTER_TRANSIENT );
        m_vias.back()->SetViaType( VIATYPE::THROUGH );
        m_vias.back()->SetLayerPair( F_Cu, B_Cu );
    }

    const int far = pcbIUScale.mmToIU( 100 );
    BOX2I     box = aDesign.box;

    for( const ZONE* area : RuleAreas( aDesign.board ) )
        box.Merge( area->GetBoundingBox() );

    m_outside = box.GetPosition() - VECTOR2I( far, far );

    group();
    findAreas();

    for( const std::shared_ptr<DRC_RULE>& rule : m_rules )
    {
        if( rule->FindConstraint( CLEARANCE_CONSTRAINT ) && !isAboutNets( expression( *rule ) ) )
            m_padsDiffer = true;
    }
}


CUSTOM_LIMITS::~CUSTOM_LIMITS() = default;


bool CUSTOM_LIMITS::has( DRC_CONSTRAINT_T aType ) const
{
    return std::any_of( m_rules.begin(), m_rules.end(),
                        [&]( const std::shared_ptr<DRC_RULE>& r ) { return r->FindConstraint( aType ).has_value(); } );
}


bool CUSTOM_LIMITS::names( DRC_CONSTRAINT_T aType, const wxString& aWhat ) const
{
    return std::any_of( m_rules.begin(), m_rules.end(),
                        [&]( const std::shared_ptr<DRC_RULE>& r )
                        {
                            return r->FindConstraint( aType ) && r->m_Condition
                                   && r->m_Condition->GetExpression().Contains( aWhat );
                        } );
}


void CUSTOM_LIMITS::group()
{
    // Rules tell nets apart by class, and by the names in their conditions
    std::set<std::string> texts;
    const std::regex      quoted( "'([^']*)'" );

    for( const std::shared_ptr<DRC_RULE>& rule : m_rules )
    {
        const std::string text = expression( *rule );

        for( auto it = std::sregex_iterator( text.begin(), text.end(), quoted ); it != std::sregex_iterator(); ++it )
            texts.insert( ( *it )[1].str() );
    }

    std::map<std::pair<wxString, std::vector<bool>>, std::vector<NETINFO_ITEM*>> found;

    for( NETINFO_ITEM* net : m_design.board->GetNetInfo() )
    {
        if( !m_design.Net( net->GetNetCode() ) )
            continue;

        const wxString    base = pairOf( net ).second;
        std::vector<bool> which;

        for( const std::string& text : texts )
        {
            const wxString pattern = wxString::FromUTF8( text );

            for( const wxString& name : { net->GetNetname(), net->GetShortNetname(), base, net->GetNetChain() } )
                which.push_back( !name.IsEmpty() && WildCompareString( pattern, name, false ) );
        }

        found[{ net->GetNetClass() ? net->GetNetClass()->GetName() : wxString(), which }].push_back( net );
    }

    for( auto& [key, nets] : found )
    {
        const NETINFO_ITEM* first = nets.front();
        m_groups.push_back( { std::move( nets ), m_design.Clearance( first ), m_design.Width( first ) } );
    }
}


void CUSTOM_LIMITS::findAreas()
{
    if( !names( CLEARANCE_CONSTRAINT, wxS( "Area" ) ) && !names( DISALLOW_CONSTRAINT, wxS( "Area" ) ) )
        return;

    const std::vector<const ZONE*> all = RuleAreas( m_design.board );

    for( const ZONE* zone : all )
    {
        const LSET layers = zone->GetLayerSet() & m_design.copper;

        if( zone->GetZoneName().IsEmpty() || layers.none() )
            continue;

        // A place well inside it, and in as few others as can be
        const SHAPE_POLY_SET outline = zone->GetBoardOutline();
        const BOX2I          box = outline.BBox();
        constexpr int        STEPS = 24;
        std::optional<AREA>  area;
        size_t               least = 0;
        int                  deepest = 0;

        for( int i = 1; i < STEPS * STEPS; ++i )
        {
            const VECTOR2I at( box.GetX() + box.GetWidth() / STEPS * ( i % STEPS ) + box.GetWidth() / STEPS / 2,
                               box.GetY() + box.GetHeight() / STEPS * ( i / STEPS ) + box.GetHeight() / STEPS / 2 );

            if( !outline.Contains( at ) )
                continue;

            const size_t others = std::count_if( all.begin(), all.end(),
                                                 [&]( const ZONE* other )
                                                 {
                                                     return other != zone && !other->GetZoneName().IsEmpty()
                                                            && ( other->GetLayerSet() & layers ).any()
                                                            && other->GetBoardOutline().Contains( at );
                                                 } );
            const int deep = std::min( { at.x - box.GetLeft(), box.GetRight() - at.x, at.y - box.GetTop(),
                                         box.GetBottom() - at.y } );

            if( !area || others < least || ( others == least && deep > deepest ) )
            {
                area = AREA{ zone, DsnUtf8( zone->GetZoneName() ), at, box.GetWidth() * (double) box.GetHeight() };
                least = others;
                deepest = deep;
            }
        }

        if( area )
            m_areas.push_back( *area );
        else
            m_note( "rule area \"" + DsnUtf8( zone->GetZoneName() ) + "\": too narrow to apply its custom rules" );
    }

    // The last gap that holds in a place counts: of areas within others, the inner one's
    std::stable_sort( m_areas.begin(), m_areas.end(), []( const AREA& a, const AREA& b ) { return a.size > b.size; } );
}


PCB_TRACK* CUSTOM_LIMITS::track( int aWhich, const NETINFO_ITEM* aNet, const VECTOR2I& aAt, PCB_LAYER_ID aLayer )
{
    PCB_TRACK* t = m_tracks[aWhich].get();
    t->SetNet( aNet ? const_cast<NETINFO_ITEM*>( aNet ) : m_design.board->FindNet( 0 ) );
    t->SetWidth( m_design.Width( aNet ) );
    t->SetLayer( aLayer );
    t->SetStart( aAt );
    t->SetEnd( aAt );
    return t;
}


PCB_VIA* CUSTOM_LIMITS::via( int aWhich, const NETINFO_ITEM* aNet, const VECTOR2I& aAt )
{
    PCB_VIA* v = m_vias[aWhich].get();
    v->SetNet( aNet ? const_cast<NETINFO_ITEM*>( aNet ) : m_design.board->FindNet( 0 ) );

    if( const NETCLASS* nc = aNet ? const_cast<NETINFO_ITEM*>( aNet )->GetNetClass() : nullptr )
    {
        if( nc->HasViaDiameter() )
            v->SetWidth( PADSTACK::ALL_LAYERS, nc->GetViaDiameter() );

        if( nc->HasViaDrill() )
            v->SetDrill( nc->GetViaDrill() );
    }

    v->SetPosition( aAt );
    return v;
}


int CUSTOM_LIMITS::clearance( const BOARD_ITEM* aA, const BOARD_ITEM* aB, PCB_LAYER_ID aLayer, int aUsual )
{
    const DRC_CONSTRAINT c = m_design.engine->EvalRules( CLEARANCE_CONSTRAINT, aA, aB, aLayer );

    // Never less than the board's own minimum, which the fab gives
    return IsCustomRule( c ) && c.GetValue().HasMin()
                   ? std::max( c.GetValue().Min(), m_design.board->GetDesignSettings().m_MinClearance )
                   : aUsual;
}


std::array<int, 3> CUSTOM_LIMITS::between( const NETINFO_ITEM* aNet, const NETINFO_ITEM* aOther, const VECTOR2I& aAt,
                                           const VECTOR2I& aOtherAt, PCB_LAYER_ID aLayer, int aUsual )
{
    PCB_TRACK* t = track( 0, aNet, aAt, aLayer );
    PCB_TRACK* u = track( 1, aOther, aOtherAt, aLayer );
    PCB_VIA*   v = via( 0, aNet, aAt );
    PCB_VIA*   w = via( 1, aOther, aOtherAt );

    const int crossed = std::max( clearance( t, w, aLayer, aUsual ), clearance( v, u, aLayer, aUsual ) );

    return { clearance( t, u, aLayer, aUsual ), crossed, std::max( crossed, clearance( v, w, aLayer, aUsual ) ) };
}


std::optional<std::pair<NETINFO_ITEM*, NETINFO_ITEM*>> CUSTOM_LIMITS::twoOf( const GROUP& aGroup,
                                                                             const GROUP& aOther ) const
{
    // Any two will do, but for the one other half of a pair that a net may have
    const size_t some = 3;

    for( size_t i = 0; i < std::min( some, aGroup.nets.size() ); ++i )
    {
        const wxString half = pairOf( aGroup.nets[i] ).first;

        for( size_t k = 0; k < std::min( some, aOther.nets.size() ); ++k )
        {
            if( aGroup.nets[i] != aOther.nets[k] && ( half.IsEmpty() || aOther.nets[k]->GetNetname() != half ) )
                return std::make_pair( aGroup.nets[i], aOther.nets[k] );
        }
    }

    return std::nullopt;
}


json CUSTOM_LIMITS::namesOf( const std::vector<size_t>& aGroups ) const
{
    json out = json::array();

    for( size_t g : aGroups )
    {
        for( const NETINFO_ITEM* net : m_groups[g].nets )
            out.push_back( DsnName( net ) );
    }

    return out;
}


int CUSTOM_LIMITS::forAll( DRC_CONSTRAINT_T aType, int aUsual, const char* aWhat,
                           const std::function<std::vector<DRC_CONSTRAINT>( const NETINFO_ITEM* )>& aAsk )
{
    auto most = [&]( const NETINFO_ITEM* aNet, const DRC_RULE** aRule )
    {
        std::optional<int> value;

        for( const DRC_CONSTRAINT& c : aAsk( aNet ) )
        {
            const int its = IsCustomRule( c ) && c.GetValue().HasMin() ? c.GetValue().Min() : aUsual;

            if( !value || its > *value )
            {
                value = its;

                if( aRule )
                    *aRule = c.GetMinRule();
            }
        }

        return value.value_or( aUsual );
    };

    if( !has( aType ) )
        return aUsual;

    // The router has one distance for all nets: that of a net no rule names
    const int value = most( nullptr, nullptr );

    for( const GROUP& g : m_groups )
    {
        const DRC_RULE* rule = nullptr;

        if( most( g.nets.front(), &rule ) > value )
        {
            m_note( ruleName( rule ) + ": per-net " + aWhat + " ignored (router uses one global value)" );
            break;
        }
    }

    return value;
}


void CUSTOM_LIMITS::AddLimits( json& aOut )
{
    const BOARD_DESIGN_SETTINGS& bds = m_design.board->GetDesignSettings();
    DRC_ENGINE*                  engine = m_design.engine;

    addEdges( aOut );

    m_hole = forAll( HOLE_CLEARANCE_CONSTRAINT, bds.m_HoleClearance, "hole clearance",
                     [&]( const NETINFO_ITEM* aNet ) -> std::vector<DRC_CONSTRAINT>
                     {
                         PCB_VIA* v = via( 0, aNet, m_outside );
                         return { engine->EvalRules( HOLE_CLEARANCE_CONSTRAINT, v,
                                                     track( 0, nullptr, m_outside, F_Cu ), F_Cu ),
                                  engine->EvalRules( HOLE_CLEARANCE_CONSTRAINT, v, via( 1, nullptr, m_outside ),
                                                     F_Cu ) };
                     } );

    const int apart = forAll( HOLE_TO_HOLE_CONSTRAINT, bds.m_HoleToHoleMin, "hole-to-hole distance",
                              [&]( const NETINFO_ITEM* aNet ) -> std::vector<DRC_CONSTRAINT>
                              {
                                  return { engine->EvalRules( HOLE_TO_HOLE_CONSTRAINT, via( 0, aNet, m_outside ),
                                                              via( 1, nullptr, m_outside ), UNDEFINED_LAYER ) };
                              } );

    // The smallest via that every routed net may have
    std::map<DRC_CONSTRAINT_T, int> least = { { VIA_DIAMETER_CONSTRAINT, bds.m_ViasMinSize },
                                              { HOLE_SIZE_CONSTRAINT, bds.m_MinThroughDrill },
                                              { ANNULAR_WIDTH_CONSTRAINT, bds.m_ViasMinAnnularWidth } };

    for( auto& [type, value] : least )
    {
        std::optional<int> most;

        for( const GROUP& g : m_groups )
        {
            if( std::none_of( g.nets.begin(), g.nets.end(),
                              [&]( const NETINFO_ITEM* n ) { return m_design.IsRouted( n ); } ) )
            {
                continue;
            }

            const DRC_CONSTRAINT c = engine->EvalRules( type, via( 0, g.nets.front(), m_outside ), nullptr, F_Cu );
            const int            its = IsCustomRule( c ) && c.GetValue().HasMin() ? c.GetValue().Min() : value;
            most = std::max( most.value_or( its ), its );
        }

        value = most.value_or( value );
    }

    aOut["leastClearance"] = DsnMm( bds.m_MinClearance );
    aOut["holeClearance"] = DsnMm( m_hole );
    aOut["holeToHole"] = DsnMm( apart );

    // A project that ignores starved pads asks for no spokes
    if( !bds.Ignore( DRCE_STARVED_THERMAL ) )
        aOut["leastSpokes"] = std::clamp( bds.m_MinResolvedSpokes, 0, 4 );

    aOut["leastVia"] = { { "diameter", DsnMm( least[VIA_DIAMETER_CONSTRAINT] ) },
                         { "drill", DsnMm( least[HOLE_SIZE_CONSTRAINT] ) },
                         { "ring", DsnMm( least[ANNULAR_WIDTH_CONSTRAINT] ) } };
}


void CUSTOM_LIMITS::addEdges( json& aOut )
{
    const int usual = m_design.board->GetDesignSettings().m_CopperEdgeClearance;
    PCB_SHAPE edge( m_design.board, SHAPE_T::SEGMENT );

    edge.SetLayer( Edge_Cuts );
    edge.SetStart( m_outside );
    edge.SetEnd( m_outside );
    edge.SetFlags( ROUTER_TRANSIENT );

    // A custom rule comes before the board's own distance, also if it asks for less
    auto apart = [&]( const BOARD_ITEM* aItem )
    {
        const DRC_CONSTRAINT c = m_design.engine->EvalRules( EDGE_CLEARANCE_CONSTRAINT, aItem, &edge, UNDEFINED_LAYER );
        return IsCustomRule( c ) && c.GetValue().HasMin() ? std::max( 0, c.GetValue().Min() ) : usual;
    };

    // Of tracks and of vias, and the groups that have it
    std::map<std::pair<int, int>, std::vector<size_t>> own;
    m_edge = usual;

    if( has( EDGE_CLEARANCE_CONSTRAINT ) )
    {
        // For all, that of a net no rule names
        m_edge = std::max( apart( track( 0, nullptr, m_outside, F_Cu ) ), apart( via( 0, nullptr, m_outside ) ) );

        for( size_t g = 0; g < m_groups.size(); ++g )
        {
            const NETINFO_ITEM* net = m_groups[g].nets.front();
            const int           tracks = apart( track( 0, net, m_outside, F_Cu ) );
            const int           vias = apart( via( 0, net, m_outside ) );

            if( tracks == m_edge && vias == m_edge )
                continue;

            own[{ tracks, vias }].push_back( g );

            for( const NETINFO_ITEM* its : m_groups[g].nets )
                m_ownEdges[its->GetNetCode()] = tracks;
        }
    }

    aOut["edgeClearance"] = DsnMm( m_edge );
    aOut["edges"] = json::array();

    for( const auto& [gaps, groups] : own )
    {
        json rule = { { "nets", namesOf( groups ) }, { "clearance", DsnMm( gaps.first ) } };

        if( gaps.second != gaps.first )
            rule["vias"] = DsnMm( gaps.second );

        aOut["edges"].push_back( rule );
    }
}


std::optional<int> CUSTOM_LIMITS::OwnEdgeClearance( const NETINFO_ITEM* aNet ) const
{
    const auto it = aNet ? m_ownEdges.find( aNet->GetNetCode() ) : m_ownEdges.end();
    return it == m_ownEdges.end() ? std::nullopt : std::optional<int>( it->second );
}


std::optional<int> CUSTOM_LIMITS::MostOwnEdgeClearance() const
{
    std::optional<int> most;

    for( const auto& [net, apart] : m_ownEdges )
        most = std::max( most.value_or( 0 ), apart );

    return most;
}


void CUSTOM_LIMITS::AddNetRules( json& aOut )
{
    aOut["gaps"] = json::array();
    aOut["widths"] = json::array();
    aOut["noTracks"] = json::array();
    aOut["noVias"] = json::array();

    if( has( CLEARANCE_CONSTRAINT ) )
        addGaps( aOut["gaps"] );

    if( has( TRACK_WIDTH_CONSTRAINT ) )
        addWidths( aOut["widths"] );

    if( has( DISALLOW_CONSTRAINT ) )
        addDisallowed( aOut );
}


void CUSTOM_LIMITS::addGaps( json& aOut )
{
    // Everywhere, then per area with one of the two in it, and with both
    struct PLACE
    {
        const AREA* area = nullptr;
        bool        both = false;
    };

    std::vector<PLACE> places( 1 );

    if( names( CLEARANCE_CONSTRAINT, wxS( "Area" ) ) )
    {
        for( const AREA& area : m_areas )
        {
            places.push_back( { &area, false } );
            places.push_back( { &area, true } );
        }
    }

    // What differs from the classes' clearances: per place, what it is for, and gap, which groups and layers
    using PAIR = std::pair<size_t, size_t>;
    using GAPS = std::array<int, 3>;

    enum ONLY
    {
        ANYTHING,
        TRACK_TO_VIA,
        TRACKS
    };

    std::map<std::tuple<size_t, ONLY, int>, std::map<PAIR, std::vector<PCB_LAYER_ID>>> found;

    for( size_t g = 0; g < m_groups.size(); ++g )
    {
        for( size_t h = g; h < m_groups.size(); ++h )
        {
            const auto two = twoOf( m_groups[g], m_groups[h] );

            if( !two )
                continue;

            const int usual = std::max( m_groups[g].clearance, m_groups[h].clearance );

            for( PCB_LAYER_ID layer : m_design.layers )
            {
                GAPS general = { usual, usual, usual };
                GAPS had = general;

                for( size_t i = 0; i < places.size(); ++i )
                {
                    const auto& [area, both] = places[i];

                    if( area && !area->zone->GetLayerSet().test( layer ) )
                        continue;

                    if( area && !both )
                        had = general;

                    const VECTOR2I at = area ? area->at : m_outside;
                    const VECTOR2I otherAt = both ? at : m_outside;

                    GAPS now = between( two->first, two->second, at, otherAt, layer, usual );

                    if( area && !both )
                    {
                        const GAPS turned = between( two->first, two->second, otherAt, at, layer, usual );

                        for( size_t k = 0; k < now.size(); ++k )
                            now[k] = std::max( now[k], turned[k] );
                    }

                    const auto& [tracks, crossed, others] = now;

                    // A gap for everything holds for tracks too, unless one for them follows it
                    if( others != had[2] )
                    {
                        found[{ i, ANYTHING, others }][{ g, h }].push_back( layer );
                        had = { others, others, others };
                    }

                    if( crossed != had[1] )
                        found[{ i, TRACK_TO_VIA, crossed }][{ g, h }].push_back( layer );

                    if( tracks != had[0] )
                        found[{ i, TRACKS, tracks }][{ g, h }].push_back( layer );

                    had = now;

                    if( !area )
                        general = now;
                }
            }
        }
    }

    for( const auto& [key, pairs] : found )
    {
        const auto& [place, only, gap] = key;

        std::map<std::vector<PCB_LAYER_ID>, std::vector<PAIR>> byLayers;

        for( const auto& [pair, layers] : pairs )
            byLayers[layers].push_back( pair );

        for( const auto& [layers, its] : byLayers )
        {
            for( const auto& [one, other] : sidesOf( its ) )
            {
                json rule = { { "clearance", DsnMm( gap ) } };

                if( one.size() < m_groups.size() )
                    rule["nets"] = namesOf( one );

                if( other.size() < m_groups.size() )
                    rule["from"] = namesOf( other );

                if( layers.size() < m_design.layers.size() )
                    rule["layers"] = m_design.LayerNames( LSET( layers ) );

                if( only == TRACKS )
                    rule["tracksOnly"] = true;
                else if( only == TRACK_TO_VIA )
                    rule["trackToVia"] = true;

                if( !places[place].area )
                {
                    aOut.push_back( rule );
                    continue;
                }

                rule["both"] = places[place].both;
                const SHAPE_POLY_SET outline = places[place].area->zone->GetBoardOutline();

                for( int i = 0; i < outline.OutlineCount(); ++i )
                {
                    rule["area"] = DsnPoints( outline.COutline( i ).CPoints() );
                    aOut.push_back( rule );
                }
            }
        }
    }
}


void CUSTOM_LIMITS::addWidths( json& aOut )
{
    // Width and least (-1: none), and the groups that have them on the same layers
    std::map<std::tuple<int, int, std::vector<PCB_LAYER_ID>>, std::vector<size_t>> found;

    for( size_t g = 0; g < m_groups.size(); ++g )
    {
        std::map<std::pair<int, int>, std::vector<PCB_LAYER_ID>> its;

        for( PCB_LAYER_ID layer : m_design.layers )
        {
            const DRC_CONSTRAINT c = m_design.engine->EvalRules(
                    TRACK_WIDTH_CONSTRAINT, track( 0, m_groups[g].nets.front(), m_outside, layer ), nullptr, layer );

            if( !IsCustomRule( c ) )
                continue;

            auto custom = []( const DRC_RULE* r ) { return r && !r->IsImplicit(); };

            const int width = c.GetValue().PinnedOpt( m_groups[g].width );
            const int least = c.GetValue().HasMin() && custom( c.GetMinRule() ) ? c.GetValue().Min() : -1;

            if( width > 0 && ( width != m_groups[g].width || least > 0 ) )
                its[{ width, least > 0 ? least : -1 }].push_back( layer );
        }

        for( const auto& [size, layers] : its )
            found[{ size.first, size.second, layers }].push_back( g );
    }

    for( const auto& [key, groups] : found )
    {
        const auto& [width, least, layers] = key;
        json        rule = { { "nets", namesOf( groups ) },
                             { "layers", m_design.LayerNames( LSET( layers ) ) },
                             { "width", DsnMm( width ) } };

        if( least > 0 )
            rule["least"] = DsnMm( least );

        aOut.push_back( rule );
    }
}


int CUSTOM_LIMITS::NarrowestWidth( const NETINFO_ITEM* aNet, int aLeast )
{
    int least = std::max( aLeast, m_design.board->GetDesignSettings().m_TrackMinWidth );

    if( !has( TRACK_WIDTH_CONSTRAINT ) )
        return least;

    for( PCB_LAYER_ID layer : m_design.layers )
    {
        const DRC_CONSTRAINT c =
                m_design.engine->EvalRules( TRACK_WIDTH_CONSTRAINT, track( 0, aNet, m_outside, layer ), nullptr, layer );

        if( IsCustomRule( c ) && c.GetValue().HasMin() && c.GetMinRule() && !c.GetMinRule()->IsImplicit() )
            least = std::max( least, c.GetValue().Min() );
    }

    return least;
}


void CUSTOM_LIMITS::addDisallowed( json& aOut )
{
    auto off = [&]( BOARD_ITEM* aItem, PCB_LAYER_ID aLayer, const DRC_RULE** aRule = nullptr )
    {
        const DRC_CONSTRAINT c = m_design.engine->EvalRules( DISALLOW_CONSTRAINT, aItem, nullptr, aLayer );

        if( aRule )
            *aRule = c.GetParentRule();

        return IsCustomRule( c ) && c.m_DisallowFlags != 0;
    };

    std::map<std::vector<PCB_LAYER_ID>, std::vector<size_t>> tracks;
    std::vector<size_t>                                      vias;

    for( size_t g = 0; g < m_groups.size(); ++g )
    {
        const NETINFO_ITEM*       net = m_groups[g].nets.front();
        std::vector<PCB_LAYER_ID> layers;

        for( PCB_LAYER_ID layer : m_design.layers )
        {
            if( off( track( 0, net, m_outside, layer ), layer ) )
                layers.push_back( layer );
        }

        if( !layers.empty() )
            tracks[layers].push_back( g );

        if( off( via( 0, net, m_outside ), UNDEFINED_LAYER ) )
            vias.push_back( g );
    }

    for( const auto& [layers, groups] : tracks )
    {
        aOut["noTracks"].push_back( { { "nets", namesOf( groups ) },
                                      { "layers", m_design.LayerNames( LSET( layers ) ) } } );
    }

    aOut["noVias"] = namesOf( vias );

    if( !names( DISALLOW_CONSTRAINT, wxS( "Area" ) ) )
        return;

    // Rules that keep all nets out of an area make it one without tracks or vias
    for( const AREA& area : m_areas )
    {
        const LSET      on = area.zone->GetLayerSet() & m_design.copper;
        LSET            noTracks;
        size_t          noVias = 0;
        const DRC_RULE* some = nullptr;
        const DRC_RULE* rule = nullptr;

        for( PCB_LAYER_ID layer : on )
        {
            size_t n = 0;

            for( const GROUP& g : m_groups )
            {
                if( off( track( 0, g.nets.front(), area.at, layer ), layer, &rule )
                    && !off( track( 0, g.nets.front(), m_outside, layer ), layer ) )
                {
                    ++n;
                    some = rule;
                }
            }

            if( n == m_groups.size() )
                noTracks.set( layer );
            else if( n > 0 )
                m_note( ruleName( some ) + ": router can't disallow tracks per net in area \"" + area.name + "\"" );
        }

        for( const GROUP& g : m_groups )
        {
            if( off( via( 0, g.nets.front(), area.at ), UNDEFINED_LAYER, &rule )
                && !off( via( 0, g.nets.front(), m_outside ), UNDEFINED_LAYER ) )
            {
                ++noVias;
                some = rule;
            }
        }

        const bool allVias = noVias > 0 && noVias == m_groups.size();

        if( noVias > 0 && !allVias )
            m_note( ruleName( some ) + ": router can't disallow vias per net in area \"" + area.name + "\"" );

        const SHAPE_POLY_SET outline = area.zone->GetBoardOutline();

        auto add = [&]( const LSET& aLayers, bool aTracks, bool aVias )
        {
            if( ( aLayers & m_design.copper ).none() )
                return;

            for( int i = 0; i < outline.OutlineCount(); ++i )
            {
                aOut["ruleAreas"].push_back( { { "layers", m_design.LayerNames( aLayers ) },
                                               { "outline", DsnPoints( outline.COutline( i ).CPoints() ) },
                                               { "tracks", aTracks },
                                               { "vias", aVias } } );
            }
        };

        add( noTracks, false, !allVias );

        if( allVias )
            add( on & ~noTracks, true, false );
    }
}


void CUSTOM_LIMITS::NoteNotKept()
{
    static const std::regex courtyard( "[cC]ourtyard\\s*\\(" );
    static const std::regex area( "Area\\s*\\(" );
    static const std::regex barcode( "barcode", std::regex::icase );

    for( const std::shared_ptr<DRC_RULE>& rule : m_rules )
    {
        const std::string text = expression( *rule );
        const std::string name = ruleName( rule.get() );

        for( const DRC_CONSTRAINT& c : rule->m_Constraints )
        {
            const auto left = NOT_KEPT.find( c.m_Type );

            if( left != NOT_KEPT.end()
                && !( c.m_Type == PHYSICAL_CLEARANCE_CONSTRAINT && std::regex_search( text, barcode ) ) )
            {
                m_note( name + ": router doesn't enforce " + left->second );
            }
            else if( c.m_Type == DISALLOW_CONSTRAINT && ( c.m_DisallowFlags & DRC_DISALLOW_ZONES ) )
            {
                m_note( name + ": router doesn't enforce disallow zone" );
            }
            else if( BY_NET.count( c.m_Type ) && std::regex_search( text, area ) )
            {
                m_note( name + ": router only enforces clearance and disallow in rule areas" );
            }
            else if( ( BY_NET.count( c.m_Type ) || c.m_Type == CLEARANCE_CONSTRAINT || c.m_Type == DISALLOW_CONSTRAINT )
                     && std::regex_search( text, courtyard ) )
            {
                m_note( name + ": router doesn't support courtyard conditions" );
            }
        }
    }
}


PAD_GAPS CUSTOM_LIMITS::PadGaps( const PAD* aPad )
{
    PAD_GAPS                 out;
    const std::optional<int> own = aPad->GetClearanceOverrides( nullptr );

    if( has( HOLE_CLEARANCE_CONSTRAINT ) )
    {
        // KiCad's rules do not tell a pad's hole from its copper: vias' holes stay away from that too
        const DRC_CONSTRAINT c = m_design.engine->EvalRules( HOLE_CLEARANCE_CONSTRAINT, aPad,
                                                             via( 0, nullptr, m_outside ), aPad->GetPrincipalLayer() );

        if( IsCustomRule( c ) && c.GetValue().Min() > m_hole )
            out.holes = c.GetValue().Min();
    }

    if( own && *own > 0 )
    {
        out.clearance = std::max( *own, m_design.board->GetDesignSettings().m_MinClearance );
        return out;
    }

    if( !m_padsDiffer )
        return out;

    // What the rules ask between this pad and each group's tracks and vias, against what they ask of its net's vias
    const PCB_LAYER_ID    layer = aPad->IsOnLayer( F_Cu ) ? F_Cu : aPad->IsOnLayer( B_Cu ) ? B_Cu : UNDEFINED_LAYER;
    const NETINFO_ITEM*   net = m_design.Net( aPad->GetNetCode() );
    const VECTOR2I        at = aPad->GetPosition();
    std::vector<VECTOR2I> places = { m_outside };
    int                   tracks = 0, others = 0;
    bool                  tracksDiffer = false, othersDiffer = false;

    if( layer == UNDEFINED_LAYER )
        return out;

    if( !m_areas.empty() )
        places.push_back( at );

    for( const GROUP& g : m_groups )
    {
        const auto other = std::find_if( g.nets.begin(), g.nets.end(),
                                         [&]( const NETINFO_ITEM* n ) { return n != net; } );

        if( other == g.nets.end() )
            continue;

        const int usual = std::max( m_design.Clearance( net ), g.clearance );

        for( const VECTOR2I& place : places )
        {
            const int byNet = between( net, *other, at, place, layer, usual )[2];
            const int toTrack = clearance( aPad, track( 1, *other, place, layer ), layer, usual );
            const int toVia = clearance( aPad, via( 1, *other, place ), layer, usual );

            tracksDiffer |= toTrack != byNet;
            othersDiffer |= toVia != byNet;
            tracks = std::max( tracks, toTrack );
            others = std::max( others, toVia );
        }
    }

    if( othersDiffer )
        out.clearance = others;

    if( ( tracksDiffer || othersDiffer ) && ( tracks != others || !othersDiffer ) )
        out.tracks = tracks;

    return out;
}


int CUSTOM_LIMITS::HoleClearance( const PAD* aPad )
{
    if( !has( HOLE_CLEARANCE_CONSTRAINT ) )
        return m_design.board->GetDesignSettings().m_HoleClearance;

    int most = 0;

    for( const BOARD_ITEM* other : std::initializer_list<const BOARD_ITEM*>{
                 track( 0, nullptr, m_outside, F_Cu ), via( 0, nullptr, m_outside ) } )
    {
        const DRC_CONSTRAINT c = m_design.engine->EvalRules( HOLE_CLEARANCE_CONSTRAINT, aPad, other, F_Cu );
        most = std::max( most, IsCustomRule( c ) && c.GetValue().HasMin()
                                       ? c.GetValue().Min()
                                       : m_design.board->GetDesignSettings().m_HoleClearance );
    }

    return most;
}


std::pair<int, int> CUSTOM_LIMITS::BarcodeGaps( const PCB_BARCODE* aBarcode )
{
    auto gap = [&]( const BOARD_ITEM* aOther )
    {
        const DRC_CONSTRAINT c = m_design.engine->EvalRules( PHYSICAL_CLEARANCE_CONSTRAINT, aBarcode, aOther,
                                                             aBarcode->GetLayer() );

        return c.IsNull() || c.GetSeverity() == RPT_SEVERITY_IGNORE ? 0 : std::max( 0, c.GetValue().Min() );
    };

    return { gap( track( 0, nullptr, m_outside, F_Cu ) ), gap( via( 0, nullptr, m_outside ) ) };
}
} // namespace SHAREDCOPPER
