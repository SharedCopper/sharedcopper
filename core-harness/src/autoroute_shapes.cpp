/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper autorouting, the shapes that a design lacks or has otherwise: see autoroute_shapes.h.
 */

#include "autoroute_shapes.h"

#include <base_units.h>
#include <board_design_settings.h>
#include <drc/drc_engine.h>
#include <footprint.h>
#include <geometry/convex_hull.h>
#include <geometry/shape_arc.h>
#include <geometry/shape_circle.h>
#include <geometry/shape_compound.h>
#include <geometry/shape_rect.h>
#include <geometry/shape_segment.h>
#include <geometry/shape_simple.h>
#include <pcb_barcode.h>
#include <pcb_shape.h>
#include <pcb_text.h>
#include <zone.h>

#include <algorithm>
#include <cmath>
#include <memory>
#include <optional>

using json = nlohmann::json;

namespace SHAREDCOPPER
{
namespace
{
/// How far other nets' copper stays from an opening in the solder mask: what touches it is bare.
constexpr int MASK = 10000;

/// An edge goes to the router in pieces no longer than this, so that a pad near it matters near it only, and this wide.
constexpr int EDGE_PIECE = 2000000;
constexpr int EDGE_WIDTH = 10000;

/// How far the pieces of an arc may be from it: the board's own setting (5 um) is too coarse for a large one.
constexpr int SAG = 4000;

/// The farthest a net can stay from an edge: what a piece of it says where no pad is near.
constexpr int EDGE_MOST = 10000000;

/// How narrow the router makes tracks by itself.
constexpr int NARROWEST = 100000;

/// What the router leaves for rounding, beside something that a track in a pad ends away from.
constexpr int SPARE = 2000;

/// The router looks for places in a pad to end a track at in this many steps each way.
constexpr int STEPS = 40;

/// An opening in the mask over more of the board than this, that bares no pad, is there for its looks.
constexpr double LARGE = 0.1;


/// A filled outline, or with a width a line between two points or a disc at one.
struct PIECE
{
    std::vector<VECTOR2I> points;
    int                   width = -1;

    bool IsArea() const { return width < 0; }

    std::unique_ptr<SHAPE> Shape() const
    {
        if( IsArea() )
            return std::make_unique<SHAPE_SIMPLE>( points );

        if( points.size() == 1 )
            return std::make_unique<SHAPE_CIRCLE>( points[0], width / 2 );

        return std::make_unique<SHAPE_SEGMENT>( points[0], points[1], width );
    }

