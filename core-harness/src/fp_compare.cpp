/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: Compare Library with File for a footprint library (lib_compare.h).
 */

#include "footprints.h"
#include "fp_library.h"
#include "lib_compare.h"

#include <diff_merge/fp_lib_differ.h>
#include <eda_units.h>
#include <footprint.h>
#include <pad.h>

#include <algorithm>
#include <memory>
#include <optional>
#include <set>
#include <utility>
#include <vector>

using json = nlohmann::json;
using namespace SHAREDCOPPER;

namespace
{
using BY_NAME = KICAD_DIFF::FP_LIB_DIFFER::FOOTPRINT_MAP;


BY_NAME footprintsOf( int aLib )
{
    BY_NAME out;

    for( const FOOTPRINT* footprint : FpLibAll( aLib ) )
        out.emplace( footprint->GetFPID().GetUniStringLibItemName(), footprint );

    return out;
}


/// A footprint without what is drawn, as the library's document has it
std::string stateOf( int aLib, const FOOTPRINT& aFootprint )
{
    return json::parse( FpLibStateOf( aLib, std::string( aFootprint.m_Uuid.AsString().ToUTF8() ) ) ).value( "state", "" );
}


wxString modelsOf( const FOOTPRINT& aFootprint )
{
    wxString out;

    for( const FP_3DMODEL& model : aFootprint.Models() )
        out += ( out.IsEmpty() ? wxString() : wxString( wxS( ", " ) ) ) + model.m_Filename;

    return out;
}


/// What a footprint has itself, which FP_LIB_DIFFER doesn't list. (Not by its properties: some ask for its board.)
std::vector<KICAD_DIFF::PROPERTY_DELTA> ownDeltas( const FOOTPRINT& aHere, const FOOTPRINT& aFile )
{
    using VALUE = KICAD_DIFF::DIFF_VALUE;
    std::vector<KICAD_DIFF::PROPERTY_DELTA> out;

    const auto text = [&]( const wxString& aName, const wxString& aBefore, const wxString& aAfter )
    {
        if( aBefore != aAfter )
            out.push_back( { aName, VALUE::FromString( aBefore ), VALUE::FromString( aAfter ) } );
    };

    const auto flag = [&]( const wxString& aName, bool aBefore, bool aAfter )
    {
        if( aBefore != aAfter )
            out.push_back( { aName, VALUE::FromBool( aBefore ), VALUE::FromBool( aAfter ) } );
    };

    const auto attribute = [&]( const wxString& aName, int aBit )
    {
        flag( aName, aHere.GetAttributes() & aBit, aFile.GetAttributes() & aBit );
    };

    const auto type = []( const FOOTPRINT& aFootprint ) -> wxString
    {
        if( aFootprint.GetAttributes() & FP_SMD )
            return wxS( "SMD" );

        return aFootprint.GetAttributes() & FP_THROUGH_HOLE ? wxS( "Through hole" ) : wxS( "Unspecified" );
    };

    const auto length = [&]( const wxString& aName, std::optional<int> aBefore, std::optional<int> aAfter )
    {
        const auto said = []( std::optional<int> aValue )
        {
            return aValue ? EDA_UNIT_UTILS::UI::StringFromValue( pcbIUScale, EDA_UNITS::MM, *aValue, true ) : wxString();
        };

        text( aName, said( aBefore ), said( aAfter ) );
    };

    text( wxS( "Description" ), aHere.GetLibDescription(), aFile.GetLibDescription() );
    text( wxS( "Keywords" ), aHere.GetKeywords(), aFile.GetKeywords() );
    text( wxS( "Type" ), type( aHere ), type( aFile ) );
    attribute( wxS( "Not in schematic" ), FP_BOARD_ONLY );
    attribute( wxS( "Exclude from position files" ), FP_EXCLUDE_FROM_POS_FILES );
    attribute( wxS( "Exclude from bill of materials" ), FP_EXCLUDE_FROM_BOM );
    attribute( wxS( "Do not populate" ), FP_DNP );
    attribute( wxS( "Exclude from simulation" ), FP_EXCLUDE_FROM_SIM );
    flag( wxS( "Exempt from courtyard requirement" ), aHere.AllowMissingCourtyard(), aFile.AllowMissingCourtyard() );
    flag( wxS( "Allow bridged solder mask apertures between pads" ), aHere.AllowSolderMaskBridges(), aFile.AllowSolderMaskBridges() );
    length( wxS( "Clearance" ), aHere.GetLocalClearance(), aFile.GetLocalClearance() );
    length( wxS( "Solder mask expansion" ), aHere.GetLocalSolderMaskMargin(), aFile.GetLocalSolderMaskMargin() );
    length( wxS( "Solder paste clearance" ), aHere.GetLocalSolderPasteMargin(), aFile.GetLocalSolderPasteMargin() );
    text( wxS( "3D models" ), modelsOf( aHere ), modelsOf( aFile ) );
    return out;
}
} // namespace


