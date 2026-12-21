/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the symbol editor's pin table (see sym_pin_table.h). The steps follow DIALOG_LIB_EDIT_PIN_TABLE and its
 * PIN_TABLE_DATA_MODEL. Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 *
 * Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sym_pin_table.h"
#include "sch_tool_state.h"
#include "sym_library.h"
#include "sym_viewer.h"

#include <io/csv.h>
#include <lib_symbol.h>
#include <libeval/numeric_evaluator.h>
#include <pin_numbers.h>
#include <pin_table.h>
#include <pin_type.h>
#include <reporter.h>
#include <sch_pin.h>
#include <symbol_edit_frame.h>
#include <widgets/ui_common.h>

#include <wx/sstream.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <map>
#include <memory>
#include <set>
#include <vector>

using json = nlohmann::json;
using namespace SHAREDCOPPER;
using namespace SHAREDCOPPER::SCH_TOOL;

namespace
{

struct TABLE
{
    int                                      lib = 0;
    KIID                                     symbol = niluuid;
    std::map<KIID, std::unique_ptr<SCH_PIN>> before;             ///< the pins as they were when it opened
    std::vector<std::unique_ptr<SCH_PIN>>    pins;               ///< as the table has them

    // The view: how the rows are made of the pins
    bool                               group = true;             ///< KiCad's default
    int                                column = COL_NUMBER;
    bool                               ascending = true;
    int                                unit = ALL_UNITS;
    int                                bodyStyle = ALL_BODY_STYLES;
    std::set<KIID>                     only;                     ///< empty: all
    std::set<KIID>                     together;                 ///< the dialog's Group Selected Pins
    std::vector<std::vector<SCH_PIN*>> rows;

    LIB_SYMBOL* Symbol() const { return SymLibSymbol( lib, symbol ); }