    json Json() const
    {
        json out = { { "points", DsnPoints( points ) } };

        if( !IsArea() )
            out["width"] = DsnMm( width );

        return out;
    }
};


void addPieces( const SHAPE* aShape, int aMaxError, std::vector<PIECE>& aOut )
{
    auto area = [&]( const SHAPE_LINE_CHAIN& aChain )
    {
        if( aChain.PointCount() >= 3 )
            aOut.push_back( { aChain.CPoints() } );
    };

    auto lines = [&]( const SHAPE_LINE_CHAIN& aChain, int aWidth )
    {
        for( int i = 0; i < aChain.SegmentCount(); ++i )
            aOut.push_back( { { aChain.CSegment( i ).A, aChain.CSegment( i ).B }, aWidth } );
    };

    switch( aShape->Type() )
    {
    case SH_SEGMENT:
    {
        const SHAPE_SEGMENT* s = static_cast<const SHAPE_SEGMENT*>( aShape );

        if( s->GetSeg().A == s->GetSeg().B )
            aOut.push_back( { { s->GetSeg().A }, s->GetWidth() } );
        else
            aOut.push_back( { { s->GetSeg().A, s->GetSeg().B }, s->GetWidth() } );

        break;
    }

    case SH_CIRCLE:
    {
        const SHAPE_CIRCLE* c = static_cast<const SHAPE_CIRCLE*>( aShape );
        aOut.push_back( { { c->GetCenter() }, c->GetRadius() * 2 } );
        break;
    }

    case SH_ARC:
    {
        const SHAPE_ARC*       arc = static_cast<const SHAPE_ARC*>( aShape );
        int                    off = 0;
        const SHAPE_LINE_CHAIN pieces = arc->ConvertToPolyline( aMaxError, &off );

        // The middles of the pieces are up to half of that inside the arc: wider, they cover all of its copper
        lines( pieces, arc->GetWidth() > 0 ? arc->GetWidth() + std::min( off, aMaxError ) : 0 );
        break;
    }

    case SH_LINE_CHAIN:
        lines( *static_cast<const SHAPE_LINE_CHAIN*>( aShape ),
               static_cast<const SHAPE_LINE_CHAIN*>( aShape )->Width() );
        break;

    case SH_SIMPLE: area( static_cast<const SHAPE_SIMPLE*>( aShape )->Vertices() ); break;
    case SH_RECT: area( static_cast<const SHAPE_RECT*>( aShape )->Outline() ); break;

    case SH_POLY_SET:
    {
        SHAPE_POLY_SET poly( *static_cast<const SHAPE_POLY_SET*>( aShape ) );
        poly.Fracture();

        for( int i = 0; i < poly.OutlineCount(); ++i )
            area( poly.COutline( i ) );

        break;
    }

    case SH_COMPOUND:
        for( const SHAPE* shape : static_cast<const SHAPE_COMPOUND*>( aShape )->Shapes() )
            addPieces( shape, aMaxError, aOut );

        break;

    default: break;
    }
}


bool isText( const BOARD_ITEM* aItem )
{
    switch( aItem->Type() )
    {
    case PCB_FIELD_T:
    case PCB_TEXT_T:
    case PCB_TEXTBOX_T:
    case PCB_TABLE_T:
    case PCB_DIM_ALIGNED_T:
    case PCB_DIM_LEADER_T:
    case PCB_DIM_CENTER_T:
    case PCB_DIM_RADIAL_T:
    case PCB_DIM_ORTHOGONAL_T: return true;
    default: return false;
    }
}


/// What is drawn on @a aLayer: lines and areas; of text, all that is around it.
std::vector<PIECE> piecesOf( const BOARD_ITEM* aItem, PCB_LAYER_ID aLayer, int aMaxError, bool aEdgeOnly = false )
{
    std::vector<PIECE> out;

    if( aItem->Type() == PCB_SHAPE_T )
    {
        for( SHAPE* shape : static_cast<const PCB_SHAPE*>( aItem )->MakeEffectiveShapes( aEdgeOnly ) )
        {
            addPieces( shape, aMaxError, out );
            delete shape;
        }
    }
    else if( isText( aItem ) && !aEdgeOnly )
    {
        SHAPE_POLY_SET        poly;
        std::vector<VECTOR2I> hull;
        aItem->TransformShapeToPolygon( poly, aLayer, 0, aMaxError, ERROR_OUTSIDE );

        if( poly.OutlineCount() > 0 )
            BuildConvexHull( hull, poly );

        if( hull.size() >= 3 )
            out.push_back( { hull } );
    }

    return out;
}


/// The outlines of a text's letters, without the holes in them.
std::vector<PIECE> lettersOf( const PCB_TEXT* aText, int aMaxError )
{
    SHAPE_POLY_SET     poly;
    std::vector<PIECE> out;

    aText->TransformTextToPolySet( poly, 0, aMaxError, ERROR_OUTSIDE );
    poly.Simplify();

    for( int i = 0; i < poly.OutlineCount(); ++i )
    {
        if( poly.COutline( i ).PointCount() >= 3 )
            out.push_back( { poly.COutline( i ).CPoints() } );
    }

    return out;
}


/// The part of @a aPiece that is nearer to @a aTo than to @a aFrom.
PIECE nearer( const PIECE& aPiece, const VECTOR2I& aTo, const VECTOR2I& aFrom )
{
    const VECTOR2D middle( ( aTo.x + (double) aFrom.x ) / 2, ( aTo.y + (double) aFrom.y ) / 2 );
    const VECTOR2D way( aTo.x - (double) aFrom.x, aTo.y - (double) aFrom.y );

    auto side = [&]( const VECTOR2I& p ) { return ( p.x - middle.x ) * way.x + ( p.y - middle.y ) * way.y; };

    PIECE        out{ {}, aPiece.width };
    const size_t n = aPiece.points.size();

    for( size_t i = 0; i < n; ++i )
    {
        const VECTOR2I& a = aPiece.points[i];
        const VECTOR2I& b = aPiece.points[( i + 1 ) % n];
        const double    sa = side( a ), sb = side( b );

        if( sa >= 0 )
            out.points.push_back( a );

        // A line does not go back to its start
        if( ( sa >= 0 ) != ( sb >= 0 ) && ( aPiece.IsArea() || i + 1 < n ) )
        {
            const double t = sa / ( sa - sb );
            out.points.emplace_back( KiROUND( a.x + ( b.x - (double) a.x ) * t ),
                                     KiROUND( a.y + ( b.y - (double) a.y ) * t ) );
        }
    }

    return out;
}


/// The design's pads, found by place.
class PADS
{
public:
    explicit PADS( const ROUTER_DESIGN& aDesign ) :
            m_design( aDesign )
    {
        for( FOOTPRINT* fp : aDesign.board->Footprints() )
        {
            if( !aDesign.parts.count( DsnUtf8( fp->GetReference() ) ) )
                continue;

            for( PAD* pad : fp->Pads() )
            {
                if( ( pad->GetLayerSet() & aDesign.copper ).none() )
                    continue;

                m_pads.push_back( { pad, pad->GetBoundingBox() } );
                m_widest = std::max<int>( m_widest, m_pads.back().box.GetWidth() );
                m_track = std::max( m_track, aDesign.Width( pad->GetNet() ) );
            }
        }

        std::sort( m_pads.begin(), m_pads.end(),
                   []( const AT& a, const AT& b ) { return a.box.GetLeft() < b.box.GetLeft(); } );
    }

    /// Those with copper on @a aLayer whose box is no further than @a aApart from @a aBox.
    std::vector<PAD*> Near( BOX2I aBox, int aApart, PCB_LAYER_ID aLayer ) const
    {
        aBox.Inflate( aApart );

        std::vector<PAD*> out;
        auto              it = std::lower_bound( m_pads.begin(), m_pads.end(), aBox.GetLeft() - m_widest,
                                                 []( const AT& a, int x ) { return a.box.GetLeft() < x; } );

        for( ; it != m_pads.end() && it->box.GetLeft() <= aBox.GetRight(); ++it )
        {
            if( it->pad->IsOnLayer( aLayer ) && it->box.Intersects( aBox ) )
                out.push_back( it->pad );
        }

        return out;
    }

    /// How far other nets' copper can stay from @a aWhat, which is of @a aNet or of none: @a aApart, but no more than
    /// lets a track end in the middle of a pad.
    int LeftBy( const SHAPE& aWhat, const NETINFO_ITEM* aNet, int aApart, PCB_LAYER_ID aLayer ) const
    {
        int left = aApart;

        for( const PAD* pad : Near( aWhat.BBox(), aApart + m_track, aLayer ) )
        {
            const NETINFO_ITEM* its = m_design.Net( pad->GetNetCode() );

            if( its && its != aNet )
                left = std::min( left, Room( aWhat, pad, aLayer ) );
        }

        return left;
    }

    /// Where a track ends in @a aPad unless something is in the way, and how wide it is there.
    std::pair<VECTOR2I, int> End( const PAD* aPad, PCB_LAYER_ID aLayer ) const
    {
        const bool     custom = aPad->GetShape( aLayer ) == PAD_SHAPE::CUSTOM;
        const BOX2I    box = aPad->GetBoundingBox();
        const VECTOR2I size = custom ? VECTOR2I( box.GetSize() ) : aPad->GetSize( aLayer );
        const int      track = std::min( { m_design.Width( aPad->GetNet() ), size.x, size.y } );

        return { custom ? aPad->ShapePos( aLayer ) : aPad->GetPosition(), track };
    }

