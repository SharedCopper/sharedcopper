/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: Compare Library with File, for symbol and footprint libraries: SYMBOL_EDITOR_CONTROL's and
 * FOOTPRINT_EDITOR_CONTROL's CompareLibraryWithFile() without the dialogs. KiCad's SYM_LIB_DIFFER and FP_LIB_DIFFER find
 * what differs: parts by name; in a part, pins, pads, and fields by theirs, graphics by what is nearest.
 */

#ifndef SHAREDCOPPER_LIB_COMPARE_H
#define SHAREDCOPPER_LIB_COMPARE_H

#include <diff_merge/kicad_diff_types.h>
#include <eda_units.h>

#include <nlohmann/json.hpp>

#include <string>
#include <vector>

namespace SHAREDCOPPER
{
/// The parts that the open library @a aLib and @a aOther (the file's, opened with SymLibLoad() or FpLibLoad(); the caller
/// frees it) don't have alike:
/// {"ok", "same": how many are, "parts": [{"name", "status": "here" | "file" (only there) | "changed", "changes":
///   [{"name", "here", "file"}] (its own), "items": [{"type", "key"? (a pin's number, a field's name), "status",
///   "changes"}]}]} or {"ok": false, "error"}
std::string SymLibCompare( int aLib, int aOther );
std::string FpLibCompare( int aLib, int aOther );

/// How a part looks in both, to one scale:
/// a symbol: {"ok", "here"? and "file"?: an SVG (none: it hasn't the unit or body style), "units", "unitNames",
///   "bodyStyles", "bodyStyleNames"}
/// a footprint: {"ok", "here"? and "file"?: FootprintShapes()}
std::string SymLibComparePart( int aLib, int aOther, const std::string& aName, int aUnit, int aBodyStyle );
std::string FpLibComparePart( int aLib, int aOther, const std::string& aName );


inline nlohmann::json LibCompareChanges( const std::vector<KICAD_DIFF::PROPERTY_DELTA>& aDeltas,
                                         const EDA_IU_SCALE&                            aScale )
{
    nlohmann::json out = nlohmann::json::array();

    for( const KICAD_DIFF::PROPERTY_DELTA& d : aDeltas )
    {
        const wxString here = d.before.ToDisplayString( EDA_UNITS::MM, aScale );
        const wxString file = d.after.ToDisplayString( EDA_UNITS::MM, aScale );

        // (nothing to read where both say the same)
        if( here != file )
        {
            out.push_back( { { "name", std::string( d.name.ToUTF8() ) },
                             { "here", std::string( here.ToUTF8() ) },
                             { "file", std::string( file.ToUTF8() ) } } );
        }
    }

    return out;
}


inline const char* LibCompareStatus( KICAD_DIFF::CHANGE_KIND aKind )
{
    switch( aKind )
    {
    case KICAD_DIFF::CHANGE_KIND::ADDED: return "file";
    case KICAD_DIFF::CHANGE_KIND::REMOVED: return "here";
    default: return "changed";
    }
}


/// @a aDiff: from the open library to the file. @a aBoth: how many names both have.
inline std::string LibCompareJson( const KICAD_DIFF::DOCUMENT_DIFF& aDiff, size_t aBoth, const EDA_IU_SCALE& aScale )
{
    nlohmann::json parts = nlohmann::json::array();

    for( const KICAD_DIFF::ITEM_CHANGE& c : aDiff.changes )
    {
        const std::string status = LibCompareStatus( c.kind );
        nlohmann::json    part = { { "name", std::string( c.refdes.value_or( wxString() ).ToUTF8() ) },
                                   { "status", status },
                                   { "changes", nlohmann::json::array() },
                                   { "items", nlohmann::json::array() } };

        if( status == "changed" )
        {
            part["changes"] = LibCompareChanges( c.properties, aScale );
            --aBoth;

            for( const KICAD_DIFF::ITEM_CHANGE& i : c.children )
            {
                nlohmann::json item = { { "type", std::string( i.DisplayType().ToUTF8() ) },
                                        { "status", LibCompareStatus( i.kind ) },
                                        { "changes", LibCompareChanges( i.properties, aScale ) } };

                if( i.refdes )
                    item["key"] = std::string( i.refdes->ToUTF8() );

                part["items"].push_back( std::move( item ) );
            }
        }

        parts.push_back( std::move( part ) );
    }

    return nlohmann::json{ { "ok", true }, { "same", aBoth }, { "parts", std::move( parts ) } }.dump();
}
} // namespace SHAREDCOPPER

#endif
