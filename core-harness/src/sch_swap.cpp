/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper pin swaps on the schematic: see sch_swap.h.
 */

#include "sch_swap.h"
#include "sch_collab.h"
#include "sch_viewer.h"
#include "schematic.h"
#include "swap_tags.h"

#include <lib_symbol.h>
#include <project.h>
#include <sch_commit.h>
#include <sch_field.h>
#include <sch_pin.h>
#include <sch_screen.h>
#include <sch_symbol.h>
#include <schematic.h>
#include <sch_tool_utils.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <map>
#include <memory>
#include <set>
#include <stdexcept>
#include <tuple>
#include <vector>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aText )
{
    return aText.ToStdString( wxConvUTF8 );
}


/// One placed unit of a part.
struct PLACED
{
    SCH_SYMBOL*    symbol;
    SCH_SHEET_PATH path;

    int Unit() const { return symbol->GetUnitSelection( &path ); }
};


/// The schematic's parts by reference, each with its placed units by number.
std::map<wxString, std::vector<PLACED>> partsOf( SCHEMATIC& aSch )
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
std::string sharedBy( const SCHEMATIC& aSch, const SCH_SYMBOL& aSymbol )
{
    std::set<wxString> sheets;
    std::set<wxString> projects;

    if( !SymbolHasSheetInstances( aSymbol, aSch.Project().GetProjectName(), &sheets, &projects ) )
        return {};

    return projects.empty() ? "its sheet is used more than once" : "its sheet is shared with another project";
}


wxString padOf( const SCH_PIN* aPin, const SCH_SHEET_PATH& aPath )
{
    return aPin->GetEffectivePadNumber( aPath );
}


/// Is the pin in every unit of a part that has several?
bool isCommon( const SCH_SYMBOL* aSymbol, const SCH_PIN* aPin )
{
    return aSymbol->GetUnitCount() > 1 && aPin->GetLibPin() && aPin->GetLibPin()->GetUnit() == 0;
}


/// A unit's own pins, in the order of their places on the symbol.
std::vector<SCH_PIN*> ownPins( const PLACED& aUnit )
{
    std::vector<SCH_PIN*> pins;

    for( SCH_PIN* pin : aUnit.symbol->GetPins( &aUnit.path ) )
    {
        if( !isCommon( aUnit.symbol, pin ) )
            pins.push_back( pin );
    }

    auto at = []( const SCH_PIN* p )
    {
        const VECTOR2I pos = p->GetLocalPosition();
        return std::make_tuple( pos.x, pos.y, p->GetNumber() );
    };

    std::sort( pins.begin(), pins.end(), [&]( SCH_PIN* a, SCH_PIN* b ) { return at( a ) < at( b ); } );
    return pins;
}


/// A pin's name without what tells units apart: digits, and @a aLetter if given ("IN1+" and "IN2+", "INA+" and "INB+").
wxString plainName( const SCH_PIN* aPin, const wxString& aLetter )
{
    wxString out;

    for( wxUniChar c : aPin->GetBaseName() )
    {
        if( !( c >= '0' && c <= '9' ) )
            out += c;
    }

    if( !aLetter.IsEmpty() )
        out.Replace( aLetter, wxEmptyString );

    return out;
}


/// Can two units do each other's job: the same pins at the same places?
bool alike( const PLACED& a, const PLACED& b )
{
    const std::vector<SCH_PIN*> pinsA = ownPins( a );
    const std::vector<SCH_PIN*> pinsB = ownPins( b );

    if( pinsA.empty() || pinsA.size() != pinsB.size() || a.symbol->GetBodyStyle() != b.symbol->GetBodyStyle() )
        return false;

    const wxString letterA = a.symbol->SubReference( a.Unit(), false );
    const wxString letterB = b.symbol->SubReference( b.Unit(), false );

    for( size_t i = 0; i < pinsA.size(); i++ )
    {
        const SCH_PIN* pa = pinsA[i];
        const SCH_PIN* pb = pinsB[i];

        if( pa->GetLocalPosition() != pb->GetLocalPosition() || pa->GetOrientation() != pb->GetOrientation()
            || pa->GetLength() != pb->GetLength() || pa->GetType() != pb->GetType() || pa->GetShape() != pb->GetShape() )
        {
            return false;
        }

        if( plainName( pa, wxEmptyString ) != plainName( pb, wxEmptyString )
            && plainName( pa, letterA ) != plainName( pb, letterB ) )
        {
            return false;
        }
    }

    return true;
}


/// Why a pin cannot trade nets, or nothing.
std::string unfit( const SCH_SYMBOL* aSymbol, const SCH_PIN* aPin )
{
    if( aPin->IsPower() )
        return "is a power pin that connects by its name";

    if( aPin->GetStackedPinNumbers().size() > 1 )
        return "stands for several pins";

    if( isCommon( aSymbol, aPin ) )
        return "belongs to every unit";

    return {};
}


/// The first few of @a aNames: a swap's name in the router's messages needs no more.
std::string shortList( const std::vector<std::string>& aNames )
{
    std::string out;

    for( size_t i = 0; i < aNames.size() && i < 3; i++ )
        out += ( i ? " " : "" ) + aNames[i];

    return aNames.size() > 3 ? out + "..." : out;
}

} // namespace