    /// How far a track that ends in the middle of @a aPad is from @a aWhat.
    int Room( const SHAPE& aWhat, const PAD* aPad, PCB_LAYER_ID aLayer ) const
    {
        const auto [at, track] = End( aPad, aLayer );
        SHAPE_CIRCLE end( at, track / 2 );

        return std::max( 0, aWhat.GetClearance( &end ) );
    }

    struct AT
    {
        PAD*  pad;
        BOX2I box;
    };

    const std::vector<AT>& All() const { return m_pads; }

private:
    const ROUTER_DESIGN& m_design;
    std::vector<AT>      m_pads;
    int                  m_widest = 0;
    int                  m_track = 0;
};


class SHAPES
{
public:
    SHAPES( const ROUTER_DESIGN& aDesign, CUSTOM_LIMITS& aLimits, json& aOut ) :
            m_design( aDesign ),
            m_limits( aLimits ),
            m_out( aOut ),
            m_pads( aDesign ),
            m_maxError( std::min( aDesign.board->GetDesignSettings().m_MaxError, SAG ) )
    {
        for( const char* key : { "ruleAreas", "keepouts", "copper", "pads", "padShapes" } )
        {
            if( !m_out.contains( key ) )
                m_out[key] = json::array();
        }
    }

    void Add()
    {
        for( const ZONE* area : RuleAreas( m_design.board ) )
            addRuleArea( area );

        for( const BOARD_ITEM* item : m_design.board->Drawings() )
            addDrawing( item, nullptr );

        for( const ZONE* zone : m_design.board->Zones() )
        {
            if( !zone->GetIsRuleArea() && ( zone->GetLayerSet() & m_design.copper ).any() && zone->GetNetCode() > 0 )
                m_zones[zone->GetNetCode()].push_back( zone );
        }

        for( FOOTPRINT* fp : m_design.board->Footprints() )
        {
            for( const BOARD_ITEM* item : fp->GraphicalItems() )
                addDrawing( item, fp );

            for( const PCB_FIELD* field : fp->GetFields() )
            {
                if( field->IsVisible() )
                    addDrawing( field, fp );
            }

            const bool inDesign = m_design.parts.count( DsnUtf8( fp->GetReference() ) );

            for( PAD* pad : fp->Pads() )
            {
                if( pad->HasHole() )
                    addHole( pad );

                if( pad->GetNumber().IsEmpty() )
                {
                    addNameless( pad );
                }
                else if( inDesign )
                {
                    if( !fp->AllowSolderMaskBridges() )
                        addWideOpening( pad );
                }

                if( inDesign && pad->GetShape( pad->GetPrincipalLayer() ) == PAD_SHAPE::CUSTOM )
                    addShape( pad, DsnUtf8( fp->GetReference() ) );
            }

            if( inDesign )
                addPads( fp, DsnUtf8( fp->GetReference() ) );
        }

        settle();
        addOpenings();
    }

private:
    /// Something in the mask, over an outer layer.
    struct OPENING
    {
        PCB_LAYER_ID           layer;
        PIECE                  piece;
        std::unique_ptr<SHAPE> shape;
        BOX2I                  box;
    };

    /// A hole or a piece of the board's edge. It has no net, and keeps all others @a apart from it, or @a least where a
    /// pad does not leave that much. An edge that leaves nothing is left out there.
    struct BARE
    {
        PIECE piece; ///< a disc or a line
        int   apart;
        int   least;
        bool  edge = false; ///< some nets have a distance of their own from it

        /// How far a disc of @a aWidth at @a aAt is from it.
        int Gap( const VECTOR2I& aAt, int aWidth ) const
        {
            return SEG( piece.points.front(), piece.points.back() ).Distance( aAt ) - ( piece.width + aWidth ) / 2;
        }
    };

    void keepOut( const PIECE& aPiece, const LSET& aLayers, const NETINFO_ITEM* aNet, std::optional<int> aClearance,
                  std::optional<int> aOwnHoles = std::nullopt, std::optional<int> aEdge = std::nullopt )
    {
        json out = aPiece.Json();
        out["layers"] = m_design.LayerNames( aLayers );

        if( aNet )
            out["net"] = DsnName( aNet );

        if( aClearance )
            out["clearance"] = DsnMm( *aClearance );

        if( aOwnHoles && aNet )
            out["ownHoles"] = DsnMm( *aOwnHoles );

        if( aEdge )
            out["edge"] = DsnMm( *aEdge );

        m_out["keepouts"].push_back( out );
    }

    /// As far as pads leave room for, layer by layer.
    void keepOutLeft( const PIECE& aPiece, const NETINFO_ITEM* aNet, int aApart, int aLeast )
    {
        const std::unique_ptr<SHAPE> shape = aPiece.Shape();
        std::map<int, LSET>          byGap;

        for( PCB_LAYER_ID layer : m_design.layers )
            byGap[std::max( aLeast, m_pads.LeftBy( *shape, aNet, aApart, layer ) )].set( layer );

        for( const auto& [gap, layers] : byGap )
        {
            if( gap > 0 )
                keepOut( aPiece, layers, aNet, gap );
        }
    }

