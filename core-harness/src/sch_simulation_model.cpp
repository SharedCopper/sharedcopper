/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a part's simulation model, read and worked out anew (sch_simulation.h). It does what KiCad's Simulation
 * Model Editor does (DIALOG_SIM_MODEL, which the headless core leaves out), in one step and without a window: the page
 * says what the person has chosen by now, and gets all that there is to choose from then, and what the symbol's fields
 * would be.
 */

#include "sch_simulation.h"

#include "report_collector.h"
#include "sch_model_files.h"
#include "sch_netlist.h"
#include "schematic.h"

#include <common.h>
#include <embedded_files.h>
#include <ki_exception.h>
#include <lib_symbol.h>
#include <libeval/numeric_evaluator.h>
#include <project.h>
#include <sch_field.h>
#include <sch_pin.h>
#include <sch_screen.h>
#include <sch_sheet_path.h>
#include <sch_symbol.h>
#include <schematic.h>
#include <sim/sim_lib_mgr.h>
#include <sim/sim_library.h>
#include <sim/sim_library_ibis.h>
#include <sim/sim_model.h>
#include <sim/sim_model_ibis.h>
#include <sim/sim_model_multiunit.h>
#include <sim/sim_model_serializer.h>
#include <sim/sim_model_spice_fallback.h>
#include <sim/spice_generator.h>
#include <string_utils.h>
#include <wx/tokenzr.h>

#include <magic_enum.hpp>
#include <nlohmann/json.hpp>

#include <algorithm>
#include <cmath>
#include <map>
#include <optional>
#include <regex>
#include <span>

using json = nlohmann::json;
using namespace SHAREDCOPPER;

