/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb: pcbnew's Properties panel (item_properties.h). The list follows
 * PROPERTIES_PANEL::rebuildProperties() and extractValueAndWritability() (the properties every item
 * has, available and shown in design editors, choices alike), the choices of layers and nets
 * PCB_PROPERTIES_PANEL::updateLists(), and a change PCB_PROPERTIES_PANEL::valueChanged(). Derived from
 * KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "item_properties.h"
#include "capture.h"
#include "harness.h"

#include <board.h>
#include <board_commit.h>
#include <board_connected_item.h>
#include <board_item.h>
#include <footprint.h>
#include <geometry/eda_angle.h>
#include <gal/color4d.h>
#include <inspectable.h>
#include <netinfo.h>
#include <pad.h>
#include <pcb_shape.h>
#include <pcb_track.h>
#include <properties/property.h>
#include <properties/property_mgr.h>
#include <string_utils.h>

#include <nlohmann/json.hpp>

#include <wx/any.h>

#include <algorithm>
#include <climits>
#include <map>
#include <optional>
#include <set>
#include <vector>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


std::string err( const std::string& aMessage )
{
    return json{ { "ok", false }, { "error", aMessage }, { "ops", json::array() } }.dump();
}


/// The board items @a aKiids name (a footprint's pad, field or text included); false on one unknown
bool resolve( BOARD& aBoard, const json& aKiids, std::vector<BOARD_ITEM*>& aItems, std::string& aError )
{
    if( !aKiids.is_array() || aKiids.empty() )
    {
        aError = "no items";
        return false;
    }

    for( const json& kiid : aKiids )
    {
        if( !kiid.is_string() )
        {
            aError = "items are named by their ids";
            return false;
        }

        BOARD_ITEM* item = aBoard.ResolveItem( KIID( wxString::FromUTF8( kiid.get<std::string>() ) ), true );

        if( !item || item->Type() == PCB_MARKER_T || item->Type() == PCB_NETINFO_T || item->Type() == PCB_T )
        {
            aError = "no item " + kiid.get<std::string>();
            return false;
        }

        aItems.push_back( item );
    }

    return true;
}


/// PCB_PROPERTIES_PANEL::updateLists(): the layer and net choices of this board
void updateLists( const BOARD& aBoard )
{
    PROPERTY_MANAGER& pm = PROPERTY_MANAGER::Instance();
    wxPGChoices       layersAll, layersCu, nets;

    for( PCB_LAYER_ID layer : aBoard.GetEnabledLayers().UIOrder() )
        layersAll.Add( LSET::Name( layer ), layer );

    for( PCB_LAYER_ID layer : LSET( aBoard.GetEnabledLayers() & LSET::AllCuMask() ).UIOrder() )
        layersCu.Add( LSET::Name( layer ), layer );

    auto set = [&]( TYPE_ID aType, const wxString& aName, const wxPGChoices& aChoices )
    {
        if( PROPERTY_BASE* prop = pm.GetProperty( aType, aName ) )
            prop->SetChoices( aChoices );
    };

    set( TYPE_HASH( BOARD_ITEM ), wxS( "Layer" ), layersAll );
    set( TYPE_HASH( PCB_SHAPE ), wxS( "Layer" ), layersAll );
    set( TYPE_HASH( BOARD_CONNECTED_ITEM ), wxS( "Layer" ), layersCu );
    set( TYPE_HASH( PAD ), wxS( "Bottom Backdrill Must-Cut" ), layersCu );
    set( TYPE_HASH( PAD ), wxS( "Top Backdrill Must-Cut" ), layersCu );
    set( TYPE_HASH( PCB_VIA ), wxS( "Layer Top" ), layersCu );
    set( TYPE_HASH( PCB_VIA ), wxS( "Layer Bottom" ), layersCu );
    set( TYPE_HASH( PCB_VIA ), wxS( "Bottom Backdrill Must-Cut" ), layersCu );
    set( TYPE_HASH( PCB_VIA ), wxS( "Top Backdrill Must-Cut" ), layersCu );

    std::vector<std::pair<wxString, int>> names;

    for( const auto& [code, net] : aBoard.GetNetInfo().NetsByNetcode() )
        names.emplace_back( UnescapeString( net->GetNetname() ), code );

    std::sort( names.begin(), names.end(),
               []( const auto& a, const auto& b )
               {
                   return a.first.CmpNoCase( b.first ) < 0;
               } );

    for( const auto& [name, code] : names )
        nets.Add( name, code );

    set( TYPE_HASH( BOARD_CONNECTED_ITEM ), wxS( "Net" ), nets );
}


