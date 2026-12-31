/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a board as the shapes a 3D view draws (board_scene.h). Compiled against pcbnew's and the 3D viewer's
 * headers.
 */

#include "board_scene.h"
#include "embedded_piece.h"
#include "harness.h"

#include <3d_canvas/board_adapter.h>
#include <3d_math.h>
#include <3d_rendering/3d_placeholder_utils.h>
#include <board.h>
#include <board_design_settings.h>
#include <board_stackup_manager/board_stackup.h>
#include <convert_basic_shapes_to_polygon.h>
#include <exporters/fab_model/fab_drill.h>
#include <footprint.h>
#include <layer_ids.h>
#include <lset.h>
#include <pad.h>
#include <padstack.h>
#include <pcb_3d_body.h>
#include <pcb_track.h>
#include <pgm_base.h>
#include <reporter.h>
#include <settings/app_settings.h>
#include <settings/settings_manager.h>
#include <string_utils.h>
#include <wildcards_and_files_ext.h>

#include <wx/base64.h>

#include <nlohmann/json.hpp>

#include <glm/ext.hpp>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <optional>

using json = nlohmann::json;

namespace
{

/// The head and the numbers it points at
class SCENE_WRITER
{
public:
    json m_Head = json::object();

    template <typename T>
    json Add( const std::vector<T>& aNumbers )
    {
        static_assert( sizeof( T ) == 4 );
        size_t at = m_numbers.size();
        m_numbers.resize( at + aNumbers.size() * 4 );

        if( !aNumbers.empty() )
            memcpy( m_numbers.data() + at, aNumbers.data(), aNumbers.size() * 4 );

        return json{ { "at", at }, { "count", aNumbers.size() } };
    }

    std::vector<uint8_t> Bytes() const
    {
        std::string head = m_Head.dump( -1, ' ', false, json::error_handler_t::replace );
        head.resize( ( head.size() + 3 ) / 4 * 4, ' ' );
        uint32_t length = head.size();

        std::vector<uint8_t> out( 8 + head.size() + m_numbers.size() );
        memcpy( out.data(), "SCS1", 4 );
        memcpy( out.data() + 4, &length, 4 );
        memcpy( out.data() + 8, head.data(), head.size() );

        if( !m_numbers.empty() )
            memcpy( out.data() + 8 + head.size(), m_numbers.data(), m_numbers.size() );

        return out;
    }

private:
    std::vector<uint8_t> m_numbers;
};


/// One end of a hole cut wider than the hole: a counterbore, a countersink or a back drill
struct CUT
{
    double radius = 0;       ///< at the surface, mm; 0: no cut
    double depth = 0;        ///< mm
    double angle = 0;        ///< the cone's, radians; 0: a cylinder
    bool   plated = false;   ///< its wall has copper (a back drill's has none)
};


class SCENE
{
public:
    SCENE( BOARD* aBoard, const json& aOpts ) :
            m_board( aBoard ),
            m_opts( aOpts ),
            m_warning( std::make_shared<WX_STRING_REPORTER>() )
    {
        if( EDA_3D_VIEWER_SETTINGS* user = GetAppSettings<EDA_3D_VIEWER_SETTINGS>( "3d_viewer" ) )
            m_cfg.m_Render = user->m_Render;
        else
            m_cfg.ResetToDefaults();

        // What is drawn is the page's to choose, whatever a settings file says
        EDA_3D_VIEWER_SETTINGS::RENDER_SETTINGS& render = m_cfg.m_Render;
        render.engine = RENDER_ENGINE::OPENGL;
        render.opengl_copper_thickness = true;    // the layers' polygons (GetPolyMap)
        render.board_layer_thickness_scale = 1.0f;
        render.differentiate_plated_copper = true;
        render.use_board_editor_copper_colors = false;
        render.show_off_board_silk = false;
        render.show_zones = true;
        render.show_fp_references = true;
        render.show_fp_values = true;
        render.show_fp_text = true;
        m_cfg.m_UseStackupColors = true;
        m_cfg.m_CurrentPreset = wxEmptyString;

        m_adapter.SetBoard( aBoard );
        m_adapter.m_IsBoardView = false;
        m_adapter.m_Cfg = &m_cfg;
    }

    std::vector<uint8_t> Make();

private:
    double mm( double aIU ) const { return aIU / pcbIUScale.IU_PER_MM; }
    double x( double aIU ) const { return mm( aIU - m_origin.x ); }
    double y( double aIU ) const { return -mm( aIU - m_origin.y ); }
    /// The adapter's heights are in its own units
    double z( float a3DU ) const { return a3DU * m_mmPer3DU; }

