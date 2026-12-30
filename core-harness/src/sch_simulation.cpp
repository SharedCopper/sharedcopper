/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the open schematic's circuit for a simulator (sch_simulation.h).
 */

#include "sch_simulation.h"

#include "headless_app.h"
#include "report_collector.h"
#include "sch_model_files.h"
#include "sch_netlist.h"
#include "schematic.h"

#include <common.h>
#include <embedded_files.h>
#include <project.h>
#include <richio.h>
#include <sch_line.h>
#include <sch_pin.h>
#include <sch_screen.h>
#include <sch_sheet_path.h>
#include <sch_symbol.h>
#include <schematic.h>
#include <schematic_settings.h>
#include <sim/sim_library.h>
#include <sim/sim_model.h>
#include <sim/spice_circuit_model.h>
#include <sim/spice_generator.h>
#include <sim/spice_settings.h>

#include <nlohmann/json.hpp>
#include <wx/filename.h>

#include <cmath>
#include <map>

using json = nlohmann::json;
using namespace SHAREDCOPPER;

namespace
{
std::string utf8( const wxString& aText )
{
    return aText.ToStdString( wxConvUTF8 );
}


json errorReply( const std::string& aWhy )
{
    return { { "ok", false }, { "error", aWhy } };
}


/// The libraries that the symbols' models are in, before the netlist is made: KiCad leaves out a symbol whose library
/// isn't there.
void needLibraries( SCHEMATIC& aSch, MODEL_FILES& aFiles )
{
    const wxString variant = aSch.GetCurrentVariant();

    for( const SCH_SHEET_PATH& sheet : aSch.Hierarchy() )
    {
        for( SCH_ITEM* item : sheet.LastScreen()->Items().OfType( SCH_SYMBOL_T ) )
        {
            const SCH_SYMBOL& symbol = static_cast<const SCH_SYMBOL&>( *item );
            const SCH_FIELD*  field = symbol.GetField( SIM_LIBRARY::LIBRARY_FIELD );

            if( !field || symbol.ResolveExcludedFromSim( &sheet, variant ) )
                continue;

            const wxString name =
                    ExpandEnvVarSubstitutions( field->GetShownText( &sheet, FOR_NETNAME, variant ), &aSch.Project() );

            // (One that is in the schematic itself needs no file)
            if( !name.IsEmpty() && !name.StartsWith( FILEEXT::KiCadUriPrefix ) )
                aFiles.Need( utf8( name ), aFiles.Directory() );
        }
    }
}


/// What of @a aItem can be tuned, as TUNER_SLIDER has it; null for nothing.
json tunerOf( const SPICE_ITEM& aItem )
{
    const SIM_MODEL::PARAM* param = aItem.model->GetTunerParam();
    std::string             command = aItem.model->SpiceGenerator().TunerCommand( aItem, 0 );

    if( !param || !command.ends_with( "=0" ) )
        return nullptr;

    command.pop_back();

    const bool wiper = aItem.model->GetType() == SIM_MODEL::TYPE::R_POT;
    double     value = SimulatedNumber( param->value );

    if( std::isnan( value ) )
    {
        // (An expression can't be turned)
        if( !wiper )
            return nullptr;

        value = 0.5;
    }

    json tuner{ { "param", param->info.name },
                { "label", param->info.description.empty() ? param->info.name : param->info.description },
                { "unit", param->info.unit },
                { "value", value },
                { "command", command } };

    if( wiper )
        tuner["range"] = { 0, 1 };

    return tuner;
}


json itemsOf( const SPICE_CIRCUIT_MODEL& aCircuit )
{
    json items = json::array();

    for( const SPICE_ITEM& item : aCircuit.GetItems() )
    {
        if( !item.model || !item.model->IsEnabled() )
            continue;

        const SPICE_GENERATOR&         generator = item.model->SpiceGenerator();
        const std::vector<std::string> currents = generator.CurrentNames( item );
        json                           pins = json::array();

        for( size_t ii = 0; ii < item.pinNumbers.size() && ii < item.pinNetNames.size(); ii++ )
        {
            json pin{ { "number", item.pinNumbers[ii] }, { "node", item.pinNetNames[ii] } };

            // As SCH_EDITOR_CONTROL::SimProbe() finds it
            if( currents.size() == 1 )
                pin["current"] = currents[0];

            for( int jj = 0; jj < item.model->GetPinCount(); jj++ )
            {
                if( item.model->GetPin( jj ).symbolPinNumber != item.pinNumbers[ii] )
                    continue;

                pin["position"] = jj;

                if( currents.size() > 1 && jj < (int) currents.size() )
                    pin["current"] = currents[jj];
            }

            pins.push_back( std::move( pin ) );
        }

        json entry{ { "reference", item.refName },
                    { "name", generator.ItemName( item ) },
                    { "type", item.model->GetTypeInfo().description },
                    { "pins", std::move( pins ) } };

        if( json tuner = tunerOf( item ); !tuner.empty() )
            entry["tuner"] = std::move( tuner );

        items.push_back( std::move( entry ) );
    }

    return items;
}


/// KiCad's nets, with the name that each has in the netlist
json netsOf( int aSch )
{
    json nets = json::array();

    for( const json& net : json::parse( SchNets( aSch ) ) )
    {
        const std::string name = net["name"];
        wxString          node = wxString::FromUTF8( name );

        if( node.IsEmpty() )
            continue;

        NETLIST_EXPORTER_SPICE::ConvertToSpiceMarkup( &node );
        nets.push_back( { { "name", name }, { "node", utf8( node ) } } );
    }

    return nets;
}


/// Where a value of the circuit can be written on the sheets: for each net on a sheet, the middle of its longest wire
/// there, or else one of its pins; and each pin.
json placesOf( SCHEMATIC& aSch )
{
    constexpr double NM_PER_IU = 100.0;
    json             places = json::array();

    for( const SCH_SHEET_PATH& sheet : aSch.Hierarchy() )
    {
        struct PLACE
        {
            double   length;
            VECTOR2I at;
        };

        std::map<wxString, PLACE> nets;
        const std::string         path = utf8( sheet.Path().AsString() );

        const auto offer = [&]( const std::optional<wxString>& aNet, double aLength, const VECTOR2I& aAt )
        {
            if( !aNet || aNet->IsEmpty() )
                return;

            const auto [it, added] = nets.try_emplace( *aNet, PLACE{ aLength, aAt } );

            if( !added && aLength > it->second.length )
                it->second = { aLength, aAt };
        };

        const auto add = [&]( json aWhat, const VECTOR2I& aAt )
        {
            aWhat["sheet"] = path;
            aWhat["at"] = { aAt.x * NM_PER_IU, aAt.y * NM_PER_IU };
            places.push_back( std::move( aWhat ) );
        };

        for( SCH_ITEM* item : sheet.LastScreen()->Items() )
        {
            if( item->Type() == SCH_LINE_T )
            {
                const SCH_LINE& line = static_cast<const SCH_LINE&>( *item );

                if( line.IsWire() )
                    offer( line.GetConnectionName( &sheet ), line.GetLength(), line.GetMidPoint() );
            }
            else if( item->Type() == SCH_SYMBOL_T )
            {
                SCH_SYMBOL& symbol = static_cast<SCH_SYMBOL&>( *item );
                const bool  power = symbol.GetLibSymbolRef() && symbol.GetLibSymbolRef()->IsPower();

                for( SCH_PIN* pin : symbol.GetPins( &sheet ) )
                {
                    offer( pin->GetConnectionName( &sheet ), 0, pin->GetPosition() );

                    if( !power )
                    {
                        add( { { "reference", utf8( symbol.GetRef( &sheet, false ) ) },
                               { "pin", utf8( pin->GetShownNumber() ) } },
                             pin->GetPosition() );
                    }
                }
            }
        }

        for( const auto& [net, place] : nets )
            add( { { "net", utf8( net ) } }, place.at );
    }

    return places;
}
} // namespace


