/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: Find by Properties and Match Properties (properties_tools.h). The search follows
 * DIALOG_FIND_BY_PROPERTIES (which items, which are alike, the expression made of them, a footprint's fields by their
 * names), and the copying MATCH_PROPERTIES_TOOL::applyToTargets(). Derived from KiCad sources (Copyright The KiCad
 * Developers, GPL-3.0-or-later).
 */

#include "properties_tools.h"
#include "capture.h"
#include "harness.h"
#include "item_properties.h"
#include "selection.h"

#include <base_units.h>
#include <board.h>
#include <board_commit.h>
#include <footprint.h>
#include <pad.h>
#include <pcb_field.h>
#include <pcb_generated_table.h>
#include <pcb_group.h>
#include <pcb_track.h>
#include <pcbexpr_evaluator.h>
#include <preview_items/selection_area.h>
#include <properties/property.h>
#include <properties/property_mgr.h>
#include <tool/tool_manager.h>
#include <tools/hover_picker.h>
#include <tools/match_properties.h>
#include <tools/pcb_selection_tool.h>
#include <units_provider.h>
#include <zone.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <set>
#include <vector>

using json = nlohmann::json;
using namespace MATCH_PROPERTIES_CATALOG;

namespace
{
std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


std::string kiidStr( const BOARD_ITEM& aItem )
{
    return utf8( aItem.m_Uuid.AsString() );
}


std::string err( const std::string& aMessage )
{
    return json{ { "ok", false }, { "error", aMessage }, { "ops", json::array() } }.dump();
}


UNITS_PROVIDER& unitsProvider()
{
    static UNITS_PROVIDER units( pcbIUScale, EDA_UNITS::MM );
    return units;
}


BOARD_ITEM* itemOf( BOARD& aBoard, const json& aKiid )
{
    return aKiid.is_string() ? aBoard.ResolveItem( KIID( wxString::FromUTF8( aKiid.get<std::string>() ) ), true )
                             : nullptr;
}


std::vector<wxString> namesOf( const json& aIn, const char* aKey )
{
    std::vector<wxString> names;

    if( aIn.contains( aKey ) && aIn[aKey].is_array() )
    {
        for( const json& name : aIn[aKey] )
        {
            if( name.is_string() )
                names.push_back( wxString::FromUTF8( name.get<std::string>() ) );
        }
    }

    return names;
}


/// DIALOG_FIND_BY_PROPERTIES::collectAllBoardItems()
std::vector<BOARD_ITEM*> allItems( BOARD& aBoard )
{
    std::vector<BOARD_ITEM*> items( aBoard.Tracks().begin(), aBoard.Tracks().end() );

    for( FOOTPRINT* fp : aBoard.Footprints() )
    {
        // (the footprint editor's is the document itself)
        if( !aBoard.IsFootprintHolder() )
            items.push_back( fp );

        items.insert( items.end(), fp->Pads().begin(), fp->Pads().end() );

        for( PCB_FIELD* field : fp->GetFields() )
            items.push_back( field );

        items.insert( items.end(), fp->GraphicalItems().begin(), fp->GraphicalItems().end() );
        items.insert( items.end(), fp->Zones().begin(), fp->Zones().end() );
    }

    items.insert( items.end(), aBoard.Drawings().begin(), aBoard.Drawings().end() );
    items.insert( items.end(), aBoard.Zones().begin(), aBoard.Zones().end() );
    items.insert( items.end(), aBoard.Groups().begin(), aBoard.Groups().end() );
    return items;
}


wxString quoted( wxString aText )
{
    aText.Replace( wxS( "'" ), wxS( "\\'" ) );
    return wxS( "'" ) + aText + wxS( "'" );
}


/// The fields an expression can name as properties (getQueryableFootprintFieldNames(), of every footprint). Not the
/// reference: as a property, A.Reference is true for a footprint's pads too.
std::set<wxString> fieldNames( const BOARD& aBoard )
{
    PROPERTY_MANAGER&  pm = PROPERTY_MANAGER::Instance();
    std::set<wxString> names = { wxS( "Value" ), wxS( "Datasheet" ), wxS( "Description" ) };

    for( const FOOTPRINT* fp : aBoard.Footprints() )
    {
        for( const PCB_FIELD* field : fp->GetFields() )
        {
            const wxString name = field->GetUntranslatedName();

            if( !name.IsEmpty() && !pm.GetProperty( TYPE_HASH( FOOTPRINT ), name ) )
                names.insert( name );
        }
    }

    return names;
}


/// normalizeQueryFieldAliases(): A.Part_Number is A.getField('Part Number')
wxString withFields( const wxString& aExpression, const BOARD& aBoard )
{
    std::vector<std::pair<wxString, wxString>> aliases;

    for( const wxString& name : fieldNames( aBoard ) )
    {
        wxString alias = wxS( "A." ) + name;
        alias.Replace( wxS( " " ), wxS( "_" ) );
        aliases.emplace_back( alias, wxS( "A.getField(" ) + quoted( name ) + wxS( ")" ) );
    }

    // (the longest name that fits)
    std::stable_sort( aliases.begin(), aliases.end(),
                      []( const auto& a, const auto& b )
                      {
                          return a.first.length() > b.first.length();
                      } );

    auto inName = [&]( size_t aPos )
    {
        const wxUniChar c = aExpression[aPos];
        return wxIsalnum( c ) || c == '_';
    };

    wxString out;
    bool     inString = false;

    for( size_t i = 0; i < aExpression.length(); )
    {
        if( aExpression[i] == '\'' && ( i == 0 || aExpression[i - 1] != '\\' ) )
            inString = !inString;

        auto alias = aliases.end();

        if( !inString && aExpression[i] == 'A' && ( i == 0 || !inName( i - 1 ) ) )
        {
            alias = std::find_if( aliases.begin(), aliases.end(),
                                  [&]( const auto& a )
                                  {
                                      const size_t end = i + a.first.length();
                                      return aExpression.compare( i, a.first.length(), a.first ) == 0
                                             && ( end >= aExpression.length() || !inName( end ) );
                                  } );
        }

        if( alias != aliases.end() )
        {
            out += alias->second;
            i += alias->first.length();
        }
        else
        {
            out += aExpression[i++];
        }
    }

    return out;
}


/// @a aQuery compiled; why not, when it is no expression
std::string compiled( const BOARD& aBoard, const wxString& aQuery, PCBEXPR_UCODE& code )
{
    const wxString   expression = withFields( aQuery, aBoard );
    PCBEXPR_COMPILER compiler( new PCBEXPR_UNIT_RESOLVER() );
    PCBEXPR_CONTEXT  preflight( 0, F_Cu );
    wxString         error;

    compiler.SetErrorCallback(
            [&]( const wxString& aMessage, int )
            {
                if( error.IsEmpty() )
                    error = aMessage;
            } );

    if( !compiler.Compile( expression, &code, &preflight ) || !error.IsEmpty() )
        return error.IsEmpty() ? std::string( "This expression could not be read." ) : utf8( error );

    if( code.ReferencesItemB() )
        return "Only A can be used here: there is no second item to compare it with.";

    return "";
}


bool canCompile( const BOARD& aBoard, const wxString& aQuery )
{
    PCBEXPR_UCODE code;
    return compiled( aBoard, aQuery, code ).empty();
}


/// The items @a aQuery is true for on one of their layers, unless it is only checked
std::string matching( BOARD& aBoard, const wxString& aQuery, bool aCheckOnly, std::vector<BOARD_ITEM*>& aOut )
{
    PCBEXPR_UCODE     code;
    const std::string why = compiled( aBoard, aQuery, code );

    if( aCheckOnly || !why.empty() )
        return why;

    for( BOARD_ITEM* item : allItems( aBoard ) )
    {
        for( PCB_LAYER_ID layer : item->GetLayerSet().Seq() )
        {
            PCBEXPR_CONTEXT context( 0, layer );
            context.SetItems( item, nullptr );

            const LIBEVAL::VALUE* result = code.Run( &context );

            if( result && result->AsDouble() != 0.0 )
            {
                aOut.push_back( item );
                break;
            }
        }
    }

    return "";
}


/// What A.Type is for it: a part's fields are texts
wxString kindOf( const BOARD_ITEM& aItem )
{
    return ENUM_MAP<KICAD_T>::Instance().ToString( aItem.Type() );
}


struct CRITERION
{
    wxString name;
    bool     same;
    json     value;
};


/// The items alike (@a aIn as BoardFindByProperties() takes it), and the expression that says so
std::string alike( BOARD& aBoard, const json& aIn, std::vector<BOARD_ITEM*>& aOut, json& aReply )
{
    std::vector<BOARD_ITEM*> like;
    std::set<wxString>       typeNames;

    for( const json& kiid : aIn.value( "like", json::array() ) )
    {
        BOARD_ITEM* item = itemOf( aBoard, kiid );

        if( !item )
            return "This item is no longer on the board.";

        like.push_back( item );
        typeNames.insert( kindOf( *item ) );
    }

    if( like.empty() )
        return "Select the item whose properties to look for.";

    std::vector<CRITERION> criteria;
    json                   skipped = json::array();
    wxString               query;

    // (an expression is tried on every kind of item, and a part's items answer for the part)
    for( const wxString& name : typeNames )
        query += ( query.IsEmpty() ? wxString() : wxString( wxS( " || " ) ) ) + wxS( "A.Type == " ) + quoted( name );

    if( typeNames.size() > 1 )
        query = wxS( "(" ) + query + wxS( ")" );

    SHAREDCOPPER::UpdatePropertyLists( aBoard );

    const std::vector<BOARD_ITEM*> board = allItems( aBoard );
    const std::set<wxString>       fields = fieldNames( aBoard );

    for( bool same : { true, false } )
    {
        for( const wxString& name : namesOf( aIn, same ? "same" : "different" ) )
        {
            CRITERION c{ name, same, nullptr };

            for( size_t i = 0; i < like.size(); i++ )
            {
                json value;

                if( !SHAREDCOPPER::ItemPropertyValue( *like[i], name, value ) || ( i && value != c.value ) )
                    return utf8( name ) + " is not the same for everything selected.";

                c.value = value;
            }

            wxString term = SHAREDCOPPER::ItemPropertyExpression( *like.front(), name, same );

            // ("not visible" is also true for what is neither, and no net for what can't have one)
            auto lacksIt = [&]( BOARD_ITEM* aItem )
            {
                json value;
                return typeNames.contains( kindOf( *aItem ) )
                       && !SHAREDCOPPER::ItemPropertyValue( *aItem, name, value );
            };

            // (withFields() takes a dimension's "Value" for the part's field)
            if( like.front()->Type() != PCB_FOOTPRINT_T && fields.contains( name ) )
                term.clear();

            if( ( term.StartsWith( wxS( "!" ) ) || term.EndsWith( wxS( "== ''" ) ) )
                && std::ranges::any_of( board, lacksIt ) )
            {
                term.clear();
            }

            if( !term.IsEmpty() && canCompile( aBoard, term ) )
                query += wxS( " && " ) + term;
            else
                skipped.push_back( utf8( name ) );

            criteria.push_back( std::move( c ) );
        }
    }

    for( BOARD_ITEM* item : board )
    {
        if( !typeNames.contains( kindOf( *item ) ) )
            continue;

        const bool match = std::all_of( criteria.begin(), criteria.end(),
                                        [&]( const CRITERION& c )
                                        {
                                            json value;
                                            return SHAREDCOPPER::ItemPropertyValue( *item, c.name, value )
                                                   && ( value == c.value ) == c.same;
                                        } );

        if( match )
            aOut.push_back( item );
    }

    aReply["query"] = utf8( query );

    if( !skipped.empty() )
        aReply["skipped"] = skipped;

    return "";
}


PCB_SELECTION_TOOL* selectionTool( int aBoard )
{
    TOOL_MANAGER* tools = SHAREDCOPPER::GetToolManager( aBoard );

    // (registered and set up by the first request about the selection)
    if( tools && !tools->GetTool<PCB_SELECTION_TOOL>() )
        SHAREDCOPPER::SelectionGet( aBoard );

    return tools ? tools->GetTool<PCB_SELECTION_TOOL>() : nullptr;
}


/// The common keys and the kind's own, as MATCH_PROPERTIES_DIALOG lists them
std::set<wxString> keysFor( const wxString& aFamily )
{
    std::set<wxString> keys;

    for( const wxString& key : AllSafeKeys() )
    {
        if( FamiliesFor( key ).contains( aFamily ) )
            keys.insert( key );
    }

    return keys;
}
} // namespace


