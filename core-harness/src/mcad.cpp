/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb ECAD-MCAD exchange, the board side: see mcad.h.
 */

#include "mcad.h"
#include "capture.h"
#include "collab.h"
#include "harness.h"

#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <board_stackup_manager/board_stackup.h>
#include <footprint.h>
#include <geometry/shape_arc.h>
#include <geometry/shape_line_chain.h>
#include <geometry/shape_poly_set.h>
#include <lset.h>
#include <math/util.h>
#include <netinfo.h>
#include <pad.h>
#include <pcb_field.h>
#include <pcb_shape.h>
#include <pcb_track.h>
#include <zone.h>
#include <zone_settings.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <functional>
#include <map>
#include <optional>
#include <set>
#include <string>
#include <vector>

using json = nlohmann::json;

namespace
{

using CLOCK = std::chrono::steady_clock;

/// Two MCAD edges are the same board edge when their ends (and arc centres) are within this (nm).
/// MCAD tools round to their own resolution (IDX writes millimetres with a few decimals).
constexpr int EDGE_TOLERANCE = 1000;


std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


json errorJson( const std::string& aWhy )
{
    return { { "ok", false }, { "error", aWhy } };
}


double msSince( CLOCK::time_point aStart )
{
    return std::chrono::duration<double, std::milli>( CLOCK::now() - aStart ).count();
}


std::string layerName( PCB_LAYER_ID aLayer )
{
    return utf8( LSET::Name( aLayer ) );
}


json layerNames( const LSET& aLayers )
{
    json out = json::array();

    for( PCB_LAYER_ID layer : aLayers.Seq() )
        out.push_back( layerName( layer ) );

    return out;
}


json point( const VECTOR2I& aP )
{
    return json::array( { aP.x, aP.y } );
}


// ---- Geometry: contours as primitives -------------------------------------------------------

/// One edge of a closed contour: a straight segment a -> b, an arc a -> b through mid, or a full
/// circle (a == b, mid opposite a).
struct EDGE
{
    enum KIND { SEG, ARC, CIRCLE } kind;
    VECTOR2I a;
    VECTOR2I b;
    VECTOR2I mid;