    double zHigh( PCB_LAYER_ID aLayer ) const
    {
        return z( std::max( m_adapter.GetLayerTopZPos( aLayer ), m_adapter.GetLayerBottomZPos( aLayer ) ) );
    }

    double zLow( PCB_LAYER_ID aLayer ) const
    {
        return z( std::min( m_adapter.GetLayerTopZPos( aLayer ), m_adapter.GetLayerBottomZPos( aLayer ) ) );
    }

    json color( int a3DLayer ) const
    {
        auto it = m_colors.find( a3DLayer );
        return it == m_colors.end() ? json::array( { 0.5, 0.5, 0.5, 1.0 } ) : colorJson( it->second );
    }

    static json colorJson( const KIGFX::COLOR4D& aColor )
    {
        return json::array( { aColor.r, aColor.g, aColor.b, aColor.a } );
    }

    /// Numbers of the head: enough digits for a micrometer over a meter
    static json matrixJson( const glm::mat4& aMatrix )
    {
        json out = json::array();

        for( int i = 0; i < 16; ++i )
            out.push_back( std::round( glm::value_ptr( aMatrix )[i] * 1e7 ) / 1e7 );

        return out;
    }

    void addPart( SHAPE_POLY_SET& aPolys, json aPart, double aZLow, double aZHigh );
    void addLayers();
    void addHoles();
    void addHole( const VECTOR2I& aFrom, const VECTOR2I& aTo, int aDrill, double aZTop, double aZBottom,
                  const CUT& aFront, const CUT& aBack, bool aPlated );
    CUT  backDrill( const PADSTACK& aPadstack, PCB_LAYER_ID aSide ) const;
    void addFootprints();
    void addBody( FOOTPRINT* aFootprint );

    /// The solder mask of a side: the board without the mask's openings, and without the holes it doesn't cover
    SHAPE_POLY_SET mask( PCB_LAYER_ID aLayer ) const;

