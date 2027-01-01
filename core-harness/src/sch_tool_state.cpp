/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: what the schematic's and the symbol editor's selection share (sch_tool_state.h). The clarification
 * menu's item texts are SELECTION_TOOL::doSelectionMenu()'s (common/tool/selection_tool.cpp). Derived from KiCad
 * sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "sch_tool_state.h"
#include "drag_mods.h"

#include <base_units.h>
#include <preview_items/selection_area.h>
#include <sch_collectors.h>
#include <sch_group.h>
#include <sch_shape.h>
#include <tool/tool_manager.h>
#include <tools/ee_grid_helper.h>
#include <tools/sch_selection_tool.h>
#include <units_provider.h>

#include <algorithm>

using json = nlohmann::json;
using namespace SHAREDCOPPER;
using namespace SHAREDCOPPER::SCH_TOOL;


std::string SCH_TOOL::utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


std::string SCH_TOOL::kiidStr( const KIID& aId )
{
    return utf8( aId.AsString() );
}


VECTOR2I SCH_TOOL::toIU( double aX, double aY )
{
    return VECTOR2I( KiROUND( aX / 100.0 ), KiROUND( aY / 100.0 ) );
}


json SCH_TOOL::boxNm( const BOX2I& aBox )
{
    return { (double) aBox.GetX() * 100, (double) aBox.GetY() * 100, (double) aBox.GetWidth() * 100,
             (double) aBox.GetHeight() * 100 };
}


UNITS_PROVIDER& SCH_TOOL::unitsProvider()
{
    static UNITS_PROVIDER units( schIUScale, EDA_UNITS::MM );
    return units;
}


bool SHAREDCOPPER::closedOutline( const EDA_ITEM& aItem )
{
    const SCH_SHAPE* shape = dynamic_cast<const SCH_SHAPE*>( &aItem );

    if( !shape )
        return false;

    if( shape->GetShape() != SHAPE_T::POLY )
        return shape->IsClosed();

    if( shape->GetPolyShape().IsEmpty() )
        return false;

    const SHAPE_LINE_CHAIN& outline = shape->GetPolyShape().COutline( 0 );
    return outline.IsClosed() || ( outline.PointCount() > 3 && outline.CPoint( 0 ) == outline.CLastPoint() );
}


std::string SHAREDCOPPER::describeItem( const EDA_ITEM& aItem, bool aFull )
{
    // (Text boxes and table cells are shapes, too)
    if( const SCH_SHAPE* shape = aItem.Type() == SCH_SHAPE_T ? static_cast<const SCH_SHAPE*>( &aItem ) : nullptr )
    {
        if( shape->GetShape() == SHAPE_T::RECTANGLE )
        {
            return utf8( wxString::Format( wxS( "Rectangle, width %s, height %s" ),
                                           unitsProvider().MessageTextFromValue( std::abs( shape->GetRectangleWidth() ) ),
                                           unitsProvider().MessageTextFromValue( std::abs( shape->GetRectangleHeight() ) ) ) );
        }

        if( shape->GetShape() == SHAPE_T::POLY && closedOutline( aItem ) )
        {
            const SHAPE_LINE_CHAIN& outline = shape->GetPolyShape().COutline( 0 );
            const bool              repeats = outline.CPoint( 0 ) == outline.CLastPoint();

            return utf8( wxString::Format( wxS( "Polygon, %d corners" ), outline.PointCount() - ( repeats ? 1 : 0 ) ) );
        }
    }

    return utf8( aItem.GetItemDescription( &unitsProvider(), aFull ) );
}


json SCH_TOOL::filterJson( const SCH_SELECTION_FILTER_OPTIONS& f )
{
    return { { "lockedItems", f.lockedItems }, { "symbols", f.symbols },     { "text", f.text },
             { "wires", f.wires },             { "labels", f.labels },       { "pins", f.pins },
             { "graphics", f.graphics },       { "images", f.images },       { "ruleAreas", f.ruleAreas },
             { "otherItems", f.otherItems } };
}