const char* displayType( const PROPERTY_BASE& aProp )
{
    switch( aProp.Display() )
    {
    case PT_SIZE:
    case PT_COORD: return "distance";
    case PT_AREA: return "area";
    case PT_DEGREE:
    case PT_DECIDEGREE: return "angle";
    case PT_RATIO: return "ratio";
    case PT_TIME: return "time";
    default: return nullptr;
    }
}


/// The property's value on @a aItem as JSON, and its type's name; false when there is no telling
bool valueOf( BOARD_ITEM& aItem, PROPERTY_BASE& aProp, json& aValue, std::string& aType, bool& aOptional )
{
    const wxAny any = aItem.Get( &aProp );
    aOptional = false;

    if( aProp.GetChoices( &aItem ).GetCount() > 0 )
    {
        int v = 0;

        if( !any.GetAs<int>( &v ) )
            return false;

        aType = "enum";
        aValue = v;
        return true;
    }

    const size_t type = aProp.TypeHash();
    const char*  display = displayType( aProp );

    if( type == TYPE_HASH( bool ) )
    {
        aType = "bool";
        aValue = any.As<bool>();
    }
    else if( type == TYPE_HASH( std::optional<int> ) )
    {
        std::optional<int> v = any.As<std::optional<int>>();
        aType = display ? display : "int";
        aValue = v ? json( *v ) : json( nullptr );
        aOptional = true;
    }
    else if( type == TYPE_HASH( std::optional<double> ) )
    {
        std::optional<double> v = any.As<std::optional<double>>();
        aType = display ? display : "double";
        aValue = v ? json( *v ) : json( nullptr );
        aOptional = true;
    }
    else if( type == TYPE_HASH( EDA_ANGLE ) )
    {
        EDA_ANGLE angle;

        if( !any.GetAs<EDA_ANGLE>( &angle ) )
            return false;

        aType = "angle";
        aValue = angle.AsDegrees();
    }
    else if( type == TYPE_HASH( double ) )
    {
        double v = 0;

        if( !any.GetAs<double>( &v ) )
            return false;

        aType = display ? display : "double";
        aValue = v;
    }
    else if( type == TYPE_HASH( int ) || type == TYPE_HASH( long ) || type == TYPE_HASH( long long ) )
    {
        long long v = 0;

        if( !any.GetAs<long long>( &v ) )
            return false;

        aType = display ? display : "int";
        aValue = v;
    }
    else if( type == TYPE_HASH( unsigned ) || type == TYPE_HASH( uint32_t ) )
    {
        unsigned v = 0;

        if( !any.GetAs<unsigned>( &v ) )
            return false;

        aType = "int";
        aValue = v;
    }
    else if( type == TYPE_HASH( KIGFX::COLOR4D ) )
    {
        KIGFX::COLOR4D color;

        if( !any.GetAs<KIGFX::COLOR4D>( &color ) )
            return false;

        aType = "color";
        aValue = utf8( color.ToCSSString() );
    }
    else
    {
        wxString text;

        if( !any.GetAs<wxString>( &text ) )
            return false;

        aType = "string";
        aValue = utf8( text );
    }

    return true;
}


/// The value as the property takes it; a null any when it does not fit
wxAny anyOf( BOARD_ITEM& aItem, PROPERTY_BASE& aProp, const json& aValue )
{
    wxAny any;

    if( aProp.GetChoices( &aItem ).GetCount() > 0 )
    {
        if( aValue.is_number_integer() )
            any = aValue.get<int>();

        return any;
    }

    const size_t type = aProp.TypeHash();

    if( type == TYPE_HASH( bool ) )
    {
        if( aValue.is_boolean() )
            any = aValue.get<bool>();
    }
    else if( type == TYPE_HASH( std::optional<int> ) )
    {
        if( aValue.is_null() )
            any = std::optional<int>();
        else if( aValue.is_number() )
            any = std::optional<int>( aValue.get<int>() );
    }
    else if( type == TYPE_HASH( std::optional<double> ) )
    {
        if( aValue.is_null() )
            any = std::optional<double>();
        else if( aValue.is_number() )
            any = std::optional<double>( aValue.get<double>() );
    }
    else if( type == TYPE_HASH( KIGFX::COLOR4D ) )
    {
        KIGFX::COLOR4D color;

        if( aValue.is_string() && color.SetFromWxString( wxString::FromUTF8( aValue.get<std::string>() ) ) )
            any = color;
    }
    else if( type == TYPE_HASH( wxString ) )
    {
        if( aValue.is_string() )
            any = wxString::FromUTF8( aValue.get<std::string>() );
    }
    else if( aValue.is_number() )
    {
        if( type == TYPE_HASH( EDA_ANGLE ) )
            any = EDA_ANGLE( aValue.get<double>(), DEGREES_T );
        else if( type == TYPE_HASH( double ) )
            any = aValue.get<double>();
        else if( type == TYPE_HASH( long long ) )
            any = aValue.get<long long>();
        else if( type == TYPE_HASH( unsigned ) )
            any = aValue.get<unsigned>();
        else
            any = aValue.get<int>();
    }
    else if( aValue.is_string() )
    {
        any = wxString::FromUTF8( aValue.get<std::string>() );
    }

    return any;
}