    BOARD*                              m_board;
    json                                m_opts;
    std::shared_ptr<WX_STRING_REPORTER> m_warning;
    EDA_3D_VIEWER_SETTINGS              m_cfg;
    BOARD_ADAPTER                       m_adapter;
    std::map<int, KIGFX::COLOR4D>       m_colors;
    VECTOR2D                            m_origin;
    double                              m_mmPer3DU = 1;
    SCENE_WRITER                        m_out;
    json                                m_parts = json::array();
    std::vector<float>                  m_plating;
    std::vector<float>                  m_fill;
};


void SCENE::addPart( SHAPE_POLY_SET& aPolys, json aPart, double aZLow, double aZHigh )
{
    std::vector<float>    points, loopPoints;
    std::vector<uint32_t> triangles, loops;

    aPolys.ClearArcs();
    aPolys.CacheTriangulation( false );

    for( unsigned i = 0; i < aPolys.TriangulatedPolyCount(); ++i )
    {
        const SHAPE_POLY_SET::TRIANGULATED_POLYGON* tri = aPolys.TriangulatedPolygon( i );
        const auto&                                 vertices = tri->Vertices();
        uint32_t                                    base = points.size() / 2;

        for( const VECTOR2I& v : vertices )
        {
            points.push_back( x( v.x ) );
            points.push_back( y( v.y ) );
        }

        for( const auto& t : tri->Triangles() )
        {
            const VECTOR2I& a = vertices[t.a];
            const VECTOR2I& b = vertices[t.b];
            const VECTOR2I& c = vertices[t.c];
            VECTOR2I::extended_type cross = ( b - a ).Cross( c - a );

            if( cross == 0 )
                continue;

            // y turns over, so what is clockwise on the board is counterclockwise here
            bool turned = cross > 0;
            triangles.push_back( base + t.a );
            triangles.push_back( base + ( turned ? t.c : t.b ) );
            triangles.push_back( base + ( turned ? t.b : t.c ) );
        }
    }

    if( triangles.empty() )
        return;

    auto addLoop =
            [&]( const SHAPE_LINE_CHAIN& aLoop, bool aHole )
            {
                int n = aLoop.PointCount();

                if( n < 3 )
                    return;

                // Area() is signed by the direction in the board's space, where y is down
                bool turn = ( aLoop.Area( false ) > 0 ) != aHole;

                for( int i = 0; i < n; ++i )
                {
                    const VECTOR2I& p = aLoop.CPoint( turn ? n - 1 - i : i );
                    loopPoints.push_back( x( p.x ) );
                    loopPoints.push_back( y( p.y ) );
                }

                loops.push_back( n );
            };

    for( int i = 0; i < aPolys.OutlineCount(); ++i )
    {
        addLoop( aPolys.COutline( i ), false );

        for( int j = 0; j < aPolys.HoleCount( i ); ++j )
            addLoop( aPolys.CHole( i, j ), true );
    }

    aPart["z"] = json::array( { aZLow, aZHigh } );
    aPart["points"] = m_out.Add( points );
    aPart["triangles"] = m_out.Add( triangles );
    aPart["loopPoints"] = m_out.Add( loopPoints );
    aPart["loops"] = m_out.Add( loops );
    m_parts.push_back( std::move( aPart ) );
}


SHAPE_POLY_SET SCENE::mask( PCB_LAYER_ID aLayer ) const
{
    const PCB_LAYER_ID copper = aLayer == F_Mask ? F_Cu : B_Cu;
    const int          plating = m_adapter.GetHolePlatingThickness();
    SHAPE_POLY_SET     cut;

    if( auto it = m_adapter.GetPolyMap().find( aLayer ); it != m_adapter.GetPolyMap().end() )
        cut.Append( *it->second );

    cut.Append( m_adapter.GetNPTH_ODPolys() );
    cut.Append( aLayer == F_Mask ? m_adapter.GetFrontCounterborePolys() : m_adapter.GetBackCounterborePolys() );
    cut.Append( aLayer == F_Mask ? m_adapter.GetFrontCountersinkPolys() : m_adapter.GetBackCountersinkPolys() );
    cut.Append( aLayer == F_Mask ? m_adapter.GetFrontBackdrillPolys() : m_adapter.GetBackBackdrillPolys() );

    // A tented or covered via has the mask over its hole
    for( const PCB_TRACK* track : m_board->Tracks() )
    {
        if( track->Type() != PCB_VIA_T )
            continue;

        const PCB_VIA* via = static_cast<const PCB_VIA*>( track );
        PCB_LAYER_ID   top, bottom;
        via->LayerPair( &top, &bottom );

        bool covered = via->IsTented( aLayer )
                       || ( aLayer == F_Mask ? via->ResolveFrontCoveringMode() : via->ResolveBackCoveringMode() )
                                  == COVERING_MODE::COVERED;

        if( !covered && ( top == copper || bottom == copper ) )
        {
            TransformCircleToPolygon( cut, via->GetPosition(), via->GetDrillValue() / 2 + plating, via->GetMaxError(),
                                      ERROR_INSIDE );
        }
    }

    for( const FOOTPRINT* footprint : m_board->Footprints() )
    {
        for( const PAD* pad : footprint->Pads() )
        {
            if( pad->HasHole() )
                pad->TransformHoleToPolygon( cut, plating, pad->GetMaxError(), ERROR_INSIDE );
        }
    }

    SHAPE_POLY_SET out = m_adapter.GetBoardPoly().CloneDropTriangulation();
    out.BooleanSubtract( cut );
    return out;
}


void SCENE::addLayers()
{
    const SHAPE_POLY_SET& outline = m_adapter.GetBoardPoly();
    const MAP_POLY&       polys = m_adapter.GetPolyMap();
    const MAP_POLY&       layerHoles = m_adapter.GetHoleOdPolysMap();
    const bool            clipSilk = m_opts.value( "clipSilk", false );

    // Every hole through the board, and what is cut wider from a side
    SHAPE_POLY_SET through = m_adapter.GetTH_ODPolys().CloneDropTriangulation();
    through.Append( m_adapter.GetNPTH_ODPolys() );

    SHAPE_POLY_SET front = m_adapter.GetFrontCounterborePolys().CloneDropTriangulation();
    front.Append( m_adapter.GetFrontCountersinkPolys() );
    front.Append( m_adapter.GetFrontBackdrillPolys() );

    SHAPE_POLY_SET back = m_adapter.GetBackCounterborePolys().CloneDropTriangulation();
    back.Append( m_adapter.GetBackCountersinkPolys() );
    back.Append( m_adapter.GetBackBackdrillPolys() );

    {
        SHAPE_POLY_SET body = outline.CloneDropTriangulation();
        SHAPE_POLY_SET cut = through;
        cut.Append( front );
        cut.Append( back );
        body.BooleanSubtract( cut );
        addPart( body, { { "kind", "board" } }, z( m_adapter.GetLayerBottomZPos( B_Cu ) ),
                 z( m_adapter.GetLayerBottomZPos( F_Cu ) ) );
    }

    // A layer's shapes, inside the board when they are part of it, without the holes
    auto cutLayer =
            [&]( const SHAPE_POLY_SET& aPolys, PCB_LAYER_ID aLayer )
            {
                SHAPE_POLY_SET out = aPolys.CloneDropTriangulation();
                SHAPE_POLY_SET cut = through;

                if( IsFrontLayer( aLayer ) )
                    cut.Append( front );
                else if( IsBackLayer( aLayer ) )
                    cut.Append( back );

                if( auto it = layerHoles.find( aLayer ); it != layerHoles.end() )
                    cut.Append( *it->second );

                if( clipSilk && ( aLayer == F_SilkS || aLayer == B_SilkS ) )
                {
                    if( auto it = polys.find( aLayer == F_SilkS ? F_Mask : B_Mask ); it != polys.end() )
                        cut.Append( *it->second );
                }

                out.ClearArcs();
                out.Simplify();

                if( LSET::PhysicalLayersMask().test( aLayer ) )
                    out.BooleanIntersection( outline );

                out.BooleanSubtract( cut );
                return out;
            };

    for( const auto& [layer, poly] : polys )
    {
        const char* kind = "other";

        if( layer == F_Mask || layer == B_Mask )
            continue;
        else if( IsCopperLayer( layer ) )
            kind = "copper";
        else if( layer == F_SilkS || layer == B_SilkS )
            kind = "silk";
        else if( layer == F_Paste || layer == B_Paste )
            kind = "paste";

        SHAPE_POLY_SET shapes = cutLayer( *poly, layer );
        json           part = { { "kind", kind }, { "layer", std::string( LSET::Name( layer ).utf8_str() ) } };

        if( strcmp( kind, "other" ) == 0 )
            part["color"] = color( MapPCBLayerTo3DLayer( layer ) );

        addPart( shapes, part, zLow( layer ), zHigh( layer ) );
    }

    auto addFinish =
            [&]( const SHAPE_POLY_SET* aPolys, PCB_LAYER_ID aLayer )
            {
                if( !aPolys || aPolys->OutlineCount() == 0 )
                    return;

                SHAPE_POLY_SET shapes = cutLayer( *aPolys, aLayer );
                addPart( shapes, { { "kind", "finish" }, { "layer", std::string( LSET::Name( aLayer ).utf8_str() ) } },
                         zLow( aLayer ), zHigh( aLayer ) );
            };

    addFinish( m_adapter.GetFrontPlatedCopperPolys(), F_Cu );
    addFinish( m_adapter.GetBackPlatedCopperPolys(), B_Cu );

    for( PCB_LAYER_ID layer : { F_Mask, B_Mask } )
    {
        if( !m_board->IsLayerEnabled( layer ) )
            continue;

        SHAPE_POLY_SET shapes = mask( layer );
        // Over the copper, and down to the board beside it: its walls show only at the openings and the edge
        addPart( shapes, { { "kind", "mask" }, { "layer", std::string( LSET::Name( layer ).utf8_str() ) } },
                 zLow( layer ), zHigh( layer ) );
    }
}


CUT SCENE::backDrill( const PADSTACK& aPadstack, PCB_LAYER_ID aSide ) const
{
    // RENDER_3D_OPENGL::backfillPostMachine(): down to the layer it ends at, and half way to the next copper
    const BOARD_STACKUP& stackup = m_board->GetStackupOrDefault();
    LSEQ                 copper = m_board->GetEnabledLayers().CuStack();
    CUT                  out;

    for( const PADSTACK::DRILL_PROPS& drill : { aPadstack.SecondaryDrill(), aPadstack.TertiaryDrill() } )
    {
        if( drill.start != aSide || drill.size.x <= 0 )
            continue;

        auto distance =
                [&]( PCB_LAYER_ID aA, PCB_LAYER_ID aB )
                {
                    return aSide == F_Cu ? stackup.GetLayerDistance( aA, aB ) : stackup.GetLayerDistance( aB, aA );
                };

        int          depth = distance( drill.start, drill.end );
        PCB_LAYER_ID mustNotCut = FabBackdrillMustNotCut( copper, drill.start, drill.end );

        if( mustNotCut != UNDEFINED_LAYER )
            depth += distance( drill.end, mustNotCut ) / 2;

        out.radius = std::max( out.radius, mm( drill.size.x ) / 2 );
        out.depth = std::max( out.depth, mm( depth ) );
    }

    return out;
}


template <typename T>
CUT postMachining( const T* aItem, bool aFront, double aIuPerMm )
{
    const PAD_DRILL_POST_MACHINING_MODE mode =
            aFront ? aItem->GetFrontPostMachiningMode() : aItem->GetBackPostMachiningMode();
    CUT out;

    if( mode != PAD_DRILL_POST_MACHINING_MODE::COUNTERBORE && mode != PAD_DRILL_POST_MACHINING_MODE::COUNTERSINK )
        return out;

    out.radius = ( aFront ? aItem->GetFrontPostMachiningSize() : aItem->GetBackPostMachiningSize() ) / 2.0 / aIuPerMm;
    out.depth = ( aFront ? aItem->GetFrontPostMachiningDepth() : aItem->GetBackPostMachiningDepth() ) / aIuPerMm;
    out.plated = true;

    if( mode == PAD_DRILL_POST_MACHINING_MODE::COUNTERSINK )
    {
        int tenths = aFront ? aItem->GetFrontPostMachiningAngle() : aItem->GetBackPostMachiningAngle();
        out.angle = EDA_ANGLE( tenths, TENTHS_OF_A_DEGREE_T ).AsRadians();
    }

    return out;
}


void SCENE::addHole( const VECTOR2I& aFrom, const VECTOR2I& aTo, int aDrill, double aZTop, double aZBottom,
                     const CUT& aFront, const CUT& aBack, bool aPlated )
{
    const double plating = mm( m_adapter.GetHolePlatingThickness() );
    const double inner = mm( aDrill ) / 2;
    const double outer = inner + plating;
    const double bodyTop = z( m_adapter.GetLayerBottomZPos( F_Cu ) );
    const double bodyBottom = z( m_adapter.GetLayerBottomZPos( B_Cu ) );

    auto ring =
            [&]( std::vector<float>& aList, double aInTop, double aOutTop, double aInBottom, double aOutBottom,
                 double aTop, double aBottom )
            {
                if( aTop - aBottom < 1e-6 || ( aOutTop - aInTop < 1e-6 && aOutBottom - aInBottom < 1e-6 ) )
                    return;

                for( double v : { x( aFrom.x ), y( aFrom.y ), x( aTo.x ), y( aTo.y ), aInTop, aOutTop, aInBottom,
                                  aOutBottom, aTop, aBottom } )
                {
                    aList.push_back( v );
                }
            };

    const bool   hasFront = aFront.radius > outer && aFront.depth > 0;
    const bool   hasBack = aBack.radius > outer && aBack.depth > 0;
    const double cutRadius = std::max( hasFront ? aFront.radius : 0.0, hasBack ? aBack.radius : 0.0 );
    double       top = aZTop;
    double       bottom = aZBottom;

    if( hasFront )
        top = std::max( aZTop - aFront.depth, aZBottom );

    if( hasBack )
        bottom = std::min( aZBottom + aBack.depth, top );

    if( aPlated )
        ring( m_plating, inner, outer, inner, outer, top, bottom );

    if( !hasFront && !hasBack )
        return;

    // The board was cut through at the widest radius: what stays of it round the hole
    ring( m_fill, outer, cutRadius, outer, cutRadius, std::min( top, bodyTop ), std::max( bottom, bodyBottom ) );

    auto wall =
            [&]( const CUT& aCut, double aSurface, double aEnd )
            {
                // A cone narrows on the way in, to the hole at most
                double end = aCut.angle > 0 ? std::max( outer, aCut.radius - aCut.depth * std::tan( aCut.angle / 2 ) )
                                            : aCut.radius;
                double copper = aCut.plated && aPlated ? plating : 0.0;
                bool   up = aSurface > aEnd;
                double hi = std::max( aSurface, aEnd );
                double lo = std::min( aSurface, aEnd );
                double rHi = up ? aCut.radius : end;
                double rLo = up ? end : aCut.radius;

                if( copper > 0 )
                    ring( m_plating, rHi - copper, rHi, rLo - copper, rLo, hi, lo );

                ring( m_fill, rHi, cutRadius, rLo, cutRadius, std::min( hi, bodyTop ), std::max( lo, bodyBottom ) );
            };

    if( hasFront )
        wall( aFront, aZTop, top );
    else
        ring( m_fill, outer, cutRadius, outer, cutRadius, bodyTop, top );

    if( hasBack )
        wall( aBack, aZBottom, bottom );
    else
        ring( m_fill, outer, cutRadius, outer, cutRadius, bottom, bodyBottom );
}


void SCENE::addHoles()
{
    const double iuPerMm = pcbIUScale.IU_PER_MM;
    const double boardTop = zHigh( F_Cu );
    const double boardBottom = zLow( B_Cu );

    for( const PCB_TRACK* track : m_board->Tracks() )
    {
        if( track->Type() != PCB_VIA_T )
            continue;

        const PCB_VIA* via = static_cast<const PCB_VIA*>( track );
        PCB_LAYER_ID   top, bottom;
        via->LayerPair( &top, &bottom );

        CUT front = postMachining( via, true, iuPerMm );
        CUT back = postMachining( via, false, iuPerMm );
        CUT frontDrill = backDrill( via->Padstack(), F_Cu );
        CUT backDrilled = backDrill( via->Padstack(), B_Cu );

        if( frontDrill.radius > 0 )
            front = frontDrill;

        if( backDrilled.radius > 0 )
            back = backDrilled;

        const VECTOR2I at = via->GetPosition();
        const double   zTop = zHigh( top );
        const double   zBottom = zLow( bottom );
        addHole( at, at, via->GetDrillValue(), zTop, zBottom, front, back, true );

        // A filled via is solid: of copper when it's capped
        const bool capped = via->ResolveCappingMode() == CAPPING_MODE::CAPPED;

        if( capped || via->ResolveFillingMode() == FILLING_MODE::FILLED )
        {
            const double       r = mm( via->GetDrillValue() ) / 2;
            std::vector<float>& list = capped ? m_plating : m_fill;

            for( double v : { x( at.x ), y( at.y ), x( at.x ), y( at.y ), 0.0, r, 0.0, r, zTop, zBottom } )
                list.push_back( v );
        }
    }

    for( const FOOTPRINT* footprint : m_board->Footprints() )
    {
        for( const PAD* pad : footprint->Pads() )
        {
            if( !pad->HasHole() )
                continue;

            CUT front = postMachining( pad, true, iuPerMm );
            CUT back = postMachining( pad, false, iuPerMm );
            CUT frontDrill = backDrill( pad->Padstack(), F_Cu );
            CUT backDrilled = backDrill( pad->Padstack(), B_Cu );

            if( frontDrill.radius > 0 )
                front = frontDrill;

            if( backDrilled.radius > 0 )
                back = backDrilled;

            // Only a round hole is cut wider at an end
            std::shared_ptr<SHAPE_SEGMENT> hole = pad->GetEffectiveHoleShape();
            const SEG&                     seg = hole->GetSeg();
            const bool                     plated = pad->GetAttribute() != PAD_ATTRIB::NPTH;

            if( pad->GetDrillShape() != PAD_DRILL_SHAPE::CIRCLE )
                front = back = CUT();

            addHole( seg.A, seg.B, hole->GetWidth(), boardTop, boardBottom, front, back, plated );
        }
    }
}


void SCENE::addBody( FOOTPRINT* aFootprint )
{
    // RENDER_3D_OPENGL::renderExtrudedBodies()
    if( !aFootprint->HasBody() )
        return;

    const EXTRUDED_3D_BODY* body = aFootprint->GetBody()->GetExtruded();
    SHAPE_POLY_SET          outline;

    if( !body || !body->m_show || !GetExtrusionOutline( aFootprint, outline ) || outline.OutlineCount() == 0 )
        return;

    outline.Simplify();
    ApplyExtrusionTransform( outline, body, aFootprint->GetPosition() );

    const bool   back = aFootprint->IsFlipped();
    const double surface = z( m_adapter.GetFootprintZPos( back ) );
    const double standoff = mm( body->m_standoff );
    const double height = mm( body->m_height - body->m_standoff ) * body->m_scale.z;
    const double offset = body->m_offset.z;
    const double sign = back ? -1 : 1;
    const double near = surface + sign * ( standoff + offset );
    const double far = near + sign * height;

    KIGFX::COLOR4D c = body->m_color;

    if( c == KIGFX::COLOR4D::UNSPECIFIED )
        c = EXTRUDED_3D_BODY::GetDefaultColor( body->m_material );

    const std::string id( aFootprint->m_Uuid.AsString().utf8_str() );
    const bool        metal = body->m_material == EXTRUSION_MATERIAL::METAL
                       || body->m_material == EXTRUSION_MATERIAL::COPPER;

    addPart( outline,
             { { "kind", "body" }, { "footprint", id }, { "color", colorJson( c ) }, { "metal", metal } },
             std::min( near, far ), std::max( near, far ) );

    SHAPE_POLY_SET pins, pegs;

    if( standoff <= 0 || !GetExtrusionPinOutlines( aFootprint, pins, pegs ) )
        return;

    // Through the board and a millimeter out of the other side
    const double end = z( m_adapter.GetFootprintZPos( !back ) ) - sign * 1.0 + sign * offset;
    const double start = near;

    for( auto [set, kind] : { std::pair{ &pins, "pin" }, std::pair{ &pegs, "body" } } )
    {
        if( set->OutlineCount() == 0 )
            continue;

        ApplyExtrusionTransform( *set, body, aFootprint->GetPosition() );
        json part = { { "kind", kind }, { "footprint", id } };

        if( strcmp( kind, "body" ) == 0 )
        {
            part["color"] = colorJson( c );
            part["metal"] = metal;
        }

        addPart( *set, part, std::min( start, end ), std::max( start, end ) );
    }
}


/// The file a model named "kicad-embed://<name>" is: the footprint's, else the board's (FILENAME_RESOLVER's order), and
/// null for any other model or when neither has it.
EMBEDDED_FILES::EMBEDDED_FILE* embeddedModel( BOARD* aBoard, FOOTPRINT* aFootprint, const wxString& aModel )
{
    wxString name;

    if( !aModel.StartsWith( wxString( FILEEXT::KiCadUriPrefix ) + wxS( "://" ), &name ) )
        return nullptr;

    if( aFootprint )
    {
        if( EMBEDDED_FILES::EMBEDDED_FILE* file = aFootprint->GetEmbeddedFiles()->GetEmbeddedFile( name ) )
            return file;
    }

    return aBoard->GetEmbeddedFiles()->GetEmbeddedFile( name );
}


void SCENE::addFootprints()
{
    const wxString variant = m_board->GetCurrentVariant();
    // The adapter's space to this one: its scale, then the board's center to 0
    const float     scale = m_mmPer3DU;
    const glm::mat4 toScene = glm::translate( glm::mat4( 1.0f ), glm::vec3( -mm( m_origin.x ), mm( m_origin.y ), 0 ) )
                              * glm::scale( glm::mat4( 1.0f ), glm::vec3( scale ) );
    json            footprints = json::array();

    for( FOOTPRINT* fp : m_board->Footprints() )
    {
        const glm::mat4 matrix = toScene * m_adapter.GetFootprintMatrix( *fp );
        json            models = json::array();

        for( const FP_3DMODEL& model : fp->Models() )
        {
            if( !model.m_Show || model.m_Filename.empty() )
                continue;

            glm::mat4 m = matrix
                          * CalcModelMatrix( SFVEC3F( model.m_Offset.x, model.m_Offset.y, model.m_Offset.z ),
                                             SFVEC3F( model.m_Rotation.x, model.m_Rotation.y, model.m_Rotation.z ),
                                             SFVEC3F( model.m_Scale.x, model.m_Scale.y, model.m_Scale.z ) );

            json entry = { { "file", std::string( model.m_Filename.utf8_str() ) },
                           { "matrix", matrixJson( m ) },
                           { "opacity", model.m_Opacity } };

            // (two footprints can have different files of one name)
            if( const EMBEDDED_FILES::EMBEDDED_FILE* file = embeddedModel( m_board, fp, model.m_Filename ) )
                entry["embedded"] = file->data_hash;

            models.push_back( std::move( entry ) );
        }

        const int   attributes = fp->GetAttributes();
        const BOX2I box = CalcPlaceholderLocalBox( fp );

        footprints.push_back(
                { { "id", std::string( fp->m_Uuid.AsString().utf8_str() ) },
                  { "reference", std::string( fp->GetReference().utf8_str() ) },
                  { "value", std::string( fp->GetFieldValueForVariant( variant, fp->Value().GetName() ).utf8_str() ) },
                  { "back", fp->IsFlipped() },
                  { "type", ( attributes & FP_SMD )            ? "smd"
                            : ( attributes & FP_THROUGH_HOLE ) ? "tht"
                                                               : "other" },
                  { "dnp", fp->GetDNPForVariant( variant ) },
                  { "notInPos", fp->GetExcludedFromPosFilesForVariant( variant ) },
                  { "matrix", matrixJson( matrix ) },
                  { "box", json::array( { mm( box.GetLeft() ), -mm( box.GetBottom() ), mm( box.GetWidth() ),
                                          mm( box.GetHeight() ) } ) },
                  { "models", models } } );

        addBody( fp );
    }

    m_out.m_Head["footprints"] = std::move( footprints );
}


std::vector<uint8_t> SCENE::Make()
{
    // The layers to work out: those every view has, and what was asked for
    std::bitset<LAYER_3D_END> visible;

    for( int layer : { LAYER_3D_BOARD, LAYER_3D_COPPER_TOP, LAYER_3D_COPPER_BOTTOM, LAYER_3D_SILKSCREEN_TOP,
                       LAYER_3D_SILKSCREEN_BOTTOM, LAYER_3D_SOLDERMASK_TOP, LAYER_3D_SOLDERMASK_BOTTOM,
                       LAYER_3D_SOLDERPASTE, LAYER_3D_PLATED_BARRELS } )
    {
        visible.set( layer );
    }

    for( int layer : { LAYER_FP_REFERENCES, LAYER_FP_VALUES, LAYER_FP_TEXT } )
        visible.set( layer );

    if( auto it = m_opts.find( "layers" ); it != m_opts.end() && it->is_array() )
    {
        for( const json& name : *it )
        {
            if( !name.is_string() )
                continue;

            wxString text = wxString::FromUTF8( name.get<std::string>() );
            int      layer = LSET::NameToLayer( text );

            if( layer < 0 || layer >= PCB_LAYER_ID_COUNT )
                continue;

            int layer3D = MapPCBLayerTo3DLayer( ToLAYER_ID( layer ) );

            if( layer3D >= 0 && layer3D < LAYER_3D_END )
                visible.set( layer3D );
        }
    }

    m_adapter.SetVisibleLayers( visible );
    m_adapter.InitSettings( nullptr, m_warning );
    m_adapter.CreateLayers( nullptr );

    m_mmPer3DU = 1.0 / ( m_adapter.BiuTo3dUnits() * pcbIUScale.IU_PER_MM );
    m_origin = VECTOR2D( m_adapter.GetBoardPos().x, -m_adapter.GetBoardPos().y );
    m_colors = m_adapter.GetLayerColors();

    m_out.m_Head["origin"] = json::array( { mm( m_origin.x ), mm( m_origin.y ) } );

    // (The outline KiCad gives a footprint alone, or a board without one, is larger than what is on it)
    VECTOR2D size = m_adapter.GetBoardSize();

    if( const SHAPE_POLY_SET& outline = m_adapter.GetBoardPoly(); outline.OutlineCount() )
    {
        const BOX2I box = outline.BBox();
        size.x = std::max( size.x, 2 * std::max( box.GetRight() - m_origin.x, m_origin.x - box.GetLeft() ) );
        size.y = std::max( size.y, 2 * std::max( box.GetBottom() - m_origin.y, m_origin.y - box.GetTop() ) );
    }

    m_out.m_Head["size"] = json::array( { mm( size.x ), mm( size.y ) } );
    m_out.m_Head["thickness"] = z( m_adapter.GetBoardBodyThickness() );
    wxString outline = m_warning->GetMessages();
    m_out.m_Head["outline"] = std::string( outline.Trim().utf8_str() );
    m_out.m_Head["colors"] = { { "board", color( LAYER_3D_BOARD ) },
                               { "finish", color( LAYER_3D_COPPER_TOP ) },
                               { "silkTop", color( LAYER_3D_SILKSCREEN_TOP ) },
                               { "silkBottom", color( LAYER_3D_SILKSCREEN_BOTTOM ) },
                               { "maskTop", color( LAYER_3D_SOLDERMASK_TOP ) },
                               { "maskBottom", color( LAYER_3D_SOLDERMASK_BOTTOM ) },
                               { "paste", color( LAYER_3D_SOLDERPASTE ) } };

    addLayers();
    addHoles();
    addFootprints();

    m_out.m_Head["parts"] = std::move( m_parts );
    m_out.m_Head["plating"] = m_out.Add( m_plating );
    m_out.m_Head["fill"] = m_out.Add( m_fill );
    return m_out.Bytes();
}

} // namespace