    /// The holes and edges, as far from others as they are to be, but no more than a track in each pad can be: it ends
    /// where in the pad it is best for all of them together. Where one of the usual width is too close at all places,
    /// it is as narrow as its net may be.
    void settle()
    {
        std::vector<BOX2I>            around;
        std::vector<std::vector<int>> left;
        std::vector<std::vector<int>> leftOwn; ///< for the nets with a distance of their own from the edge
        const std::optional<int>      mostOwn = m_limits.MostOwnEdgeClearance();

        for( const BARE& bare : m_bare )
        {
            BOX2I box( bare.piece.points.front() );
            box.Merge( bare.piece.points.back() );
            around.push_back( box.Inflate( bare.piece.width / 2
                                           + ( bare.edge ? std::max( bare.apart, mostOwn.value_or( 0 ) ) : bare.apart ) ) );
            left.emplace_back( m_design.layers.size(), bare.apart );
            leftOwn.emplace_back( m_design.layers.size(), EDGE_MOST );
        }

        for( const PADS::AT& it : m_pads.All() )
        {
            const NETINFO_ITEM* net = m_design.Net( it.pad->GetNetCode() );

            if( !net )
                continue;

            const auto [middle, usual] = m_pads.End( it.pad, it.pad->GetPrincipalLayer() );
            BOX2I               reach = it.box;
            std::vector<size_t> near;
            reach.Inflate( usual );

            for( size_t i = 0; i < m_bare.size(); ++i )
            {
                if( around[i].Intersects( reach ) )
                    near.push_back( i );
            }

            if( near.empty() )
                continue;

            const std::optional<int> own = m_limits.OwnEdgeClearance( net );

            auto apart = [&]( size_t i ) { return own && m_bare[i].edge ? *own : m_bare[i].apart; };

            // How much the one that is worst off lacks
            auto lacking = [&]( const VECTOR2I& aAt, int aWidth, int aSpare )
            {
                int most = 0;

                for( size_t i : near )
                    most = std::max( most, apart( i ) - m_bare[i].Gap( aAt, aWidth ) + aSpare );

                return most;
            };

            VECTOR2I at = middle;
            int      width = usual;
            int      spare = 0;
            int      least = lacking( at, width, spare );

            if( least > 0 )
            {
                const std::vector<VECTOR2I> places = placesIn( it.pad );

                for( int track : { usual, std::min( usual, m_limits.NarrowestWidth( net, NARROWEST ) ) } )
                {
                    if( least <= 0 )
                        break;

                    for( const VECTOR2I& place : places )
                    {
                        const int lacks = lacking( place, track, SPARE );

                        if( lacks < least )
                        {
                            at = place;
                            width = track;
                            spare = SPARE;
                            least = lacks;
                        }
                    }
                }
            }

            for( size_t i : near )
            {
                const int         gap = m_bare[i].Gap( at, width ) - spare;
                std::vector<int>& its = own && m_bare[i].edge ? leftOwn[i] : left[i];

                for( size_t l = 0; l < m_design.layers.size(); ++l )
                {
                    if( it.pad->IsOnLayer( m_design.layers[l] ) )
                        its[l] = std::min( its[l], gap );
                }
            }
        }

        for( size_t i = 0; i < m_bare.size(); ++i )
        {
            // Of all nets, and of those with a distance of their own, if there are any
            std::map<std::pair<int, std::optional<int>>, LSET> byGap;
            const bool                                         some = m_bare[i].edge && mostOwn.has_value();

            for( size_t l = 0; l < m_design.layers.size(); ++l )
            {
                byGap[{ std::max( m_bare[i].least, left[i][l] ),
                        some ? std::optional<int>( leftOwn[i][l] ) : std::nullopt }]
                        .set( m_design.layers[l] );
            }

            for( const auto& [gaps, layers] : byGap )
            {
                const auto& [gap, own] = gaps;

                if( gap > 0 && own.value_or( 1 ) > 0 )
                    keepOut( m_bare[i].piece, layers, nullptr, gap, std::nullopt, own );
            }
        }
    }

    /// Where in @a aPad tracks may end other than in its middle: on its copper, where there is board. The router looks
    /// at such places only if the copper is the same on all layers.
    std::vector<VECTOR2I> placesIn( const PAD* aPad )
    {
        std::vector<VECTOR2I> places;

        if( aPad->Padstack().Mode() != PADSTACK::MODE::NORMAL )
            return places;

        if( !m_boardIs )
        {
            m_boardIs.emplace();
            m_design.board->GetBoardPolygonOutlines( *m_boardIs, true );
        }

        const std::shared_ptr<SHAPE_POLY_SET> copper =
                aPad->GetEffectivePolygon( aPad->GetPrincipalLayer(), ERROR_INSIDE );
        const BOX2I box = copper->BBox();

        for( int i = 1; i < STEPS; ++i )
        {
            for( int j = 1; j < STEPS; ++j )
            {
                const VECTOR2I at( box.GetLeft() + (int) ( (int64_t) box.GetWidth() * i / STEPS ),
                                   box.GetTop() + (int) ( (int64_t) box.GetHeight() * j / STEPS ) );

                if( copper->Contains( at ) && m_boardIs->Contains( at ) )
                    places.push_back( at );
            }
        }

        return places;
    }

    void addRuleArea( const ZONE* aArea )
    {
        const LSET layers = aArea->GetLayerSet() & m_design.copper;

        if( layers.none() || ( !aArea->GetDoNotAllowTracks() && !aArea->GetDoNotAllowVias() ) )
            return;

        SHAPE_POLY_SET outline = aArea->GetBoardOutline();
        outline.Fracture();

        for( int i = 0; i < outline.OutlineCount(); ++i )
        {
            if( outline.COutline( i ).PointCount() >= 3 )
                addArea( outline.COutline( i ), layers, !aArea->GetDoNotAllowTracks(), !aArea->GetDoNotAllowVias() );
        }
    }

    void addArea( const SHAPE_LINE_CHAIN& aOutline, const LSET& aLayers, bool aTracks, bool aVias )
    {
        m_out["ruleAreas"].push_back( { { "layers", m_design.LayerNames( aLayers ) },
                                        { "outline", DsnPoints( aOutline.CPoints() ) },
                                        { "tracks", aTracks },
                                        { "vias", aVias } } );
    }

    void addDrawing( const BOARD_ITEM* aItem, const FOOTPRINT* aParent )
    {
        const LSET layers = aItem->GetLayerSet();

        if( aItem->Type() == PCB_BARCODE_T )
        {
            addBarcode( static_cast<const PCB_BARCODE*>( aItem ) );
            return;
        }

        if( aItem->Type() == PCB_SHAPE_T && ( layers.test( Edge_Cuts ) || layers.test( Margin ) ) )
            addEdge( aItem );

        if( ( layers & m_design.copper ).any() )
            addCopper( aItem, aParent );

        for( const auto& [mask, layer] : { std::pair( F_Mask, F_Cu ), std::pair( B_Mask, B_Cu ) } )
        {
            if( !layers.test( mask ) )
                continue;

            for( PIECE& piece : piecesOf( aItem, mask, m_maxError ) )
            {
                std::unique_ptr<SHAPE> shape = piece.Shape();
                const BOX2I            box = shape->BBox();
                m_openings.push_back( { layer, std::move( piece ), std::move( shape ), box } );
            }
        }
    }

