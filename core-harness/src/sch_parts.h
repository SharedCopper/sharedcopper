/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The schematic's parts and their pins as a board knows them, by reference and pad number: for the code that moves a
 * part's nets between its pins (sch_swap.cpp, sch_pins.cpp). Compiled against eeschema's headers only.
 */

#ifndef SHAREDCOPPER_SCH_PARTS_H
#define SHAREDCOPPER_SCH_PARTS_H

#include <lib_symbol.h>
#include <project.h>
#include <sch_pin.h>
#include <sch_screen.h>
#include <sch_symbol.h>
#include <sch_tool_utils.h>
#include <schematic.h>

#include <algorithm>
#include <map>
#include <set>
#include <string>
#include <vector>

namespace SHAREDCOPPER::SCH_PARTS
{
/// One placed unit of a part.
struct PLACED
{
    SCH_SYMBOL*    symbol;
    SCH_SHEET_PATH path;

    int Unit() const { return symbol->GetUnitSelection( &path ); }
};


/// The schematic's parts by reference, each with its placed units by number.
inline std::map<wxString, std::vector<PLACED>> partsOf( SCHEMATIC& aSch )
{
    std::map<wxString, std::vector<PLACED>> out;

    for( const SCH_SHEET_PATH& path : aSch.BuildSheetListSortedByPageNumbers() )
    {
        for( SCH_ITEM* item : path.LastScreen()->Items().OfType( SCH_SYMBOL_T ) )
        {
            SCH_SYMBOL* symbol = static_cast<SCH_SYMBOL*>( item );
            wxString    ref = symbol->GetRef( &path );

            if( !symbol->IsPower() && !ref.IsEmpty() && !ref.StartsWith( wxS( "#" ) ) )
                out[ref].push_back( { symbol, path } );
        }
    }

    for( auto& [ref, units] : out )
    {
        std::sort( units.begin(), units.end(),
                   []( const PLACED& a, const PLACED& b )
                   {
                       const int ua = a.Unit(), ub = b.Unit();
                       return ua != ub ? ua < ub : a.symbol->m_Uuid < b.symbol->m_Uuid;
                   } );
    }

    return out;
}


/// Why a symbol's pins and unit cannot change here, or nothing: another placement of its sheet would change with it.
inline std::string sharedBy( const SCHEMATIC& aSch, const SCH_SYMBOL& aSymbol )
{
    std::set<wxString> sheets;
    std::set<wxString> projects;

    if( !SymbolHasSheetInstances( aSymbol, aSch.Project().GetProjectName(), &sheets, &projects ) )
        return {};

    return projects.empty() ? "its sheet is used more than once" : "its sheet is shared with another project";
}


inline wxString padOf( const SCH_PIN* aPin, const SCH_SHEET_PATH& aPath )
{
    return aPin->GetEffectivePadNumber( aPath );
}


/// Is the pin in every unit of a part that has several?
inline bool isCommon( const SCH_SYMBOL* aSymbol, const SCH_PIN* aPin )
{
    return aSymbol->GetUnitCount() > 1 && aPin->GetLibPin() && aPin->GetLibPin()->GetUnit() == 0;
}


/// Why a pin cannot trade nets, or nothing.
inline std::string unfit( const SCH_SYMBOL* aSymbol, const SCH_PIN* aPin )
{
    if( aPin->IsPower() )
        return "is a power pin that connects by its name";

    if( aPin->GetStackedPinNumbers().size() > 1 )
        return "stands for several pins";

    if( isCommon( aSymbol, aPin ) )
        return "belongs to every unit";

    return {};
}
} // namespace SHAREDCOPPER::SCH_PARTS

#endif