namespace
{
std::string utf8( const wxString& aText )
{
    return aText.ToStdString( wxConvUTF8 );
}


const wxString s_libraryFields[] = { SIM_LIBRARY::LIBRARY_FIELD, SIM_LIBRARY::NAME_FIELD, SIM_LIBRARY_IBIS::PIN_FIELD,
                                     SIM_LIBRARY_IBIS::MODEL_FIELD, SIM_LIBRARY_IBIS::DIFF_FIELD };
const wxString s_ownFields[] = { SIM_DEVICE_FIELD, SIM_DEVICE_SUBTYPE_FIELD, SIM_PARAMS_FIELD, SIM_PINS_FIELD };

/// What makes another model of it
const char* const s_choices[] = { "source", "type", "library", "name", "code", "ibis" };

const SIM_MODEL::TYPE s_ibisTypes[] = { SIM_MODEL::TYPE::KIBIS_DEVICE, SIM_MODEL::TYPE::KIBIS_DRIVER_DC,
                                        SIM_MODEL::TYPE::KIBIS_DRIVER_RECT, SIM_MODEL::TYPE::KIBIS_DRIVER_PRBS };


bool isIbis( SIM_MODEL::TYPE aType )
{
    return std::find( std::begin( s_ibisTypes ), std::end( s_ibisTypes ), aType ) != std::end( s_ibisTypes );
}


struct FOUND
{
    SCH_SHEET_PATH sheet;
    SCH_SYMBOL*    symbol = nullptr;
};


/// The symbol that is meant: {"symbol": id, "sheet"?: path}, or {"reference"}.
FOUND findSymbol( SCHEMATIC& aSch, const json& aRequest )
{
    const std::string reference = aRequest.value( "reference", "" );
    const std::string sheetPath = aRequest.value( "sheet", "" );
    const std::string id = aRequest.value( "symbol", "" );

    for( const SCH_SHEET_PATH& sheet : aSch.Hierarchy() )
    {
        if( !sheetPath.empty() && utf8( sheet.Path().AsString() ) != sheetPath )
            continue;

        for( SCH_ITEM* item : sheet.LastScreen()->Items().OfType( SCH_SYMBOL_T ) )
        {
            SCH_SYMBOL* symbol = static_cast<SCH_SYMBOL*>( item );

            if( id.empty() ? utf8( symbol->GetRef( &sheet, false ) ) == reference : symbol->m_Uuid.AsStdString() == id )
                return { sheet, symbol };
        }
    }

    return {};
}


const char* groupOf( SIM_MODEL::PARAM::CATEGORY aCategory )
{
    using CATEGORY = SIM_MODEL::PARAM::CATEGORY;

    switch( aCategory )
    {
    case CATEGORY::GEOMETRY:               return "Geometry";
    case CATEGORY::AC:                     return "AC";
    case CATEGORY::DC:                     return "DC";
    case CATEGORY::CAPACITANCE:            return "Capacitance";
    case CATEGORY::TEMPERATURE:            return "Temperature";
    case CATEGORY::NOISE:                  return "Noise";
    case CATEGORY::DISTRIBUTED_QUANTITIES: return "Distributed quantities";
    case CATEGORY::LIMITING_VALUES:        return "Limiting values";
    case CATEGORY::S_PARAM:                return "S-parameters";
    case CATEGORY::ADVANCED:               return "Advanced";
    case CATEGORY::FLAGS:                  return "Flags";
    case CATEGORY::WAVEFORM:               return "Waveform";
    default:                               return "";
    }
}


bool isNumber( const SIM_MODEL::PARAM::INFO& aInfo )
{
    return aInfo.type == SIM_VALUE::TYPE_FLOAT || aInfo.type == SIM_VALUE::TYPE_INT;
}


json paramsOf( const SIM_MODEL& aModel, const json& aErrors )
{
    json params = json::array();

    for( int ii = 0; ii < aModel.GetParamCount(); ii++ )
    {
        const SIM_MODEL::PARAM&       param = aModel.GetParam( ii );
        const SIM_MODEL::PARAM::INFO& info = param.info;

        // (As the dialog leaves them out)
        if( info.dir == SIM_MODEL::PARAM::DIR_OUT || info.category == SIM_MODEL::PARAM::CATEGORY::INITIAL_CONDITIONS
            || info.category == SIM_MODEL::PARAM::CATEGORY::SUPERFLUOUS )
        {
            continue;
        }

        const char* kind = info.type == SIM_VALUE::TYPE_BOOL    ? "switch"
                           : info.type == SIM_VALUE::TYPE_FLOAT ? "number"
                           : info.type == SIM_VALUE::TYPE_INT   ? "integer"
                                                                : "text";
        json entry{ { "name", info.name },
                    { "label", info.description.empty() ? info.name : info.description },
                    { "group", groupOf( info.category ) },
                    { "kind", kind },
                    { "unit", info.unit },
                    { "value", param.value },
                    { "default", info.defaultValue } };

        if( !info.enumValues.empty() )
            entry["options"] = info.enumValues;

        // (What the library's model says, where the part has a value of its own)
        if( aModel.GetBaseModel() && !aModel.GetParamOverride( ii ).value.empty() )
            entry["library"] = aModel.GetBaseModel()->GetParam( ii ).value;

        if( aErrors.contains( info.name ) )
        {
            entry["problem"] = aErrors[info.name];
        }
        else if( isNumber( info ) && !param.value.empty() && param.value.find_first_of( "{'\"" ) == std::string::npos
                 && std::isnan( SimulatedNumber( param.value ) ) )
        {
            entry["problem"] = "This isn't a number";
        }

        params.push_back( std::move( entry ) );
    }

    return params;
}


json typeEntry( SIM_MODEL::TYPE aType )
{
    return { { "type", magic_enum::enum_name( aType ) }, { "label", SIM_MODEL::TypeInfo( aType ).description } };
}


/// What was typed for a parameter: a calculation is done, as KiCad's grid does it.
std::string typed( const SIM_MODEL::PARAM::INFO& aInfo, const std::string& aText )
{
    if( aText.empty() || !isNumber( aInfo ) )
        return aText;

    NUMERIC_EVALUATOR eval( EDA_UNITS::UNSCALED );

    if( !eval.Process( wxString::FromUTF8( aText ) ) )
        return aText;

    const double value = SIM_VALUE::ToDouble( utf8( eval.Result() ) );
    return std::isnan( value ) || SIM_VALUE::Equal( value, aText ) ? aText : SIM_VALUE::Normalize( value );
}


/// The part's model as it is, and with what the person has chosen since.
class MODEL_EDIT
{
public:
    MODEL_EDIT( SCHEMATIC& aSch, const PROJECT& aProject, const FOUND& aPart, MODEL_FILES& aFiles );

    json Run( const json& aEdit );

private:
    void       infer();
    void       clear( std::span<const wxString> aFields );
    SIM_MODEL* builtin( const json& aEdit );
    SIM_MODEL* fromLibrary( const json& aEdit );
    void       ibis( SIM_MODEL_IBIS& aModel, const SIM_LIBRARY_IBIS& aLibrary, const json& aEdit );
    void       setParams( SIM_MODEL& aModel, const json& aEdit );
    void       setPins( SIM_MODEL& aModel, const json& aEdit );
    void       write( SIM_MODEL& aModel, const json& aEdit );
    void       mergeUnits( SCHEMATIC& aSch );
    void       restore( const wxString& aName );
    json       pins( const SIM_MODEL* aModel ) const;
    json       changes() const;