void SCH_TOOL::filterFrom( SCH_SELECTION_FILTER_OPTIONS& f, const json& j )
{
    auto set = [&]( const char* aName, bool& aField )
    {
        if( j.contains( aName ) && j[aName].is_boolean() )
            aField = j[aName].get<bool>();
    };

    set( "lockedItems", f.lockedItems );
    set( "symbols", f.symbols );
    set( "text", f.text );
    set( "wires", f.wires );
    set( "labels", f.labels );
    set( "pins", f.pins );
    set( "graphics", f.graphics );
    set( "images", f.images );
    set( "ruleAreas", f.ruleAreas );
    set( "otherItems", f.otherItems );
}


const char* SCH_TOOL::dragActionName( MOUSE_DRAG_ACTION a )
{
    switch( a )
    {
    case MOUSE_DRAG_ACTION::SELECT: return "select";
    case MOUSE_DRAG_ACTION::DRAG_ANY: return "dragAny";
    default: return "dragSelected";
    }
}


MOUSE_DRAG_ACTION SCH_TOOL::dragActionFrom( const std::string& aName, MOUSE_DRAG_ACTION aElse )
{
    return aName == "select"         ? MOUSE_DRAG_ACTION::SELECT
           : aName == "dragSelected" ? MOUSE_DRAG_ACTION::DRAG_SELECTED
           : aName == "dragAny"      ? MOUSE_DRAG_ACTION::DRAG_ANY
                                     : aElse;
}


namespace
{

/// SELECTION_TOOL::doSelectionMenu()'s entries
SCH_TOOL_PENDING menuOf( SCH_COLLECTOR& aCollector )
{
    SCH_TOOL_PENDING p;
    int              limit = std::min( 100, aCollector.GetCount() );

    for( int i = 0; i < limit; ++i )
    {
        EDA_ITEM* item = aCollector[i];
        p.candidates.push_back( { { "kiid", kiidStr( item->m_Uuid ) },
                                  { "text", SHAREDCOPPER::describeItem( *item, false ) },
                                  { "class", utf8( item->GetClass() ) } } );
    }

    p.more = aCollector.HasAdditionalItems();
    return p;
}


json rejectedJson( const SCH_SELECTION_FILTER_OPTIONS& f )
{
    json out = json::array();
    json all = filterJson( f ); // items() refers into it: it must outlive the loop

    for( const auto& [name, on] : all.items() )
    {
        if( on.get<bool>() )
            out.push_back( name );
    }

    return out;
}

} // namespace


void SCH_TOOL_STATE::AttachHandlers()
{
    sel->SetClarifyHandler(
            [this]( SCH_COLLECTOR& aCollector ) -> bool
            {
                if( !choice )
                {
                    pending = menuOf( aCollector );
                    return false;
                }

                const SCH_TOOL_CHOICE picked = *choice;

                if( picked.more )
                    aCollector.Combine();

                if( picked.kiid.empty() )
                {
                    pending = menuOf( aCollector );
                    return false;
                }

                if( picked.kiid == "all" )
                    return true;

                for( int i = 0; i < aCollector.GetCount(); ++i )
                {
                    if( kiidStr( aCollector[i]->m_Uuid ) == picked.kiid )
                    {
                        EDA_ITEM* current = aCollector[i];
                        aCollector.Empty();
                        aCollector.Append( current );
                        return true;
                    }
                }

                return false; // the item went meanwhile
            } );

    sel->SetRejectedHandler(
            [this]( const SCH_SELECTION_FILTER_OPTIONS& aRejected )
            {
                rejected = aRejected;
            } );
}


void SCH_TOOL_STATE::SyncKiids()
{
    kiids.clear();

    for( EDA_ITEM* item : sel->GetSelection() )
        kiids.push_back( item->m_Uuid );

    // SELECTION keeps its items in pointer order; KIID order is the same in every build
    std::sort( kiids.begin(), kiids.end(), []( const KIID& a, const KIID& b ) { return a < b; } );
}


