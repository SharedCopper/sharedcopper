/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper design blocks (see design_blocks.h).
 */

#include "design_blocks.h"
#include "lib_tables.h"

#include <design_block.h>
#include <design_block_io.h>
#include <ki_exception.h>
#include <string_utils.h>

#include <algorithm>
#include <memory>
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
