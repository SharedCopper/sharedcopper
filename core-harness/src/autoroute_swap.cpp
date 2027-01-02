/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper autorouting, pin swaps on the board: see autoroute_swap.h.
 */

#include "autoroute_swap.h"

#include <board.h>
#include <footprint.h>
#include <netinfo.h>
#include <pad.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <map>
#include <stdexcept>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


/// Is this net only KiCad's name for a pad that is connected to nothing?
bool isOpen( const std::string& aNet )
{
    return aNet.empty() || aNet.starts_with( "unconnected-(" );
}


/// The words of a Specctra text: parentheses, and strings with or without quotes.
class WORDS
{
public:
    explicit WORDS( const std::string& aText ) : m_text( aText ) {}

    /// The next word, or an empty one at the end. @a aQuoted: it was in quotes (so not a parenthesis).
    std::string Next( bool* aQuoted = nullptr )
    {
        static const std::string space = " \t\r\n";
        const size_t             from = m_text.find_first_not_of( space, m_at );

        if( aQuoted )
            *aQuoted = false;

        if( from == std::string::npos )
        {
            m_at = m_text.size();
            return {};
        }

        if( m_text[from] == '(' || m_text[from] == ')' )
        {
            m_at = from + 1;
            return m_text.substr( from, 1 );
        }

        if( m_text[from] == '"' )
        {
            const size_t to = std::min( m_text.find( '"', from + 1 ), m_text.size() );
            m_at = std::min( to + 1, m_text.size() );

            if( aQuoted )
                *aQuoted = true;

            return m_text.substr( from + 1, to - from - 1 );
        }

        const size_t to = std::min( m_text.find_first_of( space + "()", from ), m_text.size() );
        m_at = to;
        return m_text.substr( from, to - from );
    }

    /// Where the words read so far end.
    size_t At() const { return m_at; }

private:
    const std::string& m_text;
    size_t             m_at = 0;
};


/// The pairs of a session's was_is: "<part>-<pin>" of the pin a net was at, and of the one it is at. @a aRange: where
/// the whole list is in the text (empty if there is none).
std::vector<std::pair<std::string, std::string>> wasIs( const std::string& aSes, std::pair<size_t, size_t>* aRange = nullptr )
{
    std::vector<std::pair<std::string, std::string>> pairs;
    WORDS                                            words( aSes );
    int                                              depth = 0;
    bool                                             inside = false;
    bool                                             quoted = false;

    for( std::string word = words.Next( &quoted ); quoted || !word.empty(); word = words.Next( &quoted ) )
    {
        if( quoted )
            continue;

        if( word == ")" )
        {
            if( --depth == 1 && inside )
            {
                if( aRange )
                    aRange->second = words.At();

                return pairs;
            }

            continue;
        }

        if( word != "(" )
            continue;

        ++depth;
        const size_t      open = words.At() - 1;
        const std::string what = words.Next();

        if( depth == 2 && what == "was_is" )
        {
            inside = true;

            if( aRange )
                *aRange = { open, open };
        }
        else if( inside && depth == 3 && what == "pins" )
        {
            const std::string was = words.Next();
            pairs.emplace_back( was, words.Next() );
        }
        else if( what == ")" )
        {
            --depth;
        }
    }

    return pairs;
}

} // namespace


std::string SHAREDCOPPER::SessionWithoutSwaps( const std::string& aSes )
{
    std::pair<size_t, size_t> range( 0, 0 );
    wasIs( aSes, &range );
    return aSes.substr( 0, range.first ) + aSes.substr( range.second );
}


std::vector<PAD*> SHAREDCOPPER::PadsOfPart( const BOARD* aBoard, const std::string& aPart )
{
    const wxString   ref = wxString::FromUTF8( aPart );
    const FOOTPRINT* found = nullptr;

    for( const FOOTPRINT* fp : aBoard->Footprints() )
    {
        if( fp->GetReference() != ref )
            continue;

        if( found )
            throw std::runtime_error( "the board has more than one " + aPart );

        found = fp;
    }

    if( !found )
        throw std::runtime_error( aPart + " is not on the board" );

    return std::vector<PAD*>( found->Pads().begin(), found->Pads().end() );
}


PAD* SHAREDCOPPER::OnlyPad( const std::vector<PAD*>& aPads, const std::string& aPart, const std::string& aNumber )
{
    const wxString number = wxString::FromUTF8( aNumber );
    PAD*           found = nullptr;

    for( PAD* pad : aPads )
    {
        if( pad->GetNumber() != number )
            continue;

        if( found )
            throw std::runtime_error( aPart + " has more than one pad " + aNumber + " on the board" );

        found = pad;
    }

    if( !found )
        throw std::runtime_error( aPart + " has no pad " + aNumber + " on the board" );

    return found;
}


