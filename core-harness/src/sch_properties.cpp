/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: eeschema's properties of a schematic item (see sch_properties.h). The list is KiCad's
 * property system as its Properties panel reads it (PROPERTIES_PANEL::rebuildProperties: the
 * properties of the item's type that are available for it and not hidden from the panel). Field
 * edits follow the symbol properties dialog (DIALOG_SYMBOL_PROPERTIES): a new field is a user field
 * at the symbol's position, hidden fields keep their place. Compiled against eeschema's headers only.
 */

#include "sch_properties.h"
#include "sch_collab.h"
#include "sch_tool_state.h"
#include "schematic.h"

#include <base_units.h>
#include <geometry/eda_angle.h>
#include <lib_id.h>
#include <lib_symbol.h>
#include <properties/property.h>
#include <properties/property_mgr.h>
#include <sch_commit.h>
#include <sch_field.h>
#include <sch_item.h>
#include <sch_pin.h>
#include <sch_screen.h>
#include <sch_sheet.h>
#include <sch_sheet_pin.h>
#include <sch_symbol.h>
#include <schematic.h>
#include <string_utils.h>
#include <units_provider.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <climits>
#include <set>
#include <tuple>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


std::string err( const std::string& aMsg )
{
    return json{ { "ok", false }, { "error", aMsg } }.dump();
}


/// What a footprint for @a aSymbol is picked by, as KiCad's footprint chooser has it from the field's editor
/// (GRID_CELL_FPID_EDITOR): its footprint filters, and how many pins it has over all its units (pins of one number are
/// one, and a stacked pin is as many as it stands for). And where it is in the libraries.
json librarySymbol( const SCH_SYMBOL& aSymbol )
{
    json j = { { "lib", utf8( aSymbol.GetLibId().GetUniStringLibNickname() ) },
               { "name", utf8( UnescapeString( aSymbol.GetLibId().GetUniStringLibItemName() ) ) },
               { "filters", json::array() },
               { "pins", 0 } };

    if( const std::unique_ptr<LIB_SYMBOL>& lib = aSymbol.GetLibSymbolRef() )
    {
        for( const wxString& filter : lib->GetFPFilters() )
            j["filters"].push_back( utf8( filter ) );

        std::set<wxString> numbers;

        for( SCH_PIN* pin : lib->GetGraphicalPins( 0, 1 ) )
        {
            bool valid = false;

            for( const wxString& number : pin->GetStackedPinNumbers( &valid ) )
                numbers.insert( number );
        }

        j["pins"] = numbers.size();
    }

    return j;
}


/// The item an inspector shows for @a aItem: a field or pin is shown with its symbol or sheet (the
/// op is the parent's, as KiCad's undo), a sheet pin with its sheet.
SCH_ITEM* inspected( SCH_ITEM* aItem )
{
    if( ( aItem->Type() == SCH_FIELD_T || aItem->Type() == SCH_PIN_T || aItem->Type() == SCH_SHEET_PIN_T )
        && aItem->GetParent() && dynamic_cast<SCH_ITEM*>( aItem->GetParent() ) )
    {
        return static_cast<SCH_ITEM*>( aItem->GetParent() );
    }

    return aItem;
}


/// Whether a symbol joins the nets of its pins into a net chain (a two-pin part does by itself).
const char* const PASSTHROUGH = "Passthrough";

const std::vector<std::pair<SCH_SYMBOL::PASSTHROUGH_MODE, std::string>> PASSTHROUGH_MODES = {
    { SCH_SYMBOL::PASSTHROUGH_MODE::DEFAULT, "Default" },
    { SCH_SYMBOL::PASSTHROUGH_MODE::BLOCK, "Block" },
    { SCH_SYMBOL::PASSTHROUGH_MODE::FORCE, "Force" }
};


json propertyJson( SCH_ITEM* aItem, PROPERTY_BASE* aProp )
{
    json  p;
    wxAny any = aItem->Get( aProp );
    p["name"] = utf8( aProp->Name() );
    p["group"] = utf8( aProp->Group() );
    p["writeable"] = aProp->Writeable( aItem );

    if( aProp->HasChoices() )
    {
        // An enum's own, or the ones this item has (its units, the fonts), which a text property takes by name
        wxPGChoices choices = aProp->Choices();
        const bool  itsOwn = choices.GetCount() == 0;
        const bool  byName = aProp->TypeHash() == TYPE_HASH( wxString );

        if( itsOwn )
            choices = aProp->GetChoices( aItem );

        p["type"] = "enum";
        p["choices"] = json::array();

        for( unsigned i = 0; i < choices.GetCount(); ++i )
        {
            const std::string label = utf8( choices.GetLabel( i ) );
            p["choices"].push_back( { { "label", label }, { "value", byName ? json( label ) : json( choices.GetValue( i ) ) } } );
        }

        wxString label;
        int      number = 0;

        if( itsOwn && !byName && any.GetAs<int>( &number ) )
        {
            if( const int i = choices.Index( number ); i != wxNOT_FOUND )
                label = choices.GetLabel( i );
        }
        else
        {
            any.GetAs<wxString>( &label );
        }

        p["value"] = utf8( label );
        return p;
    }

    size_t type = aProp->TypeHash();

    if( type == TYPE_HASH( bool ) )
    {
        p["type"] = "bool";
        p["value"] = any.As<bool>();
    }
    else if( type == TYPE_HASH( int ) || type == TYPE_HASH( long ) || type == TYPE_HASH( long long ) )
    {
        long long v = 0;
        any.GetAs<long long>( &v );
        bool distance = aProp->Display() == PT_SIZE || aProp->Display() == PT_COORD;
        p["type"] = distance ? "distance" : "int";
        p["value"] = distance ? (double) v * 100 : (double) v;
    }
    else if( type == TYPE_HASH( double ) )
    {
        double v = 0;
        any.GetAs<double>( &v );
        const bool distance = aProp->Display() == PT_SIZE || aProp->Display() == PT_COORD;
        p["type"] = distance ? "distance" : "double";
        p["value"] = distance ? v * 100 : v;
    }
    else if( type == TYPE_HASH( EDA_ANGLE ) )
    {
        EDA_ANGLE a;

        if( any.GetAs<EDA_ANGLE>( &a ) )
            p["value"] = a.AsDegrees();

        p["type"] = "angle";
    }
    else
    {
        wxString s;

        if( !any.GetAs<wxString>( &s ) )
            return json();

        p["type"] = "string";
        p["value"] = utf8( s );
    }

    return p;
}

} // namespace