std::string SHAREDCOPPER::BoardFindByProperties( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   in = json::parse( aJson, nullptr, false );

    if( !board || !in.is_object() )
        return err( "No board is open." );

    std::vector<BOARD_ITEM*> found;
    json                     reply = { { "ok", true } };
    const wxString           query = wxString::FromUTF8( in.value( "query", "" ) ).Trim().Trim( false );
    const bool               checkOnly = in.value( "check", false );
    const std::string        why = query.IsEmpty() ? alike( *board, in, found, reply )
                                                   : matching( *board, query, checkOnly, found );

    if( !why.empty() )
        return err( why );

    if( checkOnly )
        return reply.dump();

    if( in.value( "select", false ) )
    {
        json kiids = json::array();

        if( in.value( "add", false ) )
            kiids = json::parse( SelectionGet( aBoard ) ).value( "selection", json::array() );

        std::set<std::string> there;

        for( const json& kiid : kiids )
            there.insert( kiid.get<std::string>() );

        for( BOARD_ITEM* item : found )
        {
            if( std::string kiid = kiidStr( *item ); !there.contains( kiid ) )
                kiids.push_back( kiid );
        }

        reply.update( json::parse( SelectionSet( aBoard, kiids.dump() ) ) );
    }

    BOX2I bbox;

    for( BOARD_ITEM* item : found )
        bbox.Merge( item->GetBoundingBox() );

    if( !found.empty() )
        reply["bbox"] = json::array( { bbox.GetX(), bbox.GetY(), bbox.GetWidth(), bbox.GetHeight() } );

    reply["count"] = found.size();
    return reply.dump();
}