std::vector<PAD*> SHAREDCOPPER::FreePads( const BOARD* aBoard, const json& aSwaps )
{
    std::vector<PAD*> out;

    for( const json& swap : aSwaps )
    {
        if( !swap.contains( "uses" ) )
            continue;

        const std::string       part = swap.at( "part" ).get<std::string>();
        const std::vector<PAD*> pads = PadsOfPart( aBoard, part );

        for( const json& unit : swap.at( "units" ) )
        {
            for( const json& number : unit )
            {
                PAD* pad = OnlyPad( pads, part, number.get<std::string>() );

                if( pad->GetNetCode() > 0 && isOpen( utf8( pad->GetNetname() ) ) )
                    out.push_back( pad );
            }
        }
    }

    return out;
}


json SHAREDCOPPER::AutorouteSwaps( const BOARD* aBoard, const json& aSwaps, const std::set<int>& aLeftOut )
{
    json out = json::array();

    for( const json& swap : aSwaps )
    {
        const std::string       part = swap.at( "part" ).get<std::string>();
        const std::vector<PAD*> pads = PadsOfPart( aBoard, part );
        json                    units = json::array();
        json                    nets = json::array();
        const bool              planned = swap.contains( "uses" );

        for( const json& unit : swap.at( "units" ) )
        {
            json names = json::array();
            bool stays = false;

            for( const json& number : unit )
            {
                const PAD* pad = OnlyPad( pads, part, number.get<std::string>() );
                stays = stays || ( aLeftOut.count( pad->GetNetCode() ) && !( planned && isOpen( utf8( pad->GetNetname() ) ) ) );
                names.push_back( utf8( pad->GetNetname() ) );
            }

            if( stays )
                continue;

            units.push_back( unit );
            nets.push_back( names );
        }

        if( units.size() < 2 )
            continue;

        json kept = swap;
        kept["units"] = units;
        kept["nets"] = nets;
        out.push_back( kept );
    }

    return out;
}


json SHAREDCOPPER::AutorouteSwapped( const BOARD* aBoard, const std::string& aSes, const json& aSwaps,
                                     std::vector<std::pair<PAD*, int>>& aPads )
{
    const std::vector<std::pair<std::string, std::string>> pairs = wasIs( aSes );
    json                                                   out = json::array();

    if( pairs.empty() )
        return out;

    // The nets as they were, and as the session has them, by "<part>-<pin>"
    std::map<std::string, std::string> before;

    for( const json& swap : aSwaps )
    {
        for( size_t u = 0; u < swap.at( "units" ).size(); u++ )
        {
            const json& unit = swap["units"][u];

            for( size_t k = 0; k < unit.size(); k++ )
                before[swap["part"].get<std::string>() + "-" + unit[k].get<std::string>()] = swap.at( "nets" ).at( u ).at( k );
        }
    }

    std::map<std::string, std::string> after = before;

    for( const auto& [was, is] : pairs )
    {
        for( const std::string& pin : { was, is } )
        {
            if( !before.count( pin ) )
                throw std::runtime_error( "the router moved a net at " + pin + ", which is not one it may swap" );
        }

        after[was].clear(); // unless another net came there
    }

    for( const auto& [was, is] : pairs )
        after[is] = before[was];

    for( const json& swap : aSwaps )
    {
        const std::string part = swap["part"].get<std::string>();
        const json&       units = swap["units"];
        const size_t      count = units.size();
        std::vector<bool> used( count, false );
        json              moves = json::array();
        const bool        planned = swap.contains( "uses" );

        auto same = [&]( size_t aFrom, size_t aTo )
        {
            for( size_t k = 0; k < units[aTo].size(); k++ )
            {
                const std::string& was = before[part + "-" + units[aFrom][k].get<std::string>()];
                const std::string& is = after[part + "-" + units[aTo][k].get<std::string>()];

                // (The router knows no nets at free pads, so any of them is as good as another)
                if( was != is && !( planned && isOpen( was ) && isOpen( is ) ) )
                    return false;
            }

            return true;
        };

        std::vector<size_t> changed;

        for( size_t to = 0; to < count; to++ )
        {
            used[to] = same( to, to );

            if( !used[to] )
                changed.push_back( to );
        }

        if( changed.empty() )
            continue;

        const std::vector<PAD*> pads = PadsOfPart( aBoard, part );

        for( size_t to : changed )
        {
            const auto from = std::find_if( changed.begin(), changed.end(), [&]( size_t f ) { return !used[f] && same( f, to ); } );

            if( from == changed.end() )
                throw std::runtime_error( "the router's swaps at " + part + " are not ones it may make" );

            used[*from] = true;

            for( size_t k = 0; k < units[to].size(); k++ )
            {
                const PAD*        source = OnlyPad( pads, part, units[*from][k].get<std::string>() );
                PAD*              target = OnlyPad( pads, part, units[to][k].get<std::string>() );
                const std::string name = swap["nets"][*from][k].get<std::string>();

                if( utf8( source->GetNetname() ) != name )
                    throw std::runtime_error( "the net at " + part + " pin " + units[*from][k].get<std::string>()
                                              + " changed during the run: run it again" );

                aPads.emplace_back( target, source->GetNetCode() );
            }

            moves.push_back( { { "from", units[*from] }, { "to", units[to] }, { "nets", swap["nets"][*from] } } );
        }

        out.push_back( { { "name", swap.value( "name", part ) }, { "part", part }, { "kind", swap["kind"] }, { "moves", moves } } );
    }

    return out;
}