json SHAREDCOPPER::SchPropertiesOf( SCH_ITEM* aItem, bool aInLibrary )
{
    PROPERTY_MANAGER& pm = PROPERTY_MANAGER::Instance();
    json              j;

    j["class"] = utf8( aItem->GetClass() );
    j["description"] = describeItem( *aItem, true );
    j["properties"] = json::array();

    // In the panel's order: KiCad's group display order, then each property's display order (the
    // property list itself comes from a hash map, whose order differs between builds)
    TYPE_ID                              type = TYPE_HASH( *aItem );
    const std::map<PROPERTY_BASE*, int>& displayOrder = pm.GetDisplayOrder( type );
    const std::vector<wxString>&         groupOrder = pm.GetGroupDisplayOrder( type );
    std::vector<PROPERTY_BASE*>          props;

    // (A table's cell is a text and a shape, and gets what both have twice)
    std::set<wxString> names;
    const bool         closed = closedOutline( *aItem );

    for( PROPERTY_BASE* prop : pm.GetProperties( type ) )
    {
        // (A closed outline has no ends for arrowheads)
        if( closed && ( prop->Name().StartsWith( wxS( "Start " ) ) || prop->Name().StartsWith( wxS( "End " ) ) ) )
            continue;

        if( prop->IsHiddenFromPropertiesManager() || !prop->Available( aItem ) )
            continue;

        if( aInLibrary ? prop->IsHiddenFromLibraryEditors() : prop->IsHiddenFromDesignEditors() )
            continue;

        if( names.insert( prop->Name() ).second )
            props.push_back( prop );
    }

    auto rank = [&]( PROPERTY_BASE* p )
    {
        auto g = std::find( groupOrder.begin(), groupOrder.end(), p->Group() );
        auto d = displayOrder.find( p );
        return std::make_tuple( (int) ( g - groupOrder.begin() ), d == displayOrder.end() ? INT_MAX : d->second,
                                std::string( p->Name().utf8_str() ) );
    };

    std::sort( props.begin(), props.end(),
               [&]( PROPERTY_BASE* a, PROPERTY_BASE* b )
               {
                   return rank( a ) < rank( b );
               } );

    for( PROPERTY_BASE* prop : props )
    {
        json p = propertyJson( aItem, prop );

        if( !p.is_null() )
            j["properties"].push_back( p );
    }

    // DIALOG_SYMBOL_PROPERTIES' choice, which KiCad's own properties leave out
    if( const SCH_SYMBOL* symbol = aInLibrary ? nullptr : dynamic_cast<const SCH_SYMBOL*>( aItem ) )
    {
        json p = { { "name", PASSTHROUGH }, { "group", "Attributes" }, { "writeable", true }, { "type", "enum" } };

        for( const auto& [mode, label] : PASSTHROUGH_MODES )
        {
            p["choices"].push_back( { { "label", label }, { "value", label } } );

            if( mode == symbol->GetPassthroughMode() )
                p["value"] = label;
        }

        j["properties"].push_back( p );
    }

    return j;
}


