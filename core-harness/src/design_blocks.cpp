/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper design blocks (see design_blocks.h).
 */

#include "design_blocks.h"
#include "lib_tables.h"

#include <design_block.h>
#include <design_block_io.h>
#include <eda_group.h>
#include <ki_exception.h>
#include <string_utils.h>

#include <algorithm>
#include <fstream>
#include <memory>
#include <set>
#include <sstream>
#include <vector>

using json = nlohmann::ordered_json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


wxString wx( const std::string& aStr )
{
    return wxString::FromUTF8( aStr );
}


/// The library table dialog's status for a design block library
std::string checkLibrary( const std::string& aPath )
{
    std::string err;
    SHAREDCOPPER::DesignBlockRows( aPath, &err );
    return err;
}


/// The folder of a block's library, or empty with @a aError
std::string libraryPath( int aSch, const std::string& aLib, std::string* aError )
{
    SHAREDCOPPER::LIBRARIES tables( SHAREDCOPPER::LIB_KIND::DESIGN_BLOCK, SHAREDCOPPER::LibProject( aSch ), std::string() );
    wxString                why;
    std::string             path = tables.Path( wx( aLib ), &why );

    if( path.empty() )
        *aError = why.IsEmpty() ? "There is no design block library '" + aLib + "' here." : utf8( why );

    return path;
}


/// Why a block can't have this name, or empty. A block is a folder and files of its name, which have to be good on
/// every system a project is opened on.
std::string badName( const std::string& aName )
{
    const wxString name = wx( aName );

    if( name.IsEmpty() )
        return "A design block must have a name.";

    for( wxUniChar c : name )
    {
        if( c.GetValue() < ' ' || wxString( wxS( "\\/:*?\"<>|" ) ).Find( c ) != wxNOT_FOUND )
        {
            return "A design block's name can't contain "
                   + ( c.GetValue() < ' ' ? std::string( "control characters" ) : "'" + utf8( wxString( c ) ) + "'" ) + ".";
        }
    }

    if( name.StartsWith( wxS( "." ) ) || name.EndsWith( wxS( "." ) ) )
        return "A design block's name can't start or end with a period.";

    return "";
}


[[maybe_unused]] const bool g_registered =
        SHAREDCOPPER::SetLibraryCheck( SHAREDCOPPER::LIB_KIND::DESIGN_BLOCK, checkLibrary );

} // namespace


json SHAREDCOPPER::DesignBlockRows( const std::string& aLibDir, std::string* aError )
{
    json            rows = json::array();
    DESIGN_BLOCK_IO io;
    wxArrayString   names;
    const wxString  path = wx( aLibDir );

    try
    {
        io.DesignBlockEnumerate( names, path, false );
    }
    catch( const IO_ERROR& e )
    {
        *aError = utf8( e.What() );
        return nullptr;
    }

    std::vector<wxString> sorted( names.begin(), names.end() );
    std::sort( sorted.begin(), sorted.end(),
               []( const wxString& a, const wxString& b )
               {
                   return StrNumCmp( a, b, CMP_T::CASE_SENSITIVE ) < 0;
               } );

    for( const wxString& name : sorted )
    {
        try
        {
            std::unique_ptr<DESIGN_BLOCK> block( io.DesignBlockLoad( path, name, true ) );
            json                          fields = json::object();

            for( const auto& [key, value] : block->GetFields() )
                fields[utf8( key )] = utf8( value );

            json row = json::array();
            row.push_back( utf8( name ) );
            row.push_back( utf8( block->GetLibDescription() ) );
            row.push_back( utf8( block->GetKeywords() ) );
            row.push_back( !block->GetSchematicFile().IsEmpty() );
            row.push_back( !block->GetBoardFile().IsEmpty() );
            row.push_back( std::move( fields ) );
            rows.push_back( std::move( row ) );
        }
        catch( const IO_ERROR& e )
        {
            if( aError->empty() )
                *aError = utf8( e.What() );
        }
    }

    return rows;
}


std::string SHAREDCOPPER::LibDesignBlockCatalog( int aSch )
{
    LIBRARIES tables( LIB_KIND::DESIGN_BLOCK, LibProject( aSch ), std::string() );
    json      libs = json::array(), errors = json::array();

    for( const LIBRARY_ENTRY& entry : tables.Own() )
    {
        std::string err = utf8( entry.error );
        json        rows = err.empty() ? DesignBlockRows( entry.path, &err ) : json();
        json        lib = json::object();

        lib["nickname"] = utf8( entry.nickname );
        lib["scope"] = entry.scope == LIB_SCOPE::PROJECT ? "project" : "user";
        lib["uri"] = utf8( entry.uri );
        lib["blocks"] = rows.is_null() ? json::array() : rows;

        if( !err.empty() )
            lib["error"] = LibMessage( entry, err );

        libs.push_back( std::move( lib ) );
    }

    for( const wxString& e : tables.TableErrors() )
        errors.push_back( utf8( e ) );

    json out = json::object();
    out["ok"] = true;
    out["libs"] = std::move( libs );
    out["tableErrors"] = std::move( errors );
    return out.dump();
}


