/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: Symbol Properties, Update Symbol Fields, Flatten Symbol and the Symbol Checker (see sym_properties.h).
 * The steps follow DIALOG_LIB_SYMBOL_PROPERTIES, PANEL_SYMBOL_PIN_MAP, DIALOG_UPDATE_SYMBOL_FIELDS and
 * SYMBOL_EDITOR_CONTROL. Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 *
 * Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sym_properties.h"
#include "base64.h"
#include "embedded_piece.h"
#include "sch_collab.h"
#include "sch_tool_state.h"
#include "sym_library.h"
#include "sym_viewer.h"

#include <base_units.h>
#include <default_values.h>
#include <jumper_group.h>
#include <lib_id.h>
#include <lib_symbol.h>
#include <pin_map.h>
#include <refdes_utils.h>
#include <sch_field.h>
#include <sch_pin.h>
#include <string_utils.h>
#include <template_fieldnames.h>
#include <units_provider.h>

#include <wx/tokenzr.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <functional>
#include <map>
#include <memory>
#include <set>
#include <vector>

using json = nlohmann::json;
using namespace SHAREDCOPPER;
using namespace SHAREDCOPPER::SCH_TOOL;

// symbol_checker.cpp, which has no header
extern void CheckLibSymbol( LIB_SYMBOL* aSymbol, std::vector<wxString>& aMessages, int aGridForPins,
                            UNITS_PROVIDER* aUnitsProvider );