std::string SHAREDCOPPER::BoardExpressionNames( int aBoard )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "No board is open." );

    // DIALOG_FIND_BY_PROPERTIES::onScintillaCharAdded(), and what the rules' own editor adds
    std::set<wxString> names = { wxS( "Type" ), wxS( "NetClass" ), wxS( "NetName" ), wxS( "ComponentClass" ) };

    for( TYPE_ID type : { TYPE_HASH( PCB_TRACK ), TYPE_HASH( PCB_VIA ), TYPE_HASH( PCB_ARC ), TYPE_HASH( PAD ),
                          TYPE_HASH( FOOTPRINT ), TYPE_HASH( ZONE ), TYPE_HASH( PCB_SHAPE ), TYPE_HASH( PCB_TEXT ) } )
    {
        for( const PROPERTY_BASE* prop : PROPERTY_MANAGER::Instance().GetProperties( type ) )
        {
            if( !prop->IsHiddenFromPropertiesManager() && !prop->IsHiddenFromDesignEditors() )
                names.insert( prop->Name() );
        }
    }

    names.merge( fieldNames( *board ) );

    json properties = json::array(), functions = json::array();

    for( wxString name : names )
    {
        name.Replace( wxS( " " ), wxS( "_" ) );

        // (some mean different things on different items, or have a "-" in their name)
        if( canCompile( *board, wxS( "A." ) + name + wxS( " == A." ) + name ) )
            properties.push_back( utf8( name ) );
    }

    for( const wxString& signature : PCBEXPR_BUILTIN_FUNCTIONS::Instance().GetSignatures() )
    {
        if( !signature.Contains( wxS( "DEPRECATED" ) ) )
            functions.push_back( utf8( signature ) );
    }

    return json{ { "ok", true }, { "properties", properties }, { "functions", functions } }.dump();
}