std::string SHAREDCOPPER::SchSetProperties( SCH_ITEM* aItem, const json& aValues )
{
    PROPERTY_MANAGER& pm = PROPERTY_MANAGER::Instance();

    for( const auto& [name, value] : aValues.items() )
    {
        if( SCH_SYMBOL* symbol = name == PASSTHROUGH ? dynamic_cast<SCH_SYMBOL*>( aItem ) : nullptr )
        {
            const auto mode = std::ranges::find_if( PASSTHROUGH_MODES, [&]( const auto& m ) { return value == m.second; } );

            if( mode == PASSTHROUGH_MODES.end() )
                return "property '" + name + "' rejected the value";

            symbol->SetPassthroughMode( mode->first );
            continue;
        }

        PROPERTY_BASE* prop = pm.GetProperty( aItem, wxString::FromUTF8( name ) );

        if( !prop || !prop->Writeable( aItem ) )
            return "no writeable property '" + name + "'";

        wxAny any;

        if( value.is_string() )
            any = wxString::FromUTF8( value.get<std::string>() );
        else if( value.is_boolean() )
            any = value.get<bool>();
        else if( value.is_number_integer() )
            any = value.get<int>();
        else if( value.is_number() )
            any = value.get<double>();

        if( any.IsNull() || !aItem->Set( prop, any ) )
            return "property '" + name + "' rejected the value";
    }

    return "";
}