    SCH_PIN* Pin( const KIID& aId ) const
    {
        for( const std::unique_ptr<SCH_PIN>& pin : pins )
        {
            if( pin->m_Uuid == aId )
                return pin.get();
        }

        return nullptr;
    }
};

std::map<int, std::unique_ptr<TABLE>> g_tables;


json fail( const std::string& aError )
{
    return { { "ok", false }, { "error", aError } };
}


wxString text( const json& aValue )
{
    return aValue.is_string() ? wxString::FromUTF8( aValue.get<std::string>() ) : wxString();
}


std::set<KIID> kiids( const json& aIds )
{
    std::set<KIID> out;

    for( const json& id : aIds )
        out.insert( KIID( text( id ) ) );

    return out;
}


/// PIN_TABLE_DATA_MODEL::RebuildRows()
void rebuildRows( TABLE& t )
{
    t.rows.clear();
    int one = -1;

    for( const std::unique_ptr<SCH_PIN>& pin : t.pins )
    {
        if( t.unit != ALL_UNITS && pin->GetUnit() != ALL_UNITS && pin->GetUnit() != t.unit )
            continue;

        if( t.bodyStyle != ALL_BODY_STYLES && pin->GetBodyStyle() != ALL_BODY_STYLES && pin->GetBodyStyle() != t.bodyStyle )
            continue;

        if( !t.only.empty() && !t.only.count( pin->m_Uuid ) )
            continue;

        const bool together = t.together.count( pin->m_Uuid );
        int        row = together ? one : t.group ? PIN_TABLE::FindRow( t.rows, pin->GetName() ) : -1;

        if( row < 0 )
        {
            row = (int) t.rows.size();
            t.rows.emplace_back();
        }

        if( together )
            one = row;

        t.rows[row].push_back( pin.get() );
    }

    for( std::vector<SCH_PIN*>& row : t.rows )
    {
        std::stable_sort( row.begin(), row.end(),
                          []( SCH_PIN* a, SCH_PIN* b )
                          {
                              return PIN_NUMBERS::Compare( a->GetNumber(), b->GetNumber() ) < 0;
                          } );
    }

    std::stable_sort( t.rows.begin(), t.rows.end(),
                      [&]( const std::vector<SCH_PIN*>& a, const std::vector<SCH_PIN*>& b )
                      {
                          return PIN_TABLE::Compare( a, b, t.column, t.ascending, unitsProvider() );
                      } );
}


json tableJson( TABLE& t )
{
    json rows = json::array();

    for( const std::vector<SCH_PIN*>& row : t.rows )
    {
        json pins = json::array(), cells = json::array();

        for( const SCH_PIN* pin : row )
            pins.push_back( kiidStr( pin->m_Uuid ) );

        for( int col = 0; col < COL_COUNT; ++col )
            cells.push_back( utf8( PIN_TABLE::GetValue( row, col, unitsProvider() ) ) );

        rows.push_back( { { "pins", pins }, { "cells", cells } } );
    }

    // The dialog's updateSummary()
    PIN_NUMBERS numbers;

    for( const std::unique_ptr<SCH_PIN>& pin : t.pins )
    {
        if( pin->GetNumber().Length() )
            numbers.insert( pin->GetNumber() );
    }

    // (For none, KiCad has the word)
    const wxString duplicates = numbers.GetDuplicates();

    return { { "ok", true },
             { "rows", rows },
             { "count", t.pins.size() },
             { "numbers", utf8( numbers.GetSummary() ) },
             { "duplicates", duplicates == _( "none" ) ? std::string() : utf8( duplicates ) } };
}


json columnsJson( const LIB_SYMBOL& aSymbol )
{
    json out = json::array();

    auto labels = []( const wxArrayString& aNames )
    {
        json names = json::array();

        // (The last is a schematic pin's "as in the library")
        for( size_t i = 0; i + 1 < aNames.size(); ++i )
            names.push_back( utf8( aNames[i] ) );

        return names;
    };

    for( int col = 0; col < COL_COUNT; ++col )
    {
        json c = { { "label", utf8( PIN_TABLE::GetColLabel( col ) ) }, { "kind", "text" } };

        switch( col )
        {
        case COL_PIN_COUNT: c["kind"] = "count"; break;
        case COL_NUMBER:
        case COL_NAME: break;
        case COL_TYPE: c["choices"] = labels( PinTypeNames() ); break;
        case COL_SHAPE: c["choices"] = labels( PinShapeNames() ); break;
        case COL_ORIENTATION: c["choices"] = labels( PinOrientationNames() ); break;
        case COL_VISIBLE: c["choices"] = { "1", "0" }; break;

        case COL_UNIT:
            c["choices"] = { utf8( wxGetTranslation( UNITS_ALL ) ) };

            for( int i = 1; aSymbol.IsMultiUnit() && i <= aSymbol.GetUnitCount(); ++i )
                c["choices"].push_back( utf8( aSymbol.GetUnitDisplayName( i, true ) ) );

            break;

        case COL_BODY_STYLE:
            c["choices"] = { utf8( wxGetTranslation( DEMORGAN_ALL ) ) };

            for( int i = 1; aSymbol.IsMultiBodyStyle() && i <= aSymbol.GetBodyStyleCount(); ++i )
                c["choices"].push_back( utf8( aSymbol.GetBodyStyleDescription( i, true ) ) );

            break;

        default: c["kind"] = "length"; break;
        }

        if( c.contains( "choices" ) )
            c["kind"] = "choice";

        out.push_back( c );
    }

    return out;
}


void setView( TABLE& t, const json& in )
{
    t.group = in.value( "group", t.group );
    t.column = std::clamp( in.value( "column", t.column ), 0, (int) COL_COUNT - 1 );
    t.ascending = in.value( "ascending", t.ascending );
    t.unit = in.value( "unit", t.unit );
    t.bodyStyle = in.value( "bodyStyle", t.bodyStyle );

    if( in.contains( "only" ) )
        t.only = kiids( in["only"] );

    t.together = kiids( in.value( "together", json::array() ) );
    rebuildRows( t );
}


/// PIN_TABLE_DATA_MODEL::SetValue(). What's wrong with the value, or "".
std::string setCell( TABLE& t, LIB_SYMBOL& aSymbol, const json& aCell )
{
    const int             col = aCell.value( "column", -1 );
    wxString              value = text( aCell.value( "value", json() ) );
    std::vector<SCH_PIN*> pins;

    for( const json& id : aCell.value( "pins", json::array() ) )
    {
        if( SCH_PIN* pin = id.is_string() ? t.Pin( KIID( text( id ) ) ) : nullptr )
            pins.push_back( pin );
    }

    if( pins.empty() || col <= COL_PIN_COUNT || col >= COL_COUNT )
        return "no such cell";

    if( value == INDETERMINATE_STATE )
        return "";

    if( col == COL_NUMBER_SIZE || col == COL_NAME_SIZE || col == COL_LENGTH || col == COL_POSX || col == COL_POSY )
    {
        NUMERIC_EVALUATOR eval( unitsProvider().GetUserUnits() );

        if( !eval.Process( value ) || eval.Result().IsEmpty() )
            return "That isn't a length.";

        value = eval.Result();
    }

    if( col == COL_NUMBER && ( t.group || !t.together.empty() ) )
    {
        auto row = std::find_if( t.rows.begin(), t.rows.end(),
                                 [&]( const std::vector<SCH_PIN*>& r )
                                 {
                                     return std::find( r.begin(), r.end(), pins.front() ) != r.end();
                                 } );

        PIN_TABLE::SetNumbers( pins, value, aSymbol,
                               [&]( SCH_PIN* aPin )
                               {
                                   t.pins.emplace_back( aPin );
                               },
                               [&]( SCH_PIN* aPin )
                               {
                                   std::erase_if( t.pins, [&]( const auto& p ) { return p.get() == aPin; } );
                               } );

        if( row != t.rows.end() && pins.empty() )
            t.rows.erase( row );
        else if( row != t.rows.end() )
            *row = pins;

        return "";
    }

    WX_STRING_REPORTER reporter;
    PIN_INFO_FORMATTER formatter( unitsProvider(), true, PIN_INFO_FORMATTER::BOOL_FORMAT::ZERO_ONE, reporter );

    for( SCH_PIN* pin : pins )
        formatter.UpdatePin( *pin, value, col, aSymbol );

    return utf8( reporter.GetMessages() );
}


void removePins( TABLE& t, const std::set<KIID>& aIds )
{
    for( std::vector<SCH_PIN*>& row : t.rows )
        std::erase_if( row, [&]( const SCH_PIN* pin ) { return aIds.count( pin->m_Uuid ); } );

    std::erase_if( t.rows, []( const std::vector<SCH_PIN*>& row ) { return row.empty(); } );
    std::erase_if( t.pins, [&]( const std::unique_ptr<SCH_PIN>& pin ) { return aIds.count( pin->m_Uuid ); } );
}


json importPins( TABLE& t, LIB_SYMBOL& aSymbol, const json& in )
{
    std::vector<std::vector<wxString>> data;

    if( !AutoDecodeCSV( text( in.value( "text", json() ) ), data ) )
        return fail( "That isn't a table: expected a CSV or TSV file with column names in its first row." );

    WX_STRING_REPORTER                    reporter;
    std::vector<std::unique_ptr<SCH_PIN>> made = PIN_TABLE::Import( data, aSymbol, unitsProvider(), reporter );

    if( made.empty() )
        return fail( "No pins found: expected column names in the first row, and a pin in each row after it." );

    if( in.value( "replace", false ) )
    {
        // A pin that is there already stays the one it is (for everyone who has it selected, and in the history)
        using KEY = std::tuple<wxString, int, int>;
        std::multimap<KEY, KIID> there;

        for( const std::unique_ptr<SCH_PIN>& pin : t.pins )
            there.insert( { KEY( pin->GetNumber(), pin->GetUnit(), pin->GetBodyStyle() ), pin->m_Uuid } );

        for( const std::unique_ptr<SCH_PIN>& pin : made )
        {
            if( auto it = there.find( KEY( pin->GetNumber(), pin->GetUnit(), pin->GetBodyStyle() ) ); it != there.end() )
            {
                const_cast<KIID&>( pin->m_Uuid ) = it->second;
                there.erase( it );
            }
        }

        t.pins.clear();
    }

    for( std::unique_ptr<SCH_PIN>& pin : made )
        t.pins.push_back( std::move( pin ) );

    t.group = false;
    t.only.clear();
    t.together.clear();
    rebuildRows( t );

    json j = tableJson( t );
    j["group"] = false;

    if( reporter.HasMessage() )
        j["message"] = utf8( reporter.GetMessages() );

    return j;
}


/// What the table changed in a pin since it opened, onto the pin as it is now.
void applyChanges( SCH_PIN& aLive, const SCH_PIN& aBefore, const SCH_PIN& aNow )
{
    if( aNow.GetNumber() != aBefore.GetNumber() )
        aLive.SetNumber( aNow.GetNumber() );

    if( aNow.GetName() != aBefore.GetName() )
        aLive.SetName( aNow.GetName() );

    if( aNow.GetType() != aBefore.GetType() )
        aLive.SetType( aNow.GetType() );

    if( aNow.GetShape() != aBefore.GetShape() )
        aLive.SetShape( aNow.GetShape() );

    if( aNow.GetOrientation() != aBefore.GetOrientation() )
        aLive.SetOrientation( aNow.GetOrientation() );

    if( aNow.GetNumberTextSize() != aBefore.GetNumberTextSize() )
        aLive.SetNumberTextSize( aNow.GetNumberTextSize() );

    if( aNow.GetNameTextSize() != aBefore.GetNameTextSize() )
        aLive.SetNameTextSize( aNow.GetNameTextSize() );

    // (the copy's position already has what ChangeLength() did to it)
    if( aNow.GetLength() != aBefore.GetLength() )
        aLive.SetLength( aNow.GetLength() );

    VECTOR2I pos = aLive.GetPosition();

    if( aNow.GetPosition().x != aBefore.GetPosition().x )
        pos.x = aNow.GetPosition().x;

    if( aNow.GetPosition().y != aBefore.GetPosition().y )
        pos.y = aNow.GetPosition().y;

    if( pos != aLive.GetPosition() )
        aLive.SetPosition( pos );

    if( aNow.IsVisible() != aBefore.IsVisible() )
        aLive.SetVisible( aNow.IsVisible() );

    if( aNow.GetUnit() != aBefore.GetUnit() )
        aLive.SetUnit( aNow.GetUnit() );

    if( aNow.GetBodyStyle() != aBefore.GetBodyStyle() )
        aLive.SetBodyStyle( aNow.GetBodyStyle() );
}


json apply( TABLE& t, LIB_SYMBOL& aSymbol )
{
    SYM_LIB_EDIT edit( t.lib, t.symbol );

    // The view and the tools let go of the pins, which may go
    SymViewerSuspend( t.lib );

    std::map<KIID, SCH_PIN*> live;

    for( SCH_PIN* pin : aSymbol.GetGraphicalPins( ALL_UNITS, ALL_BODY_STYLES ) )
        live[pin->m_Uuid] = pin;

    for( const auto& [id, before] : t.before )
    {
        auto it = live.find( id );

        // (someone else may have deleted it: it stays deleted)
        if( it == live.end() )
            continue;

        if( const SCH_PIN* now = t.Pin( id ) )
            applyChanges( *it->second, *before, *now );
        else
            aSymbol.RemoveDrawItem( it->second );
    }

    for( std::unique_ptr<SCH_PIN>& pin : t.pins )
    {
        if( t.before.count( pin->m_Uuid ) )
            continue;

        pin->SetParent( &aSymbol );
        pin->ClearFlags();
        aSymbol.AddDrawItem( pin.release() );
    }

    json ops = edit.Finish();
    SymViewerResume( t.lib );
    return { { "ok", true }, { "ops", ops } };
}


json open( int aLib, const json& in )
{
    auto t = std::make_unique<TABLE>();
    t->lib = aLib;
    t->symbol = KIID( text( in.value( "kiid", json() ) ) );
    LIB_SYMBOL* symbol = t->Symbol();

    if( !symbol )
        return fail( "no such symbol (deleted?)" );

    if( !symbol->IsRoot() )
        return fail( "a derived symbol's pins are its parent's" );

    for( const SCH_PIN* pin : symbol->GetGraphicalPins( ALL_UNITS, ALL_BODY_STYLES ) )
    {
        for( std::unique_ptr<SCH_PIN>& copy : { std::ref( t->pins.emplace_back() ), std::ref( t->before[pin->m_Uuid] ) } )
        {
            copy = std::make_unique<SCH_PIN>( *pin );
            copy->ClearFlags();
        }
    }

    // In one order in every copy of the document
    std::sort( t->pins.begin(), t->pins.end(),
               []( const auto& a, const auto& b )
               {
                   const int c = PIN_NUMBERS::Compare( a->GetNumber(), b->GetNumber() );
                   return c != 0 ? c < 0 : a->m_Uuid < b->m_Uuid;
               } );

    setView( *t, in );

    json j = tableJson( *t );
    j["columns"] = columnsJson( *symbol );
    g_tables[aLib] = std::move( t );
    return j;
}


json step( int aLib, const json& in )
{
    const std::string op = in.value( "op", "" );

    if( op == "open" )
        return open( aLib, in );

    if( op == "close" )
    {
        g_tables.erase( aLib );
        return { { "ok", true } };
    }

    auto it = g_tables.find( aLib );

    if( it == g_tables.end() )
        return fail( "the pin table isn't open" );

    TABLE&      t = *it->second;
    LIB_SYMBOL* symbol = t.Symbol();

    if( !symbol )
        return fail( "the symbol was deleted" );

    // The symbol may be another object than the last time: every pin's names of units are its parent's
    for( const std::unique_ptr<SCH_PIN>& pin : t.pins )
        pin->SetParent( symbol );

    if( op == "view" )
    {
        setView( t, in );
    }
    else if( op == "set" )
    {
        std::string error;

        for( const json& cell : in.value( "cells", json::array() ) )
        {
            if( std::string e = setCell( t, *symbol, cell ); error.empty() )
                error = e;
        }

        json j = tableJson( t );

        if( !error.empty() )
            j["message"] = error;

        return j;
    }
    else if( op == "add" )
    {
        std::unique_ptr<SCH_PIN> pin = PIN_TABLE::NewPin( *symbol, t.pins.empty() ? nullptr : t.pins.back().get() );
        const std::string        id = kiidStr( pin->m_Uuid );
        t.rows.push_back( { pin.get() } );
        t.pins.push_back( std::move( pin ) );
        json j = tableJson( t );
        j["added"] = id;
        return j;
    }
    else if( op == "remove" )
    {
        removePins( t, kiids( in.value( "pins", json::array() ) ) );
    }
    else if( op == "import" )
    {
        return importPins( t, *symbol, in );
    }
    else if( op == "export" )
    {
        std::vector<SCH_PIN*> pins;

        if( in.value( "shown", false ) )
        {
            for( const std::vector<SCH_PIN*>& row : t.rows )
                pins.insert( pins.end(), row.begin(), row.end() );
        }
        else
        {
            for( const std::unique_ptr<SCH_PIN>& pin : t.pins )
                pins.push_back( pin.get() );
        }

        wxStringOutputStream out;
        CSV_WRITER           writer( out );
        writer.WriteLines( PIN_TABLE::Export( pins, unitsProvider() ) );
        json j = tableJson( t );
        j["csv"] = utf8( out.GetString() );
        return j;
    }
    else if( op == "apply" )
    {
        json j = apply( t, *symbol );
        g_tables.erase( aLib );
        return j;
    }
    else
    {
        return fail( "no such step" );
    }

    return tableJson( t );
}

} // namespace


std::string SHAREDCOPPER::SymPinTable( int aLib, const std::string& aJson )
{
    json in = json::parse( aJson, nullptr, false );
    return ( in.is_object() ? step( aLib, in ) : fail( "a step is a JSON object" ) ).dump();
}


void SHAREDCOPPER::SymPinTableForget( int aLib )
{
    g_tables.erase( aLib );
}