std::vector<uint8_t> SHAREDCOPPER::BoardScene( int aBoard, const std::string& aOptsJson, std::string* aError )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
    {
        if( aError )
            *aError = "bad board handle";

        return {};
    }

    return SceneOf( *board, aOptsJson, aError );
}


std::vector<uint8_t> SHAREDCOPPER::SceneOf( BOARD& aBoard, const std::string& aOptsJson, std::string* aError )
{
    json opts = json::parse( aOptsJson.empty() ? "{}" : aOptsJson, nullptr, false );

    try
    {
        return SCENE( &aBoard, opts.is_object() ? opts : json::object() ).Make();
    }
    catch( const std::exception& e )
    {
        if( aError )
            *aError = e.what();

        return {};
    }
}


std::string SHAREDCOPPER::BoardModelKey( const BOARD& aBoard, const FOOTPRINT& aFootprint, const FP_3DMODEL& aModel )
{
    const std::string name( aModel.m_Filename.utf8_str() );

    // (only looked at)
    const EMBEDDED_FILES::EMBEDDED_FILE* file =
            embeddedModel( const_cast<BOARD*>( &aBoard ), const_cast<FOOTPRINT*>( &aFootprint ), aModel.m_Filename );

    return file ? file->data_hash + " " + name : name;
}


std::string SHAREDCOPPER::BoardEmbeddedModel( int aBoard, const std::string& aFootprint, const std::string& aName )
{
    BOARD*      board = GetBoard( aBoard );
    std::string bytes;

    if( board )
    {
        FOOTPRINT* footprint = dynamic_cast<FOOTPRINT*>( board->ResolveItem( KIID( aFootprint ), true ) );

        if( ( footprint && EmbeddedBytes( *footprint->GetEmbeddedFiles(), aName, &bytes ) && !bytes.empty() )
            || ( EmbeddedBytes( *board->GetEmbeddedFiles(), aName, &bytes ) && !bytes.empty() ) )
        {
            return json{ { "ok", true }, { "data", wxBase64Encode( bytes.data(), bytes.size() ).ToStdString() } }.dump();
        }
    }

    return json{ { "ok", false }, { "error", "the board has no such embedded file" } }.dump();
}
