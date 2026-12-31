/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's Properties panel (item_properties.h). The list follows
 * PROPERTIES_PANEL::rebuildProperties() and extractValueAndWritability() (the properties every item
 * has, available and shown in design editors, choices alike), the choices of layers and nets
 * PCB_PROPERTIES_PANEL::updateLists(), and a change PCB_PROPERTIES_PANEL::valueChanged(). Derived from
 * KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "item_properties.h"
#include "board_variants.h"
#include "selection.h"
#include "capture.h"
#include "constraint_solve.h"
#include "harness.h"

#include <board.h>
#include <board_commit.h>
#include <board_connected_item.h>
#include <board_item.h>
#include <constraints/board_constraint_adapter.h>
#include <constraints/constraint_builder.h>
#include <constraints/pcb_constraint.h>
#include <eda_units.h>
#include <footprint.h>
#include <geometry/eda_angle.h>
#include <gal/color4d.h>
#include <inspectable.h>
#include <netinfo.h>
#include <pad.h>
#include <pcb_shape.h>
#include <pcb_dimension.h>
#include <pcb_field.h>
#include <pcb_generator.h>
#include <pcb_track.h>
#include <properties/property.h>
#include <properties/property_mgr.h>
#include <string_utils.h>
#include <tool/tool_manager.h>
#include <view/view.h>

#include <nlohmann/json.hpp>

#include <wx/any.h>