json SCH_TOOL_STATE::Reply()
{
    SyncKiids();

    json j;
    j["ok"] = true;
    j["selection"] = json::array();
    j["boxes"] = json::array();

    for( const KIID& id : kiids )
        j["selection"].push_back( kiidStr( id ) );

    for( EDA_ITEM* item : sel->GetSelection() )
        j["boxes"].push_back( boxNm( item->GetBoundingBox() ) );

    // The grid it keeps to, where that isn't the editor's (eeschema's grid overrides)
    TOOL_MANAGER* tools = sel->GetManager();

    if( !kiids.empty() && tools && tools->GetView() && tools->GetSettings() )
    {
        EE_GRID_HELPER grid( tools );
        const VECTOR2D own = grid.GetGridSize( grid.GetSelectionGrid( sel->GetSelection() ) );

        if( own != tools->GetView()->GetGAL()->GetGridSize() )
            j["grid"] = own.x * 100.0;   // (schIUScale: 100 nm)
    }

    if( sel->GetSelection().GetSize() == 1 )
        j["description"] = describeItem( *sel->GetSelection().Front(), true );

    if( SCH_GROUP* group = sel->GetEnteredGroup() )
        j["group"] = { { "kiid", kiidStr( group->m_Uuid ) }, { "name", utf8( group->GetName() ) } };

    // What the grouping actions can do (GROUP_CONTEXT_MENU::update()): the groups selected, what else can go into
    // one, and whether something is in one
    int groups = 0, loose = 0;

    for( EDA_ITEM* item : sel->GetSelection() )
    {
        SCH_ITEM* schItem = static_cast<SCH_ITEM*>( item );

        if( item->Type() == SCH_GROUP_T )
            groups++;
        else if( schItem->IsGroupableType() && schItem->GetParent() && schItem->GetParent()->Type() == SCH_SCREEN_T )
            loose++;

        if( item->GetParentGroup() )
            j["grouped"] = true;
    }

    if( groups )
        j["groups"] = groups;

    if( loose )
        j["loose"] = loose;

    if( pending )
        j["pending"] = { { "candidates", pending->candidates }, { "more", pending->more } };

    if( rejected )
        j["rejected"] = rejectedJson( *rejected );

    pending.reset();
    rejected.reset();
    choice.reset();
    return j;
}


VECTOR2I SCH_TOOL_STATE::StartEvent( double aX, double aY, int aMods )
{
    pending.reset();
    rejected.reset();
    sel->SetModifierState( aMods & 1, aMods & 2, aMods & 4 );
    PointAt( aX, aY );
    return toIU( aX, aY );
}


void SCH_TOOL_STATE::PointAt( double aX, double aY )
{
    controls->SetMouse( VECTOR2D( aX / 100.0, aY / 100.0 ) );
}


json SCH_TOOL_STATE::DragStart( double aX, double aY, int aMods )
{
    VECTOR2I    pos = StartEvent( aX, aY, aMods );
    const char* name = "none";

    MOUSE_DRAG_ACTION action = aMods & DRAG_BOX    ? MOUSE_DRAG_ACTION::SELECT
                               : aMods & DRAG_HELD ? MOUSE_DRAG_ACTION::DRAG_SELECTED
                                                   : dragAction;

    switch( sel->DragStartAt( pos, action ) )
    {
    case SCH_SELECTION_TOOL::DRAG_START_ACTION::NONE: break;
    case SCH_SELECTION_TOOL::DRAG_START_ACTION::MOVE: name = "move"; break;
    case SCH_SELECTION_TOOL::DRAG_START_ACTION::DRAG: name = "drag"; break;
    case SCH_SELECTION_TOOL::DRAG_START_ACTION::TABLE_CELLS: name = "tableCells"; break;
    case SCH_SELECTION_TOOL::DRAG_START_ACTION::LASSO:
    case SCH_SELECTION_TOOL::DRAG_START_ACTION::AREA:
        // (Whether it is a rectangle or a lasso: AreaMove() or LassoMove() next)
        areaOrigin = pos;
        areaActive = true;
        name = "area";
        break;
    }

    json j = Reply();
    j["action"] = name;
    return j;
}


json SCH_TOOL_STATE::AreaMove( double aX, double aY )
{
    if( !areaActive )
        return Reply();

    // KiCad takes the direction (inside or touching) from where the previous drag event left the area. The page sends
    // the newest position only, so a fast drag may be one event: the second update has the first one's
    sel->AreaUpdate( areaOrigin, toIU( aX, aY ) );
    const KIGFX::PREVIEW::SELECTION_AREA& area = sel->AreaUpdate( areaOrigin, toIU( aX, aY ) );
    json j = Reply();
    j["mode"] = area.GetMode() == SELECTION_MODE::TOUCHING_RECTANGLE ? "touching" : "inside";
    BOX2I box( area.GetOrigin(), area.GetEnd() - area.GetOrigin() );
    box.Normalize();
    j["box"] = boxNm( box );
    return j;
}


