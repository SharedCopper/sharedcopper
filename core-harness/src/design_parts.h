/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: which library parts a design's symbols or footprints are (Save Symbols to Library, Save Footprints to
 * Library). Unlike KiCad's exports, two parts that share a library id but differ (one was changed in the design) don't
 * overwrite each other: the one most of them are is the library's, and the others are named. Two parts of one name from
 * different libraries get different names, unless they are the same.
 */

#ifndef SHAREDCOPPER_DESIGN_PARTS_H
#define SHAREDCOPPER_DESIGN_PARTS_H

#include <string_utils.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <functional>
#include <map>
#include <memory>
#include <string>
#include <vector>

namespace SHAREDCOPPER
{
/// @a PART is what a library keeps, @a SOURCE what the design has.
template <class PART, class SOURCE>
class DESIGN_PARTS
{
public:
    /// Whether what the design has is this part.
    using SAME = std::function<bool( SOURCE&, const PART& )>;

    explicit DESIGN_PARTS( SAME aSame ) :
            m_same( std::move( aSame ) )
    {
    }

    /// One symbol or footprint of the design. @a aMake: its part, made if the ones there are others.
    void Add( const std::string& aLibId, const wxString& aName, const std::vector<wxString>& aReferences,
              SOURCE& aSource, const std::function<std::unique_ptr<PART>()>& aMake )
    {
        KIND& kind = m_kinds[aLibId];
        kind.name = aName;

        for( VERSION& version : kind.versions )
        {
            if( !m_same( aSource, *version.part ) )
                continue;

            version.count++;
            version.references.insert( version.references.end(), aReferences.begin(), aReferences.end() );
            return;
        }

        kind.versions.push_back( { aMake(), &aSource, 1, aReferences } );
    }

    /// [{"name", "from": [library ids], "count", "changed": [references of the ones that differ], "text"}], by name.
    /// @a aText: the part under a name, as KiCad's clipboard has it.
    nlohmann::json Json( const std::function<std::string( PART&, const wxString& )>& aText )
    {
        struct OUT
        {
            nlohmann::json json;
            const PART*    part;
        };

        std::map<wxString, OUT> out;

        for( auto& [libId, kind] : m_kinds )
        {
            // (the first of two that are used as much)
            auto best = std::max_element( kind.versions.begin(), kind.versions.end(),
                                          []( const VERSION& a, const VERSION& b ) { return a.count < b.count; } );
            std::vector<wxString> changed;
            int                   count = 0;

            for( auto it = kind.versions.begin(); it != kind.versions.end(); ++it )
            {
                count += it->count;

                if( it != best )
                    changed.insert( changed.end(), it->references.begin(), it->references.end() );
            }

            wxString name = kind.name;
            auto     there = out.find( name );

            for( int n = 2; there != out.end() && !m_same( *best->source, *there->second.part ); n++ )
            {
                name = wxString::Format( wxS( "%s_%d" ), kind.name, n );
                there = out.find( name );
            }

            if( there == out.end() )
            {
                nlohmann::json part = { { "name", std::string( name.utf8_str() ) },
                                        { "from", nlohmann::json::array() },
                                        { "count", 0 },
                                        { "changed", nlohmann::json::array() },
                                        { "text", aText( *best->part, name ) } };
                there = out.emplace( name, OUT{ std::move( part ), best->part.get() } ).first;
            }

            nlohmann::json& part = there->second.json;
            part["from"].push_back( libId );
            part["count"] = part["count"].get<int>() + count;

            std::sort( changed.begin(), changed.end(),
                       []( const wxString& a, const wxString& b ) { return StrNumCmp( a, b, CMP_T::IGNORE_CASE ) < 0; } );

            for( const wxString& reference : changed )
                part["changed"].push_back( std::string( reference.utf8_str() ) );
        }

        nlohmann::json parts = nlohmann::json::array();

        for( auto& [name, part] : out )
            parts.push_back( std::move( part.json ) );

        return parts;
    }

private:
    struct VERSION
    {
        std::unique_ptr<PART> part;
        SOURCE*               source;
        int                   count;
        std::vector<wxString> references;
    };

    struct KIND
    {
        wxString             name;
        std::vector<VERSION> versions;
    };

    SAME                        m_same;
    std::map<std::string, KIND> m_kinds;
};
} // namespace SHAREDCOPPER

#endif