    /// A design has cutouts and slots as keepouts, which keep others less far away than an edge, and few corners for
    /// an arc. The margin counts as an edge too.
    void addEdge( const BOARD_ITEM* aItem )
    {
        const int apart = std::max( m_limits.EdgeClearance(), APART );

        for( const PIECE& piece : piecesOf( aItem, aItem->GetLayer(), m_maxError, true ) )
        {
            if( piece.points.size() != 2 )
                continue;

            const VECTOR2I a = piece.points[0], b = piece.points[1];

            if( m_design.OnBoundary( a ) && m_design.OnBoundary( b ) && m_design.OnBoundary( a + ( b - a ) / 2 ) )
                continue;

            const int n = std::max( 1, (int) std::ceil( ( b - a ).EuclideanNorm() / (double) EDGE_PIECE ) );

            auto at = [&]( int i )
            {
                return VECTOR2I( KiROUND( a.x + ( b.x - (double) a.x ) * i / n ),
                                 KiROUND( a.y + ( b.y - (double) a.y ) * i / n ) );
            };

            for( int i = 0; i < n; ++i )
                m_bare.push_back( { { { at( i ), at( i + 1 ) }, EDGE_WIDTH }, apart, 0, true } );
        }
    }

    /// Copper that is no track: what touches no pad is in the way of all but its own net. Over pads it is theirs.
    void addCopper( const BOARD_ITEM* aItem, const FOOTPRINT* aParent )
    {
        // Each letter of a text is for itself: one may be over a pad where the next is not
        if( aItem->Type() == PCB_TEXT_T || aItem->Type() == PCB_FIELD_T )
        {
            for( const PIECE& letter : lettersOf( static_cast<const PCB_TEXT*>( aItem ), m_maxError ) )
                addCopper( aItem, { letter }, aParent );

            return;
        }

        // The same on every layer, but for text (its hull) in a table: one look is enough
        const LSET layers = aItem->GetLayerSet() & m_design.copper;
        addCopper( aItem, piecesOf( aItem, layers.Seq().front(), m_maxError ), aParent );
    }

    void addCopper( const BOARD_ITEM* aItem, const std::vector<PIECE>& pieces, const FOOTPRINT* aParent )
    {
        const LSET          layers = aItem->GetLayerSet() & m_design.copper;
        const NETINFO_ITEM* own = nullptr;
        LSET                free;

        if( aItem->IsConnected() )
            own = m_design.Net( static_cast<const BOARD_CONNECTED_ITEM*>( aItem )->GetNetCode() );

        std::vector<std::unique_ptr<SHAPE>> shapes;

        for( const PIECE& piece : pieces )
            shapes.push_back( piece.Shape() );

        for( PCB_LAYER_ID layer : layers )
        {
            std::vector<PAD*> touched;

            for( const std::unique_ptr<SHAPE>& shape : shapes )
            {
                for( PAD* pad : m_pads.Near( shape->BBox(), 0, layer ) )
                {
                    const NETINFO_ITEM* net = m_design.Net( pad->GetNetCode() );

                    if( net && net != own && std::find( touched.begin(), touched.end(), pad ) == touched.end()
                        && shape->Collide( pad->GetEffectiveShape( layer ).get(), 0 ) )
                    {
                        touched.push_back( pad );
                    }
                }
            }

            if( touched.empty() )
                free.set( layer );
            else
                addJoined( aItem, pieces, touched, layer, aParent );
        }

        if( free.none() )
            return;

        for( const PIECE& piece : pieces )
        {
            json copper = piece.Json();
            copper["layers"] = m_design.LayerNames( free );

            if( own )
                copper["net"] = DsnName( own );

            m_out["copper"].push_back( copper );
        }
    }

    /// Copper over pads is theirs, and other nets keep away from it. Where it ties two nets, each has the half by its
    /// pad. To KiCad it has no net, so the holes of all vias stay away from it. Where it joins nets that its part does
    /// not tie, it is an error for them too.
    void addJoined( const BOARD_ITEM* aItem, const std::vector<PIECE>& aPieces, const std::vector<PAD*>& aPads,
                    PCB_LAYER_ID aLayer, const FOOTPRINT* aParent )
    {
        std::map<const NETINFO_ITEM*, const PAD*> nets;
        int                                       apart = 0;

        for( const PAD* pad : aPads )
        {
            const NETINFO_ITEM* net = m_design.Net( pad->GetNetCode() );
            nets.emplace( net, pad );
            apart = std::max( apart, m_design.Clearance( net ) );
        }

        // What is around a text is more than touches the pads
        if( nets.size() > 1 && isText( aItem ) )
            return;

        const LSET on( { aLayer } );
        const int  holes = m_limits.HoleClearance();

        if( nets.size() == 1 )
        {
            for( const PIECE& piece : aPieces )
                keepOut( piece, on, nets.begin()->first, std::nullopt, holes );

            return;
        }

        if( !isTied( aPads, aParent ) )
        {
            for( const PIECE& piece : aPieces )
                keepOut( piece, on, nullptr, apart );

            return;
        }

        if( nets.size() > 2 )
            return;

        for( const auto& [net, pad] : nets )
        {
            const PAD* other = nets.begin()->second == pad ? nets.rbegin()->second : nets.begin()->second;

            for( const PIECE& piece : aPieces )
            {
                const PIECE half = nearer( piece, pad->GetPosition(), other->GetPosition() );

                if( half.points.size() < ( piece.IsArea() ? 3 : 1 ) )
                    continue;

                // The other net's tracks have to get to its pad, and there KiCad lets them be as close as that takes.
                // The pads keep the rest away.
                const int room = m_pads.Room( *half.Shape(), other, aLayer );
                keepOut( half, on, net, room < apart ? std::optional<int>( room ) : std::nullopt, holes );
            }
        }
    }