json SHAREDCOPPER::SchSwapTags( int aSch )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    json       swaps = json::array();
    json       errors = json::array();
    json       notes = json::array();

    if( !sch )
        errors.push_back( "bad schematic handle" );

    const std::map<wxString, std::vector<PLACED>> parts = sch ? partsOf( *sch ) : std::map<wxString, std::vector<PLACED>>();

    for( const auto& [ref, units] : parts )
    {
        const std::string     part = utf8( ref );
        std::set<std::string> texts;
        std::string           shared;
        bool                  offBoard = false;

        for( const PLACED& unit : units )
        {
            if( const SCH_FIELD* field = unit.symbol->FindFieldCaseInsensitive( wxString::FromUTF8( SWAP_FIELD ) ) )
            {
                const std::string text = utf8( field->GetShownText( &unit.path, INTERNAL ) );

                if( !ParseSwapTag( text ).Empty() )
                    texts.insert( text );
            }

            offBoard = offBoard || unit.symbol->GetExcludedFromBoard( &unit.path );

            if( shared.empty() )
                shared = sharedBy( *sch, *unit.symbol );
        }

        if( texts.empty() || offBoard )
            continue;

        auto wrong = [&]( const std::string& aWhat )
        {
            errors.push_back( part + "'s " + SWAP_FIELD + " field: " + aWhat );
        };

        if( texts.size() > 1 )
        {
            wrong( "its units have different ones; give them all the same" );
            continue;
        }

        const SWAP_TAG tag = ParseSwapTag( *texts.begin() );
        const size_t   errorsBefore = errors.size();
        json           found = json::array();

        for( const std::string& error : tag.errors )
            wrong( error );

        if( tag.units )
        {
            // Each unit joins the first set of units it is like
            std::vector<std::vector<const PLACED*>> sets;

            for( const PLACED& unit : units )
            {
                auto it = std::find_if( sets.begin(), sets.end(),
                                        [&]( const std::vector<const PLACED*>& s ) { return alike( *s.front(), unit ); } );

                if( it == sets.end() )
                    sets.push_back( { &unit } );
                else
                    it->push_back( &unit );
            }

            for( const std::vector<const PLACED*>& set : sets )
            {
                if( set.size() < 2 )
                    continue;

                json                     members = json::array();
                std::vector<std::string> names;

                for( const PLACED* unit : set )
                {
                    json pads = json::array();
                    names.push_back( part + utf8( unit->symbol->SubReference( unit->Unit(), false ) ) );

                    for( SCH_PIN* pin : ownPins( *unit ) )
                    {
                        if( const std::string why = unfit( unit->symbol, pin ); !why.empty() )
                            wrong( "pin " + utf8( pin->GetNumber() ) + " " + why );

                        pads.push_back( utf8( padOf( pin, unit->path ) ) );
                    }

                    members.push_back( pads );
                }

                found.push_back( { { "name", shortList( names ) }, { "part", part }, { "kind", "units" }, { "units", members } } );
            }

            if( found.empty() )
                wrong( "\"units\" needs at least two identical placed units" );
        }

        for( const std::vector<std::string>& group : tag.groups )
        {
            json              members = json::array();
            const SCH_SYMBOL* home = nullptr;

            for( const std::string& number : group )
            {
                const wxString                                  wanted = wxString::FromUTF8( number );
                std::vector<std::pair<const PLACED*, SCH_PIN*>> pins;

                for( const PLACED& unit : units )
                {
                    for( SCH_PIN* pin : unit.symbol->GetPins( &unit.path ) )
                    {
                        if( pin->GetNumber() == wanted )
                            pins.emplace_back( &unit, pin );
                    }
                }

                if( pins.empty() )
                {
                    const bool someMissing = units.front().symbol->GetUnitCount() > (int) units.size();
                    wrong( "there is no pin " + number + ( someMissing ? " on its placed units" : "" ) );
                    continue;
                }

                const PLACED* unit = pins.front().first;
                SCH_PIN*      pin = pins.front().second;
                std::string   why = unfit( unit->symbol, pin );

                if( why.empty() && pins.size() > 1 )
                    why = "is on the symbol more than once";

                if( why.empty() && home && home != unit->symbol )
                    why = "is in a different unit from the first pin in its group (all pins of a group must be in the same unit)";

                if( !why.empty() )
                    wrong( "pin " + number + " " + why );

                if( !home )
                    home = unit->symbol;

                members.push_back( json::array( { utf8( padOf( pin, unit->path ) ) } ) );
            }

            found.push_back( { { "name", part + " " + shortList( group ) }, { "part", part }, { "kind", "pins" }, { "units", members } } );
        }

        if( errors.size() > errorsBefore )
            continue;

        if( !shared.empty() )
        {
            notes.push_back( "Skipped swaps on " + part + ": " + shared );
            continue;
        }

        swaps.insert( swaps.end(), found.begin(), found.end() );
    }

    return { { "swaps", swaps }, { "errors", errors }, { "notes", notes } };
}