#include <algorithm>
#include <climits>
#include <functional>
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

        // PCB_PROPERTIES_PANEL::filterOutReadOnlyGenChildren(): a generator's read-only children (stitching vias)
        // are left out
        EDA_GROUP* parent = item->GetParentGroup();

        if( parent && parent->AsEdaItem()->Type() == PCB_GENERATOR_T
            && static_cast<PCB_GENERATOR*>( parent->AsEdaItem() )->ChildrenAreReadOnly() )
        {
            continue;
        }

        aItems.push_back( item );
    }

    if( aItems.empty() )
    {
        aError = "These items belong to a generator and cannot be edited here.";
        return false;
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


/// What a property can be: a list of its own for this item, or the one all items share. (KiCad's grid has the first from
/// GetChoices() and the second from its editor for enums, which reads Choices())
wxPGChoices choicesOf( BOARD_ITEM& aItem, const PROPERTY_BASE& aProp )
{
    const wxPGChoices own = aProp.GetChoices( &aItem );
    return own.GetCount() > 0 || !aProp.HasChoices() ? own : aProp.Choices();
}


/// The property's value on @a aItem as JSON, and its type's name; false when there is no telling
bool valueOf( BOARD_ITEM& aItem, PROPERTY_BASE& aProp, json& aValue, std::string& aType, bool& aOptional )
{
    const wxAny any = aItem.Get( &aProp );
    aOptional = false;

    if( bool set = false; aItem.Type() == PCB_FOOTPRINT_T
        && SHAREDCOPPER::VariantAttribute( static_cast<FOOTPRINT&>( aItem ), aProp.Name(), set ) )
    {
        aType = "bool";
        aValue = set;
        return true;
    }

    if( const wxPGChoices choices = choicesOf( aItem, aProp ); choices.GetCount() > 0 )
    {
        int      v = 0;
        wxString label;

        // (one with a name for its value has the name's place in the list)
        if( aProp.TypeHash() == TYPE_HASH( wxString ) )
        {
            v = any.GetAs<wxString>( &label ) ? choices.Index( label ) : wxNOT_FOUND;

            if( v != wxNOT_FOUND )
                v = choices.GetValue( v );
        }
        else if( !any.GetAs<int>( &v ) )
        {
            return false;
        }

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


/// PCB_PROPERTIES_PANEL::valueChanged(): a dimension's Value Mode, and its Value while driving, live in a
/// length constraint on the board. False when @a aName is neither.
bool setDimensionValue( BOARD& aBoard, BOARD_ITEM& aItem, const std::string& aName, const wxAny& aValue,
                        BOARD_COMMIT& aCommit, std::vector<PCB_CONSTRAINT*>& aDriving )
{
    if( BaseType( aItem.Type() ) != PCB_DIMENSION_T )
        return false;

    PCB_DIMENSION_BASE* dim = static_cast<PCB_DIMENSION_BASE*>( &aItem );

    if( aName == "Value Mode" )
    {
        int modeValue = 0;

        if( !aValue.GetAs<int>( &modeValue ) )
            return false;

        const DIM_VALUE_MODE    mode = static_cast<DIM_VALUE_MODE>( modeValue );
        std::optional<int>      length;
        std::optional<wxString> text;

        // Seed from the current display value so a mode switch alone does not move geometry
        if( mode == DIM_VALUE_MODE::DRIVING )
        {
            PCB_CONSTRAINT* existing = FindDimensionLengthConstraint( &aBoard, dim );
            length = existing && existing->GetValue() ? KiROUND( *existing->GetValue() ) : dim->GetMeasuredValue();
        }

        // Arbitrary keeps the measured text until edited
        if( mode == DIM_VALUE_MODE::ARBITRARY && !dim->GetOverrideTextEnabled() )
            text = dim->GetValueText();

        PCB_CONSTRAINT* constraint = SetDimensionValueMode( &aBoard, dim, mode, length, text,
                                                            [&]( BOARD_ITEM* i ) { aCommit.Modify( i ); },
                                                            [&]( BOARD_ITEM* i ) { aCommit.Add( i ); },
                                                            [&]( BOARD_ITEM* i ) { aCommit.Remove( i ); } );

        if( constraint )
            aDriving.push_back( constraint );

        return true;
    }

    if( aName == "Value" && dim->GetValueMode() == DIM_VALUE_MODE::DRIVING )
    {
        wxString text;

        if( !aValue.GetAs<wxString>( &text ) )
            return false;

        const double iu = EDA_UNIT_UTILS::UI::DoubleValueFromString( pcbIUScale, dim->GetUnits(), text );

        if( iu > 0.0 )
        {
            if( PCB_CONSTRAINT* constraint = FindDimensionLengthConstraint( &aBoard, dim ) )
            {
                aCommit.Modify( constraint );
                constraint->SetValue( KiROUND( iu ) );
                aDriving.push_back( constraint );
            }
        }

        return true;
    }

    return false;
}


/// The value as the property takes it; a null any when it does not fit
wxAny anyOf( BOARD_ITEM& aItem, PROPERTY_BASE& aProp, const json& aValue )
{
    wxAny any;

    if( const wxPGChoices choices = choicesOf( aItem, aProp ); choices.GetCount() > 0 )
    {
        // (by its value, or by its name)
        int index = wxNOT_FOUND;

        if( aValue.is_number_integer() )
            index = choices.Index( aValue.get<int>() );
        else if( aValue.is_string() )
            index = choices.Index( wxString::FromUTF8( aValue.get<std::string>() ) );

        if( index == wxNOT_FOUND )
            return any;

        if( aProp.TypeHash() == TYPE_HASH( wxString ) )
            any = choices.GetLabel( index );
        else
            any = choices.GetValue( index );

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


/// The property @a aName of @a aItem if the panel lists it, else nullptr
PROPERTY_BASE* listed( BOARD_ITEM& aItem, const wxString& aName )
{
    PROPERTY_MANAGER& pm = PROPERTY_MANAGER::Instance();
    PROPERTY_BASE*    prop = pm.GetProperty( &aItem, aName );
    const BOARD*      board = aItem.GetBoard();
    const bool        inLibrary = board && board->IsFootprintHolder();

    if( !prop || !pm.IsAvailableFor( TYPE_HASH( aItem ), prop, &aItem ) || prop->IsHiddenFromPropertiesManager()
        || ( inLibrary ? prop->IsHiddenFromLibraryEditors() : prop->IsHiddenFromDesignEditors() ) )
    {
        return nullptr;
    }

    return prop;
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
        PROPERTY_BASE* prop = listed( *item, aName );

        if( !prop )
            return false;

        if( prop->IgnoreValue() )
            continue;

        const wxPGChoices these = choicesOf( *item, *prop );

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


const wxString CUSTOM_PROPERTIES = wxS( "Custom Properties" );
const wxString FIELDS = wxS( "Fields" );


/// PCB_PROPERTIES_PANEL::isKeyEditable(): a custom property, or a field of the front item (a footprint)
/// that is not mandatory nor private, can be renamed and removed
bool isKeyEditable( BOARD_ITEM* aFront, const wxString& aName, const wxString& aGroup )
{
    if( aGroup == CUSTOM_PROPERTIES )
        return true;

    if( aFront->Type() != PCB_FOOTPRINT_T )
        return false;

    PCB_FIELD* field = static_cast<FOOTPRINT*>( aFront )->GetField( aName );
    return field && !field->IsMandatory() && !field->IsPrivate();
}


/// PCB_PROPERTIES_PANEL::isKeyNameInUse(): the front item has a property of that name
bool isKeyNameInUse( BOARD_ITEM* aFront, const wxString& aName )
{
    return PROPERTY_MANAGER::Instance().GetProperty( aFront, aName ) != nullptr;
}

} // namespace


void SHAREDCOPPER::UpdatePropertyLists( const BOARD& aBoard )
{
    updateLists( aBoard );
}


bool SHAREDCOPPER::ItemPropertyValue( BOARD_ITEM& aItem, const wxString& aName, json& aValue )
{
    PROPERTY_BASE* prop = listed( aItem, aName );
    std::string    type;
    bool           optional = false;

    return prop && !prop->IgnoreValue() && !prop->IsIndeterminate( &aItem )
           && valueOf( aItem, *prop, aValue, type, optional );
}


wxString SHAREDCOPPER::ItemPropertyExpression( BOARD_ITEM& aItem, const wxString& aName, bool aSame )
{
    PROPERTY_BASE* prop = listed( aItem, aName );
    std::string    type;
    bool           optional = false;
    json           value;
    wxString       left, right;

    if( !prop || !valueOf( aItem, *prop, value, type, optional ) || value.is_null() )
        return wxEmptyString;

    auto quoted = []( wxString aText )
    {
        aText.Replace( wxS( "'" ), wxS( "\\'" ) );
        return wxS( "'" ) + aText + wxS( "'" );
    };

    // DIALOG_FIND_BY_PROPERTIES::generateExpressionFromProperties(): a property of the item's type, or a footprint's
    // field. (Custom properties are no part of the rules' language)
    if( PROPERTY_MANAGER::Instance().GetProperty( TYPE_HASH( aItem ), aName ) )
    {
        left = aName;
        left.Replace( wxS( " " ), wxS( "_" ) );
        // (the property is the net's code)
        left = wxS( "A." ) + ( left == wxS( "Net" ) ? wxString( wxS( "NetName" ) ) : left );
    }
    else if( prop->Group() == FIELDS )
    {
        left = wxS( "A.getField(" ) + quoted( aName ) + wxS( ")" );
    }
    else
    {
        return wxEmptyString;
    }

    auto number = [&]( double aScale, const wxString& aUnit )
    {
        wxString text = wxString::FromCDouble( value.get<double>() / aScale, 6 );

        while( text.EndsWith( wxS( "0" ) ) )
            text.RemoveLast();

        if( text.EndsWith( wxS( "." ) ) )
            text.RemoveLast();

        return text + aUnit;
    };

    // (KiCad's dialog writes "== true", which its evaluator doesn't know)
    if( type == "bool" )
        return value.get<bool>() == aSame ? left : wxS( "!" ) + left;

    if( type == "enum" )
    {
        const wxPGChoices choices = choicesOf( aItem, *prop );
        const int         index = choices.Index( value.get<int>() );

        if( index == wxNOT_FOUND )
            return wxEmptyString;

        right = quoted( choices.GetLabel( index ) );
    }
    else if( type == "distance" )
        right = number( pcbIUScale.IU_PER_MM, wxS( "mm" ) );
    else if( type == "angle" )
        // (all of its digits: an arc's angle is what its points make it)
        right = wxString::FromUTF8( value.dump() ) + wxS( "deg" );
    else if( type == "time" )
        right = number( pcbIUScale.IU_PER_PS, wxS( "ps" ) );
    else if( value.is_number() )
        right = number( 1, wxEmptyString );
    else
        right = quoted( wxString::FromUTF8( value.get<std::string>() ) );

    return left + ( aSame ? wxS( " == " ) : wxS( " != " ) ) + right;
}


std::string SHAREDCOPPER::BoardItemProperties( int aBoard, const std::string& aKiidsJson )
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

        if( !common( items, name, p ) )
            continue;

        if( ( groupOf[name] == FIELDS || groupOf[name] == CUSTOM_PROPERTIES )
            && isKeyEditable( items.front(), name, groupOf[name] ) )
        {
            p["key"] = true;
        }

        list.push_back( p );
    }

    // The groups with an add button: Fields when it is shown, Custom Properties always
    // (PROPERTIES_PANEL::rebuildProperties() shows it even without members)
    json add = json::array();

    if( std::any_of( list.begin(), list.end(),
                     []( const json& p )
                     {
                         return p["group"] == "Fields";
                     } ) )
    {
        add.push_back( "Fields" );
    }

    add.push_back( "Custom Properties" );

    std::string description = items.size() == 1 ? SHAREDCOPPER::ItemTypeName( *items.front() )
                                                : std::to_string( items.size() ) + " items";
    return json{ { "ok", true }, { "count", items.size() }, { "description", description }, { "properties", list },
                 { "add", add } }
            .dump();
}


std::string SHAREDCOPPER::BoardSetItemProperties( int aBoard, const std::string& aJson )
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

    // A generator, or an item of one: the generator tool's listeners regenerate a generator whose
    // properties change (a tuning pattern's target length, its spacing) and lock a generator with
    // its items, as in pcbnew
    auto inGenerator = []( BOARD_ITEM* aItem )
    {
        EDA_GROUP* group = aItem->GetParentGroup();
        return aItem->Type() == PCB_GENERATOR_T || ( group && group->AsEdaItem()->Type() == PCB_GENERATOR_T );
    };

    if( std::any_of( items.begin(), items.end(), inGenerator ) && !GetGeneratorTool( aBoard ) )
        return err( "the board has no generator tool" );

    std::string                  failed;
    std::vector<PCB_CONSTRAINT*> driving; // the driving lengths this edit sets

    json result = SHAREDCOPPER::PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& aCommit )
            {
                // pcbnew's properties panel sets in a managed commit, which property listeners stage on
                PROPERTY_COMMIT_HANDLER handler( &aCommit );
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
                        if( item->Type() == PCB_PAD_T && parent && !board->IsFootprintHolder() && value.is_number()
                            && ( name == "Position X" || name == "Position Y" ) )
                        {
                            VECTOR2I at = item->GetPosition();
                            VECTOR2I to = at;
                            ( name == "Position X" ? to.x : to.y ) = value.get<int>();
                            parent->Move( to - at );
                            continue;
                        }

                        wxAny any = anyOf( *item, *prop, value );

                        if( setDimensionValue( *board, *item, name, any, aCommit, driving ) )
                            continue;

                        if( value.is_boolean() && item->Type() == PCB_FOOTPRINT_T
                            && SetVariantAttribute( *static_cast<FOOTPRINT*>( item ), prop->Name(), value.get<bool>() ) )
                            continue;

                        if( !item->Set( prop, any ) )
                            failed = "set: property '" + name + "' rejected the value";
                    }
                }

                // The values set are exact: what is constrained to the items follows them
                SolveAfterEdit( board, items, aCommit );
            },
            wxS( "Edit Properties" ),
            [&]( BOARD_COMMIT& aCommit )
            {
                // A driving length is on the board once pushed: the geometry it names follows it
                for( PCB_CONSTRAINT* constraint : driving )
                {
                    ApplyConstraintImmediately( board, constraint, nullptr,
                                                [&]( BOARD_ITEM* aItem )
                                                {
                                                    aCommit.Modify( aItem );
                                                } );
                }
            } );

    if( !failed.empty() )
        return err( failed );

    if( std::string notice = ConstraintNotice( board, items ); !notice.empty() )
        result["notice"] = notice;

    return result.dump();
}


