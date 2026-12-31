/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the fields tables of libraries (lib_fields_table.h), whatever is in them.
 */

#include "lib_fields_table.h"

#include <map>
#include <utility>

using json = nlohmann::json;
using namespace SHAREDCOPPER;

namespace
{
std::map<std::pair<std::string, int>, std::unique_ptr<LIB_FIELDS_TABLE>> g_tables;

const char* const NOT_OPEN = "no fields table of this library is open";


/// The open table, as the library is now.
LIB_FIELDS_TABLE* tableOf( const std::string& aKind, int aLib )
{
    auto it = g_tables.find( { aKind, aLib } );

    if( it == g_tables.end() )
        return nullptr;

    if( !it->second->Sync() )
    {
        g_tables.erase( it );
        return nullptr;
    }

    return it->second.get();
}
} // namespace


std::string SHAREDCOPPER::LibFieldsTableOpen( const std::string& aKind, int aLib, const std::string& aRequestJson )
{
    json req = json::parse( aRequestJson.empty() ? "{}" : aRequestJson, nullptr, false );

    if( !req.is_object() )
        return FieldsTableError( "expected a JSON object" ).dump();

    LibFieldsTableClose( aKind, aLib );

    // (and those of libraries that were closed since)
    std::erase_if( g_tables, []( const auto& aEntry ) { return !aEntry.second->Sync(); } );

    std::unique_ptr<LIB_FIELDS_TABLE> table = aKind == "symbol" ? SymFieldsTable( aLib ) : FpFieldsTable( aLib );

    if( !table )
        return FieldsTableError( "no such library" ).dump();

    if( std::string err = table->Start( req ); !err.empty() )
        return FieldsTableError( err ).dump();

    json out = table->View();
    g_tables[{ aKind, aLib }] = std::move( table );
    return out.dump();
}


std::string SHAREDCOPPER::LibFieldsTableView( const std::string& aKind, int aLib )
{
    LIB_FIELDS_TABLE* table = tableOf( aKind, aLib );
    return ( table ? table->View() : FieldsTableError( NOT_OPEN ) ).dump();
}


std::string SHAREDCOPPER::LibFieldsTableDo( const std::string& aKind, int aLib, const std::string& aActionsJson )
{
    LIB_FIELDS_TABLE* table = tableOf( aKind, aLib );
    return ( table ? table->Do( aActionsJson ) : FieldsTableError( NOT_OPEN ) ).dump();
}


std::string SHAREDCOPPER::LibFieldsTableExport( const std::string& aKind, int aLib, const std::string& aFormatJson )
{
    LIB_FIELDS_TABLE* table = tableOf( aKind, aLib );
    return ( table ? table->Export( aFormatJson ) : FieldsTableError( NOT_OPEN ) ).dump();
}


std::string SHAREDCOPPER::LibFieldsTableApply( const std::string& aKind, int aLib )
{
    LIB_FIELDS_TABLE* table = tableOf( aKind, aLib );

    if( !table )
        return FieldsTableError( NOT_OPEN ).dump();

    json result = table->Apply();

    if( result.value( "ok", false ) )
        result["changed"] = !result["ops"].empty();

    return result.dump();
}


void SHAREDCOPPER::LibFieldsTableClose( const std::string& aKind, int aLib )
{
    g_tables.erase( { aKind, aLib } );
}


std::string SHAREDCOPPER::LibFieldsPresets( const std::string& aKind, const std::string& aOwnJson )
{
    FIELDS_TABLE_BOM_SETTINGS own;
    const std::vector<BOM_PRESET> builtIn = aKind == "symbol" ? SymFieldsPresets() : FpFieldsPresets();
    SetBomPresetLists( own, json::parse( aOwnJson, nullptr, false ) );

    // (what a table starts with)
    for( const BOM_PRESET& preset : builtIn )
    {
        if( preset.name == BOM_PRESET::DefaultEditing().name )
            own.m_BomSettings = preset;
    }

    own.m_BomFmtSettings = BOM_FMT_PRESET::CSV();

    return BomPresetsJson( own, builtIn ).dump();
}


std::string SHAREDCOPPER::LibFieldsPresetSave( const std::string& aOwnJson, const std::string& aChangeJson )
{
    FIELDS_TABLE_BOM_SETTINGS own;
    const json                change = json::parse( aChangeJson, nullptr, false );

    if( !change.is_object() )
        return FieldsTableError( "expected a JSON object" ).dump();

    SetBomPresetLists( own, json::parse( aOwnJson, nullptr, false ) );

    if( std::string err = BomPresetSave( own, change ); !err.empty() )
        return FieldsTableError( err ).dump();

    return json{ { "ok", true }, { "own", BomPresetLists( own ) } }.dump();
}