    VECTOR2I Center() const
    {
        if( kind == CIRCLE )
            return ( a + mid ) / 2;

        return SHAPE_ARC( a, mid, b, 0 ).GetCenter();
    }
};


/// A closed chain's edges, arcs kept (the walk of KiCad's STEP exporter, step_pcb_model.cpp).
std::vector<EDGE> chainEdges( const SHAPE_LINE_CHAIN& aChain )
{
    std::vector<EDGE> edges;

    if( aChain.PointCount() == 0 )
        return edges;

    for( int i = 0; i <= aChain.PointCount() && i != -1; i = aChain.NextShape( i ) )
    {
        if( i == 0 && aChain.IsArcSegment( 0 ) && aChain.IsArcSegment( aChain.PointCount() - 1 )
            && aChain.ArcIndex( 0 ) == aChain.ArcIndex( aChain.PointCount() - 1 ) )
        {
            // The first arc wraps around the chain's start: it comes again at the end
            int next = aChain.NextShape( i );

            if( next != -1 )
                i = next;
        }

        if( aChain.IsArcStart( i ) )
        {
            const SHAPE_ARC& arc = aChain.Arc( aChain.ArcIndex( i ) );

            if( arc.GetP0() == arc.GetP1() )
                edges.push_back( { EDGE::CIRCLE, arc.GetP0(), arc.GetP0(), arc.GetArcMid() } );
            else
                edges.push_back( { EDGE::ARC, arc.GetP0(), arc.GetP1(), arc.GetArcMid() } );
        }
        else if( !aChain.IsArcSegment( i ) )
        {
            const SEG& seg = aChain.CSegment( i );

            if( seg.A != seg.B )
                edges.push_back( { EDGE::SEG, seg.A, seg.B, {} } );
        }
    }

    // A closed chain's closing segment (last point back to the first) is not one of its shapes
    if( !edges.empty() && edges.back().kind != EDGE::CIRCLE && edges.back().b != edges.front().a )
        edges.push_back( { EDGE::SEG, edges.back().b, edges.front().a, {} } );

    return edges;
}


/// The path format of mcad.h from a contour's edges.
json pathOf( const std::vector<EDGE>& aEdges )
{
    json path = json::array();

    if( aEdges.empty() )
        return path;

    if( aEdges.size() == 1 && aEdges[0].kind == EDGE::CIRCLE )
    {
        const EDGE& c = aEdges[0];
        path.push_back( json::array( { c.a.x, c.a.y, c.mid.x, c.mid.y } ) );
        return path;
    }

    path.push_back( point( aEdges[0].a ) );

    for( const EDGE& e : aEdges )
    {
        if( e.kind == EDGE::ARC )
            path.push_back( json::array( { e.b.x, e.b.y, e.mid.x, e.mid.y } ) );
        else
            path.push_back( point( e.b ) );
    }

    // The last edge ends where the path starts: it closes the path, and an arc's mid moves onto the
    // first vertex
    json last = path.back();
    path.erase( path.size() - 1 );

    if( last.size() == 4 )
        path[0] = last;

    return path;
}


json regionsOf( const SHAPE_POLY_SET& aPolys )
{
    json out = json::array();

    for( int i = 0; i < aPolys.OutlineCount(); ++i )
    {
        json holes = json::array();

        for( int h = 0; h < aPolys.HoleCount( i ); ++h )
            holes.push_back( pathOf( chainEdges( aPolys.CHole( i, h ) ) ) );

        out.push_back( { { "outer", pathOf( chainEdges( aPolys.COutline( i ) ) ) }, { "holes", holes } } );
    }

    return out;
}


/// A fractured set (zone fills, shapes with holes) back to outlines with holes. A set with arcs was never
/// fractured (Fracture() flattens arcs) and Unfracture() would flatten them: it is taken as it is.
json regionsOfFractured( const SHAPE_POLY_SET& aPolys )
{
    SHAPE_POLY_SET copy = aPolys.CloneDropTriangulation();

    if( copy.ArcCount() == 0 )
        copy.Unfracture();
    return regionsOf( copy );
}


/// A zone's outline: its first polygon (a zone has one), or an empty region.
json zoneOutline( const ZONE* aZone )
{
    json regions = regionsOf( *aZone->Outline() );

    if( regions.empty() )
        return { { "outer", json::array() }, { "holes", json::array() } };

    return regions[0];
}


/// Parse a path (mcad.h) into edges; "" or the reason it is not a contour.
std::string edgesOfPath( const json& aPath, std::vector<EDGE>& aEdges )
{
    if( !aPath.is_array() || aPath.empty() )
        return "a path must be a non-empty array of vertices";

    struct VERTEX
    {
        VECTOR2I p;
        std::optional<VECTOR2I> mid;
    };

    std::vector<VERTEX> v;

    for( const json& vertex : aPath )
    {
        if( !vertex.is_array() || ( vertex.size() != 2 && vertex.size() != 4 ) )
            return "a vertex is [x, y] or [x, y, mx, my]";

        for( const json& n : vertex )
        {
            if( !n.is_number() )
                return "vertex coordinates must be numbers";
        }

        VERTEX x{ VECTOR2I( KiROUND( vertex[0].get<double>() ), KiROUND( vertex[1].get<double>() ) ), {} };

        if( vertex.size() == 4 )
            x.mid = VECTOR2I( KiROUND( vertex[2].get<double>() ), KiROUND( vertex[3].get<double>() ) );

        v.push_back( x );
    }

    aEdges.clear();

    if( v.size() == 1 )
    {
        if( !v[0].mid || *v[0].mid == v[0].p )
            return "a one-vertex path is a circle: [[x, y, mx, my]]";

        aEdges.push_back( { EDGE::CIRCLE, v[0].p, v[0].p, *v[0].mid } );
        return "";
    }

    for( size_t i = 0; i < v.size(); ++i )
    {
        const VERTEX& from = v[( i + v.size() - 1 ) % v.size()];
        const VERTEX& to = v[i];

        if( from.p == to.p )
            continue;

        if( to.mid )
        {
            if( SEG( from.p, to.p ).Distance( *to.mid ) < 1 )
                aEdges.push_back( { EDGE::SEG, from.p, to.p, {} } );   // a straight "arc"
            else
                aEdges.push_back( { EDGE::ARC, from.p, to.p, *to.mid } );
        }
        else
        {
            aEdges.push_back( { EDGE::SEG, from.p, to.p, {} } );
        }
    }

    // Edges run from vertex i-1 to i, so the first one closes the path: start the list at vertex 0
    if( aEdges.size() > 1 )
        std::rotate( aEdges.begin(), aEdges.begin() + 1, aEdges.end() );

    if( aEdges.size() < 2 && !( aEdges.size() == 1 && aEdges[0].kind == EDGE::ARC ) )
        return "a path needs at least three vertices, or arcs";

    return "";
}


SHAPE_LINE_CHAIN chainOf( const std::vector<EDGE>& aEdges )
{
    SHAPE_LINE_CHAIN chain;

    for( const EDGE& e : aEdges )
    {
        if( e.kind == EDGE::CIRCLE )
        {
            // Two half circles: a -> mid -> a
            VECTOR2I  c = e.Center();
            VECTOR2I  r = e.a - c;
            VECTOR2I  q( -r.y, r.x );
            chain.Append( SHAPE_ARC( e.a, c + q, e.mid, 0 ) );
            chain.Append( SHAPE_ARC( e.mid, c - q, e.a, 0 ) );
        }
        else if( e.kind == EDGE::ARC )
        {
            chain.Append( SHAPE_ARC( e.a, e.mid, e.b, 0 ) );
        }
        else
        {
            if( chain.PointCount() == 0 )
                chain.Append( e.a );

            chain.Append( e.b );
        }
    }

    chain.SetClosed( true );
    return chain;
}


/// A region (mcad.h) as a polygon set; "" or why not.
std::string polyOfRegion( const json& aRegion, SHAPE_POLY_SET& aPoly )
{
    if( !aRegion.is_object() || !aRegion.contains( "outer" ) )
        return "a region is {\"outer\": path, \"holes\": [path, ...]}";

    std::vector<EDGE> edges;
    std::string       err = edgesOfPath( aRegion["outer"], edges );

    if( !err.empty() )
        return err;

    aPoly.RemoveAllContours();
    aPoly.AddOutline( chainOf( edges ) );

    if( aRegion.contains( "holes" ) )
    {
        if( !aRegion["holes"].is_array() )
            return "a region's holes are an array of paths";

        for( const json& hole : aRegion["holes"] )
        {
            err = edgesOfPath( hole, edges );

            if( !err.empty() )
                return "hole: " + err;

            aPoly.AddHole( chainOf( edges ) );
        }
    }

    return "";
}


// ---- Board edges: matching what stays ---------------------------------------------------------

bool near( const VECTOR2I& aA, const VECTOR2I& aB )
{
    return ( aA - aB ).EuclideanNorm() <= EDGE_TOLERANCE;
}


bool sameEdge( const EDGE& aX, const EDGE& aY )
{
    if( aX.kind != aY.kind )
        return false;

    if( aX.kind == EDGE::CIRCLE )
    {
        return near( aX.Center(), aY.Center() )
               && std::abs( ( aX.a - aX.Center() ).EuclideanNorm() - ( aY.a - aY.Center() ).EuclideanNorm() )
                          <= EDGE_TOLERANCE;
    }

    bool ends = ( near( aX.a, aY.a ) && near( aX.b, aY.b ) ) || ( near( aX.a, aY.b ) && near( aX.b, aY.a ) );

    if( !ends )
        return false;

    // Same ends: an arc is the same arc when it bulges the same way
    return aX.kind == EDGE::SEG || near( aX.mid, aY.mid );
}


/// The edges a board-level Edge.Cuts shape draws; empty for one that can't be compared (a bezier).
std::vector<EDGE> edgesOfShape( const PCB_SHAPE* aShape )
{
    std::vector<EDGE> out;

    switch( aShape->GetShape() )
    {
    case SHAPE_T::SEGMENT:
        out.push_back( { EDGE::SEG, aShape->GetStart(), aShape->GetEnd(), {} } );
        break;

    case SHAPE_T::ARC:
        out.push_back( { EDGE::ARC, aShape->GetStart(), aShape->GetEnd(), aShape->GetArcMid() } );
        break;

    case SHAPE_T::CIRCLE:
    {
        VECTOR2I c = aShape->GetCenter();
        VECTOR2I a = c + VECTOR2I( aShape->GetRadius(), 0 );
        out.push_back( { EDGE::CIRCLE, a, a, c - VECTOR2I( aShape->GetRadius(), 0 ) } );
        break;
    }

    case SHAPE_T::RECTANGLE:
    case SHAPE_T::POLY:
    {
        SHAPE_POLY_SET poly;

        if( aShape->GetShape() == SHAPE_T::POLY )
        {
            poly = aShape->GetPolyShape();
        }
        else
        {
            SHAPE_LINE_CHAIN rect;

            for( const VECTOR2I& c : aShape->GetRectCorners() )
                rect.Append( c );

            rect.SetClosed( true );
            poly.AddOutline( rect );
        }

        for( int i = 0; i < poly.OutlineCount(); ++i )
        {
            for( const EDGE& e : chainEdges( poly.COutline( i ) ) )
                out.push_back( e );
        }

        break;
    }

    default:
        break;
    }

    return out;
}


// ---- Export ----------------------------------------------------------------------------------

std::string stackupType( BOARD_STACKUP_ITEM_TYPE aType )
{
    switch( aType )
    {
    case BS_ITEM_TYPE_COPPER: return "copper";
    case BS_ITEM_TYPE_DIELECTRIC: return "dielectric";
    case BS_ITEM_TYPE_SOLDERPASTE: return "paste";
    case BS_ITEM_TYPE_SOLDERMASK: return "mask";
    case BS_ITEM_TYPE_SILKSCREEN: return "silk";
    default: return "other";
    }
}


json exportStackup( const BOARD* aBoard )
{
    json           out = json::array();
    BOARD_STACKUP  stackup = aBoard->GetStackupOrDefault();

    for( const BOARD_STACKUP_ITEM* item : stackup.GetList() )
    {
        if( !item->IsEnabled() )
            continue;

        int subs = std::max( 1, item->GetSublayersCount() );

        for( int s = 0; s < subs; ++s )
        {
            json j = { { "name", utf8( item->GetLayerName() ) },
                       { "type", stackupType( item->GetType() ) },
                       { "thickness", item->GetThickness( s ) } };

            if( item->GetBrdLayerId() != UNDEFINED_LAYER )
                j["layer"] = layerName( item->GetBrdLayerId() );

            if( item->HasMaterialValue( s ) )
                j["material"] = utf8( item->GetMaterial( s ) );

            out.push_back( j );
        }
    }

    return out;
}


json exportComponent( int aBoard, FOOTPRINT* aFp )
{
    bool       bottom = aFp->IsFlipped();
    json       models = json::array();

    for( const FP_3DMODEL& m : aFp->Models() )
    {
        models.push_back( { { "file", utf8( m.m_Filename ) },
                            { "offset", { m.m_Offset.x, m.m_Offset.y, m.m_Offset.z } },
                            { "rot", { m.m_Rotation.x, m.m_Rotation.y, m.m_Rotation.z } },
                            { "scale", { m.m_Scale.x, m.m_Scale.y, m.m_Scale.z } },
                            { "show", m.m_Show } } );
    }

    // The courtyard on its side is the body's footprint on the board; else KiCad's hull of it
    aFp->BuildCourtyardCaches();
    SHAPE_POLY_SET outline = aFp->GetCourtyard( bottom ? B_CrtYd : F_CrtYd ).CloneDropTriangulation();

    if( outline.OutlineCount() == 0 )
        outline = aFp->GetBoundingHull();

    return { { "kiid", utf8( aFp->m_Uuid.AsString() ) },
             { "ref", utf8( aFp->GetReference() ) },
             { "value", utf8( aFp->GetValue() ) },
             { "fpid", utf8( aFp->GetFPIDAsString() ) },
             { "x", aFp->GetPosition().x },
             { "y", aFp->GetPosition().y },
             { "rot", aFp->GetOrientation().AsDegrees() },
             { "side", bottom ? "bottom" : "top" },
             { "locked", aFp->IsLocked() },
             { "dnp", aFp->IsDNP() },
             { "outline", regionsOf( outline ) },
             { "models", models },
             { "fp", KICADWEB::CollabFingerprint( aBoard, utf8( aFp->m_Uuid.AsString() ) ) } };
}


json netOf( const BOARD_CONNECTED_ITEM* aItem )
{
    if( aItem->GetNetCode() <= 0 )
        return nullptr;

    return utf8( aItem->GetNetname() );
}


/// Copper items (@a aMode "all", "editable" or "none") and every drilled hole (always).
void exportCopper( int aBoard, BOARD* aBoard_, const std::string& aMode, int aMaxError, json& aCopper, json& aHoles )
{
    bool all = aMode == "all";
    bool any = aMode != "none";
    LSET copper = LSET::AllCuMask( aBoard_->GetCopperLayerCount() );

    auto add = [&]( const BOARD_ITEM* aItem, PCB_LAYER_ID aLayer, bool aEditable, json aGeom )
    {
        aGeom["kiid"] = utf8( aItem->m_Uuid.AsString() );
        aGeom["class"] = utf8( aItem->GetClass() );
        aGeom["layer"] = layerName( aLayer );
        aGeom["editable"] = aEditable;

        if( aItem->IsConnected() )
            aGeom["net"] = netOf( static_cast<const BOARD_CONNECTED_ITEM*>( aItem ) );

        if( any )
            aCopper.push_back( std::move( aGeom ) );
    };

    // Zones (not rule areas, not teardrops): the outline is what an MCAD tool edits; the fill is
    // what the copper looks like
    for( ZONE* zone : aBoard_->Zones() )
    {
        if( zone->GetIsRuleArea() || zone->IsTeardropArea() )
            continue;

        std::string fp = KICADWEB::CollabFingerprint( aBoard, utf8( zone->m_Uuid.AsString() ) );

        for( PCB_LAYER_ID layer : LSET( zone->GetLayerSet() & copper ).Seq() )
        {
            json fill = json::array();

            if( zone->HasFilledPolysForLayer( layer ) )
                fill = regionsOfFractured( *zone->GetFilledPolysList( layer ) );

            add( zone, layer, true,
                 { { "outline", zoneOutline( zone ) },
                   { "fill", fill },
                   { "layers", layerNames( zone->GetLayerSet() & copper ) },
                   { "name", utf8( zone->GetZoneName() ) },
                   { "fp", fp } } );
        }
    }

    // Copper shapes: a filled polygon is a copper region an MCAD tool can edit; the rest go out as
    // the copper they make
    for( BOARD_ITEM* item : aBoard_->Drawings() )
    {
        if( item->Type() != PCB_SHAPE_T || !IsCopperLayer( item->GetLayer() ) )
            continue;

        auto*          shape = static_cast<PCB_SHAPE*>( item );
        SHAPE_POLY_SET poly;
        shape->TransformShapeToPolygon( poly, shape->GetLayer(), 0, aMaxError, ERROR_INSIDE );

        bool region = shape->GetShape() == SHAPE_T::POLY && shape->IsSolidFill();
        json geom = { { "kind", utf8( shape->SHAPE_T_asString() ) },
                      { "region", region ? regionsOfFractured( shape->GetPolyShape() ) : regionsOfFractured( poly ) },
                      { "fp", KICADWEB::CollabFingerprint( aBoard, utf8( shape->m_Uuid.AsString() ) ) } };
        add( shape, shape->GetLayer(), region, geom );
    }

    for( PCB_TRACK* track : aBoard_->Tracks() )
    {
        if( track->Type() == PCB_VIA_T )
        {
            auto*        via = static_cast<PCB_VIA*>( track );
            PCB_LAYER_ID top, bottom;
            via->LayerPair( &top, &bottom );

            aHoles.push_back( { { "kiid", utf8( via->m_Uuid.AsString() ) },
                                { "kind", "via" },
                                { "x", via->GetPosition().x },
                                { "y", via->GetPosition().y },
                                { "w", via->GetDrillValue() },
                                { "h", via->GetDrillValue() },
                                { "rot", 0 },
                                { "plated", true },
                                { "net", netOf( via ) } } );

            if( all )
            {
                add( via, top, false,
                     { { "x", via->GetPosition().x },
                       { "y", via->GetPosition().y },
                       { "d", via->GetWidth( top ) },
                       { "drill", via->GetDrillValue() },
                       { "layers", json::array( { layerName( top ), layerName( bottom ) } ) } } );
            }

            continue;
        }

        if( !all )
            continue;

        json geom = { { "width", track->GetWidth() },
                      { "start", point( track->GetStart() ) },
                      { "end", point( track->GetEnd() ) } };

        if( track->Type() == PCB_ARC_T )
            geom["mid"] = point( static_cast<PCB_ARC*>( track )->GetMid() );

        add( track, track->GetLayer(), false, geom );
    }

    for( FOOTPRINT* fp : aBoard_->Footprints() )
    {
        for( PAD* pad : fp->Pads() )
        {
            if( pad->HasHole() )
            {
                json hole = { { "kiid", utf8( pad->m_Uuid.AsString() ) },
                              { "owner", utf8( fp->m_Uuid.AsString() ) },
                              { "kind", "pad" },
                              { "x", pad->GetPosition().x },
                              { "y", pad->GetPosition().y },
                              { "w", pad->GetDrillSize().x },
                              { "h", pad->GetDrillShape() == PAD_DRILL_SHAPE::CIRCLE ? pad->GetDrillSize().x
                                                                                      : pad->GetDrillSize().y },
                              { "rot", pad->GetOrientation().AsDegrees() },
                              { "plated", pad->GetAttribute() != PAD_ATTRIB::NPTH } };

                if( pad->GetNetCode() > 0 )
                    hole["net"] = netOf( pad );

                aHoles.push_back( hole );
            }

            if( !all )
                continue;

            for( PCB_LAYER_ID layer : LSET( pad->GetLayerSet() & copper ).Seq() )
            {
                if( !pad->FlashLayer( layer ) )
                    continue;

                SHAPE_POLY_SET poly;
                pad->TransformShapeToPolygon( poly, layer, 0, aMaxError, ERROR_INSIDE );
                add( pad, layer, false,
                     { { "owner", utf8( fp->m_Uuid.AsString() ) },
                       { "name", utf8( pad->GetNumber() ) },
                       { "region", regionsOfFractured( poly ) } } );
            }
        }
    }
}


json exportKeepouts( int aBoard, BOARD* aBoard_ )
{
    json out = json::array();

    for( ZONE* zone : aBoard_->Zones() )
    {
        if( !zone->GetIsRuleArea() )
            continue;

        out.push_back( { { "kiid", utf8( zone->m_Uuid.AsString() ) },
                         { "name", utf8( zone->GetZoneName() ) },
                         { "layers", layerNames( zone->GetLayerSet() ) },
                         { "outline", zoneOutline( zone ) },
                         { "noTracks", zone->GetDoNotAllowTracks() },
                         { "noVias", zone->GetDoNotAllowVias() },
                         { "noPads", zone->GetDoNotAllowPads() },
                         { "noCopper", zone->GetDoNotAllowZoneFills() },
                         { "noFootprints", zone->GetDoNotAllowFootprints() },
                         { "fp", KICADWEB::CollabFingerprint( aBoard, utf8( zone->m_Uuid.AsString() ) ) } } );
    }

    return out;
}


bool isBoardEdge( const BOARD_ITEM* aItem )
{
    return aItem->Type() == PCB_SHAPE_T && aItem->GetLayer() == Edge_Cuts;
}

} // namespace