json SCH_TOOL_STATE::Lasso( const json& aPoints, bool aEnd )
{
    if( !areaActive || !aPoints.is_array() )
        return Reply();

    SHAPE_LINE_CHAIN outline;

    for( size_t ii = 0; ii + 1 < aPoints.size(); ii += 2 )
        outline.Append( toIU( aPoints[ii].get<double>(), aPoints[ii + 1].get<double>() ) );

    // (A line takes nothing: it was a click that slipped)
    if( aEnd && outline.PointCount() < 3 )
    {
        AreaCancel();
        return Reply();
    }

    const bool touching = sel->LassoUpdate( outline ).GetMode() == SELECTION_MODE::TOUCHING_LASSO;

    if( aEnd )
    {
        sel->AreaEnd();
        areaActive = false;
    }

    json j = Reply();
    j["mode"] = touching ? "touching" : "inside";
    return j;
}


json SCH_TOOL_STATE::AreaEnd( double aX, double aY )
{
    if( areaActive )
    {
        AreaMove( aX, aY );
        sel->AreaEnd();
        areaActive = false;
    }

    return Reply();
}


void SCH_TOOL_STATE::AreaCancel()
{
    if( areaActive )
        sel->AreaCancel();

    areaActive = false;
}


json SCH_TOOL_STATE::Cancel()
{
    // Main(), IsCancelInteractive(): the selection first, then an entered group
    const char* cleared = !sel->GetSelection().Empty() ? "selection" : sel->GetEnteredGroup() ? "group" : "";
    AreaCancel();

    if( *cleared == 'g' )
        sel->ExitGroup();
    else
        sel->ClearSelection();

    json j = Reply();
    j["cleared"] = cleared;
    return j;
}


json SCH_TOOL_STATE::Deletable( const json& aIn, const std::function<EDA_ITEM*( const KIID& )>& aResolve, bool aPins )
{
    EDA_ITEM* found = nullptr;

    if( aIn.contains( "x" ) && aIn.contains( "y" ) )
    {
        const VECTOR2I pos = StartEvent( aIn["x"].get<double>(), aIn["y"].get<double>(), 0 );
        SCH_COLLECTOR  collector;

        std::vector<KICAD_T> types = SCH_COLLECTOR::DeletableItems;

        if( aPins )
            types.push_back( SCH_PIN_T );

        sel->CollectHits( collector, pos, types );

        for( int i = collector.GetCount() - 1; i >= 0; --i )
        {
            if( !sel->Selectable( collector[i] ) )
                collector.Remove( i );
        }

        // (KiCad's tool takes one item out of a group; a click selects the group, so that is what goes here)
        sel->FilterCollectorForHierarchy( collector, false );

        if( collector.GetCount() > 1 )
            sel->GuessSelectionCandidates( collector, pos );

        // (KiCad does nothing where it can't tell which of several is meant; the first one is bright here, so it's clear)
        if( collector.GetCount() )
            found = collector[0];
    }

    const bool take = found && aIn.value( "take", false );
    EDA_ITEM*  before = m_bright == niluuid ? nullptr : aResolve( m_bright );

    if( before && ( before != found || take ) )
        sel->UnbrightenItem( before );

    m_bright = found && !take ? found->m_Uuid : niluuid;

    if( take )
    {
        // A whole line, as a click away from its ends selects it
        if( found->Type() == SCH_LINE_T )
            found->SetFlags( STARTPOINT | ENDPOINT );

        sel->ClearSelection( true );
        sel->AddItemToSel( found, true );
    }
    else if( found && !found->IsBrightened() )
    {
        sel->BrightenItem( found );
    }

    json out = { { "ok", true } };

    if( found )
    {
        out["kiid"] = kiidStr( found->m_Uuid );
        out["locked"] = static_cast<SCH_ITEM*>( found )->IsLocked();
    }

    return out;
}