std::string SHAREDCOPPER::BoardMatchInfo( int aBoard, const std::string& aKiid )
{
    BOARD*      board = GetBoard( aBoard );
    BOARD_ITEM* item = board ? itemOf( *board, aKiid ) : nullptr;
    wxString    family = item ? Family( *item ) : wxString();

    if( family.IsEmpty() )
        return err( "Nothing can be copied from this item." );

    json properties = json::array();

    for( const wxString& key : keysFor( family ) )
    {
        properties.push_back( { { "key", utf8( key ) },
                                { "label", utf8( PropertyLabel( key ) ) },
                                { "default", DefaultKeys().contains( key ) } } );
    }

    std::stable_sort( properties.begin(), properties.end(),
                      []( const json& a, const json& b )
                      {
                          return a["label"].get<std::string>() < b["label"].get<std::string>();
                      } );

    return json{ { "ok", true }, { "kind", utf8( FamilyLabel( family ) ) }, { "properties", properties } }.dump();
}


std::string SHAREDCOPPER::BoardMatchTargets( int aBoard, const std::string& aJson )
{
    BOARD*              board = GetBoard( aBoard );
    json                in = json::parse( aJson, nullptr, false );
    PCB_SELECTION_TOOL* tool = board ? selectionTool( aBoard ) : nullptr;

    if( !tool || !in.is_object() )
        return err( "No board is open." );

    BOARD_ITEM* source = itemOf( *board, in.value( "source", json() ) );

    if( !source )
        return err( "The item to copy from is gone." );

    auto accepts = [&]( BOARD_ITEM& aItem )
    {
        return &aItem != source && Compatible( *source, aItem );
    };

    auto point = []( const json& aAt )
    {
        return aAt.is_array() && aAt.size() == 2
                       ? VECTOR2I( KiROUND( aAt[0].get<double>() ), KiROUND( aAt[1].get<double>() ) )
                       : VECTOR2I();
    };

    json reply = { { "ok", true }, { "items", json::array() } };

    if( in.contains( "from" ) )
    {
        KIGFX::PREVIEW::SELECTION_AREA area;
        area.SetOrigin( point( in["from"] ) );
        area.SetEnd( point( in.value( "to", json() ) ) );
        area.SetMode( area.GetEnd().x >= area.GetOrigin().x ? SELECTION_MODE::INSIDE_RECTANGLE
                                                            : SELECTION_MODE::TOUCHING_RECTANGLE );

        for( BOARD_ITEM* item : tool->CollectMultiple( area ) )
        {
            if( accepts( *item ) )
                reply["items"].push_back( kiidStr( *item ) );
        }
    }
    else
    {
        const VECTOR2I at( KiROUND( in.value( "x", 0.0 ) ), KiROUND( in.value( "y", 0.0 ) ) );

        if( BOARD_ITEM* item = HOVER_PICKER( GetToolManager( aBoard ) ).Pick( at, accepts ) )
        {
            reply["items"].push_back( kiidStr( *item ) );
            reply["text"] = utf8( item->GetItemDescription( &unitsProvider(), false ) );
        }
    }

    return reply.dump();
}