const char* SHAREDCOPPER::SchSimulationCompatibility( const SCHEMATIC& aSch )
{
    const NGSPICE_SETTINGS* settings = aSch.Settings().m_NgspiceSettings.get();

    switch( settings ? settings->GetCompatibilityMode() : NGSPICE_COMPATIBILITY_MODE::USER_CONFIG )
    {
    case NGSPICE_COMPATIBILITY_MODE::NGSPICE:   return "ngspice";
    case NGSPICE_COMPATIBILITY_MODE::PSPICE:    return "pspice";
    case NGSPICE_COMPATIBILITY_MODE::LTSPICE:   return "ltspice";
    case NGSPICE_COMPATIBILITY_MODE::LT_PSPICE: return "ltpspice";
    case NGSPICE_COMPATIBILITY_MODE::HSPICE:    return "hspice";
    default:                                    return "user";
    }
}


std::string SHAREDCOPPER::SchSimulationCircuit( int aSch, const std::string& aOptionsJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch || !SchProject( aSch ) )
        return errorReply( "bad schematic handle" ).dump();

    const json  options = json::parse( aOptionsJson );
    MODEL_FILES files( *SchProject( aSch ), options.value( "absent", json::array() ) );

    needLibraries( *sch, files );

    const NGSPICE_SETTINGS* settings = sch->Settings().m_NgspiceSettings.get();
    std::string             workbook;

    if( settings && !settings->GetWorkbookFilename().IsEmpty() )
        workbook = files.Read( utf8( settings->GetWorkbookFilename() ) );

    if( const json wants = files.Wants(); !wants.empty() )
        return json( { { "ok", true }, { "wants", wants } } ).dump();

    using EXPORTER = NETLIST_EXPORTER_SPICE;
    unsigned flags = EXPORTER::OPTION_ADJUST_INCLUDE_PATHS | EXPORTER::OPTION_ADJUST_PASSIVE_VALS;

    for( const auto& [name, flag] : { std::pair{ "voltages", EXPORTER::OPTION_SAVE_ALL_VOLTAGES },
                                      std::pair{ "currents", EXPORTER::OPTION_SAVE_ALL_CURRENTS },
                                      std::pair{ "power", EXPORTER::OPTION_SAVE_ALL_DISSIPATIONS },
                                      std::pair{ "events", EXPORTER::OPTION_SAVE_ALL_EVENTS } } )
    {
        if( options.value( name, true ) )
            flags |= flag;
    }

    SPICE_CIRCUIT_MODEL circuit( sch, HeadlessKiway() );
    REPORT_COLLECTOR    reporter;
    STRING_FORMATTER    formatter;

    circuit.GetNetlist( wxString::FromUTF8( options.value( "command", "" ) ), flags, &formatter, reporter );

    const std::string netlist = formatter.GetString();
    files.Scan( netlist, files.Directory() );

    if( const json wants = files.Wants(); !wants.empty() )
        return json( { { "ok", true }, { "wants", wants } } ).dump();

    json problems = reporter.Json();

    for( const std::string& name : files.Missing() )
        problems.push_back( { { "severity", "error" }, { "text", "The model file \"" + name + "\" isn't in this project." } } );

    const json reply{ { "ok", true },
                      { "netlist", netlist },
                      { "directory", files.Directory() },
                      { "files", files.Files() },
                      { "command", utf8( circuit.GetSchTextSimCommand() ) },
                      { "compatibility", SchSimulationCompatibility( *sch ) },
                      { "workbook", workbook },
                      { "nets", netsOf( aSch ) },
                      { "items", itemsOf( circuit ) },
                      { "places", placesOf( *sch ) },
                      { "problems", problems } };

    // (An old model file's comments can be in Latin-1)
    return reply.dump( -1, ' ', false, json::error_handler_t::replace );
}
