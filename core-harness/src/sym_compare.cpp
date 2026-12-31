/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: Compare Library with File for a symbol library (lib_compare.h).
 */

#include "lib_compare.h"
#include "sch_symbols.h"
#include "sym_library.h"

#include <diff_merge/sym_lib_differ.h>
#include <lib_symbol.h>
#include <string_utils.h>

#include <algorithm>

using json = nlohmann::json;
using namespace SHAREDCOPPER;

namespace
{
using BY_NAME = KICAD_DIFF::SYM_LIB_DIFFER::SYMBOL_MAP;


std::string utf8( const wxString& aStr )
{
    return std::string( aStr.ToUTF8() );
}


/// By name, as a person reads it
BY_NAME symbolsOf( int aLib )
{
    BY_NAME out;

    for( const LIB_SYMBOL* symbol : SymLibAll( aLib ) )
        out.emplace( UnescapeString( symbol->GetName() ), symbol );

    return out;
}
} // namespace


std::string SHAREDCOPPER::SymLibCompare( int aLib, int aOther )
{
    if( !SymLibOpen( aLib ) || !SymLibOpen( aOther ) )
        return json{ { "ok", false }, { "error", "no such library" } }.dump();

    const BY_NAME here = symbolsOf( aLib );
    const BY_NAME file = symbolsOf( aOther );
    const size_t  both = std::count_if( here.begin(), here.end(),
                                        [&]( const auto& aSymbol ) { return file.contains( aSymbol.first ); } );

    return LibCompareJson( KICAD_DIFF::SYM_LIB_DIFFER( here, file ).Diff(), both, schIUScale );
}


std::string SHAREDCOPPER::SymLibComparePart( int aLib, int aOther, const std::string& aName, int aUnit, int aBodyStyle )
{
    const wxString    name = wxString::FromUTF8( aName );
    const LIB_SYMBOL* sides[2] = {};
    const int         libs[2] = { aLib, aOther };
    json              out = { { "ok", true }, { "units", 0 }, { "bodyStyles", 0 } };

    for( int i : { 0, 1 } )
    {
        const BY_NAME symbols = symbolsOf( libs[i] );
        const auto    it = symbols.find( name );

        if( it == symbols.end() )
            continue;

        sides[i] = it->second;

        // (where they have different numbers of units, the names of the one with more)
        if( sides[i]->GetUnitCount() > out["units"].get<int>() )
        {
            out["units"] = sides[i]->GetUnitCount();
            out["unitNames"] = json::array();

            for( int u = 1; u <= sides[i]->GetUnitCount(); ++u )
                out["unitNames"].push_back( utf8( sides[i]->GetUnitDisplayName( u, true ) ) );
        }

        if( sides[i]->GetBodyStyleCount() > out["bodyStyles"].get<int>() )
        {
            out["bodyStyles"] = sides[i]->GetBodyStyleCount();
            out["bodyStyleNames"] = json::array();

            for( int b = 1; b <= sides[i]->GetBodyStyleCount(); ++b )
                out["bodyStyleNames"].push_back( utf8( sides[i]->GetBodyStyleDescription( b, true ) ) );
        }
    }

    if( !sides[0] && !sides[1] )
        return json{ { "ok", false }, { "error", "no such symbol" } }.dump();

    const auto has = [&]( const LIB_SYMBOL* aSymbol )
    {
        return aSymbol && aUnit <= aSymbol->GetUnitCount() && aBodyStyle <= std::max( 1, aSymbol->GetBodyStyleCount() );
    };

    BOX2I box;
    bool  first = true;

    for( const LIB_SYMBOL* symbol : sides )
    {
        if( !has( symbol ) )
            continue;

        const BOX2I its = SchSymbolBox( *symbol, aUnit, aBodyStyle );
        box = first ? its : box.Merge( its );
        first = false;
    }

    for( int i : { 0, 1 } )
    {
        if( has( sides[i] ) )
            out[i ? "file" : "here"] = SchSymbolSvg( *sides[i], aUnit, aBodyStyle, box );
    }

    return out.dump();
}
