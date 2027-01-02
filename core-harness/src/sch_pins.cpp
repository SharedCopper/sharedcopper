/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper's pin planner on the schematic: see sch_pins.h.
 */

#include "sch_pins.h"
#include "sch_parts.h"
#include "sch_swap.h"
#include "schematic.h"

#include <connectivity/conn_facade.h>
#include <sch_field.h>

#include <nlohmann/json.hpp>

#include <map>
#include <set>

using json = nlohmann::json;
using namespace SHAREDCOPPER::SCH_PARTS;

namespace
{

std::string utf8( const wxString& aText )
{
    return aText.ToStdString( wxConvUTF8 );
}


std::string failed( const std::string& aError )
{
    return json{ { "ok", false }, { "error", aError } }.dump();
}


/// A pin's net, or nothing where the pin is all there is on it.
std::string netOf( const SCHEMATIC& aSch, const SCH_PIN* aPin, const SCH_SHEET_PATH& aPath )
{
    const auto        connection = aSch.Connectivity().Connection( aPin->m_Uuid, aPath.PathRef() );
    const std::string net = connection ? utf8( connection->Name() ) : std::string();
    return net.starts_with( "unconnected-(" ) ? std::string() : net;
}

} // namespace


std::string SHAREDCOPPER::SchParts( int aSch )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return failed( "bad schematic handle" );

    json out = json::array();

    for( const auto& [ref, units] : partsOf( *sch ) )
    {
        const PLACED& first = units.front();
        json          uuids = json::array();

        for( const PLACED& unit : units )
            uuids.push_back( utf8( unit.symbol->m_Uuid.AsString() ) );

        out.push_back( { { "ref", utf8( ref ) },
                         { "value", utf8( first.symbol->GetValue( &first.path, RESOLVED ) ) },
                         { "symbol", utf8( first.symbol->GetLibId().GetUniStringLibItemName() ) },
                         { "uuids", uuids } } );
    }

    return json{ { "ok", true }, { "parts", out } }.dump();
}


std::string SHAREDCOPPER::SchPartPins( int aSch, const std::string& aRef, const std::string& aField )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return failed( "bad schematic handle" );

    const auto parts = partsOf( *sch );
    const auto part = parts.find( wxString::FromUTF8( aRef ) );

    if( part == parts.end() )
        return failed( aRef + " is no longer on the schematic" );

    std::map<std::string, json> pins; // (a pin of every unit is met once per unit)
    std::set<std::string>       texts;
    std::string                 problem;

    for( const PLACED& unit : part->second )
    {
        if( const SCH_FIELD* field = unit.symbol->GetField( wxString::FromUTF8( aField ) ) )
            texts.insert( utf8( field->GetText() ) );

        if( problem.empty() )
            problem = sharedBy( *sch, *unit.symbol );

        for( const SCH_PIN* pin : unit.symbol->GetPins( &unit.path ) )
        {
            const std::string number = utf8( padOf( pin, unit.path ) );
            json              alternates = json::array();

            for( const auto& [name, alternate] : pin->GetAlternates() )
                alternates.push_back( utf8( name ) );

            if( const auto there = pins.find( number ); there == pins.end() || there->second["net"] == "" )
            {
                pins[number] = { { "number", number },
                                 { "unit", unit.Unit() },
                                 { "name", utf8( pin->GetBaseName() ) },
                                 { "alt", utf8( pin->GetAlt() ) },
                                 { "alternates", alternates },
                                 { "net", netOf( *sch, pin, unit.path ) } };
            }
        }
    }

    texts.erase( "" );

    if( problem.empty() && texts.size() > 1 )
        problem = "its units have different \"" + aField + "\" fields";

    json list = json::array();

    for( const auto& [number, pin] : pins )
        list.push_back( pin );

    return json{ { "ok", true },
                 { "ref", aRef },
                 { "field", texts.empty() ? std::string() : *texts.begin() },
                 { "problem", problem },
                 { "pins", list } }
            .dump();
}