std::string SHAREDCOPPER::SchItemProperties( int aSch, const std::string& aKiid )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return err( "bad schematic handle" );

    SCH_SHEET_PATH path;
    SCH_ITEM*      found = sch->ResolveItem( KIID( wxString::FromUTF8( aKiid ) ), &path, true );

    if( !found )
        return err( "no item " + aKiid );

    SCH_ITEM* item = inspected( found );
    json      j = SchPropertiesOf( item );

    j["ok"] = true;
    j["kiid"] = utf8( item->m_Uuid.AsString() );

    // A symbol's pin: its function and the alternates its library pin offers (the pin's context menu,
    // ALT_PIN_FUNCTION_MENU: the pin's own name first, then the alternates by name)
    if( SCH_PIN* pin = dynamic_cast<SCH_PIN*>( found ); pin && dynamic_cast<SCH_SYMBOL*>( item ) )
    {
        SCH_PIN* libPin = pin->GetLibPin();
        json     alts = json::array();

        if( libPin )
        {
            alts.push_back( utf8( libPin->GetName() ) );

            for( const auto& [name, definition] : libPin->GetAlternates() )
            {
                if( name != libPin->GetName() )
                    alts.push_back( utf8( name ) );
            }
        }

        wxString alt = pin->GetAlt();

        if( libPin && alt == libPin->GetName() )
            alt.clear();

        j["pin"] = { { "kiid", utf8( pin->m_Uuid.AsString() ) },
                     { "number", utf8( pin->GetNumber() ) },
                     { "name", utf8( libPin ? libPin->GetName() : pin->GetName() ) },
                     { "alt", utf8( alt ) },
                     { "functions", alts } };
    }

    std::vector<SCH_FIELD>* fields = nullptr;

    if( SCH_SYMBOL* symbol = dynamic_cast<SCH_SYMBOL*>( item ) )
    {
        fields = &symbol->GetFields();
        j["symbol"] = librarySymbol( *symbol );
    }
    else if( SCH_SHEET* sheet = dynamic_cast<SCH_SHEET*>( item ) )
    {
        fields = &sheet->GetFields();
    }

    if( fields )
    {
        j["fields"] = json::array();

        for( const SCH_FIELD& f : *fields )
        {
            j["fields"].push_back( { { "name", utf8( f.GetName() ) },
                                     { "text", utf8( f.GetText() ) },
                                     { "visible", f.IsVisible() },
                                     { "mandatory", f.IsMandatory() } } );
        }
    }

    return j.dump();
}


std::string SHAREDCOPPER::SchEditSetField( int aSch, const std::string& aKiid, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch || !SchToolManager( aSch ) )
        return err( "bad schematic handle" );

    json in = json::parse( aJson, nullptr, false );

    if( !in.is_object() || !in.contains( "name" ) )
        return err( "field: {name, text?, visible?}" );

    SCH_SHEET_PATH path;
    SCH_ITEM*      found = sch->ResolveItem( KIID( wxString::FromUTF8( aKiid ) ), &path, true );

    if( !found )
        return err( "no item " + aKiid );

    SCH_ITEM*   item = inspected( found );
    SCH_SYMBOL* symbol = dynamic_cast<SCH_SYMBOL*>( item );
    SCH_SHEET*  sheet = dynamic_cast<SCH_SHEET*>( item );

    if( !symbol && !sheet )
        return err( "fields belong to symbols and sheets" );

    wxString name = wxString::FromUTF8( in.value( "name", "" ) );

    if( name.IsEmpty() )
        return err( "a field needs a name" );

    // The sheet path the item is on (a symbol in a shared sheet file: its file's screen)
    SCH_SCREEN* screen = path.LastScreen();

    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
    commit->Modify( item, screen );

    SCH_FIELD* field = symbol ? symbol->GetField( name ) : sheet->GetField( name );

    if( !field )
    {
        // A user field at the item's position, hidden as the dialog's new rows start
        SCH_FIELD added( item, FIELD_T::USER, name );
        added.SetPosition( item->GetPosition() );
        added.SetVisible( false );
        field = symbol ? symbol->AddField( added ) : sheet->AddField( added );
    }

    if( in.contains( "text" ) && in["text"].is_string() )
    {
        wxString text = wxString::FromUTF8( in["text"].get<std::string>() );

        // The Reference field of a symbol is per sheet path (its instance), as the dialog sets it
        if( symbol && field->GetId() == FIELD_T::REFERENCE )
            symbol->SetRef( &path, text );
        else
            field->SetText( text );
    }

    if( in.contains( "visible" ) && in["visible"].is_boolean() )
        field->SetVisible( in["visible"].get<bool>() );

    json ops = SchPushCaptured( aSch, *commit, wxS( "Edit Field" ) );
    return json{ { "ok", true }, { "ops", ops } }.dump();
}
