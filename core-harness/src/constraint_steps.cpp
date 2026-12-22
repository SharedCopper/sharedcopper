/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: scripted edits of constrained items (constraint_steps.h).
 */

#include "constraint_steps.h"
#include "basics.h"
#include "capture.h"
#include "collab.h"
#include "harness.h"
#include "item_properties.h"
#include "pcb_constraints.h"
#include "placement.h"
#include "selection.h"
#include "viewer.h"

#include <board.h>
#include <board_commit.h>
#include <constraints/board_constraint_adapter.h>
#include <constraints/constraint_builder.h>
#include <constraints/pcb_constraint.h>
#include <footprint.h>
#include <pcb_group.h>
#include <pcb_shape.h>

#include <algorithm>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

using json = nlohmann::json;

namespace
{
constexpr double MM = 1e6;

std::string utf8( const wxString& aText )
{
    return std::string( aText.utf8_str() );
}


VECTOR2I originOf( BOARD* aBoard )
{
    BOX2I bb = aBoard->GetBoardEdgesBoundingBox();

    if( bb.GetWidth() == 0 )
        bb = aBoard->GetBoundingBox();

    return bb.GetOrigin();
}


VECTOR2I pointOf( const VECTOR2I& aOrigin, const json& aPoint )
{
    return aOrigin + VECTOR2I( KiROUND( aPoint[0].get<double>() * MM ), KiROUND( aPoint[1].get<double>() * MM ) );
}


/// The smallest drawing at a point (by id between equals: the lists' order is each copy's own)
BOARD_ITEM* drawingAt( BOARD* aBoard, const VECTOR2I& aPoint )
{
    std::vector<BOARD_ITEM*> found;

    for( BOARD_ITEM* item : aBoard->Drawings() )
    {
        if( item->HitTest( aPoint, 50000 ) )
            found.push_back( item );
    }

    if( found.empty() )
        throw std::runtime_error( "no drawing at the point" );

    return *std::min_element( found.begin(), found.end(),
                              []( BOARD_ITEM* a, BOARD_ITEM* b )
                              {
                                  const double sa = a->GetBoundingBox().Diagonal();
                                  const double sb = b->GetBoundingBox().Diagonal();
                                  return sa != sb ? sa < sb : a->m_Uuid < b->m_Uuid;
                              } );
}


std::vector<BOARD_ITEM*> itemsOf( BOARD* aBoard, const VECTOR2I& aOrigin, const json& aItems )
{
    std::vector<BOARD_ITEM*> items;

    for( const json& i : aItems )
    {
        if( i.is_array() )
        {
            items.push_back( drawingAt( aBoard, pointOf( aOrigin, i ) ) );
        }
        else if( i.contains( "group" ) )
        {
            EDA_GROUP* group = drawingAt( aBoard, pointOf( aOrigin, i["group"] ) )->GetParentGroup();

            if( !group )
                throw std::runtime_error( "the drawing is in no group" );

            items.push_back( static_cast<BOARD_ITEM*>( group->AsEdaItem() ) );
        }
        else
        {
            std::vector<FOOTPRINT*> fps( aBoard->Footprints().begin(), aBoard->Footprints().end() );
            std::sort( fps.begin(), fps.end(),
                       []( FOOTPRINT* a, FOOTPRINT* b )
                       {
                           return a->GetReference() != b->GetReference() ? a->GetReference() < b->GetReference()
                                                                         : a->m_Uuid < b->m_Uuid;
                       } );
            items.push_back( fps.at( i["footprint"].get<size_t>() ) );
        }
    }

    return items;
}


json kiidsOf( const std::vector<BOARD_ITEM*>& aItems )
{
    json kiids = json::array();

    for( BOARD_ITEM* item : aItems )
        kiids.push_back( utf8( item->m_Uuid.AsString() ) );

    return kiids;
}


/// A constraint added to the board and applied, as CONSTRAINT_EDIT_TOOL::finishConstraintCommit()
json constrain( int aHandle, BOARD* aBoard, const VECTOR2I& aOrigin, const json& aStep )
{
    const PCB_CONSTRAINT_TYPE type = ConstraintTypeFromToken( wxString::FromUTF8( aStep["type"].get<std::string>() ) );
    std::unique_ptr<PCB_CONSTRAINT> made;

    if( aStep.contains( "items" ) )
    {
        made = BuildConstraintFromItems( aBoard, type, itemsOf( aBoard, aOrigin, aStep["items"] ) );
    }
    else
    {
        made = std::make_unique<PCB_CONSTRAINT>( aBoard, type );
        std::vector<CONSTRAINT_MEMBER> picked;

        for( const json& m : aStep["members"] )
        {
            const VECTOR2I at = pointOf( aOrigin, m );

            if( m[2] == "shape" )
            {
                made->AddMember( drawingAt( aBoard, at )->m_Uuid );
                continue;
            }

            std::optional<CONSTRAINT_MEMBER> member = NearestConstraintAnchor( aBoard, at, MM, picked );

            if( !member )
                throw std::runtime_error( "no anchor at " + m.dump() );

            picked.push_back( *member );
            made->AddMember( member->m_item, member->m_anchor, member->m_index );
        }
    }

    if( !made )
        throw std::runtime_error( "the items do not fit the constraint" );

    if( aStep.contains( "value" ) )
    {
        made->SetValue( aStep["value"].get<double>() * ( ConstraintValueIsLength( type ) ? MM : 1.0 ) );
        made->SetDriving( true );
    }

    PCB_CONSTRAINT* constraint = made.release();

    return SHAREDCOPPER::PushEdit(
            aHandle,
            [&]( BOARD_COMMIT& c )
            {
                c.Add( constraint );
            },
            wxS( "Add Constraint" ),
            [&]( BOARD_COMMIT& c )
            {
                ApplyConstraintImmediately( aBoard, constraint, nullptr,
                                            [&]( BOARD_ITEM* i )
                                            {
                                                c.Modify( i );
                                            },
                                            ConstraintReferenceShapes( aBoard, constraint ) );
            } );
}


json drag( int aHandle, const std::string& aKiids, const VECTOR2I& aAt, const json& aEvents )
{
    json     r = json::parse( SHAREDCOPPER::EditDragBegin( aHandle, aKiids ) );
    json     held = json::array();
    VECTOR2I to;

    if( !r.value( "ok", false ) )
        return r;

    for( const json& e : aEvents )
    {
        const std::string type = e[0];
        json              turned = { { "ok", true } };

        if( type == "to" )
        {
            to = VECTOR2I( KiROUND( e[1].get<double>() * MM ), KiROUND( e[2].get<double>() * MM ) );
            const std::string at = SHAREDCOPPER::EditDragMove( aHandle, to.x, to.y );
            held.push_back( at.empty() ? json() : json::parse( at ) );
        }
        else if( type == "rotate" )
        {
            turned = json::parse( SHAREDCOPPER::EditDragRotate( aHandle, e[1].get<double>(), aAt.x + to.x, aAt.y + to.y ) );
        }
        else if( type == "flip" )
        {
            turned = json::parse( SHAREDCOPPER::EditDragFlip( aHandle, aAt.x + to.x, aAt.y + to.y ) );
        }
        else if( type == "cancel" )
        {
            SHAREDCOPPER::EditDragCancel( aHandle );
            return { { "ok", true }, { "ops", json::array() }, { "held", held } };
        }

        if( !turned.value( "ok", false ) )
            return turned;
    }

    r = json::parse( SHAREDCOPPER::EditDragEnd( aHandle ) );
    r["held"] = held;
    return r;
}


/// Why what is on the board is not what the step expects, "" when it is
std::string unexpected( BOARD* aBoard, const VECTOR2I& aOrigin, const json& aExpect, const json& aResult )
{
    auto anchorAt = [&]( const json& p )
    {
        const VECTOR2I at = pointOf( aOrigin, p );

        for( BOARD_ITEM* item : aBoard->Drawings() )
        {
            if( item->Type() != PCB_SHAPE_T )
                continue;

            for( const CONSTRAINT_ANCHOR_POINT& a : ConstraintShapeAnchors( static_cast<PCB_SHAPE*>( item ) ) )
            {
                // (what is drawn lands on the 0.1 mm grid; the outline's corner need not be on it)
                if( ( a.pos - at ).EuclideanNorm() <= 100000 )
                    return true;
            }
        }

        return false;
    };

    for( const json& p : aExpect.value( "points", json::array() ) )
    {
        if( !anchorAt( p ) )
            return "no anchor at " + p.dump();
    }

    for( const json& p : aExpect.value( "absent", json::array() ) )
    {
        if( anchorAt( p ) )
            return "an anchor at " + p.dump();
    }

    const json ops = aResult.value( "ops", json::array() );

    if( aExpect.contains( "ops" ) && ops.size() != aExpect["ops"].get<size_t>() )
        return std::to_string( ops.size() ) + " ops";

    if( aExpect.contains( "types" ) )
    {
        json types = json::object();

        for( const json& op : ops )
        {
            json& n = types[op.value( "type", "" )];
            n = n.is_null() ? 1 : n.get<int>() + 1;
        }

        if( types != aExpect["types"] )
            return "op types " + types.dump();
    }

    if( aExpect.contains( "notice" ) && aResult.contains( "notice" ) != aExpect["notice"].get<bool>() )
        return "notice " + aResult.value( "notice", "none" );

    if( aExpect.contains( "locked" ) && aResult.value( "locked", json() ) != aExpect["locked"] )
        return "locked " + aResult.value( "locked", json() ).dump();

    if( aExpect.contains( "constraints" ) && aBoard->Constraints().size() != aExpect["constraints"].get<size_t>() )
        return std::to_string( aBoard->Constraints().size() ) + " constraints";

    return "";
}


/// The constraints as a step left them, for the report
json constraintsOf( BOARD* aBoard )
{
    json all = json::array();

    for( PCB_CONSTRAINT* c : aBoard->Constraints() )
        all.push_back( { std::string( ConstraintTypeToken( c->GetConstraintType() ) ), c->GetMembers().size() } );

    std::sort( all.begin(), all.end() );
    return all;
}

} // namespace