std::string SHAREDCOPPER::SchPlanPins( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    const json in = json::parse( aJson, nullptr, false );

    if( !sch )
        return failed( "bad schematic handle" );

    try
    {
        const std::string ref = in.at( "ref" ).get<std::string>();
        const auto        alts = in.at( "alts" ).get<std::map<std::string, std::string>>();
        const wxString    fieldName = wxString::FromUTF8( in.at( "field" ).at( "name" ).get<std::string>() );
        const wxString    fieldText = wxString::FromUTF8( in.at( "field" ).at( "text" ).get<std::string>() );
        const auto        parts = partsOf( *sch );
        const auto        part = parts.find( wxString::FromUTF8( ref ) );

        if( part == parts.end() )
            return failed( ref + " is no longer on the schematic" );

        // Everything that can be wrong, before anything changes
        struct PIN
        {
            int         unit;
            std::string unfit;
        };

        std::map<std::string, PIN> pins;

        for( const PLACED& unit : part->second )
        {
            for( const SCH_PIN* pin : unit.symbol->GetPins( &unit.path ) )
            {
                const std::string number = utf8( padOf( pin, unit.path ) );
                const auto        alt = alts.find( number );
                pins[number] = { unit.Unit(), unfit( unit.symbol, pin ) };

                if( alt != alts.end() && !alt->second.empty()
                    && !pin->GetAlternates().contains( wxString::FromUTF8( alt->second ) ) )
                {
                    return failed( "pin " + number + " of " + ref + " has no function " + alt->second );
                }
            }
        }

        auto pinAt = [&]( const std::string& aNumber ) -> const PIN*
        {
            const auto it = pins.find( aNumber );
            return it == pins.end() ? nullptr : &it->second;
        };

        for( const auto& [number, alt] : alts )
        {
            if( !pinAt( number ) )
                return failed( ref + " has no pin " + number + " on the schematic any more" );
        }

        json moves = json::array();

        for( const json& move : in.at( "moves" ) )
        {
            const std::string numbers[] = { move.at( "from" ).get<std::string>(), move.at( "to" ).get<std::string>() };

            for( const std::string& number : numbers )
            {
                const PIN* pin = pinAt( number );

                if( !pin )
                    return failed( ref + " has no pin " + number + " on the schematic any more" );

                if( !pin->unfit.empty() )
                    return failed( "pin " + number + " of " + ref + " " + pin->unfit );
            }

            if( pinAt( numbers[0] )->unit != pinAt( numbers[1] )->unit )
                return failed( "pins " + numbers[0] + " and " + numbers[1] + " are on different units of " + ref );

            moves.push_back( { { "from", json::array( { numbers[0] } ) }, { "to", json::array( { numbers[1] } ) } } );
        }

        SCH_PART_EDIT edit;
        edit.part = wxString::FromUTF8( ref );
        edit.message = wxS( "Plan Pins" );
        edit.edit = [&]( SCH_SYMBOL& aSymbol, const SCH_SHEET_PATH& aPath )
        {
            for( SCH_PIN* pin : aSymbol.GetPins( &aPath ) )
            {
                if( const auto alt = alts.find( utf8( padOf( pin, aPath ) ) ); alt != alts.end() )
                    pin->SetAlt( wxString::FromUTF8( alt->second ) );
            }

            SCH_FIELD* field = aSymbol.GetField( fieldName );

            if( fieldText.IsEmpty() )
            {
                if( field )
                    aSymbol.RemoveField( fieldName );

                return;
            }

            if( !field )
            {
                // Hidden, at the symbol, as a field added in its properties
                SCH_FIELD added( &aSymbol, FIELD_T::USER, fieldName );
                added.SetPosition( aSymbol.GetPosition() );
                added.SetVisible( false );
                field = aSymbol.AddField( added );
            }

            field->SetText( fieldText );
        };

        json swapped = json::array();

        if( !moves.empty() )
            swapped.push_back( { { "part", ref }, { "kind", "pins" }, { "moves", moves } } );

        return SchFollowSwaps( aSch, swapped, &edit ).dump();
    }
    catch( const json::exception& e )
    {
        return failed( std::string( "not a plan: " ) + e.what() );
    }
}