    static bool isTied( const std::vector<PAD*>& aPads, const FOOTPRINT* aParent )
    {
        if( !aParent )
            return false;

        const std::map<wxString, int> groups = aParent->MapPadNumbersToNetTieGroups();
        std::set<int>                 its;

        for( const PAD* pad : aPads )
        {
            auto it = groups.find( pad->GetNumber() );

            if( pad->GetParentFootprint() != aParent || it == groups.end() || it->second < 0 )
                return false;

            its.insert( it->second );
        }

        return its.size() == 1;
    }

    void addBarcode( const PCB_BARCODE* aBarcode )
    {
        const PCB_LAYER_ID on = aBarcode->GetLayer();
        const bool         copper = IsCopperLayer( on );
        PCB_LAYER_ID       layer = UNDEFINED_LAYER;

        if( on == F_Cu || on == F_SilkS || on == F_Mask )
            layer = F_Cu;
        else if( on == B_Cu || on == B_SilkS || on == B_Mask )
            layer = B_Cu;
        else
            return;

        auto [tracks, vias] = m_limits.BarcodeGaps( aBarcode );

        if( copper )
        {
            const int least = m_design.Clearance( nullptr );
            tracks = std::max( tracks, least );
            vias = std::max( vias, least );
        }

        auto add = [&]( int aApart, bool aTracks, bool aVias )
        {
            SHAPE_POLY_SET hull;
            aBarcode->GetBoundingHull( hull, on, aApart, m_maxError, ERROR_OUTSIDE );

            for( int i = 0; i < hull.OutlineCount(); ++i )
            {
                addArea( hull.COutline( i ), LSET( { layer } ), aTracks, aVias );

                // Pours go where only tracks and vias may not
                if( copper && !aTracks )
                {
                    m_out["noPour"].push_back( { { "layers", m_design.LayerNames( LSET( { layer } ) ) },
                                                 { "outline", DsnPoints( hull.COutline( i ).CPoints() ) },
                                                 { "holes", json::array() } } );
                }
            }
        };

        if( copper && tracks == vias )
        {
            add( tracks, false, false );
            return;
        }

        if( copper )
            add( tracks, false, true );

        if( vias > 0 )
            add( vias, true, false );
    }

    /// A hole keeps copper further away than its pad does if it has none, or little.
    void addHole( const PAD* aPad )
    {
        const SEG  hole = aPad->GetEffectiveHoleShape()->GetSeg();
        const int  width = aPad->GetEffectiveHoleShape()->GetWidth();
        const bool bare = aPad->GetAttribute() == PAD_ATTRIB::NPTH;
        int        apart = m_limits.HoleClearance( aPad );

        if( bare )
        {
            apart = std::max( apart, aPad->GetClearanceOverrides( nullptr ).value_or( APART ) );

            // A slot is milled, as the board's edge is
            if( hole.A != hole.B )
                apart = std::max( apart, m_limits.EdgeClearance() );
        }
        else
        {
            const VECTOR2I size = aPad->GetSize( F_Cu );

            if( ( std::min( size.x, size.y ) - width ) / 2 >= apart )
                return;
        }

        PIECE piece{ { hole.A }, width };

        if( hole.A != hole.B )
            piece.points.push_back( hole.B );

        if( const NETINFO_ITEM* net = m_design.Net( aPad->GetNetCode() ) )
            keepOutLeft( piece, net, std::max( apart, APART ), APART );
        else
            m_bare.push_back( { piece, std::max( apart, APART ), APART } );
    }

    /// Pads without a name are no pins of the design: fiducials, which may ask for a clearance.
    void addNameless( const PAD* aPad )
    {
        const int  clearance = aPad->GetClearanceOverrides( nullptr ).value_or( 0 );
        const LSET layers = aPad->GetLayerSet() & m_design.copper;

        if( clearance <= 0 || layers.none() || aPad->HasHole() )
            return;

        for( const PIECE& piece : piecesOfPad( aPad, layers.Seq().front() ) )
            keepOut( piece, layers, nullptr, std::max( clearance, m_design.board->GetDesignSettings().m_MinClearance ) );
    }

    std::vector<PIECE> piecesOfPad( const PAD* aPad, PCB_LAYER_ID aLayer ) const
    {
        std::vector<PIECE> pieces;
        addPieces( aPad->GetEffectiveShape( aLayer ).get(), m_maxError, pieces );

        // Rounded corners would be many
        if( pieces.size() > 1 )
        {
            pieces.clear();
            addPieces( aPad->GetEffectivePolygon( aLayer, ERROR_OUTSIDE ).get(), m_maxError, pieces );
        }

        return pieces;
    }

    /// Where the mask is open further than others stay from the pad, a track beside it would be bare.
    void addWideOpening( const PAD* aPad )
    {
        const BOARD_DESIGN_SETTINGS& bds = m_design.board->GetDesignSettings();
        const NETINFO_ITEM*          net = m_design.Net( aPad->GetNetCode() );

        if( !net )
            return;

        const int own = aPad->GetClearanceOverrides( nullptr ).value_or( 0 );
        const int kept = own > 0 ? own : m_design.Clearance( net );

        for( const auto& [mask, layer] : { std::pair( F_Mask, F_Cu ), std::pair( B_Mask, B_Cu ) } )
        {
            if( !aPad->IsOnLayer( mask ) || !aPad->IsOnLayer( layer ) )
                continue;

            const int wanted = aPad->GetSolderMaskExpansion( mask ) + bds.m_SolderMaskToCopperClearance + APART;

            if( wanted <= kept )
                continue;

            const int apart = m_pads.LeftBy( *aPad->GetEffectiveShape( layer ), net, wanted, layer );

            if( apart <= kept )
                continue;

            for( const PIECE& piece : piecesOfPad( aPad, layer ) )
                keepOut( piece, LSET( { layer } ), net, apart );
        }
    }