json SHAREDCOPPER::ConstraintStep( int aBoard, const json& aStep )
{
    BOARD*            board = GetBoard( aBoard );
    const VECTOR2I    origin = originOf( board );
    const std::string edit = aStep.value( "edit", "" );
    json              r;
    json              out = { { "ok", false }, { "groups", json::array() } };

    if( edit == "constrain" )
    {
        r = constrain( aBoard, board, origin, aStep );
    }
    else
    {
        const std::vector<BOARD_ITEM*> items = itemsOf( board, origin, aStep.value( "items", json::array() ) );
        const json                     kiids = kiidsOf( items );
        const std::string              ids = kiids.dump();

        if( edit == "move" )
        {
            r = drag( aBoard, ids, items.at( 0 )->GetPosition(), aStep.value( "events", json::array() ) );
        }
        else if( edit == "rotate" )
        {
            r = json::parse( EditRotate( aBoard, ids, aStep.value( "degrees", 90.0 ) ) );
        }
        else if( edit == "flip" )
        {
            r = json::parse( EditFlip( aBoard, ids ) );
        }
        else if( edit == "moveExact" )
        {
            const json opts = { { "dx", aStep.value( "dx", 0.0 ) * MM }, { "dy", aStep.value( "dy", 0.0 ) * MM },
                                { "rotation", aStep.value( "rotation", 0.0 ) } };
            r = json::parse( EditMoveExact( aBoard, ids, opts.dump() ) );
        }
        else if( edit == "lock" )
        {
            r = json::parse( EditLock( aBoard, ids, aStep.value( "mode", "toggle" ) ) );
        }
        else if( edit == "delete" )
        {
            r = json::parse( EditDelete( aBoard, ids ) );
        }
        else if( edit == "set" )
        {
            const json request = { { "kiids", kiids }, { "values", aStep["values"] } };
            r = json::parse( BoardSetItemProperties( aBoard, request.dump() ) );
        }
        else if( edit == "setProps" )
        {
            r = json::parse( EditSetProps( aBoard, kiids.at( 0 ), aStep["values"].dump() ) );
        }
        else if( edit == "paste" )
        {
            const json     copy = json::parse( EditCopy( aBoard, ids ) );
            const VECTOR2I at = pointOf( origin, aStep["at"] );
            r = copy.value( "ok", false ) ? json::parse( EditPaste( aBoard, copy["text"], at.x, at.y, "" ) ) : copy;
        }
        else
        {
            throw std::runtime_error( "unknown edit " + edit );
        }
    }

    const std::string why = r.value( "ok", false ) == aStep.value( "expectFail", false )
                                    ? r.value( "error", "it was not refused" )
                                    : unexpected( board, origin, aStep.value( "expect", json::object() ), r );

    if( r.contains( "ops" ) && !r["ops"].empty() )
        out["groups"].push_back( r["ops"] );

    r.erase( "ops" );
    out["result"] = r;
    out["ok"] = why.empty();

    if( !why.empty() )
        out["error"] = why;

    out["constraints"] = constraintsOf( board );
    return out;
}