/// The property @a aName on every item, as extractValueAndWritability() reads it: false when one
/// lacks it (or its choices differ)
bool common( const std::vector<BOARD_ITEM*>& aItems, const wxString& aName, json& aOut )
{
    PROPERTY_MANAGER& pm = PROPERTY_MANAGER::Instance();
    json              value;
    bool              first = true, mixed = false, writeable = true, optional = false;
    std::string       type;
    wxPGChoices       choices;

    for( BOARD_ITEM* item : aItems )
    {
        PROPERTY_BASE* prop = pm.GetProperty( item, aName );

        if( !prop || !pm.IsAvailableFor( TYPE_HASH( *item ), prop, item ) || prop->IsHiddenFromPropertiesManager()
            || prop->IsHiddenFromDesignEditors() )
        {
            return false;
        }

        if( prop->IgnoreValue() )
            continue;

        wxPGChoices these = prop->GetChoices( item );

        if( first )
            choices = these;
        else if( these.GetLabels() != choices.GetLabels() )
            return false;

        if( !pm.IsWriteableFor( TYPE_HASH( *item ), prop, item ) )
            writeable = false;

        json        v;
        std::string t;
        bool        o = false;

        if( !valueOf( *item, *prop, v, t, o ) )
            return false;

        if( prop->IsIndeterminate( item ) || ( !first && v != value ) )
            mixed = true;

        if( first )
        {
            value = v;
            type = t;
            optional = o;
        }

        first = false;
    }

    if( first )
        return false;

    aOut["type"] = type;
    aOut["writeable"] = writeable;

    if( mixed )
        aOut["mixed"] = true;
    else
        aOut["value"] = value;

    if( optional )
        aOut["optional"] = true;

    if( type == "enum" )
    {
        json list = json::array();

        for( unsigned i = 0; i < choices.GetCount(); ++i )
            list.push_back( { { "label", utf8( choices.GetLabel( i ) ) }, { "value", choices.GetValue( i ) } } );

        aOut["choices"] = list;
    }

    return true;
}

} // namespace


std::string KICADWEB::BoardItemProperties( int aBoard, const std::string& aKiidsJson )
{
    BOARD*                   board = GetBoard( aBoard );
    std::vector<BOARD_ITEM*> items;
    std::string              error;

    if( !board || !resolve( *board, json::parse( aKiidsJson, nullptr, false ), items, error ) )
        return err( board ? error : "bad board handle" );

    updateLists( *board );

    PROPERTY_MANAGER& pm = PROPERTY_MANAGER::Instance();

    // The names every selected type has, the groups and each property's place as the first type
    // orders them (the property list itself comes from a hash map, whose order differs between builds)
    std::vector<TYPE_ID> types;

    for( BOARD_ITEM* item : items )
    {
        if( std::find( types.begin(), types.end(), TYPE_HASH( *item ) ) == types.end() )
            types.push_back( TYPE_HASH( *item ) );
    }

    std::set<wxString>       names;
    std::vector<wxString>    groups = pm.GetGroupDisplayOrder( types.front() );
    std::map<wxString, int>  order;
    std::map<wxString, wxString> groupOf;

    for( PROPERTY_BASE* prop : pm.GetProperties( types.front() ) )
    {
        names.insert( prop->Name() );
        groupOf[prop->Name()] = prop->Group();
    }

    for( const auto& [prop, place] : pm.GetDisplayOrder( types.front() ) )
        order[prop->Name()] = place;

    for( size_t i = 1; i < types.size(); i++ )
    {
        for( const wxString& group : pm.GetGroupDisplayOrder( types[i] ) )
        {
            if( std::find( groups.begin(), groups.end(), group ) == groups.end() )
                groups.push_back( group );
        }

        std::erase_if( names,
                       [&]( const wxString& aName )
                       {
                           return !pm.GetProperty( types[i], aName );
                       } );
    }

    std::vector<const INSPECTABLE*> inspectables( items.begin(), items.end() );
    int                             next = order.empty() ? 0 : 0;

    for( const auto& [name, place] : order )
        next = std::max( next, place + 1 );

    for( PROPERTY_BASE* prop : pm.GetCommonDynamicProperties( inspectables ) )
    {
        if( names.insert( prop->Name() ).second )
        {
            order.emplace( prop->Name(), next++ );
            groupOf[prop->Name()] = prop->Group();

            if( std::find( groups.begin(), groups.end(), prop->Group() ) == groups.end() )
                groups.push_back( prop->Group() );
        }
    }

    std::vector<wxString> sorted( names.begin(), names.end() );

    auto rank = [&]( const wxString& aName )
    {
        auto g = std::find( groups.begin(), groups.end(), groupOf[aName] );
        auto o = order.find( aName );
        return std::make_tuple( (int) ( g - groups.begin() ), o == order.end() ? INT_MAX : o->second,
                                utf8( aName ) );
    };

    std::sort( sorted.begin(), sorted.end(),
               [&]( const wxString& a, const wxString& b )
               {
                   return rank( a ) < rank( b );
               } );

    json list = json::array();

    for( const wxString& name : sorted )
    {
        json p = { { "name", utf8( name ) },
                   { "group", groupOf[name].IsEmpty() ? std::string( "Basic Properties" ) : utf8( groupOf[name] ) } };

        if( common( items, name, p ) )
            list.push_back( p );
    }

    std::string description = items.size() == 1 ? utf8( items.front()->GetFriendlyName() )
                                                : std::to_string( items.size() ) + " items";
    return json{ { "ok", true }, { "count", items.size() }, { "description", description }, { "properties", list } }
            .dump();
}