    /// Whether the design has @a aPad as a hole without copper (isRoundKeepout() of KiCad's export).
    static bool isBareHole( const PAD* aPad )
    {
        const std::vector<PCB_LAYER_ID> layers = aPad->Padstack().UniqueLayers();

        return !layers.empty()
               && std::all_of( layers.begin(), layers.end(),
                               [&]( PCB_LAYER_ID aLayer )
                               {
                                   return aPad->GetShape( aLayer ) == PAD_SHAPE::CIRCLE
                                          && aPad->GetDrillSize().x >= aPad->GetSize( aLayer ).x;
                               } );
    }

    /// What the pads of @a aFp do otherwise than their nets, zones, and shapes say.
    void addPads( const FOOTPRINT* aFp, const std::string& aPart )
    {
        // The first part of a name counts
        if( !m_told.insert( aPart ).second )
            return;

        std::vector<std::string>                       names;
        std::map<std::string, std::vector<const PAD*>> pads;

        for( const PAD* pad : aFp->Pads() )
        {
            if( pad->GetNumber().IsEmpty() || ( pad->GetLayerSet() & LSET::AllCuMask() ).none() || isBareHole( pad ) )
                continue;

            std::vector<const PAD*>& its = pads[DsnUtf8( pad->GetNumber() )];

            if( its.empty() )
                names.push_back( DsnUtf8( pad->GetNumber() ) );

            its.push_back( pad );
        }

        auto add = [&]( json aOwn, const std::string& aPin )
        {
            if( aOwn.empty() )
                return;

            aOwn["part"] = aPart;
            aOwn["pin"] = aPin;
            m_out["pads"].push_back( std::move( aOwn ) );
        };

        for( const std::string& name : names )
        {
            const std::vector<const PAD*>& its = pads[name];
            const json                     first = ownOf( its.front(), nullptr );

            // The design has pads of one name as "1", "1@1", "1@2", and so on. What is said of "1" goes for all of them,
            // where nothing before it says otherwise
            if( std::any_of( its.begin() + 1, its.end(), [&]( const PAD* p ) { return ownOf( p, nullptr ) != first; } ) )
            {
                for( size_t i = 1; i < its.size(); ++i )
                    add( ownOf( its[i], &first ), name + "@" + std::to_string( i ) );
            }

            add( first, name );
        }
    }

    /// What @a aPad does otherwise than its net, its zones, and its shape say; also what it does as they say, where
    /// @a aElse, which counts for what is not said, has something else.
    json ownOf( const PAD* aPad, const json* aElse )
    {
        json           out = json::object();
        const PAD_GAPS gaps = m_limits.PadGaps( aPad );

        if( gaps.clearance )
            out["clearance"] = DsnMm( *gaps.clearance );

        if( gaps.tracks )
            out["trackClearance"] = DsnMm( *gaps.tracks );

        if( gaps.holes )
            out["holeClearance"] = DsnMm( *gaps.holes );

        // More than the pad asks for does no harm, less does
        for( const char* key : { "clearance", "trackClearance" } )
        {
            if( !aElse || !aElse->contains( key ) || out.contains( key ) )
                continue;

            if( out.contains( "clearance" ) )
                out[key] = out["clearance"];
            else if( const double usual = DsnMm( m_design.Clearance( m_design.Net( aPad->GetNetCode() ) ) );
                     usual > aElse->at( key ).get<double>() )
                out[key] = usual;
        }

        addJoint( aPad, aElse, out );
        return out;
    }

    /// The zone that joins @a aPad, and the layer it does so on.
    std::pair<const ZONE*, PCB_LAYER_ID> zoneOf( const PAD* aPad ) const
    {
        auto it = m_zones.find( aPad->GetNetCode() );

        if( it == m_zones.end() || !m_design.Net( aPad->GetNetCode() ) )
            return { nullptr, UNDEFINED_LAYER };

        for( bool around : { true, false } )
        {
            for( const ZONE* zone : it->second )
            {
                const LSET shared = zone->GetLayerSet() & aPad->GetLayerSet() & m_design.copper;

                if( shared.any() && ( !around || zone->Outline()->Contains( aPad->GetPosition() ) ) )
                    return { zone, shared.Seq().front() };
            }
        }

        return { nullptr, UNDEFINED_LAYER };
    }