json SHAREDCOPPER::ConstraintToolStep( int aBoard, const json& aStep )
{
    BOARD*         board = GetBoard( aBoard );
    const VECTOR2I origin = originOf( board );
    json           out = { { "ok", true }, { "groups", json::array() }, { "result", json::array() } };
    json           last = json::object();

    int v = ViewerOfBoard( aBoard );

    if( !v )
        v = ViewerCreate( aBoard, 1600, 1200 );

    // What the tool steps draw is 100 to 124 mm down. 0.05 mm a pixel, so a badge is drawn 0.8 mm up and right of
    // what it labels
    ViewerSetViewport( v, origin.x - 70e6, origin.y + 75e6, 50000 );
    ViewerSetGrid( v, 100000, 100000, 0, 0, true, true );

    auto render = [&]() -> std::vector<uint8_t>
    {
        ViewerRender( v, true );
        const uint8_t* px = ViewerPixels( v );
        return px ? std::vector<uint8_t>( px, px + (size_t) ViewerWidth( v ) * ViewerHeight( v ) * 4 )
                  : std::vector<uint8_t>();
    };

    auto call = [&]( const json& aRequest )
    {
        last = json::parse( PcbConstraints( aBoard, aRequest.dump() ) );

        if( last.contains( "ops" ) )
            out["groups"].push_back( last["ops"] );

        json brief = last;

        if( brief.contains( "ops" ) )
            brief["ops"] = brief["ops"].size();

        out["result"].push_back( brief );
    };

    auto idOf = [&]( const std::string& aType )
    {
        std::vector<std::string> ids;

        for( PCB_CONSTRAINT* c : board->Constraints() )
        {
            if( aType == ConstraintTypeToken( c->GetConstraintType() ) )
                ids.push_back( utf8( c->m_Uuid.AsString() ) );
        }

        if( ids.empty() )
            throw std::runtime_error( "no constraint " + aType );

        return *std::min_element( ids.begin(), ids.end() );
    };

    auto unit = []( const std::string& aType )
    {
        return ConstraintValueIsLength( ConstraintTypeFromToken( wxString::FromUTF8( aType ) ) ) ? MM : 1.0;
    };

    auto typeOr = []( const json& aObject ) -> json
    {
        return aObject.is_object() ? aObject["type"] : json();
    };

    auto check = [&]( const json& aWant ) -> std::string
    {
        if( last.value( "ok", false ) != aWant.value( "ok", true ) )
            return "ok " + last.value( "error", "" );

        for( const char* k : { "picking", "selected" } )
        {
            if( aWant.contains( k ) && typeOr( last.value( k, json() ) ) != aWant[k] )
                return std::string( k ) + " " + last.value( k, json() ).dump();
        }

        for( const char* k : { "picked", "point" } )
        {
            const json picking = last.value( "picking", json() );

            if( aWant.contains( k ) && ( !picking.is_object() || picking[k] != aWant[k] ) )
                return std::string( k ) + " " + picking.dump();
        }

        for( const char* k : { "any", "auto", "always" } )
        {
            if( aWant.contains( k ) && last.value( k, json() ) != aWant[k] )
                return std::string( k ) + " " + last.value( k, json() ).dump();
        }

        if( aWant.contains( "pending" ) )
        {
            const json pending = last.value( "pending", json() );
            bool       same = pending.is_null() && aWant["pending"].is_null();

            if( pending.is_object() && aWant["pending"].is_number() )
            {
                const double got = pending["value"].get<double>() / unit( pending["type"] );
                same = std::abs( got - aWant["pending"].get<double>() ) < 1e-3;
            }

            if( !same )
                return "pending " + pending.dump();
        }

        if( aWant.contains( "notice" ) )
        {
            const std::string notice = last.value( "notice", "" );

            if( aWant["notice"].is_null() ? !notice.empty()
                                          : notice.find( aWant["notice"].get<std::string>() ) == std::string::npos )
            {
                return "notice " + notice;
            }
        }

        if( aWant.contains( "selection" ) )
        {
            const json sel = json::parse( SelectionGet( aBoard ) );

            if( sel["selection"].size() != aWant["selection"].get<size_t>() )
                return "selection " + sel["selection"].dump();
        }

        if( aWant.contains( "rows" ) )
        {
            json rows = json::object();

            for( const json& row : json::parse( PcbConstraints( aBoard, R"({"do":"list"})" ) )["rows"] )
                rows[row["type"].get<std::string>()] = row["state"];

            if( rows != aWant["rows"] )
                return "rows " + rows.dump();
        }

        // (its "notice" is this function's)
        json rest = aWant;
        rest.erase( "notice" );
        return unexpected( board, origin, rest, last );
    };

    std::vector<uint8_t> image = render();

    for( const json& c : aStep["calls"] )
    {
        const std::string name = c[0];

        if( name == "select" )
        {
            SelectionSet( aBoard, kiidsOf( itemsOf( board, origin, c[1] ) ).dump() );
        }
        else if( name == "start" )
        {
            call( { { "do", name }, { "type", c[1] } } );
        }
        else if( name == "motion" || name == "click" )
        {
            const VECTOR2I at = pointOf( origin, json::array( { c[1], c[2] } ) );
            call( { { "do", "event" }, { "type", name }, { "x", at.x }, { "y", at.y } } );
        }
        else if( name == "cancel" )
        {
            call( { { "do", "event" }, { "type", name } } );
        }
        else if( name == "answer" )
        {
            json request = { { "do", name } };

            if( c.size() > 1 )
            {
                const json pending = last.value( "pending", json() );
                request["value"] = c[1].get<double>() * ( pending.is_object() ? unit( pending["type"] ) : 1.0 );
                request["driving"] = c.size() < 3 || c[2].get<bool>();
            }

            call( request );
        }
        else if( name == "setValue" )
        {
            call( { { "do", name },
                    { "id", idOf( c[1] ) },
                    { "value", c[2].get<double>() * unit( c[1] ) },
                    { "driving", c.size() < 4 || c[3].get<bool>() } } );
        }
        else if( name == "remove" )
        {
            call( { { "do", name }, { "id", idOf( c[1] ) } } );
        }
        else if( name == "highlight" )
        {
            call( { { "do", name }, { "id", idOf( c[1] ) }, { "member", c[2] } } );
        }
        else if( name == "hover" )
        {
            const VECTOR2I at = pointOf( origin, json::array( { c[1], c[2] } ) );
            call( { { "do", name }, { "x", at.x }, { "y", at.y } } );
        }
        else if( name == "show" )
        {
            call( { { "do", name }, { "always", c[1] } } );
        }
        else if( name == "auto" )
        {
            call( { { "do", name }, { "on", c[1] } } );
        }
        else if( name == "pick" )
        {
            const VECTOR2I at = pointOf( origin, json::array( { c[1], c[2] } ) );
            SelectionClick( aBoard, at.x, at.y, 0 );
            call( { { "do", "state" } } );
        }
        else if( name == "escape" )
        {
            SelectionCancel( aBoard );
            call( { { "do", "state" } } );
        }
        else if( name == "expect" )
        {
            std::string why = check( c[1] );

            if( c[1].contains( "changed" ) )
            {
                std::vector<uint8_t> now = render();

                if( why.empty() && ( now != image ) != c[1]["changed"].get<bool>() )
                    why = "the picture";

                image = std::move( now );
            }

            if( !why.empty() && out["ok"].get<bool>() )
            {
                out["ok"] = false;
                out["error"] = "call " + std::to_string( out["result"].size() ) + ", expect " + c[1].dump() + ": " + why;
            }
        }
        else if( name == "removeSelected" || name == "removeFromSelection" || name == "stop" || name == "state" )
        {
            call( { { "do", name } } );
        }
        else
        {
            throw std::runtime_error( "unknown call " + name );
        }
    }

    call( { { "do", "stop" } } );
    SelectionSet( aBoard, "[]" );

    out["constraints"] = constraintsOf( board );
    return out;
}