json SHAREDCOPPER::SchFollowSwaps( int aSch, const json& aSwapped )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return { { "ok", false }, { "error", "bad schematic handle" } };

    struct SPOT
    {
        const PLACED* unit = nullptr;
        SCH_PIN*      pin = nullptr;
    };

    const std::map<wxString, std::vector<PLACED>> parts = partsOf( *sch );
    std::vector<std::pair<SCH_PIN*, SCH_PIN*>>    pinSwaps;  // in order
    std::vector<std::pair<const PLACED*, int>>    unitMoves; // the unit number each gets
    std::set<std::pair<SCH_SYMBOL*, SCH_SCREEN*>> touched;

    try
    {
        for( const json& swap : aSwapped )
        {
            const std::string part = swap.at( "part" ).get<std::string>();
            const auto        placed = parts.find( wxString::FromUTF8( part ) );

            if( placed == parts.end() )
                throw std::runtime_error( part + " is no longer on the schematic" );

            std::map<std::string, SPOT> byPad;

            for( const PLACED& unit : placed->second )
            {
                if( const std::string shared = sharedBy( *sch, *unit.symbol ); !shared.empty() )
                    throw std::runtime_error( part + " cannot change: " + shared );

                for( SCH_PIN* pin : unit.symbol->GetPins( &unit.path ) )
                {
                    if( !isCommon( unit.symbol, pin ) )
                        byPad[utf8( padOf( pin, unit.path ) )] = { &unit, pin };
                }
            }

            // Where a move's pads are: on one unit
            auto spot = [&]( const json& aPads ) -> SPOT
            {
                SPOT first;

                for( const json& pad : aPads )
                {
                    const auto it = byPad.find( pad.get<std::string>() );

                    if( it == byPad.end() )
                        throw std::runtime_error( part + " has no pin " + pad.get<std::string>() + " on the schematic any more" );

                    if( first.unit && first.unit != it->second.unit )
                        throw std::runtime_error( part + "'s units changed on the schematic" );

                    if( !first.unit )
                        first = it->second;
                }

                if( !first.unit )
                    throw std::runtime_error( "a swap without pins at " + part );

                return first;
            };

            if( swap.at( "kind" ) == "units" )
            {
                // The symbol whose wires carry the nets that are at "to" now becomes that unit
                for( const json& move : swap.at( "moves" ) )
                {
                    const PLACED* from = spot( move.at( "from" ) ).unit;
                    unitMoves.emplace_back( from, spot( move.at( "to" ) ).unit->Unit() );
                    touched.insert( { from->symbol, from->path.LastScreen() } );
                }

                continue;
            }

            // Pin "to" goes where pin "from" was, for all at once: as swaps of two pins, one after another
            std::vector<SCH_PIN*>        pins;
            std::map<SCH_PIN*, SCH_PIN*> wants; // the pin whose first place each pin is to have
            std::map<SCH_PIN*, SCH_PIN*> has;   // and the one whose first place it has so far

            for( const json& move : swap.at( "moves" ) )
            {
                const SPOT from = spot( move.at( "from" ) );
                const SPOT to = spot( move.at( "to" ) );

                if( from.unit != to.unit )
                    throw std::runtime_error( part + "'s units changed on the schematic" );

                pins.push_back( to.pin );
                wants[to.pin] = from.pin;
                has[to.pin] = to.pin;
                touched.insert( { to.unit->symbol, to.unit->path.LastScreen() } );
            }

            for( SCH_PIN* pin : pins )
            {
                if( has[pin] == wants[pin] )
                    continue;

                const auto other = std::find_if( pins.begin(), pins.end(), [&]( SCH_PIN* p ) { return has[p] == wants[pin]; } );

                if( other == pins.end() )
                    throw std::runtime_error( "the moves at " + part + " do not close" );

                pinSwaps.emplace_back( pin, *other );
                std::swap( has[pin], has[*other] );
            }
        }
    }
    catch( const std::exception& e )
    {
        return { { "ok", false }, { "error", e.what() } };
    }

    if( touched.empty() )
        return { { "ok", true }, { "ops", json::array() } };

    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );

    for( const auto& [symbol, screen] : touched )
        commit->Modify( symbol, screen, RECURSE_MODE::RECURSE );

    std::set<SCH_SYMBOL*> swapped;

    for( const auto& [first, second] : pinSwaps )
    {
        if( SwapPinGeometry( first, second ) )
            swapped.insert( static_cast<SCH_SYMBOL*>( first->GetParentSymbol() ) );
    }

    // (Pins connect at the same places as before, all of them, so the wires need nothing)
    for( SCH_SYMBOL* symbol : swapped )
        symbol->UpdatePins();

    for( const auto& [placed, unit] : unitMoves )
    {
        placed->symbol->SetUnit( unit );
        placed->symbol->SetUnitSelection( &placed->path, unit );
    }

    json ops = SchPushCaptured( aSch, *commit, wxS( "Swap Pins" ) );
    SchViewerRefresh( aSch );
    return { { "ok", true }, { "ops", ops } };
}