std::string SHAREDCOPPER::BoardItemPropertyKey( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   in = json::parse( aJson, nullptr, false );

    if( !board || !in.is_object() || !in.contains( "name" ) || !in["name"].is_string() )
        return err( "{kiids, action, name, newName?}" );

    std::vector<BOARD_ITEM*> items;
    std::string              error;

    if( !resolve( *board, in.value( "kiids", json::array() ), items, error ) )
        return err( error );

    const std::string action = in.value( "action", "" );
    const wxString    name = wxString::FromUTF8( in["name"].get<std::string>() );
    const wxString    newName = wxString::FromUTF8( in.value( "newName", "" ) );
    BOARD_ITEM*       front = items.front();
    TOOL_MANAGER*     tools = GetToolManager( aBoard );
    KIGFX::VIEW*      view = tools ? tools->GetView() : nullptr;

    std::vector<FOOTPRINT*> footprints;

    for( BOARD_ITEM* item : items )
    {
        if( item->Type() == PCB_FOOTPRINT_T )
            footprints.push_back( static_cast<FOOTPRINT*>( item ) );
    }

    // A new or renamed key, as the panel's label editor takes it (PROPERTIES_PANEL::onLabelEditEnding():
    // an empty or used name drops the new item, or keeps the old name)
    auto checkNewKey = [&]( const wxString& aKey ) -> std::string
    {
        if( aKey.IsEmpty() )
            return "enter a name.";

        if( isKeyNameInUse( front, aKey ) )
            return "'" + utf8( aKey ) + "' is already in use.";

        return "";
    };

    std::function<void( BOARD_COMMIT& )> edit;
    wxString                             message;

    if( action == "addField" )
    {
        // PCB_PROPERTIES_PANEL::addBlankField() and the rename of its placeholder, as one commit: a hidden,
        // empty field on every footprint selected
        if( footprints.empty() )
            return err( "Add Field: no footprint selected." );

        if( std::string e = checkNewKey( name ); !e.empty() )
            return err( "Add Field: " + e );

        for( FOOTPRINT* fp : footprints )
        {
            if( fp->HasField( name ) )
                return err( "Add Field: '" + utf8( name ) + "' is already in use." );
        }

        message = wxS( "Add Field" );
        edit = [&]( BOARD_COMMIT& aCommit )
        {
            for( FOOTPRINT* fp : footprints )
            {
                PCB_FIELD* field = new PCB_FIELD( fp, FIELD_T::USER, name );

                field->SetText( wxEmptyString );
                field->SetVisible( false );

                // Upright in the footprint, as BOARD_NETLIST_UPDATER adds a field: what the file gives back
                // (a field's angle is saved relative to its footprint's), so a copy that loads it agrees
                field->SetPosition( fp->GetPosition() );
                field->Rotate( fp->GetPosition(), fp->GetOrientation() );

                aCommit.Modify( fp, nullptr, RECURSE_MODE::NO_RECURSE );
                fp->Add( field );

                if( view )
                    view->Add( field );
            }
        };
    }
    else if( action == "addCustomProperty" )
    {
        // addBlankCustomProperty() and the rename of its placeholder: an empty custom property on every item
        if( std::string e = checkNewKey( name ); !e.empty() )
            return err( "Add Custom Property: " + e );

        for( BOARD_ITEM* item : items )
        {
            wxString dummy;

            if( item->GetCustomProperty( name, dummy ) )
                return err( "Add Custom Property: '" + utf8( name ) + "' is already in use." );
        }

        message = wxS( "Add Custom Property" );
        edit = [&]( BOARD_COMMIT& aCommit )
        {
            for( BOARD_ITEM* item : items )
            {
                aCommit.Modify( item, nullptr, RECURSE_MODE::NO_RECURSE );
                item->SetCustomProperty( name, wxEmptyString );
            }
        };
    }
    else if( action == "removeField" )
    {
        // removeField(): the field is deleted (the commit's own removal of a field only hides it)
        if( !isKeyEditable( front, name, FIELDS ) )
            return err( "Remove Field: '" + utf8( name ) + "' cannot be removed." );

        message = wxS( "Remove Field" );
        edit = [&]( BOARD_COMMIT& aCommit )
        {
            for( FOOTPRINT* fp : footprints )
            {
                PCB_FIELD* field = fp->GetField( name );

                if( field && !field->IsMandatory() )
                {
                    aCommit.Modify( fp, nullptr, RECURSE_MODE::NO_RECURSE );

                    if( view )
                        view->Remove( field );

                    fp->Remove( field );
                    delete field;
                }
            }
        };
    }
    else if( action == "removeCustomProperty" )
    {
        message = wxS( "Remove Custom Property" );
        edit = [&]( BOARD_COMMIT& aCommit )
        {
            for( BOARD_ITEM* item : items )
            {
                wxString dummy;

                if( item->GetCustomProperty( name, dummy ) )
                {
                    aCommit.Modify( item, nullptr, RECURSE_MODE::NO_RECURSE );
                    item->RemoveCustomProperty( name );
                }
            }
        };
    }
    else if( action == "rename" )
    {
        // onKeyRenamed(): the field of each footprint that has it, else each item's custom property
        PROPERTY_BASE* prop = PROPERTY_MANAGER::Instance().GetProperty( front, name );

        if( !prop || !isKeyEditable( front, name, prop->Group() ) )
            return err( "Rename: '" + utf8( name ) + "' cannot be renamed." );

        if( newName == name )
            return json{ { "ok", true }, { "ops", json::array() } }.dump();

        if( std::string e = checkNewKey( newName ); !e.empty() )
            return err( "Rename: " + e );

        message = wxS( "Rename Property" );
        edit = [&]( BOARD_COMMIT& aCommit )
        {
            for( BOARD_ITEM* item : items )
            {
                if( item->Type() == PCB_FOOTPRINT_T )
                {
                    PCB_FIELD* field = static_cast<FOOTPRINT*>( item )->GetField( name );

                    if( field && !field->IsMandatory() )
                    {
                        aCommit.Modify( item, nullptr, RECURSE_MODE::NO_RECURSE );
                        field->SetName( newName );
                        continue;
                    }
                }

                wxString value;

                if( item->GetCustomProperty( name, value ) )
                {
                    aCommit.Modify( item, nullptr, RECURSE_MODE::NO_RECURSE );
                    item->RemoveCustomProperty( name );
                    item->SetCustomProperty( newName, value );
                }
            }
        };
    }
    else
    {
        return err( "action: addField, addCustomProperty, removeField, removeCustomProperty or rename" );
    }

    return SHAREDCOPPER::PushEdit( aBoard, edit, message ).dump();
}