std::string KICADWEB::BoardSetItemProperties( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   in = json::parse( aJson, nullptr, false );

    if( !board || !in.is_object() || !in.contains( "values" ) || !in["values"].is_object() )
        return err( "{kiids, values}" );

    std::vector<BOARD_ITEM*> items;
    std::string              error;

    if( !resolve( *board, in.value( "kiids", json::array() ), items, error ) )
        return err( error );

    updateLists( *board );

    PROPERTY_MANAGER& pm = PROPERTY_MANAGER::Instance();
    json              values = in["values"];

    // Everything checked before anything changes
    for( const auto& [name, value] : values.items() )
    {
        for( BOARD_ITEM* item : items )
        {
            PROPERTY_BASE* prop = pm.GetProperty( item, wxString::FromUTF8( name ) );

            if( !prop || !pm.IsAvailableFor( TYPE_HASH( *item ), prop, item )
                || !pm.IsWriteableFor( TYPE_HASH( *item ), prop, item ) )
            {
                return err( "set: no writeable property '" + name + "'" );
            }

            wxAny any = anyOf( *item, *prop, value );

            if( any.IsNull() && prop->TypeHash() != TYPE_HASH( std::optional<int> )
                && prop->TypeHash() != TYPE_HASH( std::optional<double> ) )
            {
                return err( "set: property '" + name + "' rejected the value" );
            }

            if( VALIDATOR_RESULT invalid = prop->Validate( std::move( any ), item ) )
                return err( name + ": " + utf8( ( *invalid )->Format( nullptr ) ) );
        }
    }

    std::string failed;
    json        result = KICADWEB::PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& aCommit )
            {
                std::set<BOARD_ITEM*> staged;

                auto stage = [&]( BOARD_ITEM* aItem )
                {
                    if( staged.insert( aItem ).second )
                        aCommit.Modify( aItem );
                };

                for( BOARD_ITEM* item : items )
                {
                    FOOTPRINT* parent = item->GetParentFootprint();
                    stage( parent ? static_cast<BOARD_ITEM*>( parent ) : item );

                    for( const auto& [name, value] : values.items() )
                    {
                        PROPERTY_BASE* prop = pm.GetProperty( item, wxString::FromUTF8( name ) );

                        // pcbnew's panel moves the footprint for a pad's position (free pads aside)
                        if( item->Type() == PCB_PAD_T && parent && value.is_number()
                            && ( name == "Position X" || name == "Position Y" ) )
                        {
                            VECTOR2I at = item->GetPosition();
                            VECTOR2I to = at;
                            ( name == "Position X" ? to.x : to.y ) = value.get<int>();
                            parent->Move( to - at );
                            continue;
                        }

                        wxAny any = anyOf( *item, *prop, value );

                        if( !item->Set( prop, any ) )
                            failed = "set: property '" + name + "' rejected the value";
                    }
                }
            },
            wxS( "Edit Properties" ) );

    if( !failed.empty() )
        return err( failed );

    return result.dump();
}