namespace
{

/// What is wrong with a change, and the key of it
struct REFUSED
{
    std::string error;
    std::string at;
};


[[noreturn]] void refuse( const std::string& aError, const std::string& aAt )
{
    throw REFUSED{ aError, aAt };
}


json fail( const std::string& aError, const std::string& aAt = "" )
{
    json out = { { "ok", false }, { "error", aError } };

    if( !aAt.empty() )
        out["at"] = aAt;

    return out;
}


wxString text( const json& aValue )
{
    return aValue.is_string() ? wxString::FromUTF8( aValue.get<std::string>() ) : wxString();
}


wxString trimmed( const json& aValue )
{
    return text( aValue ).Trim().Trim( false );
}


std::string shownName( const LIB_SYMBOL& aSymbol )
{
    return utf8( UnescapeString( aSymbol.GetName() ) );
}


void setKiid( SCH_ITEM& aItem, const KIID& aId )
{
    const_cast<KIID&>( aItem.m_Uuid ) = aId;
}


/// The nearest ancestor for which @a aHas is true (ancestorDefining()), or nullptr
std::shared_ptr<LIB_SYMBOL> ancestorWith( const LIB_SYMBOL& aSymbol, const std::function<bool( LIB_SYMBOL& )>& aHas )
{
    std::shared_ptr<LIB_SYMBOL> at = aSymbol.GetParent().lock();
    std::set<LIB_SYMBOL*>       visited;

    while( at && visited.insert( at.get() ).second )
    {
        if( aHas( *at ) )
            return at;

        at = at->GetParent().lock();
    }

    return nullptr;
}


SCH_FIELD* userField( LIB_SYMBOL& aSymbol, const wxString& aName )
{
    std::vector<SCH_FIELD*> fields;
    aSymbol.GetFields( fields );

    for( SCH_FIELD* field : fields )
    {
        if( !field->IsMandatory() && field->GetUntranslatedName() == aName )
            return field;
    }

    return nullptr;
}


SCH_FIELD* fieldOf( LIB_SYMBOL& aSymbol, const KIID& aId )
{
    std::vector<SCH_FIELD*> fields;
    aSymbol.GetFields( fields );

    for( SCH_FIELD* field : fields )
    {
        if( field->m_Uuid == aId )
            return field;
    }

    return nullptr;
}


/// The ancestor a field of KiCad's own is inherited from while the symbol's is empty
std::shared_ptr<LIB_SYMBOL> mandatorySource( const LIB_SYMBOL& aSymbol, FIELD_T aId )
{
    return ancestorWith( aSymbol, [&]( LIB_SYMBOL& s ) { return !s.GetField( aId )->GetText().IsEmpty(); } );
}


// ---------------------------------------------------------------------------------------------
// The dialog's content: DIALOG_LIB_SYMBOL_PROPERTIES::TransferDataToWindow()

json fieldRow( const SCH_FIELD& aField, const std::string& aKiid, const std::string& aFrom )
{
    return { { "kiid", aKiid },
             { "name", utf8( aField.GetUntranslatedName() ) },
             { "text", utf8( aField.GetText() ) },
             { "visible", aField.IsVisible() },
             { "nameShown", aField.IsNameShown() },
             { "mandatory", aField.IsMandatory() },
             { "inheritedFrom", aFrom } };
}


json fieldRows( LIB_SYMBOL& aSymbol )
{
    json                    rows = json::array();
    std::vector<SCH_FIELD*> fields;
    aSymbol.GetFields( fields );

    for( const SCH_FIELD* field : fields )
    {
        std::shared_ptr<LIB_SYMBOL> from;

        if( field->IsMandatory() && field->GetText().IsEmpty() )
            from = mandatorySource( aSymbol, field->GetId() );

        rows.push_back( fieldRow( from ? *from->GetField( field->GetId() ) : *field, kiidStr( field->m_Uuid ),
                                  from ? shownName( *from ) : "" ) );
    }

    // addInheritedFields(): the user fields an ancestor has and this symbol doesn't, the base symbol's first
    std::vector<std::shared_ptr<LIB_SYMBOL>> chain;
    ancestorWith( aSymbol,
                  [&]( LIB_SYMBOL& s )
                  {
                      chain.insert( chain.begin(), s.SharedPtr() );
                      return false;
                  } );

    std::set<wxString> listed;

    for( const std::shared_ptr<LIB_SYMBOL>& ancestor : chain )
    {
        std::vector<SCH_FIELD*> theirs;
        ancestor->GetFields( theirs );

        for( const SCH_FIELD* field : theirs )
        {
            const wxString name = field->GetUntranslatedName();

            if( field->IsMandatory() || userField( aSymbol, name ) || !listed.insert( name ).second )
                continue;

            std::shared_ptr<LIB_SYMBOL> from = ancestorWith( aSymbol, [&]( LIB_SYMBOL& s ) { return userField( s, name ); } );
            rows.push_back( fieldRow( *userField( *from, name ), "", shownName( *from ) ) );
        }
    }

    return rows;
}


json pinMapsJson( const LIB_SYMBOL& aSymbol )
{
    json maps = json::array();

    for( const PIN_MAP& map : aSymbol.GetPinMaps().GetAll() )
    {
        json pads = json::object();

        for( const PIN_MAP_ENTRY& entry : map.GetEntries() )
            pads[utf8( entry.m_PinNumber )] = utf8( entry.m_PadNumber );

        std::string footprint;

        for( const ASSOCIATED_FOOTPRINT& assoc : aSymbol.GetAssociatedFootprints() )
        {
            if( assoc.m_MapName == map.GetName() )
            {
                footprint = utf8( assoc.m_FootprintLibId.GetUniStringLibId() );
                break;
            }
        }

        maps.push_back( { { "name", utf8( map.GetName() ) }, { "footprint", footprint }, { "pads", pads } } );
    }

    return maps;
}


json propertiesJson( int aLib, LIB_SYMBOL& s )
{
    json j = { { "ok", true }, { "name", shownName( s ) }, { "parent", nullptr }, { "parents", json::array() } };

    if( std::shared_ptr<LIB_SYMBOL> parent = s.GetParent().lock() )
    {
        j["parent"] = { { "kiid", kiidStr( parent->m_Uuid ) }, { "name", shownName( *parent ) } };

        for( const auto& [id, name] : SymLibParentsFor( aLib, s.m_Uuid ) )
            j["parents"].push_back( { { "kiid", kiidStr( id ) }, { "name", utf8( UnescapeString( name ) ) } } );
    }

    j["fields"] = fieldRows( s );
    j["keywords"] = utf8( s.GetRawKeyWords() );
    j["keywordsFrom"] = nullptr;

    if( std::shared_ptr<LIB_SYMBOL> from = ancestorWith( s, []( LIB_SYMBOL& a ) { return !a.GetRawKeyWords().IsEmpty(); } ) )
        j["keywordsFrom"] = { { "name", shownName( *from ) }, { "text", utf8( from->GetRawKeyWords() ) } };

    j["filters"] = json::array();
    j["filtersFrom"] = "";

    for( const wxString& filter : s.GetFPFilters() )
        j["filters"].push_back( utf8( filter ) );

    if( s.GetRawFPFilters().IsEmpty() )
    {
        if( std::shared_ptr<LIB_SYMBOL> from =
                    ancestorWith( s, []( LIB_SYMBOL& a ) { return !a.GetRawFPFilters().IsEmpty(); } ) )
        {
            j["filtersFrom"] = shownName( *from );
        }
    }

    // (the map is raw storage: a derived symbol is shown its base's names)
    std::shared_ptr<LIB_SYMBOL> root = s.IsDerived() ? s.GetRootSymbol() : nullptr;
    const LIB_SYMBOL&           base = root ? *root : s;

    j["units"] = s.GetUnitCount();
    j["unitNames"] = json::object();
    j["interchangeable"] = !s.UnitsLocked() || s.GetUnitCount() == 1;

    for( const auto& [unit, name] : base.GetUnitDisplayNames() )
    {
        if( unit >= 1 && unit <= s.GetUnitCount() && !name.IsEmpty() )
            j["unitNames"][std::to_string( unit )] = utf8( name );
    }

    j["bodyStyles"] = s.HasDeMorganBodyStyles() ? "demorgan" : s.IsMultiBodyStyle() ? "custom" : "single";
    j["bodyStyleNames"] = json::array();

    if( !s.HasDeMorganBodyStyles() )
    {
        for( const wxString& name : s.GetBodyStyleNames() )
            j["bodyStyleNames"].push_back( utf8( name ) );
    }

    j["power"] = s.IsLocalPower() ? "local" : s.IsPower() ? "global" : "";
    j["excludeFromSim"] = s.GetExcludedFromSim();
    j["excludeFromBOM"] = s.GetExcludedFromBOM();
    j["excludeFromBoard"] = s.GetExcludedFromBoard();
    j["excludeFromPosFiles"] = s.GetExcludedFromPosFiles();
    j["showPinNumbers"] = s.GetShowPinNumbers();
    j["showPinNames"] = s.GetShowPinNames();
    j["pinNamesInside"] = s.GetPinNameOffset() != 0;
    j["pinNameOffset"] = (double) s.GetPinNameOffset() * 100;
    j["duplicatePinsAreJumpers"] = s.GetDuplicatePinNumbersAreJumpers();
    j["jumperGroups"] = json::array();

    for( const JUMPER_GROUP& group : s.JumperPinGroups().GetAll() )
    {
        wxString names;

        for( const wxString& number : group.GetNames() )
            names << ( names.IsEmpty() ? wxS( "" ) : wxS( ", " ) ) << number;

        j["jumperGroups"].push_back( utf8( names ) );
    }

    // PANEL_SYMBOL_PIN_MAP's rows
    json                  pins = json::array();
    std::set<std::string> seen;

    for( const LIB_SYMBOL::LOGICAL_PIN& logical : s.GetLogicalPins( 0, 0 ) )
    {
        const std::string number = utf8( logical.number );

        if( seen.insert( number ).second )
        {
            pins.push_back( { { "number", number },
                              { "name", utf8( logical.pin->GetName() ) },
                              { "unit", logical.pin->GetUnit() } } );
        }
    }

    std::stable_sort( pins.begin(), pins.end(),
                      []( const json& a, const json& b )
                      {
                          return StrNumCmp( text( a["number"] ), text( b["number"] ) ) < 0;
                      } );
    j["pins"] = pins;
    j["pinMaps"] = pinMapsJson( s );
    j["pinMapsFrom"] = "";

    auto hasMaps = []( LIB_SYMBOL& a )
    {
        return !a.GetPinMaps().IsEmpty() || !a.GetAssociatedFootprints().empty();
    };

    if( !hasMaps( s ) )
    {
        if( std::shared_ptr<LIB_SYMBOL> from = ancestorWith( s, hasMaps ) )
            j["pinMapsFrom"] = shownName( *from );
    }

    j["embedded"] = EmbeddedView( s, EmbeddedJson( s ) );
    return j;
}


// ---------------------------------------------------------------------------------------------
// The dialog's changes: Validate() and TransferDataFromWindow()

void changeField( SCH_FIELD& aField, const json& aChange )
{
    if( aChange.contains( "name" ) && !aField.IsMandatory() )
        aField.SetName( trimmed( aChange["name"] ) );

    if( aChange.contains( "text" ) )
        aField.SetText( text( aChange["text"] ) );

    if( aChange.contains( "visible" ) )
        aField.SetVisible( aChange["visible"].get<bool>() );

    if( aChange.contains( "nameShown" ) )
        aField.SetNameShown( aChange["nameShown"].get<bool>() );
}


void changeFields( LIB_SYMBOL& s, const json& aChanges )
{
    for( const json& id : aChanges.value( "remove", json::array() ) )
    {
        SCH_FIELD* field = fieldOf( s, KIID( text( id ) ) );

        // (someone else may have deleted it)
        if( field && !field->IsMandatory() )
            s.RemoveField( field );
    }

    for( const json& change : aChanges.value( "set", json::array() ) )
    {
        const wxString inherited = text( change.value( "inherited", json() ) );

        if( !inherited.IsEmpty() )
        {
            // The parent's field, changed: the symbol gets one of its own
            SCH_FIELD* own = userField( s, inherited );

            if( !own )
            {
                std::shared_ptr<LIB_SYMBOL> from =
                        ancestorWith( s, [&]( LIB_SYMBOL& a ) { return userField( a, inherited ); } );

                if( !from )
                    continue;

                own = new SCH_FIELD( *userField( *from, inherited ) );
                setKiid( *own, KIID() );
                own->SetParent( &s );
                own->SetOrdinal( s.GetNextFieldOrdinal(), FIELD_T::USER );
                s.AddField( own );
            }

            changeField( *own, change );
            continue;
        }

        SCH_FIELD* field = fieldOf( s, KIID( text( change.value( "kiid", json() ) ) ) );

        if( !field )
            continue;

        std::shared_ptr<LIB_SYMBOL> from;

        if( field->IsMandatory() && field->GetText().IsEmpty() )
            from = mandatorySource( s, field->GetId() );

        if( from )
        {
            const KIID       id = field->m_Uuid;
            const SCH_FIELD  theirs( *from->GetField( field->GetId() ) );
            SCH_FIELD        now( theirs );
            changeField( now, change );

            // (as it was, it goes on being inherited)
            if( now.HasSameContent( theirs ) )
                continue;

            *field = now;
            field->SetParent( &s );
            setKiid( *field, id );
            continue;
        }

        changeField( *field, change );
    }

    for( const json& add : aChanges.value( "add", json::array() ) )
    {
        // OnAddField()
        SCH_FIELD* field = new SCH_FIELD( &s, FIELD_T::USER, trimmed( add.value( "name", json() ) ) );
        const int  size = schIUScale.MilsToIU( DEFAULT_TEXT_SIZE );
        field->SetTextSize( VECTOR2I( size, size ) );
        field->SetVisible( false );
        field->SetOrdinal( s.GetNextFieldOrdinal(), FIELD_T::USER );
        s.AddField( field );
        changeField( *field, add );
    }

    // (names in the order wanted; the ones somebody else added meanwhile stay after them)
    if( aChanges.contains( "order" ) )
    {
        std::vector<SCH_FIELD*> fields;
        s.GetFields( fields );
        std::vector<SCH_FIELD*> ordered;

        for( const json& name : aChanges["order"] )
        {
            if( SCH_FIELD* field = userField( s, text( name ) ) )
                ordered.push_back( field );
        }

        for( SCH_FIELD* field : fields )
        {
            if( !field->IsMandatory() && std::find( ordered.begin(), ordered.end(), field ) == ordered.end() )
                ordered.push_back( field );
        }

        int ordinal = 42; // KiCad's: larger than any mandatory field's id

        for( SCH_FIELD* field : ordered )
            field->SetOrdinal( ordinal++, FIELD_T::USER );
    }

    std::vector<SCH_FIELD*> fields;
    s.GetFields( fields );
    std::set<wxString> names;

    for( const SCH_FIELD* field : fields )
    {
        const wxString name = field->GetUntranslatedName();

        if( name.IsEmpty() )
            refuse( "Fields must have a name.", "fields" );

        if( !names.insert( name.Lower() ).second )
            refuse( "The name '" + utf8( name ) + "' is already in use.", "fields" );
    }

    // A derived symbol's reference can be empty: it is its parent's
    if( s.IsRoot() && UTIL::GetRefDesPrefix( s.GetReferenceField().GetText() ).IsEmpty() )
        refuse( "References must start with a letter.", "fields" );
}


void changeUnits( LIB_SYMBOL& s, const json& c )
{
    if( c.contains( "units" ) )
    {
        const int units = c["units"].get<int>();

        // (the dialog's spin control)
        if( units < 1 || units > 256 )
            refuse( "A symbol has 1 to 256 units.", "units" );

        s.SetUnitCount( units, true );
        std::erase_if( s.GetUnitDisplayNames(), [&]( const auto& kv ) { return kv.first > units; } );
    }

    if( c.contains( "unitNames" ) )
    {
        s.GetUnitDisplayNames().clear();

        for( const auto& [unit, name] : c["unitNames"].items() )
        {
            const int number = std::stoi( unit );

            if( number >= 1 && number <= s.GetUnitCount() && !trimmed( name ).IsEmpty() )
                s.GetUnitDisplayNames()[number] = trimmed( name );
        }
    }

    if( c.contains( "units" ) || c.contains( "unitNames" ) )
    {
        std::set<wxString> seen;

        for( int unit = 1; unit <= s.GetUnitCount(); ++unit )
        {
            auto           it = s.GetUnitDisplayNames().find( unit );
            const wxString name = it != s.GetUnitDisplayNames().end() ? it->second : LIB_SYMBOL::LetterSubReference( unit, 'A' );

            if( !seen.insert( name.Upper() ).second )
                refuse( "The unit name '" + utf8( name ) + "' is already in use.", "unitNames" );
        }
    }

    if( c.contains( "interchangeable" ) )
        s.LockUnits( !c["interchangeable"].get<bool>() );

    if( s.GetUnitCount() == 1 )
        s.LockUnits( false );
}


void changeBodyStyles( LIB_SYMBOL& s, const json& c )
{
    if( !c.contains( "bodyStyles" ) )
        return;

    const std::string kind = c["bodyStyles"].get<std::string>();

    // SetBodyStyleCount() adds and deletes what is drawn by the count there is, so it runs before the flag and the
    // names the count comes from are overwritten
    if( kind == "single" )
    {
        s.SetBodyStyleCount( 1, false, false );
        s.SetHasDeMorganBodyStyles( false );
        s.SetBodyStyleNames( {} );
    }
    else if( kind == "demorgan" )
    {
        s.SetBodyStyleCount( 2, false, true );
        s.SetHasDeMorganBodyStyles( true );
        s.SetBodyStyleNames( {} );
    }
    else
    {
        std::vector<wxString> names;
        std::set<wxString>    seen;

        for( const json& name : c.value( "bodyStyleNames", json::array() ) )
        {
            if( trimmed( name ).IsEmpty() )
                continue;

            if( !seen.insert( trimmed( name ).Lower() ).second )
                refuse( "The body style name '" + utf8( trimmed( name ) ) + "' is already in use.", "bodyStyleNames" );

            names.push_back( trimmed( name ) );
        }

        if( names.size() < 2 )
            refuse( "Custom body styles must have at least 2 entries.", "bodyStyleNames" );

        s.SetBodyStyleCount( (int) names.size(), true, true );
        s.SetHasDeMorganBodyStyles( false );
        s.SetBodyStyleNames( names );
    }
}


void changeJumpers( LIB_SYMBOL& s, const json& aGroups )
{
    JUMPER_GROUP_SET jumpers;
    int              row = 0;

    for( const json& group : aGroups )
    {
        ++row;
        wxStringTokenizer  tokenizer( text( group ), ", \t\r\n", wxTOKEN_STRTOK );
        std::set<wxString> names;

        while( tokenizer.HasMoreTokens() )
        {
            const wxString token = tokenizer.GetNextToken();

            if( !s.HasPinNumber( token ) )
            {
                refuse( "Pin '" + utf8( token ) + "' in jumper pin group " + std::to_string( row )
                                + " does not exist in this symbol.",
                        "jumperGroups" );
            }

            names.insert( token );
        }

        if( std::optional<JUMPER_GROUP> made = JUMPER_GROUP::Make( std::move( names ) ) )
            jumpers.Add( std::move( *made ) );
    }

    s.JumperPinGroups() = jumpers;
}


/// PANEL_SYMBOL_PIN_MAP: harvestGrid(), RenameColumn() and applyColumnFootprint()
void changePinMaps( LIB_SYMBOL& s, const json& aMaps )
{
    PIN_MAP_SET                       maps;
    std::vector<ASSOCIATED_FOOTPRINT> footprints;

    for( const json& entry : aMaps )
    {
        const wxString name = trimmed( entry.value( "name", json() ) );

        if( name.IsEmpty() )
            refuse( "A pin map must have a name.", "pinMaps" );

        if( maps.FindByName( name ) )
            refuse( "A pin map named '" + utf8( name ) + "' already exists.", "pinMaps" );

        PIN_MAP map( name );

        // (items() refers to its json, which has to outlive the loop)
        const json pads = entry.value( "pads", json::object() );

        for( const auto& [pin, pad] : pads.items() )
        {
            const wxString number = wxString::FromUTF8( pin );
            const wxString value = trimmed( pad );
            bool           valid = true;

            if( value.IsEmpty() || value == number )
                continue;

            ExpandStackedPinNotation( value, &valid );

            if( !valid )
                refuse( "Pin map '" + utf8( name ) + "': '" + utf8( value ) + "' isn't a pad or a list such as [1,2].",
                        "pinMaps" );

            map.SetEntry( number, value );
        }

        const wxString fpid = trimmed( entry.value( "footprint", json() ) );

        if( !fpid.IsEmpty() )
        {
            ASSOCIATED_FOOTPRINT assoc;
            assoc.m_FootprintLibId.Parse( fpid );
            assoc.m_MapName = name;

            if( !assoc.m_FootprintLibId.IsValid() )
                refuse( "'" + utf8( fpid ) + "' isn't a footprint such as Package_SO:SOIC-8.", "pinMaps" );

            for( const ASSOCIATED_FOOTPRINT& other : footprints )
            {
                if( other.m_FootprintLibId == assoc.m_FootprintLibId )
                    refuse( utf8( fpid ) + " is already assigned to another pin map.", "pinMaps" );
            }

            footprints.push_back( std::move( assoc ) );
        }

        maps.AddOrReplace( std::move( map ) );
    }

    s.SetPinMaps( maps );
    s.SetAssociatedFootprints( footprints );
}


void changeEmbedded( LIB_SYMBOL& s, const json& c )
{
    json state = EmbeddedJson( s );

    if( c.contains( "fonts" ) )
        state["embedded_fonts"] = c["fonts"].get<bool>();

    for( const json& name : c.value( "remove", json::array() ) )
        state["files"].erase( name.get<std::string>() );

    for( const json& add : c.value( "add", json::array() ) )
    {
        const std::string name = add.value( "name", "" );
        std::string       error;
        json              entry = EmbeddedEntry( name, SHAREDCOPPER::Base64Decode( add.value( "data", "" ) ), &error );

        if( entry.is_null() )
            refuse( error, "embedded" );

        state["files"][name] = entry;
    }

    std::string invalid;

    if( std::string error = EmbeddedCheck( state, &invalid ); !error.empty() )
        refuse( error, "embedded" );

    EmbeddedSet( s, state );
}


/// Everything but the name, which the symbols derived from it have too
void changeSymbol( int aLib, LIB_SYMBOL& s, const json& c )
{
    // (each needs the parent the dialog was filled from)
    if( c.contains( "fields" ) )
        changeFields( s, c["fields"] );

    if( c.contains( "keywords" ) )
        s.SetKeyWords( text( c["keywords"] ) );

    if( c.contains( "filters" ) )
    {
        wxArrayString filters;

        for( const json& filter : c["filters"] )
        {
            if( !trimmed( filter ).IsEmpty() )
                filters.Add( trimmed( filter ) );
        }

        // The parent's, unchanged, go on being inherited
        std::shared_ptr<LIB_SYMBOL> parent = s.GetParent().lock();
        s.SetFPFilters( parent && filters == parent->GetFPFilters() ? wxArrayString() : filters );
    }

    if( c.contains( "pinMaps" ) )
        changePinMaps( s, c["pinMaps"] );

    if( c.contains( "embedded" ) )
        changeEmbedded( s, c["embedded"] );

    if( s.IsDerived() )
    {
        if( c.contains( "parent" ) )
        {
            const KIID  id( text( c["parent"] ) );
            LIB_SYMBOL* parent = SymLibSymbol( aLib, id );
            const auto  choices = SymLibParentsFor( aLib, s.m_Uuid );

            if( !parent
                || std::none_of( choices.begin(), choices.end(), [&]( const auto& choice ) { return choice.first == id; } ) )
            {
                refuse( "The symbol can't be derived from that one.", "parent" );
            }

            s.SetParent( parent );
        }

        // What is drawn, and the flags, are its parent's
        return;
    }

    changeUnits( s, c );
    changeBodyStyles( s, c );

    if( c.contains( "power" ) )
    {
        const std::string power = c["power"].get<std::string>();

        if( power == "local" )
            s.SetLocalPower();
        else if( power == "global" )
            s.SetGlobalPower();
        else
            s.SetNormal();
    }

    auto flag = [&]( const char* aKey, const std::function<void( bool )>& aSet )
    {
        if( c.contains( aKey ) )
            aSet( c[aKey].get<bool>() );
    };

    flag( "excludeFromSim", [&]( bool on ) { s.SetExcludedFromSim( on ); } );
    flag( "excludeFromBOM", [&]( bool on ) { s.SetExcludedFromBOM( on ); } );
    flag( "excludeFromBoard", [&]( bool on ) { s.SetExcludedFromBoard( on ); } );
    flag( "excludeFromPosFiles", [&]( bool on ) { s.SetExcludedFromPosFiles( on ); } );
    flag( "showPinNumbers", [&]( bool on ) { s.SetShowPinNumbers( on ); } );
    flag( "showPinNames", [&]( bool on ) { s.SetShowPinNames( on ); } );
    flag( "duplicatePinsAreJumpers", [&]( bool on ) { s.SetDuplicatePinNumbersAreJumpers( on ); } );

    if( c.contains( "pinNamesInside" ) || c.contains( "pinNameOffset" ) )
    {
        const bool inside = c.contains( "pinNamesInside" ) ? c["pinNamesInside"].get<bool>() : s.GetPinNameOffset() != 0;
        const int  offset = c.contains( "pinNameOffset" ) ? KiROUND( c["pinNameOffset"].get<double>() / 100.0 )
                                                          : s.GetPinNameOffset();

        // KiCad takes an offset of 0 for "outside", so an inside one is never 0
        s.SetPinNameOffset( !inside ? 0 : offset == 0 ? 20 : offset );
    }

    if( c.contains( "jumperGroups" ) )
        changeJumpers( s, c["jumperGroups"] );
}


json set( int aLib, LIB_SYMBOL& aSymbol, const json& c )
{
    const KIID id = aSymbol.m_Uuid;
    wxString   name;

    if( c.contains( "name" ) )
    {
        name = EscapeString( trimmed( c["name"] ), CTX_LIBID );

        if( std::string error = SymLibNameError( aLib, name, id ); !error.empty() )
            refuse( error, "name" );
    }

    // On a copy, so that a change that is refused leaves the symbol as it was
    LIB_SYMBOL changed( aSymbol );
    setKiid( changed, id );
    changeSymbol( aLib, changed, c );

    SYM_LIB_EDIT edit( aLib, id, true );
    SymViewerSuspend( aLib );
    aSymbol = changed;

    if( !name.IsEmpty() && name != aSymbol.GetName() )
        SymLibRename( aLib, id, name );

    json ops = edit.Finish();
    SymViewerResume( aLib );
    return { { "ok", true }, { "ops", ops } };
}


// ---------------------------------------------------------------------------------------------
// Derived symbols

/// DIALOG_UPDATE_SYMBOL_FIELDS::updateFieldsList()
json inheritedFields( LIB_SYMBOL& s )
{
    std::shared_ptr<LIB_SYMBOL> parent = s.GetParent().lock();

    if( !parent )
        return fail( "This isn't a derived symbol." );

    json               fields = json::array();
    std::set<wxString> names;

    for( FIELD_T id : MANDATORY_FIELDS )
        fields.push_back( { { "name", utf8( GetDefaultFieldName( id, UNTRANSLATED ) ) }, { "mandatory", true } } );

    std::unique_ptr<LIB_SYMBOL> flat = parent->Flatten();

    for( LIB_SYMBOL* symbol : { flat.get(), &s } )
    {
        std::vector<SCH_FIELD*> own;
        symbol->GetFields( own );

        for( const SCH_FIELD* field : own )
        {
            if( !field->IsMandatory() )
                names.insert( field->GetName() );
        }
    }

    for( const wxString& name : names )
        fields.push_back( { { "name", utf8( name ) }, { "mandatory", false } } );

    return { { "ok", true }, { "parent", shownName( *parent ) }, { "fields", fields } };
}


json updateFields( int aLib, LIB_SYMBOL& s, const json& in )
{
    if( !s.IsDerived() )
        return fail( "This isn't a derived symbol." );

    LIB_FIELD_SYNC_OPTIONS options;
    options.m_updateAllFields = false;

    for( const json& name : in.value( "fields", json::array() ) )
        options.m_updateFields.insert( text( name ) );

    options.m_removeExtraFields = in.value( "removeExtra", false );
    options.m_resetVisibility = in.value( "visibility", false );
    options.m_resetEffects = in.value( "effects", false );
    options.m_resetPositions = in.value( "positions", false );
    options.m_resetText = in.value( "text", false );
    options.m_resetEmptyText = in.value( "emptyText", false );

    SYM_LIB_EDIT edit( aLib, s.m_Uuid );
    SymViewerSuspend( aLib );
    s.SyncFieldsFromParent( options );
    json ops = edit.Finish();
    SymViewerResume( aLib );
    return { { "ok", true }, { "ops", ops } };
}


json flatten( int aLib, LIB_SYMBOL& s )
{
    if( !s.IsDerived() )
        return fail( "This isn't a derived symbol." );

    std::unique_ptr<LIB_SYMBOL> flat = s.Flatten();

    // Its fields go on being the same ones; what it had from its parent is its own now
    for( SCH_ITEM& item : flat->GetDrawItems() )
    {
        const SCH_FIELD* field = item.Type() == SCH_FIELD_T ? static_cast<const SCH_FIELD*>( &item ) : nullptr;
        const SCH_FIELD* own = !field                ? nullptr
                               : field->IsMandatory() ? s.GetField( field->GetId() )
                                                      : userField( s, field->GetUntranslatedName() );

        setKiid( item, own ? own->m_Uuid : KIID() );
    }

    SYM_LIB_EDIT edit( aLib, s.m_Uuid );
    SymViewerSuspend( aLib );
    s = *flat;
    s.SetParentName( wxEmptyString );
    json ops = edit.Finish();
    SymViewerResume( aLib );
    return { { "ok", true }, { "ops", ops } };
}


// ---------------------------------------------------------------------------------------------
// SCH_INSPECTION_TOOL::CheckSymbol()

json check( LIB_SYMBOL& s, const json& in )
{
    std::vector<wxString> messages;
    CheckLibSymbol( &s, messages, KiROUND( in.value( "grid", 1270000.0 ) / 100.0 ), &unitsProvider() );

    json out = json::array();

    for( wxString message : messages )
    {
        message.Replace( wxS( "<br>" ), wxS( "\n" ) );
        message.Replace( wxS( "<b>" ), wxEmptyString );
        message.Replace( wxS( "</b>" ), wxEmptyString );
        message.Trim().Trim( false );
        out.push_back( { { "info", message.StartsWith( wxS( "Info:" ) ) }, { "text", utf8( message ) } } );
    }

    return { { "ok", true }, { "messages", out } };
}


json step( int aLib, const json& in )
{
    const std::string op = in.value( "op", "" );
    LIB_SYMBOL*       symbol = SymLibSymbol( aLib, KIID( text( in.value( "kiid", json() ) ) ) );

    if( !symbol )
        return fail( "That symbol isn't in this library anymore" );

    if( op == "get" )
        return propertiesJson( aLib, *symbol );

    if( op == "set" )
        return set( aLib, *symbol, in.value( "changes", json::object() ) );

    if( op == "file" )
    {
        std::string bytes;

        if( !EmbeddedBytes( *symbol, in.value( "name", "" ), &bytes ) )
            return fail( "The symbol has no such file" );

        return { { "ok", true }, { "data", SHAREDCOPPER::Base64Encode( bytes ) } };
    }

    if( op == "inherited" )
        return inheritedFields( *symbol );

    if( op == "update" )
        return updateFields( aLib, *symbol, in );

    if( op == "flatten" )
        return flatten( aLib, *symbol );

    if( op == "check" )
        return check( *symbol, in );

    return fail( "no such step" );
}

} // namespace


std::string SHAREDCOPPER::SymProperties( int aLib, const std::string& aJson )
{
    json in = json::parse( aJson, nullptr, false );

    if( !in.is_object() )
        return fail( "a step is a JSON object" ).dump();

    try
    {
        return step( aLib, in ).dump();
    }
    catch( const REFUSED& e )
    {
        return fail( e.error, e.at ).dump();
    }
    catch( const json::exception& e )
    {
        return fail( std::string( "a value of the wrong kind: " ) + e.what() ).dump();
    }
}