    std::string field( const wxString& aName ) const { return GetFieldValue( &m_fields, aName, true, 0 ); }
    SCH_FIELD*  valueField() { return FindField( m_fields, FIELD_T::VALUE ); }
    void        problem( const wxString& aText ) { m_reporter.Report( aText, RPT_SEVERITY_ERROR ); }

    const PROJECT&               m_project;
    const FOUND&                 m_part;
    MODEL_FILES&                 m_files;
    SIM_LIB_MGR                  m_libraries;
    SIM_LIB_MGR                  m_builtins;
    std::vector<const SCH_PIN*>  m_pins;
    std::vector<wxString>        m_numbers;

    /// Each unit of the part has a model of its own (Sim.Decomposition), and these are all their pins
    bool                               m_perUnit = false;
    std::map<std::string, std::string> m_unitPins;

    std::vector<SCH_FIELD>       m_fields;
    std::vector<SCH_FIELD>       m_before;
    REPORT_COLLECTOR             m_reporter;
    json                         m_reply = json::object();
    json                         m_errors = json::object();

    /// The model comes from the symbol's value, which was this ("10k"), beside these fields
    std::optional<wxString> m_inferred;
    std::vector<SCH_FIELD>  m_uninferred;
};


MODEL_EDIT::MODEL_EDIT( SCHEMATIC& aSch, const PROJECT& aProject, const FOUND& aPart, MODEL_FILES& aFiles ) :
        m_project( aProject ),
        m_part( aPart ),
        m_files( aFiles ),
        m_libraries( &aProject ),
        m_builtins( &aProject )
{
    SCH_SYMBOL&                  symbol = *aPart.symbol;
    std::vector<EMBEDDED_FILES*> embedded{ aSch.GetEmbeddedFiles() };

    if( symbol.GetLibSymbolRef() )
        symbol.GetLibSymbolRef()->AppendParentEmbeddedFiles( embedded );

    if( EMBEDDED_FILES* own = symbol.GetEmbeddedFiles() )
        embedded.push_back( own );

    m_libraries.SetFilesStack( embedded );
    m_builtins.SetFilesStack( embedded );

    for( const SCH_PIN* pin : symbol.GetGraphicalPins( 0, 0 ) )
    {
        // (Other body styles are the same part drawn differently)
        if( !symbol.IsMultiBodyStyle() || pin->GetBodyStyle() < 2 )
            m_pins.push_back( pin );
    }

    std::sort( m_pins.begin(), m_pins.end(),
               []( const SCH_PIN* aLeft, const SCH_PIN* aRight )
               {
                   return StrNumCmp( aLeft->GetNumber(), aRight->GetNumber(), CMP_T::IGNORE_CASE ) < 0;
               } );

    m_numbers = SIM_MODEL::PinNumbers( m_pins );
    m_fields = symbol.GetFields();

    if( const wxString variant = aSch.GetCurrentVariant(); !variant.IsEmpty() )
    {
        for( SCH_FIELD& each : m_fields )
            each.SetText( each.GetText( &aPart.sheet, variant ) );
    }

    mergeUnits( aSch );
    m_before = m_fields;
}


/// What the units of a part say of its pins, taken together, as the netlist does it (NETLIST_EXPORTER_SPICE::readModel).
void MODEL_EDIT::mergeUnits( SCHEMATIC& aSch )
{
    const SCH_SYMBOL& symbol = *m_part.symbol;

    if( !symbol.GetLibSymbolRef() || symbol.GetLibSymbolRef()->GetUnitCount() <= 1 )
        return;

    const wxString reference = symbol.GetRef( &m_part.sheet, false );
    const wxString variant = aSch.GetCurrentVariant();
    wxString       all;
    wxString       decomposition;

    const auto read = [&]( const SCH_SYMBOL& aUnit, const SCH_SHEET_PATH& aSheet )
    {
        const auto text = [&]( const wxString& aName )
        {
            const SCH_FIELD* field = aUnit.GetField( aName );
            return field ? field->GetShownText( &aSheet, FOR_NETNAME, variant ) : wxString();
        };

        if( decomposition.IsEmpty() )
            decomposition = text( SIM_DECOMPOSITION_FIELD );

        wxStringTokenizer tokens( text( SIM_PINS_FIELD ), wxS( " \t\r\n" ), wxTOKEN_STRTOK );

        while( tokens.HasMoreTokens() )
        {
            const wxString token = tokens.GetNextToken();

            if( token.Contains( wxS( "=" ) )
                && m_unitPins.try_emplace( utf8( token.BeforeFirst( '=' ) ), utf8( token.AfterFirst( '=' ) ) ).second )
            {
                all += ( all.IsEmpty() ? wxString() : wxString( wxS( " " ) ) ) + token;
            }
        }
    };

    read( symbol, m_part.sheet );

    for( const SCH_SHEET_PATH& sheet : aSch.Hierarchy() )
    {
        for( SCH_ITEM* item : sheet.LastScreen()->Items().OfType( SCH_SYMBOL_T ) )
        {
            const SCH_SYMBOL& unit = static_cast<const SCH_SYMBOL&>( *item );

            if( &unit != &symbol && unit.GetRef( &sheet, false ) == reference )
                read( unit, sheet );
        }
    }

    m_perUnit = SIM_DECOMPOSITION::Parse( decomposition ).mode == SIM_DECOMPOSITION::MODE::REPEAT_PER_UNIT;

    if( !m_perUnit && !all.IsEmpty() )
        SetFieldValue( m_fields, SIM_PINS_FIELD, utf8( all ), false );
}


void MODEL_EDIT::clear( std::span<const wxString> aFields )
{
    for( const wxString& name : aFields )
        SetFieldValue( m_fields, name, "" );
}


void MODEL_EDIT::infer()
{
    wxString device;
    wxString type;
    wxString params;
    wxString pinMap;
    auto     before = m_fields;

    if( !SIM_MODEL::InferSimModel( *m_part.symbol, &m_fields, false, 0, SIM_VALUE_GRAMMAR::NOTATION::SI, &device, &type,
                                   &params, &pinMap, &m_part.sheet ) )
    {
        return;
    }

    SetFieldValue( m_fields, SIM_DEVICE_FIELD, utf8( device ), false );
    SetFieldValue( m_fields, SIM_DEVICE_SUBTYPE_FIELD, utf8( type ), false );
    SetFieldValue( m_fields, SIM_PARAMS_FIELD, utf8( params ), false );
    SetFieldValue( m_fields, SIM_PINS_FIELD, utf8( pinMap ), false );

    m_uninferred = std::move( before );
    m_inferred = valueField()->GetText();
    valueField()->SetText( wxT( "${SIM.PARAMS}" ) );
}


SIM_MODEL* MODEL_EDIT::builtin( const json& aEdit )
{
    const bool has = field( SIM_LIBRARY::LIBRARY_FIELD ).empty()
                     && !( field( SIM_DEVICE_FIELD ).empty() && field( SIM_DEVICE_SUBTYPE_FIELD ).empty() );
    const SIM_MODEL::TYPE now =
            has ? SIM_MODEL::ReadTypeFromFields( m_fields, true, 0, m_reporter ) : SIM_MODEL::TYPE::NONE;
    const SIM_MODEL::TYPE type = magic_enum::enum_cast<SIM_MODEL::TYPE>( aEdit.value( "type", "" ) ).value_or( now );
    SIM_MODEL*            model = nullptr;

    if( has && type == now )
    {
        model = &m_builtins.CreateModel( m_fields, true, 0, m_numbers, m_reporter ).model;

        if( m_inferred )
            model->SetIsStoredInValue( true );
    }
    else
    {
        model = &m_builtins.CreateModel( type, m_numbers, m_reporter );
    }

    if( type == SIM_MODEL::TYPE::RAWSPICE && aEdit.contains( "code" ) )
        model->SetParamValue( "model", aEdit["code"].get<std::string>() );

    // The dialog's two menus: the kinds of parts there are, and the models of this one
    const std::string chosen = SIM_MODEL::DeviceInfo( SIM_MODEL::TypeInfo( type ).deviceType ).description;
    json              devices = json::array();
    json              types = json::array();

    for( SIM_MODEL::DEVICE_T device : SIM_MODEL::DEVICE_T_ITERATOR() )
    {
        const SIM_MODEL::DEVICE_INFO info = SIM_MODEL::DeviceInfo( device );
        const bool                   mine = info.description == chosen;
        std::optional<SIM_MODEL::TYPE> first;

        if( !info.showInMenu || device == SIM_MODEL::DEVICE_T::NONE )
            continue;

        for( SIM_MODEL::TYPE each : SIM_MODEL::TYPE_ITERATOR() )
        {
            // (SPICE's E, F, G, and H are voltage and current sources, too)
            if( isIbis( each ) || SIM_MODEL::DeviceInfo( SIM_MODEL::TypeInfo( each ).deviceType ).description != info.description )
                continue;

            first = first.value_or( each );

            if( mine )
                types.push_back( typeEntry( each ) );
        }

        if( first )
            devices.push_back( { { "label", info.description }, { "type", magic_enum::enum_name( mine ? type : *first ) } } );
    }

    m_reply["devices"] = std::move( devices );
    m_reply["types"] = std::move( types );
    return model;
}


void MODEL_EDIT::ibis( SIM_MODEL_IBIS& aModel, const SIM_LIBRARY_IBIS& aLibrary, const json& aEdit )
{
    const json  chosen = aEdit.value( "ibis", json::object() );
    std::string pin = chosen.value( "pin", field( SIM_LIBRARY_IBIS::PIN_FIELD ) );
    std::string name = chosen.contains( "pin" ) ? "" : field( SIM_LIBRARY_IBIS::MODEL_FIELD );
    bool        differential = chosen.value( "differential", field( SIM_LIBRARY_IBIS::DIFF_FIELD ) == "1" );
    json        all = json::array();
    bool        there = false;

    name = chosen.value( "model", name );

    for( const auto& [number, signal] : aModel.GetIbisPins() )
    {
        all.push_back( { { "number", number }, { "name", signal } } );
        there = there || number == pin;
    }

    std::vector<std::string> models;

    if( there )
    {
        aModel.ChangePin( aLibrary, pin );
        aModel.m_enableDiff = aLibrary.isPinDiff( aModel.GetComponentName(), pin );
        models = aModel.GetIbisModels();
    }

    if( name.empty() && models.size() == 1 )
        name = models[0];

    differential = differential && there && aModel.CanDifferential();
    aModel.SwitchSingleEndedDiff( differential );

    if( there && !name.empty() )
        aModel.SetIbisModel( aLibrary, pin, name );

    m_reply["ibis"] = { { "pins", std::move( all ) },
                        { "pin", there ? pin : "" },
                        { "models", models },
                        { "model", name },
                        { "canDifferential", there && aModel.CanDifferential() },
                        { "differential", differential } };

    SetFieldValue( m_fields, SIM_LIBRARY_IBIS::PIN_FIELD, there ? pin : "", false );
    SetFieldValue( m_fields, SIM_LIBRARY_IBIS::MODEL_FIELD, name, false );
    SetFieldValue( m_fields, SIM_LIBRARY_IBIS::DIFF_FIELD, differential ? "1" : "", false );

    if( !there )
        problem( wxT( "Choose which pin of the component this part is" ) );
    else if( name.empty() )
        problem( wxT( "Choose one of the pin's models" ) );
}


SIM_MODEL* MODEL_EDIT::fromLibrary( const json& aEdit )
{
    const std::string was = field( SIM_LIBRARY::LIBRARY_FIELD );
    const std::string wasName = field( SIM_LIBRARY::NAME_FIELD );
    const std::string path = aEdit.value( "library", was );
    std::string       name = aEdit.value( "name", path == was ? wasName : "" );

    m_reply["library"] = path;
    m_reply["name"] = name;
    m_reply["names"] = json::array();

    if( path.empty() )
        return nullptr;

    const wxString expanded = ExpandEnvVarSubstitutions( wxString::FromUTF8( path ), &m_project );

    // (One that is in the schematic itself needs no file)
    if( !expanded.StartsWith( FILEEXT::KiCadUriPrefix ) )
    {
        m_files.Need( utf8( expanded ), m_files.Directory() );

        if( !m_files.Wants().empty() )
            return nullptr;

        if( !m_files.Missing().empty() )
        {
            problem( wxString::Format( wxT( "The model file \"%s\" isn't in this project." ),
                                       wxString::FromUTF8( *m_files.Missing().begin() ) ) );
            return nullptr;
        }
    }

    REPORT_COLLECTOR reading;

    m_libraries.SetForceFullParse();
    m_libraries.SetLibrary( wxString::FromUTF8( path ), reading );

    const auto libraries = m_libraries.GetLibraries();

    if( libraries.empty() )
    {
        for( const json& said : reading.Json() )
            problem( wxString::FromUTF8( said["text"].get<std::string>() ) );

        return nullptr;
    }

    const SIM_LIBRARY&       library = libraries.begin()->second.get();
    const SIM_MODEL*         base = nullptr;
    std::vector<std::string> names;

    for( const SIM_LIBRARY::MODEL& each : library.GetModels() )
        names.push_back( each.name );

    const bool mine = path == was && name == wasName;

    if( ( base = library.FindModel( name ) ) )
    {
        // (SPICE's names are the same in any case: the reply has the file's own)
        for( const SIM_LIBRARY::MODEL& each : library.GetModels() )
        {
            if( &each.model == base )
                m_reply["name"] = each.name;
        }
    }

    std::sort( names.begin(), names.end(),
               []( const std::string& aLeft, const std::string& aRight )
               {
                   return StrNumCmp( wxString::FromUTF8( aLeft ), wxString::FromUTF8( aRight ), CMP_T::IGNORE_CASE ) < 0;
               } );
    m_reply["names"] = names;

    if( !base )
    {
        if( !name.empty() )
            problem( wxString::Format( wxT( "There is no model \"%s\" in this file" ), wxString::FromUTF8( name ) ) );

        return nullptr;
    }

    SIM_MODEL*  model = mine ? &m_libraries.CreateModel( base, m_numbers, m_fields, true, 0, m_reporter )
                             : &m_libraries.CreateModel( base, m_numbers, m_reporter );
    auto*       ibisModel = dynamic_cast<SIM_MODEL_IBIS*>( model );
    const auto* ibisLibrary = dynamic_cast<const SIM_LIBRARY_IBIS*>( &library );

    if( ibisModel && ibisLibrary )
    {
        json types = json::array();

        for( SIM_MODEL::TYPE type : s_ibisTypes )
            types.push_back( typeEntry( type ) );

        m_reply["types"] = std::move( types );

        const auto wanted = magic_enum::enum_cast<SIM_MODEL::TYPE>( aEdit.value( "type", "" ) );

        if( wanted && isIbis( *wanted ) && *wanted != ibisModel->GetType() )
        {
            const int at = (int) m_libraries.GetModels().size() - 1;

            m_libraries.SetModel( at, std::make_unique<SIM_MODEL_IBIS>( *wanted, *ibisModel ) );
            model = &m_libraries.GetModels()[at].get();

            // (It has what both types know already, and the other one's parameters are no parameters here)
            std::vector<SCH_FIELD> fields = m_fields;
            SetFieldValue( fields, SIM_PARAMS_FIELD, "" );
            model->ReadDataFields( &fields, true, 0, m_numbers );
            ibisModel = static_cast<SIM_MODEL_IBIS*>( model );
        }

        ibis( *ibisModel, *ibisLibrary, aEdit );
    }
    else if( const auto* fallback = dynamic_cast<const SIM_MODEL_SPICE_FALLBACK*>( model ) )
    {
        m_reply["raw"] = fallback->GetSpiceCode();
    }

    SetFieldValue( m_fields, SIM_LIBRARY::LIBRARY_FIELD, path, false );
    SetFieldValue( m_fields, SIM_LIBRARY::NAME_FIELD, name, false );
    return model;
}


void MODEL_EDIT::setParams( SIM_MODEL& aModel, const json& aEdit )
{
    const json values = aEdit.value( "params", json::object() );

    for( int ii = 0; ii < aModel.GetParamCount(); ii++ )
    {
        const SIM_MODEL::PARAM::INFO& info = aModel.GetParam( ii ).info;

        if( !values.contains( info.name ) )
            continue;

        try
        {
            aModel.SetParamValue( ii, typed( info, values[info.name].get<std::string>() ) );
        }
        catch( const IO_ERROR& e )
        {
            m_errors[info.name] = utf8( e.Problem() );
        }
    }
}


void MODEL_EDIT::setPins( SIM_MODEL& aModel, const json& aEdit )
{
    const json wanted = aEdit.value( "pins", json::object() );

    // First what they leave, and then where they go: two of them may change places
    for( int ii = 0; ii < aModel.GetPinCount(); ii++ )
    {
        const wxString number = aModel.GetPin( ii ).symbolPinNumber;
        const bool     there = std::find( m_numbers.begin(), m_numbers.end(), number ) != m_numbers.end();

        if( !there || wanted.contains( utf8( number ) ) )
            aModel.AssignSymbolPinNumberToModelPin( ii, wxEmptyString );
    }

    for( const auto& [number, to] : wanted.items() )
    {
        if( to.is_number_integer() )
            aModel.AssignSymbolPinNumberToModelPin( to.get<int>(), wxString::FromUTF8( number ) );
    }
}


/// The field @a aName as it was.
void MODEL_EDIT::restore( const wxString& aName )
{
    const std::vector<SCH_FIELD> before = m_before;
    SetFieldValue( m_fields, aName, GetFieldValue( &before, aName, false, 0 ), false );
}


/// The fields as the dialog leaves them, but for those that say what nobody has changed.
void MODEL_EDIT::write( SIM_MODEL& aModel, const json& aEdit )
{
    if( aEdit.empty() )
    {
        m_fields = m_before;
        return;
    }

    if( aEdit.contains( "inValue" ) )
        aModel.SetIsStoredInValue( aEdit["inValue"].get<bool>() );

    // Where the value says it all ("10k"), another value is a change of the value: the part needs no other fields
    if( m_inferred && aModel.IsStoredInValue() && !aEdit.contains( "type" ) && !aEdit.contains( "pins" ) )
    {
        const json values = aEdit.value( "params", json::object() );
        bool       others = false;

        for( const auto& [name, value] : values.items() )
            others = others || name != aModel.GetParam( 0 ).info.name;

        if( !others )
        {
            m_fields = m_uninferred;

            if( !values.empty() )
                valueField()->SetText( wxString::FromUTF8( aModel.Serializer().GenerateValue() ) );

            return;
        }
    }

    aModel.WriteFields( m_fields );

    if( m_inferred && !aModel.IsStoredInValue() )
        valueField()->SetText( *m_inferred );

    const bool same = !m_inferred
                      && std::none_of( std::begin( s_choices ), std::end( s_choices ),
                                       [&]( const char* aKey )
                                       {
                                           return aEdit.contains( aKey );
                                       } );

    if( m_perUnit || ( same && !aEdit.contains( "pins" ) ) )
        restore( SIM_PINS_FIELD );

    if( same && !aEdit.contains( "params" ) && !aEdit.contains( "inValue" ) )
        restore( SIM_PARAMS_FIELD );

    if( same )
    {
        restore( SIM_DEVICE_FIELD );
        restore( SIM_DEVICE_SUBTYPE_FIELD );
    }
}


json MODEL_EDIT::pins( const SIM_MODEL* aModel ) const
{
    json all = json::array();

    for( const SCH_PIN* pin : m_pins )
    {
        json entry{ { "number", utf8( pin->GetNumber() ) }, { "name", utf8( pin->GetShownName() ) } };

        const auto unit = m_unitPins.find( utf8( pin->GetNumber() ) );

        for( int ii = 0; aModel && ii < aModel->GetPinCount(); ii++ )
        {
            const SIM_MODEL_PIN& to = aModel->GetPin( ii );

            if( m_perUnit ? unit != m_unitPins.end() && unit->second == to.modelPinName
                          : to.symbolPinNumber == pin->GetNumber() )
            {
                entry["to"] = ii;
            }
        }

        all.push_back( std::move( entry ) );
    }

    return all;
}


json MODEL_EDIT::changes() const
{
    std::map<wxString, wxString> before;
    json                         fields = json::object();

    for( const SCH_FIELD& each : m_before )
        before[each.GetName( false )] = each.GetText();

    for( const SCH_FIELD& each : m_fields )
    {
        const auto was = before.find( each.GetName( false ) );

        if( was == before.end() || was->second != each.GetText() )
            fields[utf8( each.GetName( false ) )] = utf8( each.GetText() );

        if( was != before.end() )
            before.erase( was );
    }

    // (What is left isn't there any more)
    for( const auto& [name, text] : before )
        fields[utf8( name )] = nullptr;

    return fields;
}


json MODEL_EDIT::Run( const json& aEdit )
{
    const bool reset = aEdit.value( "source", "" ) == "value";

    if( reset )
    {
        clear( s_libraryFields );
        clear( s_ownFields );
    }

    infer();

    const bool        own = !field( SIM_DEVICE_FIELD ).empty() || !field( SIM_DEVICE_SUBTYPE_FIELD ).empty();
    const std::string now = !field( SIM_LIBRARY::LIBRARY_FIELD ).empty() ? "library"
                            : m_inferred                                ? "value"
                            : own                                       ? "builtin"
                                                                        : "none";
    const std::string source = reset ? now : aEdit.value( "source", now );
    SIM_MODEL*        model = nullptr;

    m_reply["source"] = source;

    try
    {
        if( source == "library" )
        {
            model = fromLibrary( aEdit );

            if( const json wants = m_files.Wants(); !wants.empty() )
                return { { "ok", true }, { "wants", wants } };
        }
        else
        {
            model = builtin( aEdit );
            clear( s_libraryFields );
        }

        if( model && model->GetType() == SIM_MODEL::TYPE::NONE )
            model = nullptr;

        if( model )
        {
            setParams( *model, aEdit );
            setPins( *model, aEdit );
        }
    }
    catch( const IO_ERROR& e )
    {
        problem( e.Problem() );
        model = nullptr;
    }

    m_reply["ok"] = true;
    m_reply["pins"] = pins( model );
    m_reply["perUnit"] = m_perUnit;

    if( model )
    {
        json modelPins = json::array();

        for( const SIM_MODEL_PIN& pin : model->GetPins() )
            modelPins.push_back( pin.modelPinName );

        m_reply["type"] = magic_enum::enum_name( model->GetType() );
        m_reply["device"] = model->GetDeviceInfo().description;
        m_reply["modelPins"] = std::move( modelPins );
        m_reply["params"] = paramsOf( *model, m_errors );

        if( model->HasPrimaryValue() )
            m_reply["primary"] = model->GetParam( 0 ).info.name;

        write( *model, aEdit );
        m_reply["inValue"] = model->IsStoredInValue();
        m_reply["fields"] = changes();

        SPICE_ITEM item;
        item.refName = utf8( m_part.symbol->GetRef( &m_part.sheet, false ) );
        item.modelName = source == "library" ? m_reply["name"].get<std::string>() : item.refName;
        item.model = model;

        try
        {
            m_reply["code"] = model->SpiceGenerator().Preview( item );
        }
        catch( const IO_ERROR& e )
        {
            problem( e.Problem() );
        }
    }
    else if( reset )
    {
        m_reply["fields"] = changes();
    }

    m_reply["problems"] = m_reporter.Json();
    return m_reply;
}
} // namespace