std::string KICADWEB::McadExport( int aBoard, const std::string& aOptionsJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errorJson( "bad board handle" ).dump();

    json opts = json::parse( aOptionsJson.empty() ? "{}" : aOptionsJson, nullptr, false );

    if( !opts.is_object() )
        return errorJson( "options are not a JSON object" ).dump();

    std::string copperMode = opts.value( "copper", "all" );

    if( copperMode != "all" && copperMode != "editable" && copperMode != "none" )
        return errorJson( "copper must be \"all\", \"editable\" or \"none\"" ).dump();

    auto start = CLOCK::now();
    int  maxError = opts.value( "maxError", board->GetDesignSettings().m_MaxError );

    // The board's shape as KiCad's 3D and STEP exports see it: Edge.Cuts chained into contours,
    // arcs kept
    SHAPE_POLY_SET outline;
    std::string    outlineError;
    OUTLINE_ERROR_HANDLER onError =
            [&]( const wxString& aMsg, BOARD_ITEM*, BOARD_ITEM*, const VECTOR2I& aPt )
            {
                if( outlineError.empty() )
                    outlineError = utf8( aMsg ) + " at (" + std::to_string( aPt.x ) + ", " + std::to_string( aPt.y ) + ")";
            };
    bool valid = board->GetBoardPolygonOutlines( outline, false, &onError, true );

    json edgeItems = json::array();

    for( BOARD_ITEM* item : board->Drawings() )
    {
        if( isBoardEdge( item ) )
            edgeItems.push_back( utf8( item->m_Uuid.AsString() ) );
    }

    json boardJ = { { "thickness", board->GetDesignSettings().GetBoardThickness() },
                    { "outline", regionsOf( outline ) },
                    { "valid", valid },
                    { "edgeItems", edgeItems } };

    if( !outlineError.empty() )
        boardJ["error"] = outlineError;

    json components = json::array();

    for( FOOTPRINT* fp : board->Footprints() )
        components.push_back( exportComponent( aBoard, fp ) );

    json copper = json::array();
    json holes = json::array();

    exportCopper( aBoard, board, copperMode, maxError, copper, holes );

    json r = { { "ok", true },
               { "board", boardJ },
               { "stackup", exportStackup( board ) },
               { "components", components },
               { "holes", holes },
               { "copper", copper },
               { "keepouts", exportKeepouts( aBoard, board ) } };
    r["ms"] = msSince( start );
    return r.dump();
}