std::string SHAREDCOPPER::DesignBlockMeta( const std::string& aJson )
{
    auto refuse = []( const std::string& aWhy )
    {
        return json{ { "ok", false }, { "error", aWhy } }.dump();
    };

    const json in = json::parse( aJson, nullptr, false );

    if( !in.is_object() )
        return refuse( "bad design block" );

    if( std::string why = badName( in.value( "name", "" ) ); !why.empty() )
        return refuse( why );

    json                  fields = json::object();
    std::set<std::string> seen;

    // DIALOG_DESIGN_BLOCK_PROPERTIES::TransferDataFromGrid(): a field has a name, and no other the same one
    for( const json& field : in.value( "fields", json::array() ) )
    {
        if( !field.is_array() || field.size() != 2 || !field[0].is_string() || !field[1].is_string() )
            return refuse( "bad design block field" );

        const std::string name = field[0].get<std::string>();

        if( name.empty() )
            return refuse( "Fields must have a name." );

        if( !seen.insert( name ).second )
            return refuse( "There are two fields named '" + name + "'." );

        fields[name] = field[1];
    }

    json meta = json::object();
    meta["description"] = in.value( "description", "" );
    meta["keywords"] = in.value( "keywords", "" );
    meta["fields"] = std::move( fields );
    return json{ { "ok", true }, { "text", meta.dump( 0 ) } }.dump();
}


bool SHAREDCOPPER::ParseDesignBlockRef( const nlohmann::json& aJson, DESIGN_BLOCK_REF* aRef )
{
    if( !aJson.is_object() || !aJson.contains( "lib" ) || !aJson["lib"].is_string() || !aJson.contains( "name" )
        || !aJson["name"].is_string() )
    {
        return false;
    }

    aRef->lib = aJson["lib"].get<std::string>();
    aRef->name = aJson["name"].get<std::string>();
    return !aRef->lib.empty() && badName( aRef->name ).empty();
}


bool SHAREDCOPPER::DesignBlockText( int aSch, const DESIGN_BLOCK_REF& aRef, const std::string& aExt,
                                    std::string* aText, std::string* aError )
{
    const std::string lib = libraryPath( aSch, aRef.lib, aError );

    if( lib.empty() )
        return false;

    std::ifstream in( lib + "/" + aRef.name + ".kicad_block/" + aRef.name + "." + aExt, std::ios::binary );

    if( !in )
    {
        *aError = "The design block '" + aRef.name + "' has no "
                  + ( aExt == "kicad_pcb" ? std::string( "layout." ) : std::string( "schematic." ) );
        return false;
    }

    std::ostringstream text;
    text << in.rdbuf();
    *aText = text.str();
    return true;
}


void SHAREDCOPPER::DescribeBlockGroup( const EDA_GROUP& aGroup, nlohmann::json* aReply )
{
    if( !aGroup.GetName().IsEmpty() )
        ( *aReply )["name"] = std::string( aGroup.GetName().utf8_str() );

    if( const LIB_ID& id = aGroup.GetDesignBlockLibId(); id.IsValid() )
    {
        ( *aReply )["block"] = { { "lib", std::string( id.GetLibNickname().c_str() ) },
                                 { "name", std::string( id.GetLibItemName().c_str() ) } };
    }
}


json SHAREDCOPPER::DesignBlockFields( int aSch, const DESIGN_BLOCK_REF& aRef )
{
    json              fields = json::array();
    std::string       err;
    const std::string lib = libraryPath( aSch, aRef.lib, &err );

    if( lib.empty() )
        return fields;

    try
    {
        DESIGN_BLOCK_IO               io;
        std::unique_ptr<DESIGN_BLOCK> block( io.DesignBlockLoad( wx( lib ), wx( aRef.name ), true ) );

        for( const auto& [name, value] : block->GetFields() )
            fields.push_back( json::array( { utf8( name ), utf8( value ) } ) );
    }
    catch( const IO_ERROR& )
    {
        // (its file can't be read: the block has no fields)
    }

    return fields;
}