double SHAREDCOPPER::SimulatedNumber( const std::string& aText )
{
    if( const double value = SIM_VALUE::ToDouble( aText ); !std::isnan( value ) )
        return value;

    // SPICE takes a number, then one of its prefixes in any case, and any letters after that
    static const std::regex form( R"(^\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)([a-zA-Z]*)\s*$)" );
    static const std::pair<const char*, double> prefixes[] = { { "meg", 1e6 }, { "mil", 25.4e-6 }, { "t", 1e12 }, { "g", 1e9 },
                                                               { "k", 1e3 },   { "m", 1e-3 },      { "u", 1e-6 }, { "n", 1e-9 },
                                                               { "p", 1e-12 }, { "f", 1e-15 } };
    std::smatch                                 found;
    const std::string                           text = SIM_VALUE::ToSpice( aText );

    if( !std::regex_match( text, found, form ) )
        return NAN;

    double number = 0;
    wxString::FromUTF8( found[1].str() ).ToCDouble( &number );
    const std::string letters = wxString::FromUTF8( found[2].str() ).Lower().ToStdString();

    for( const auto& [prefix, scale] : prefixes )
    {
        if( letters.starts_with( prefix ) )
            return number * scale;
    }

    return number;
}


std::string SHAREDCOPPER::SchSimulationModel( int aSch, const std::string& aRequestJson )
{
    const auto refuse = []( const char* aWhy )
    {
        return json( { { "ok", false }, { "error", aWhy } } ).dump();
    };

    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch || !SchProject( aSch ) )
        return refuse( "bad schematic handle" );

    const json  request = json::parse( aRequestJson );
    const FOUND part = findSymbol( *sch, request );

    if( !part.symbol )
        return refuse( "That part isn't on the sheets" );

    MODEL_FILES files( *SchProject( aSch ), request.value( "absent", json::array() ) );
    json        reply = MODEL_EDIT( *sch, *SchProject( aSch ), part, files ).Run( request.value( "edit", json::object() ) );

    if( !reply.contains( "wants" ) )
    {
        const wxString reference = part.symbol->GetRef( &part.sheet, false );
        const wxString variant = sch->GetCurrentVariant();
        json           symbols = json::array();

        // (A part of several units has its model in all of them)
        for( const SCH_SHEET_PATH& sheet : sch->Hierarchy() )
        {
            for( SCH_ITEM* item : sheet.LastScreen()->Items().OfType( SCH_SYMBOL_T ) )
            {
                const SCH_SYMBOL& each = static_cast<const SCH_SYMBOL&>( *item );
                const bool        same = &each == part.symbol && sheet.Path() == part.sheet.Path();

                if( same || ( &each != part.symbol && !reference.EndsWith( wxT( "?" ) )
                              && each.GetRef( &sheet, false ) == reference && each.GetLibId() == part.symbol->GetLibId() ) )
                {
                    symbols.push_back( { { "symbol", each.m_Uuid.AsStdString() }, { "sheet", utf8( sheet.Path().AsString() ) } } );
                }
            }
        }

        reply["reference"] = utf8( reference );
        reply["value"] = utf8( part.symbol->GetField( FIELD_T::VALUE )->GetShownText( &part.sheet, FOR_NETNAME, variant ) );
        reply["symbols"] = std::move( symbols );
        reply["variant"] = utf8( variant );
        reply["compatibility"] = SchSimulationCompatibility( *sch );
        reply["simulated"] = !part.symbol->ResolveExcludedFromSim( &part.sheet, variant );
    }

    return reply.dump( -1, ' ', false, json::error_handler_t::replace );
}
