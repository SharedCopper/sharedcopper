// SPDX-License-Identifier: GPL-3.0-or-later
#ifndef SHAREDCOPPER_ITEM_CHANGES_H
#define SHAREDCOPPER_ITEM_CHANGES_H

#include <diff_merge/property_diff.h>
#include <eda_units.h>

#include <nlohmann/json.hpp>

#include <map>
#include <set>
#include <utility>
#include <vector>

namespace SHAREDCOPPER
{

/// A KiCad property that changed, for a person to read: {"name", "before", "after"} ("" for nothing).
inline nlohmann::json ChangeJson( const wxString& aName, const wxString& aBefore, const wxString& aAfter )
{
    return { { "name", std::string( aName.ToUTF8() ) },
             { "before", std::string( aBefore.ToUTF8() ) },
             { "after", std::string( aAfter.ToUTF8() ) } };
}


/// What a part has in one design variant is one property of the part, besides KiCad's: it merges by itself, whichever
/// variant a copy of the design shows.
inline const wxChar* const VARIANT_PROPERTY = wxS( "Variant: " );

inline wxString VariantProperty( const wxString& aVariant )
{
    return VARIANT_PROPERTY + aVariant;
}


/// Whether @a aProperty is a variant's, and which one's.
inline bool IsVariantProperty( const wxString& aProperty, wxString& aVariant )
{
    return aProperty.StartsWith( VARIANT_PROPERTY, &aVariant );
}


/// What a part has in a variant, for a person to read: its fields' texts, then the attributes it has.
inline wxString VariantText( const std::map<wxString, wxString>&             aFields,
                             const std::vector<std::pair<wxString, bool>>& aAttributes )
{
    wxString text;

    auto add = [&]( const wxString& aPart )
    {
        text += ( text.IsEmpty() ? wxString() : wxString( wxS( ", " ) ) ) + aPart;
    };

    for( const auto& [name, value] : aFields )
        add( name + wxS( " " ) + value );

    for( const auto& [name, on] : aAttributes )
    {
        if( on )
            add( name );
    }

    return text;
}


/// What changed from @a aBefore to @a aAfter, as KiCad's diff has it (DiffItemProperties(); lengths in mm), then the fields
/// (name -> text) KiCad doesn't have as properties, or that one of the two is without.
inline nlohmann::json ItemChangesJson( const INSPECTABLE* aBefore, const INSPECTABLE* aAfter, const EDA_IU_SCALE& aScale,
                                       const std::map<wxString, wxString>& aFieldsBefore,
                                       const std::map<wxString, wxString>& aFieldsAfter )
{
    nlohmann::json     changes = nlohmann::json::array();
    std::set<wxString> said;

    for( const KICAD_DIFF::PROPERTY_DELTA& d : KICAD_DIFF::DiffItemProperties( aBefore, aAfter ) )
    {
        said.insert( d.name );
        changes.push_back( ChangeJson( d.name, d.before.ToDisplayString( EDA_UNITS::MM, aScale ),
                                       d.after.ToDisplayString( EDA_UNITS::MM, aScale ) ) );
    }

    std::map<wxString, wxString> names = aFieldsBefore;
    names.insert( aFieldsAfter.begin(), aFieldsAfter.end() );

    for( const auto& [name, unused] : names )
    {
        auto     was = aFieldsBefore.find( name );
        auto     now = aFieldsAfter.find( name );
        wxString before = was == aFieldsBefore.end() ? wxString() : was->second;
        wxString after = now == aFieldsAfter.end() ? wxString() : now->second;

        if( before != after && !said.contains( name ) )
            changes.push_back( ChangeJson( name, before, after ) );
    }

    return changes;
}

} // namespace SHAREDCOPPER

#endif