    void addJoint( const PAD* aPad, const json* aElse, json& aOut )
    {
        const auto [zone, layer] = zoneOf( aPad );

        if( !zone )
            return;

        DRC_ENGINE*     engine = m_design.engine;
        ZONE_CONNECTION usual = zone->GetPadConnection();

        if( usual == ZONE_CONNECTION::THT_THERMAL )
            usual = aPad->GetAttribute() == PAD_ATTRIB::PTH ? ZONE_CONNECTION::THERMAL : ZONE_CONNECTION::FULL;

        const ZONE_CONNECTION kind = engine->EvalZoneConnection( aPad, zone, layer ).m_ZoneConnection;

        if( kind != usual || ( aElse && aElse->contains( "zones" ) ) )
        {
            if( kind == ZONE_CONNECTION::NONE )
                aOut["zones"] = "none";
            else if( kind == ZONE_CONNECTION::FULL )
                aOut["zones"] = "solid";
            else if( kind == ZONE_CONNECTION::THERMAL )
                aOut["zones"] = "thermal";
        }

        json            spokes = json::object();
        const PAD_SHAPE shape = aPad->GetShape( layer );
        const VECTOR2I  size = aPad->GetSize( layer );

        // The router goes by the pad's shape in the design: diagonals for what is round, else its longest side
        const double          turned = aPad->GetOrientation().AsDegrees();
        const double          angle = turned + aPad->GetThermalSpokeAngle().AsDegrees();
        std::optional<double> seen;

        if( shape == PAD_SHAPE::CIRCLE || ( shape == PAD_SHAPE::OVAL && size.x == size.y ) )
            seen = 45;
        else if( shape == PAD_SHAPE::RECTANGLE || shape == PAD_SHAPE::OVAL )
            seen = turned;

        if( !seen || std::abs( std::remainder( angle - *seen, 90 ) ) > 1e-3 )
            spokes["angle"] = std::fmod( std::fmod( angle, 90 ) + 90, 90 );

        const DRC_CONSTRAINT gap = engine->EvalRules( THERMAL_RELIEF_GAP_CONSTRAINT, aPad, zone, layer );
        const DRC_CONSTRAINT width = engine->EvalRules( THERMAL_SPOKE_WIDTH_CONSTRAINT, aPad, zone, layer );

        if( !gap.IsNull() && gap.GetValue().Min() > 0 && gap.GetValue().Min() != zone->GetThermalReliefGap() )
            spokes["gap"] = DsnMm( gap.GetValue().Min() );

        if( !width.IsNull() && width.GetValue().Opt() > 0
            && width.GetValue().Opt() != zone->GetThermalReliefSpokeWidth() )
        {
            // No wider than the pad: a design can ask for 2147 mm to get that
            spokes["width"] = DsnMm( std::min( { width.GetValue().Opt(), size.x, size.y } ) );
        }

        // No wider than the pad, which for one with its own shape is what that is built on
        if( shape == PAD_SHAPE::CUSTOM )
            spokes["widest"] = DsnMm( std::min( size.x, size.y ) );

        // A round hole that reaches beyond the pad leaves no copper for spokes on those sides
        if( aPad->GetDrillShape() == PAD_DRILL_SHAPE::CIRCLE && aPad->GetDrillSize().x > std::min( size.x, size.y ) )
            spokes["hole"] = DsnMm( aPad->GetDrillSize().x );

        // All of an entry's "spokes" count together, so one of them will do
        if( spokes.empty() && aElse && aElse->contains( "spokes" ) )
            spokes["gap"] = DsnMm( zone->GetThermalReliefGap() );

        if( !spokes.empty() )
            aOut["spokes"] = spokes;
    }

    /// A pad with a shape of its own, of which a design has the hull only.
    void addShape( const PAD* aPad, const std::string& aPart )
    {
        const PCB_LAYER_ID layer = aPad->GetPrincipalLayer();
        std::vector<PIECE> pieces;

        if( ( aPad->GetLayerSet() & m_design.copper ).none() )
            return;

        addPieces( aPad->GetEffectiveShape( layer ).get(), m_maxError, pieces );

        json its = json::array();

        for( const PIECE& piece : pieces )
            its.push_back( piece.Json() );

        if( its.empty() )
            return;

        m_out["padShapes"].push_back( { { "part", aPart },
                                        { "at", DsnPoints( { aPad->GetPosition() } )[0] },
                                        { "middle", DsnPoints( { aPad->ShapePos( layer ) } )[0] },
                                        { "pieces", its } } );
    }

    /// Bare copper of two nets in one opening of the mask is an error, as solder may join it. So an opening, with those
    /// that touch it, is only for the net whose pads it bares. Lines around a pad are for its net, as its tracks have to
    /// cross them. One that bares none is for no net, and one that bares pads of several is left out.
    void addOpenings()
    {
        std::vector<bool> seen( m_openings.size() );
        const double      board = m_design.box.GetWidth() * (double) m_design.box.GetHeight();

        for( size_t first = 0; first < m_openings.size(); ++first )
        {
            if( seen[first] )
                continue;

            seen[first] = true;
            std::vector<size_t>           group = { first };
            std::set<const NETINFO_ITEM*> nets;
            BOX2I                         box = m_openings[first].box;
            const PCB_LAYER_ID            layer = m_openings[first].layer;

            for( size_t next = 0; next < group.size(); ++next )
            {
                const OPENING& one = m_openings[group[next]];
                box.Merge( one.box );

                for( size_t k = 0; k < m_openings.size(); ++k )
                {
                    const OPENING& other = m_openings[k];

                    if( !seen[k] && other.layer == layer && one.box.Intersects( other.box )
                        && one.shape->Collide( other.shape.get(), 0 ) )
                    {
                        seen[k] = true;
                        group.push_back( k );
                    }
                }

                for( PAD* pad : m_pads.Near( one.box, 0, layer ) )
                {
                    if( one.shape->Collide( pad->GetEffectiveShape( layer ).get(), 0 ) )
                        nets.insert( m_design.Net( pad->GetNetCode() ) );
                }
            }

            const bool large = box.GetWidth() * (double) box.GetHeight() > LARGE * board;

            if( nets.empty() && !large )
            {
                for( PAD* pad : m_pads.Near( box, 0, layer ) )
                {
                    const NETINFO_ITEM* its = m_design.Net( pad->GetNetCode() );

                    if( its && box.Contains( pad->GetPosition() ) )
                        nets.insert( its );
                }
            }

            const NETINFO_ITEM* net = nets.empty() ? nullptr : *nets.begin();

            if( nets.size() > 1 || ( nets.size() == 1 && !net ) )
                continue;

            if( nets.empty() && large )
                continue;

            for( size_t i : group )
                keepOut( m_openings[i].piece, LSET( { layer } ), net, MASK );
        }
    }

    const ROUTER_DESIGN&                       m_design;
    CUSTOM_LIMITS&                             m_limits;
    json&                                      m_out;
    PADS                                       m_pads;
    int                                        m_maxError;
    std::map<int, std::vector<const ZONE*>>    m_zones; ///< of copper, by net code
    std::set<std::string>                      m_told;  ///< parts whose pads are in
    std::vector<OPENING>                       m_openings;
    std::vector<BARE>                          m_bare;
    std::optional<SHAPE_POLY_SET>              m_boardIs; ///< its outline without its cutouts, once it is asked for
};

} // namespace


void AddRouterShapes( const ROUTER_DESIGN& aDesign, CUSTOM_LIMITS& aLimits, json& aOut )
{
    SHAPES( aDesign, aLimits, aOut ).Add();
}
} // namespace SHAREDCOPPER