std::string SHAREDCOPPER::FpLibCompare( int aLib, int aOther )
{
    if( !FpLibOpen( aLib ) || !FpLibOpen( aOther ) )
        return json{ { "ok", false }, { "error", "no such library" } }.dump();

    const BY_NAME here = footprintsOf( aLib );
    const BY_NAME file = footprintsOf( aOther );
    const size_t     both = std::count_if( here.begin(), here.end(),
                                           [&]( const auto& aFootprint ) { return file.contains( aFootprint.first ); } );

    KICAD_DIFF::DOCUMENT_DIFF diff = KICAD_DIFF::FP_LIB_DIFFER( here, file ).Diff();
    std::set<wxString>        listed;

    for( KICAD_DIFF::ITEM_CHANGE& change : diff.changes )
    {
        const wxString name = change.refdes.value_or( wxString() );
        listed.insert( name );

        if( change.kind != KICAD_DIFF::CHANGE_KIND::MODIFIED )
            continue;

        change.properties = ownDeltas( *here.at( name ), *file.at( name ) );

        // (its children again, for the pads' numbers)
        const std::vector<KICAD_DIFF::LIB_ELEMENT> elements =
                KICAD_DIFF::DiffFootprintElements( here.at( name ), file.at( name ) );

        for( size_t i = 0; i < elements.size() && i < change.children.size(); ++i )
        {
            if( const PAD* pad = dynamic_cast<const PAD*>( elements[i].item ); pad && !pad->GetNumber().IsEmpty() )
                change.children[i].refdes = pad->GetNumber();
        }
    }

    for( const auto& [name, footprint] : here )
    {
        const auto other = file.find( name );

        if( other == file.end() || listed.contains( name ) )
            continue;

        KICAD_DIFF::ITEM_CHANGE change;
        change.refdes = name;
        change.properties = ownDeltas( *footprint, *other->second );

        // (also for what has no name above)
        if( !change.properties.empty() || stateOf( aLib, *footprint ) != stateOf( aOther, *other->second ) )
            diff.changes.push_back( std::move( change ) );
    }

    return LibCompareJson( diff, both, pcbIUScale );
}


std::string SHAREDCOPPER::FpLibComparePart( int aLib, int aOther, const std::string& aName )
{
    const wxString                                 name = wxString::FromUTF8( aName );
    const std::vector<std::pair<const char*, int>> sides = { { "here", aLib }, { "file", aOther } };
    json                                           out = { { "ok", true } };

    for( const auto& [side, lib] : sides )
    {
        const std::vector<FOOTPRINT*> all = FpLibAll( lib );

        for( FOOTPRINT* footprint : all )
        {
            if( footprint->GetFPID().GetUniStringLibItemName() != name )
                continue;

            // (On the editor's board, where the one shown is, "${REFERENCE}" stays as it is: without a board both say REF**)
            const std::unique_ptr<FOOTPRINT> copy( static_cast<FOOTPRINT*>( footprint->Clone() ) );
            copy->SetParent( nullptr );
            out[side] = json::parse( FootprintShapes( *copy ) );
        }
    }

    return out.dump();
}