std::string SHAREDCOPPER::BoardMatchApply( int aBoard, const std::string& aJson )
{
    BOARD*      board = GetBoard( aBoard );
    json        in = json::parse( aJson, nullptr, false );
    BOARD_ITEM* source = board && in.is_object() ? itemOf( *board, in.value( "source", json() ) ) : nullptr;

    if( !source )
        return err( "The item to copy from is gone." );

    std::set<wxString> keys;

    for( const wxString& key : namesOf( in, "keys" ) )
    {
        if( AllSafeKeys().contains( key ) )
            keys.insert( key );
    }

    if( !AnyEnabledFor( *source, keys ) )
        return err( "Choose at least one property to copy." );

    std::vector<BOARD_ITEM*> targets;

    for( const json& kiid : in.value( "targets", json::array() ) )
    {
        BOARD_ITEM* target = itemOf( *board, kiid );

        if( target && target != source && Compatible( *source, *target ) )
            targets.push_back( target );
    }

    int      changed = 0;
    int      refused = 0;
    wxString why;

    json result = PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& aCommit )
            {
                PROPERTY_COMMIT_HANDLER handler( &aCommit );

                for( BOARD_ITEM* target : targets )
                {
                    // On a copy first: a commit takes what it is told is modified as changed, teardrops with it
                    const std::unique_ptr<BOARD_ITEM> trial( static_cast<BOARD_ITEM*>( target->Clone() ) );
                    const MATCH_PROPERTIES_RESULT     copied = Copy( *source, *trial, keys );

                    if( !copied )
                    {
                        refused++;
                        why = copied.m_Error;
                    }

                    if( !copied || !copied.m_Changed )
                        continue;

                    aCommit.Modify( target );
                    Copy( *source, *target, keys );
                    changed++;

                    // A generated table is laid out from its cells' formatting
                    if( IsGeneratedTableType( target->Type() ) )
                        static_cast<PCB_GENERATED_TABLE*>( target )->RebuildCells( *board );
                    else if( IsGeneratedTableCell( target ) )
                        static_cast<PCB_GENERATED_TABLE*>( target->GetParent() )->RebuildCells( *board );
                }
            },
            _( "Match Properties" ) );

    result["changed"] = changed;

    if( refused && targets.size() == 1 )
        result["message"] = utf8( why );
    else if( refused )
        result["message"] = std::to_string( refused ) + " of " + std::to_string( targets.size() )
                            + " items were left as they were. " + utf8( why );

    return result.dump();
}