// ---- Apply -----------------------------------------------------------------------------------

namespace
{

/// One change, checked: what it does to the commit, and the KIIDs it makes or edits.
struct PLANNED
{
    std::string                              id;
    std::string                              error;
    std::function<void( BOARD_COMMIT& )>     apply;
    std::vector<std::string>                 kiids;
};


BOARD_ITEM* findTop( BOARD* aBoard, const std::string& aKiid )
{
    KIID id( wxString::FromUTF8( aKiid ) );

    for( FOOTPRINT* fp : aBoard->Footprints() )
    {
        if( fp->m_Uuid == id )
            return fp;
    }

    for( ZONE* zone : aBoard->Zones() )
    {
        if( zone->m_Uuid == id )
            return zone;
    }

    for( BOARD_ITEM* item : aBoard->Drawings() )
    {
        if( item->m_Uuid == id )
            return item;
    }

    for( PCB_TRACK* track : aBoard->Tracks() )
    {
        if( track->m_Uuid == id )
            return track;
    }

    return nullptr;
}


std::string layerOf( BOARD* aBoard, const json& aName, PCB_LAYER_ID& aLayer )
{
    if( !aName.is_string() )
        return "a layer is a name (\"F.Cu\")";

    aLayer = aBoard->GetLayerID( wxString::FromUTF8( aName.get<std::string>() ) );

    if( aLayer == UNDEFINED_LAYER || !aBoard->GetEnabledLayers().Contains( aLayer ) )
        return "no layer \"" + aName.get<std::string>() + "\" on the board";

    return "";
}


std::string netOfName( BOARD* aBoard, const json& aChange, std::optional<int>& aNet )
{
    if( !aChange.contains( "net" ) )
        return "";

    const json& n = aChange["net"];

    if( n.is_null() || ( n.is_string() && n.get<std::string>().empty() ) )
    {
        aNet = NETINFO_LIST::UNCONNECTED;
        return "";
    }

    if( !n.is_string() )
        return "a net is a name";

    NETINFO_ITEM* net = aBoard->FindNet( wxString::FromUTF8( n.get<std::string>() ) );

    if( !net )
        return "no net \"" + n.get<std::string>() + "\" on the board (nets come from the schematic)";

    aNet = net->GetNetCode();
    return "";
}


void planPlace( BOARD* aBoard, const json& aC, PLANNED& aP )
{
    BOARD_ITEM* item = findTop( aBoard, aC.value( "kiid", "" ) );

    if( !item || item->Type() != PCB_FOOTPRINT_T )
    {
        aP.error = "no footprint with that kiid";
        return;
    }

    auto* fp = static_cast<FOOTPRINT*>( item );

    if( fp->IsLocked() )
    {
        aP.error = "footprint " + utf8( fp->GetReference() ) + " is locked";
        return;
    }

    for( const char* k : { "x", "y", "rot" } )
    {
        if( aC.contains( k ) && !aC[k].is_number() )
        {
            aP.error = std::string( k ) + " must be a number";
            return;
        }
    }

    std::optional<bool> bottom;

    if( aC.contains( "side" ) )
    {
        std::string side = aC["side"].is_string() ? aC["side"].get<std::string>() : "";

        if( side != "top" && side != "bottom" )
        {
            aP.error = "side is \"top\" or \"bottom\"";
            return;
        }

        bottom = side == "bottom";
    }

    VECTOR2I pos = fp->GetPosition();

    if( aC.contains( "x" ) )
        pos.x = KiROUND( aC["x"].get<double>() );

    if( aC.contains( "y" ) )
        pos.y = KiROUND( aC["y"].get<double>() );

    std::optional<double> rot;

    if( aC.contains( "rot" ) )
        rot = aC["rot"].get<double>();

    aP.kiids.push_back( utf8( fp->m_Uuid.AsString() ) );
    aP.apply = [fp, pos, rot, bottom]( BOARD_COMMIT& aCommit )
    {
        aCommit.Modify( fp );

        // As pcbnew's flip: about the footprint's own position, left-right (its default)
        if( bottom && *bottom != fp->IsFlipped() )
            fp->Flip( fp->GetPosition(), FLIP_DIRECTION::LEFT_RIGHT );

        if( rot )
            fp->SetOrientation( EDA_ANGLE( *rot, DEGREES_T ) );

        fp->SetPosition( pos );
    };
}


void planOutline( BOARD* aBoard, const json& aC, PLANNED& aP )
{
    if( !aC.contains( "outline" ) || !aC["outline"].is_array() || aC["outline"].empty() )
    {
        aP.error = "outline is a non-empty array of regions";
        return;
    }

    // Every contour of the new shape: outer edges and cutouts alike are Edge.Cuts
    std::vector<EDGE> wanted;

    for( const json& region : aC["outline"] )
    {
        if( !region.is_object() || !region.contains( "outer" ) )
        {
            aP.error = "a region is {\"outer\": path, \"holes\": [path, ...]}";
            return;
        }

        std::vector<const json*> paths = { &region["outer"] };

        if( region.contains( "holes" ) && region["holes"].is_array() )
        {
            for( const json& h : region["holes"] )
                paths.push_back( &h );
        }

        for( const json* path : paths )
        {
            std::vector<EDGE> edges;
            std::string       err = edgesOfPath( *path, edges );

            if( !err.empty() )
            {
                aP.error = err;
                return;
            }

            wanted.insert( wanted.end(), edges.begin(), edges.end() );
        }
    }

    // Board-level Edge.Cuts shapes whose every edge is still wanted stay as they are; the rest go,
    // and the edges left over are drawn as new segments, arcs and circles
    std::vector<bool>      used( wanted.size(), false );
    std::vector<PCB_SHAPE*> remove;

    for( BOARD_ITEM* item : aBoard->Drawings() )
    {
        if( !isBoardEdge( item ) )
            continue;

        auto*             shape = static_cast<PCB_SHAPE*>( item );
        std::vector<EDGE> edges = edgesOfShape( shape );
        std::vector<size_t> matched;
        bool              keep = !edges.empty();

        for( const EDGE& e : edges )
        {
            bool found = false;

            for( size_t i = 0; i < wanted.size() && !found; ++i )
            {
                if( !used[i] && std::find( matched.begin(), matched.end(), i ) == matched.end()
                    && sameEdge( e, wanted[i] ) )
                {
                    matched.push_back( i );
                    found = true;
                }
            }

            if( !found )
            {
                keep = false;
                break;
            }
        }

        if( keep )
        {
            for( size_t i : matched )
                used[i] = true;
        }
        else
        {
            remove.push_back( shape );
            aP.kiids.push_back( utf8( shape->m_Uuid.AsString() ) );
        }
    }

    int                                     width = aBoard->GetDesignSettings().GetLineThickness( Edge_Cuts );
    std::vector<std::unique_ptr<PCB_SHAPE>> added;

    for( size_t i = 0; i < wanted.size(); ++i )
    {
        if( used[i] )
            continue;

        const EDGE& e = wanted[i];
        auto        shape = std::make_unique<PCB_SHAPE>( aBoard );
        shape->SetLayer( Edge_Cuts );
        shape->SetWidth( width );

        if( e.kind == EDGE::SEG )
        {
            shape->SetShape( SHAPE_T::SEGMENT );
            shape->SetStart( e.a );
            shape->SetEnd( e.b );
        }
        else if( e.kind == EDGE::ARC )
        {
            shape->SetShape( SHAPE_T::ARC );
            shape->SetArcGeometry( e.a, e.mid, e.b );
        }
        else
        {
            shape->SetShape( SHAPE_T::CIRCLE );
            shape->SetCenter( e.Center() );
            shape->SetEnd( e.a );
        }

        aP.kiids.push_back( utf8( shape->m_Uuid.AsString() ) );
        added.push_back( std::move( shape ) );
    }

    auto shared = std::make_shared<std::vector<std::unique_ptr<PCB_SHAPE>>>( std::move( added ) );
    aP.apply = [remove, shared]( BOARD_COMMIT& aCommit )
    {
        for( PCB_SHAPE* shape : remove )
            aCommit.Remove( shape );

        for( std::unique_ptr<PCB_SHAPE>& shape : *shared )
            aCommit.Add( shape.release() );
    };
}


void planCopper( BOARD* aBoard, const json& aC, PLANNED& aP )
{
    SHAPE_POLY_SET poly;
    std::string    err = polyOfRegion( aC.value( "outline", json() ), poly );

    if( !err.empty() )
    {
        aP.error = err;
        return;
    }

    std::optional<PCB_LAYER_ID> layer;

    if( aC.contains( "layer" ) )
    {
        PCB_LAYER_ID l;
        err = layerOf( aBoard, aC["layer"], l );

        if( err.empty() && !IsCopperLayer( l ) )
            err = "copper goes on a copper layer";

        if( !err.empty() )
        {
            aP.error = err;
            return;
        }

        layer = l;
    }

    std::optional<int> net;
    err = netOfName( aBoard, aC, net );

    if( !err.empty() )
    {
        aP.error = err;
        return;
    }

    if( aC.contains( "kiid" ) )
    {
        BOARD_ITEM* item = findTop( aBoard, aC["kiid"].is_string() ? aC["kiid"].get<std::string>() : "" );

        if( item && item->Type() == PCB_ZONE_T && !static_cast<ZONE*>( item )->GetIsRuleArea() )
        {
            auto* zone = static_cast<ZONE*>( item );

            if( layer && zone->GetLayerSet().count() > 1 && !zone->GetLayerSet().Contains( *layer ) )
            {
                aP.error = "a zone on several layers keeps its layers (edit them in the board editor)";
                return;
            }

            poly.ClearArcs();   // zone outlines are corners only
            aP.kiids.push_back( utf8( zone->m_Uuid.AsString() ) );
            bool single = zone->GetLayerSet().count() == 1;
            aP.apply = [zone, poly, layer, net, single]( BOARD_COMMIT& aCommit )
            {
                aCommit.Modify( zone );
                *zone->Outline() = poly;

                if( layer && single )
                    zone->SetLayer( *layer );

                if( net )
                    zone->SetNetCode( *net );

                zone->HatchBorder();
            };
            return;
        }

        if( item && item->Type() == PCB_SHAPE_T && IsCopperLayer( item->GetLayer() ) )
        {
            auto* shape = static_cast<PCB_SHAPE*>( item );
            aP.kiids.push_back( utf8( shape->m_Uuid.AsString() ) );
            aP.apply = [shape, poly, layer, net]( BOARD_COMMIT& aCommit )
            {
                aCommit.Modify( shape );
                shape->SetShape( SHAPE_T::POLY );
                shape->SetPolyShape( poly );
                shape->SetFilled( true );

                if( layer )
                    shape->SetLayer( *layer );

                if( net )
                    shape->SetNetCode( *net );
            };
            return;
        }

        aP.error = "no copper zone or copper shape with that kiid";
        return;
    }

    if( !layer )
    {
        aP.error = "new copper needs a layer";
        return;
    }

    std::string kind = aC.value( "kind", "region" );

    if( kind == "zone" )
    {
        auto zone = std::make_shared<std::unique_ptr<ZONE>>( std::make_unique<ZONE>( aBoard ) );
        ZONE_SETTINGS settings = aBoard->GetDesignSettings().GetDefaultZoneSettings();
        settings.m_Layers = LSET( { *layer } );
        settings.ExportSetting( **zone );
        poly.ClearArcs();
        *( *zone )->Outline() = poly;
        ( *zone )->SetLayer( *layer );
        ( *zone )->SetNetCode( net.value_or( NETINFO_LIST::UNCONNECTED ) );
        ( *zone )->HatchBorder();
        aP.kiids.push_back( utf8( ( *zone )->m_Uuid.AsString() ) );
        aP.apply = [zone]( BOARD_COMMIT& aCommit )
        {
            aCommit.Add( ( *zone ).release() );
        };
        return;
    }

    if( kind != "region" )
    {
        aP.error = "kind is \"region\" or \"zone\"";
        return;
    }

    auto shape = std::make_shared<std::unique_ptr<PCB_SHAPE>>( std::make_unique<PCB_SHAPE>( aBoard, SHAPE_T::POLY ) );
    ( *shape )->SetLayer( *layer );
    ( *shape )->SetPolyShape( poly );
    ( *shape )->SetFilled( true );
    ( *shape )->SetWidth( 0 );
    ( *shape )->SetNetCode( net.value_or( NETINFO_LIST::UNCONNECTED ) );
    aP.kiids.push_back( utf8( ( *shape )->m_Uuid.AsString() ) );
    aP.apply = [shape]( BOARD_COMMIT& aCommit )
    {
        aCommit.Add( ( *shape ).release() );
    };
}


void planKeepout( BOARD* aBoard, const json& aC, PLANNED& aP )
{
    SHAPE_POLY_SET poly;
    std::string    err = polyOfRegion( aC.value( "outline", json() ), poly );

    if( !err.empty() )
    {
        aP.error = err;
        return;
    }

    poly.ClearArcs();

    if( !aC.contains( "layers" ) || !aC["layers"].is_array() || aC["layers"].empty() )
    {
        aP.error = "a keepout needs layers";
        return;
    }

    LSET layers;

    for( const json& name : aC["layers"] )
    {
        PCB_LAYER_ID l;
        err = layerOf( aBoard, name, l );

        if( !err.empty() )
        {
            aP.error = err;
            return;
        }

        layers.set( l );
    }

    ZONE* existing = nullptr;

    if( aC.contains( "kiid" ) )
    {
        BOARD_ITEM* item = findTop( aBoard, aC["kiid"].is_string() ? aC["kiid"].get<std::string>() : "" );

        if( !item || item->Type() != PCB_ZONE_T || !static_cast<ZONE*>( item )->GetIsRuleArea() )
        {
            aP.error = "no keepout with that kiid";
            return;
        }

        existing = static_cast<ZONE*>( item );
    }

    auto flag = [&]( const char* aKey, bool aNow )
    {
        return aC.contains( aKey ) && aC[aKey].is_boolean() ? aC[aKey].get<bool>() : aNow;
    };

    auto setUp = [aC, poly, layers, flag]( ZONE* aZone )
    {
        *aZone->Outline() = poly;
        aZone->SetLayerSet( layers );
        aZone->SetDoNotAllowTracks( flag( "noTracks", aZone->GetDoNotAllowTracks() ) );
        aZone->SetDoNotAllowVias( flag( "noVias", aZone->GetDoNotAllowVias() ) );
        aZone->SetDoNotAllowPads( flag( "noPads", aZone->GetDoNotAllowPads() ) );
        aZone->SetDoNotAllowZoneFills( flag( "noCopper", aZone->GetDoNotAllowZoneFills() ) );
        aZone->SetDoNotAllowFootprints( flag( "noFootprints", aZone->GetDoNotAllowFootprints() ) );

        if( aC.contains( "name" ) && aC["name"].is_string() )
            aZone->SetZoneName( wxString::FromUTF8( aC["name"].get<std::string>() ) );

        aZone->HatchBorder();
    };

    if( existing )
    {
        aP.kiids.push_back( utf8( existing->m_Uuid.AsString() ) );
        aP.apply = [existing, setUp]( BOARD_COMMIT& aCommit )
        {
            aCommit.Modify( existing );
            setUp( existing );
        };
        return;
    }

    auto zone = std::make_shared<std::unique_ptr<ZONE>>( std::make_unique<ZONE>( aBoard ) );
    ( *zone )->SetIsRuleArea( true );

    // A new keepout keeps everything out unless told otherwise (pcbnew's default rule area)
    ( *zone )->SetDoNotAllowTracks( true );
    ( *zone )->SetDoNotAllowVias( true );
    ( *zone )->SetDoNotAllowPads( true );
    ( *zone )->SetDoNotAllowZoneFills( true );
    ( *zone )->SetDoNotAllowFootprints( false );
    setUp( zone->get() );
    aP.kiids.push_back( utf8( ( *zone )->m_Uuid.AsString() ) );
    aP.apply = [zone]( BOARD_COMMIT& aCommit )
    {
        aCommit.Add( ( *zone ).release() );
    };
}


void planRemove( BOARD* aBoard, const json& aC, PLANNED& aP )
{
    BOARD_ITEM* item = findTop( aBoard, aC.value( "kiid", "" ) );

    bool ok = item
              && ( ( item->Type() == PCB_ZONE_T && !static_cast<ZONE*>( item )->IsTeardropArea() )
                   || ( item->Type() == PCB_SHAPE_T && IsCopperLayer( item->GetLayer() ) ) );

    if( !ok )
    {
        aP.error = "only copper regions, zones and keepouts are removed from MCAD";
        return;
    }

    aP.kiids.push_back( utf8( item->m_Uuid.AsString() ) );
    aP.apply = [item]( BOARD_COMMIT& aCommit )
    {
        aCommit.Remove( item );
    };
}

} // namespace


std::string KICADWEB::McadApply( int aBoard, const std::string& aChangesJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errorJson( "bad board handle" ).dump();

    json in = json::parse( aChangesJson, nullptr, false );

    if( !in.is_object() || !in.contains( "changes" ) || !in["changes"].is_array() )
        return errorJson( "expected {\"changes\": [...]}" ).dump();

    auto                 start = CLOCK::now();
    std::vector<PLANNED> plans;
    std::set<std::string> touched;
    bool                 outlineSeen = false;

    for( const json& c : in["changes"] )
    {
        PLANNED p;

        if( !c.is_object() )
        {
            p.error = "a change is an object";
            plans.push_back( std::move( p ) );
            continue;
        }

        p.id = c.contains( "id" ) && c["id"].is_string() ? c["id"].get<std::string>() : "";
        std::string op = c.value( "op", "" );

        if( op == "place" )
            planPlace( board, c, p );
        else if( op == "outline" )
        {
            if( outlineSeen )
                p.error = "one outline change per apply";
            else
                planOutline( board, c, p );

            outlineSeen = true;
        }
        else if( op == "copper" )
            planCopper( board, c, p );
        else if( op == "keepout" )
            planKeepout( board, c, p );
        else if( op == "remove" )
            planRemove( board, c, p );
        else
            p.error = "unknown op \"" + op + "\"";

        // Two changes of one item would each stage it: the second is refused
        for( const std::string& k : p.kiids )
        {
            if( p.error.empty() && touched.count( k ) )
                p.error = "another change in this apply already edits " + k;
        }

        if( p.error.empty() )
            touched.insert( p.kiids.begin(), p.kiids.end() );

        plans.push_back( std::move( p ) );
    }

    json r = PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& aCommit )
            {
                for( PLANNED& p : plans )
                {
                    if( p.error.empty() && p.apply )
                        p.apply( aCommit );
                }
            },
            _( "MCAD changes" ) );

    json results = json::array();

    for( const PLANNED& p : plans )
    {
        json j = { { "id", p.id }, { "ok", p.error.empty() } };

        if( p.error.empty() )
            j["kiids"] = p.kiids;
        else
            j["error"] = p.error;

        results.push_back( j );
    }

    r["results"] = results;
    r["ms"] = msSince( start );
    return r.dump();
}
