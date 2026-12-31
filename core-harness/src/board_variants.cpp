/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

#include "board_variants.h"
#include "board_setup.h"
#include "capture.h"
#include "harness.h"
#include "item_changes.h"
#include "viewer.h"

#include <board.h>
#include <board_commit.h>
#include <footprint.h>
#include <pcb_field.h>
#include <string_utils.h>

#include <nlohmann/json.hpp>

#include <map>
#include <set>
#include <vector>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aText )
{
    return aText.utf8_string();
}


wxString wx( const std::string& aText )
{
    return wxString::FromUTF8( aText );
}


bool isDefault( const wxString& aName )
{
    return aName.IsEmpty() || aName.CmpNoCase( GetDefaultVariantName() ) == 0;
}


std::string refused( const std::string& aWhy )
{
    return json{ { "ok", false }, { "error", aWhy }, { "ops", json::array() } }.dump();
}


struct ATTRIBUTE
{
    wxString name;
    bool ( FOOTPRINT::*get )( const wxString& ) const;
    void ( FOOTPRINT_VARIANT::*set )( bool );
};


const ATTRIBUTE* attributeOf( const wxString& aName )
{
    static const std::vector<ATTRIBUTE> all = {
        { wxS( "Do not Populate" ), &FOOTPRINT::GetDNPForVariant, &FOOTPRINT_VARIANT::SetDNP },
        { wxS( "Exclude From Bill of Materials" ), &FOOTPRINT::GetExcludedFromBOMForVariant,
          &FOOTPRINT_VARIANT::SetExcludedFromBOM },
        { wxS( "Exclude From Simulation" ), &FOOTPRINT::GetExcludedFromSimForVariant,
          &FOOTPRINT_VARIANT::SetExcludedFromSim },
        { wxS( "Exclude From Position Files" ), &FOOTPRINT::GetExcludedFromPosFilesForVariant,
          &FOOTPRINT_VARIANT::SetExcludedFromPosFiles },
    };

    for( const ATTRIBUTE& attribute : all )
    {
        if( attribute.name == aName )
            return &attribute;
    }

    return nullptr;
}


wxString shownVariant( const FOOTPRINT& aFootprint )
{
    const BOARD* board = aFootprint.GetBoard();
    return board ? board->GetCurrentVariant() : wxString();
}


/// What was measured and drawn of the texts that a variant can change
void forgetTexts( BOARD& aBoard )
{
    auto forget = []( EDA_TEXT& aText )
    {
        aText.ClearRenderCache();
        aText.ClearBoundingBoxCache();
    };

    for( BOARD_ITEM* item : aBoard.Drawings() )
    {
        if( EDA_TEXT* text = dynamic_cast<EDA_TEXT*>( item ); text && text->HasTextVars() )
            forget( *text );
    }

    for( FOOTPRINT* fp : aBoard.Footprints() )
    {
        for( PCB_FIELD* field : fp->GetFields() )
        {
            if( !fp->GetVariants().empty() || field->HasTextVars() )
                forget( *field );
        }

        for( BOARD_ITEM* item : fp->GraphicalItems() )
        {
            if( EDA_TEXT* text = dynamic_cast<EDA_TEXT*>( item ); text && text->HasTextVars() )
                forget( *text );
        }
    }
}

} // namespace


json SHAREDCOPPER::BoardVariantsJson( const BOARD& aBoard )
{
    json variants = json::array();

    for( const wxString& name : aBoard.GetVariantNames() )
    {
        json entry = { { "name", utf8( name ) } };

        if( const wxString description = aBoard.GetVariantDescription( name ); !description.IsEmpty() )
            entry["description"] = utf8( description );

        variants.push_back( std::move( entry ) );
    }

    return json{ { "variants", variants } };
}


bool SHAREDCOPPER::BoardVariantsSet( BOARD& aBoard, const json& aState )
{
    if( !BoardVariantsCheck( aState, nullptr ).empty() || aState == BoardVariantsJson( aBoard ) )
        return false;

    const std::vector<wxString> had = aBoard.GetVariantNames();
    std::vector<wxString>       names;

    // (a description goes with its name)
    for( const wxString& name : had )
        aBoard.SetVariantDescription( name, wxEmptyString );

    for( const json& entry : aState["variants"] )
        names.push_back( wx( entry["name"].get<std::string>() ) );

    aBoard.SetVariantNames( names );

    for( const json& entry : aState["variants"] )
    {
        aBoard.SetVariantDescription( wx( entry["name"].get<std::string>() ),
                                      wx( entry.value( "description", std::string() ) ) );
    }

    // (one that is gone: the default is shown)
    const wxString shown = aBoard.GetCurrentVariant();
    aBoard.SetCurrentVariant( shown );
    forgetTexts( aBoard );
    return true;
}


std::string SHAREDCOPPER::BoardVariantsCheck( const json& aState, std::string* aInvalid )
{
    if( !aState.is_object() || !aState.contains( "variants" ) || !aState["variants"].is_array() )
        return "The design variants are a list.";

    std::set<wxString> seen;
    int                at = 0;

    for( const json& entry : aState["variants"] )
    {
        const bool named = entry.is_object() && entry.contains( "name" ) && entry["name"].is_string()
                           && ( !entry.contains( "description" ) || entry["description"].is_string() );

        if( !named || isDefault( wx( entry["name"].get<std::string>() ) )
            || !seen.insert( wx( entry["name"].get<std::string>() ).Lower() ).second )
        {
            if( aInvalid )
                *aInvalid = "/variants/" + std::to_string( at );

            return "Each design variant needs a name of its own.";
        }

        ++at;
    }

    return "";
}


std::string SHAREDCOPPER::BoardVariants( int aBoard )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return refused( "bad board handle" );

    json j = BoardVariantsJson( *board );
    j["ok"] = true;
    j["current"] = utf8( board->GetCurrentVariant() );
    return j.dump();
}


std::string SHAREDCOPPER::BoardVariantEdit( int aBoard, const std::string& aJson )
{
    BOARD*     board = GetBoard( aBoard );
    const json in = json::parse( aJson, nullptr, false );

    if( !board || !in.is_object() || !in.contains( "name" ) || !in["name"].is_string() )
        return refused( "bad board handle or request" );

    // The IPC API's checks (API_HANDLER_PCB::handleAddVariant() and the others)
    const std::string action = in.value( "action", std::string() );
    const wxString    name = wx( in["name"].get<std::string>() );
    const wxString    newName = wx( in.value( "newName", std::string() ) );
    const bool        makes = action == "add" || action == "rename" || action == "copy";
    const wxString&   made = action == "add" ? name : newName;

    if( !makes && action != "delete" && action != "describe" )
        return refused( "action: add, delete, rename, copy or describe" );

    if( action != "add" && ( isDefault( name ) || !board->HasVariant( name ) ) )
        return refused( "There is no variant named \"" + utf8( name ) + "\"." );

    if( makes && isDefault( made ) )
        return refused( "Enter a name for the variant." );

    // (its own name in other letters is a new name)
    if( makes && board->HasVariant( made ) && !( action == "rename" && name.CmpNoCase( made ) == 0 ) )
        return refused( "There is already a variant named \"" + utf8( made ) + "\"." );

    static const std::map<std::string, wxString> messages = { { "add", wxS( "Add Variant" ) },
                                                              { "delete", wxS( "Delete Variant" ) },
                                                              { "rename", wxS( "Rename Variant" ) },
                                                              { "copy", wxS( "Copy Variant" ) },
                                                              { "describe", wxS( "Edit Variant Description" ) } };

    const json before = BoardVariantsJson( *board );

    json result = PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& aCommit )
            {
                if( action != "add" && action != "describe" )
                {
                    for( FOOTPRINT* fp : board->Footprints() )
                    {
                        if( fp->HasVariant( name ) )
                            aCommit.Modify( fp, nullptr, RECURSE_MODE::NO_RECURSE );
                    }
                }

                const wxString description = wx( in.value( "description", std::string() ) );

                if( action == "add" )
                {
                    board->AddVariant( name );
                    board->SetVariantDescription( name, description );
                }
                else if( action == "delete" )
                {
                    board->DeleteVariant( name );
                }
                else if( action == "rename" )
                {
                    board->RenameVariant( name, newName );
                }
                else if( action == "copy" )
                {
                    board->CopyVariant( name, newName, description );
                }
                else
                {
                    board->SetVariantDescription( name, description );
                }
            },
            messages.at( action ) );

    if( before != BoardVariantsJson( *board ) )
    {
        result["ops"].push_back( BoardPieceOp( *board, BOARD_VARIANTS_KIID, before ) );
        forgetTexts( *board );
        ViewerProjectSettingsChanged( aBoard );
    }

    result.update( BoardVariantsJson( *board ) );
    result["current"] = utf8( board->GetCurrentVariant() );
    return result.dump();
}


std::string SHAREDCOPPER::BoardSetCurrentVariant( int aBoard, const std::string& aName )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return refused( "bad board handle" );

    if( !isDefault( wx( aName ) ) && !board->HasVariant( wx( aName ) ) )
        return refused( "There is no variant named \"" + aName + "\"." );

    const wxString before = board->GetCurrentVariant();
    board->SetCurrentVariant( wx( aName ) );

    // PCB_EDIT_FRAME::SetCurrentVariant()
    if( board->GetCurrentVariant() != before )
    {
        forgetTexts( *board );
        ViewerProjectSettingsChanged( aBoard );
    }

    return BoardVariants( aBoard );
}


bool SHAREDCOPPER::VariantAttribute( const FOOTPRINT& aFootprint, const wxString& aName, bool& aValue )
{
    const wxString   variant = shownVariant( aFootprint );
    const ATTRIBUTE* attribute = variant.IsEmpty() ? nullptr : attributeOf( aName );

    if( !attribute )
        return false;

    aValue = ( aFootprint.*( attribute->get ) )( variant );
    return true;
}


bool SHAREDCOPPER::SetVariantAttribute( FOOTPRINT& aFootprint, const wxString& aName, bool aValue )
{
    const wxString   variant = shownVariant( aFootprint );
    const ATTRIBUTE* attribute = variant.IsEmpty() ? nullptr : attributeOf( aName );

    if( !attribute )
        return false;

    // (a new one starts with what the footprint has)
    ( aFootprint.AddVariant( variant )->*( attribute->set ) )( aValue );
    return true;
}


std::vector<wxString> SHAREDCOPPER::ChangedVariants( const FOOTPRINT& aBefore, const FOOTPRINT& aAfter )
{
    std::vector<wxString> names;

    for( const auto& [name, was] : aBefore.GetVariants() )
    {
        const FOOTPRINT_VARIANT* now = aAfter.GetVariant( name );

        if( !now || !( *now == was ) )
            names.push_back( name );
    }

    for( const auto& [name, now] : aAfter.GetVariants() )
    {
        if( !aBefore.HasVariant( name ) )
            names.push_back( name );
    }

    return names;
}


void SHAREDCOPPER::TakeVariant( FOOTPRINT& aTarget, const FOOTPRINT& aSource, const wxString& aName )
{
    // (one that is there keeps the case of its name)
    aTarget.DeleteVariant( aName );

    if( const FOOTPRINT_VARIANT* variant = aSource.GetVariant( aName ) )
        aTarget.SetVariant( *variant );
}


wxString SHAREDCOPPER::VariantSummary( const FOOTPRINT& aFootprint, const wxString& aName )
{
    const FOOTPRINT_VARIANT* v = aFootprint.GetVariant( aName );

    if( !v )
        return wxEmptyString;

    return VariantText( v->GetFields(), { { wxS( "Do not Populate" ), v->GetDNP() },
                                          { wxS( "Exclude From Bill of Materials" ), v->GetExcludedFromBOM() },
                                          { wxS( "Exclude From Simulation" ), v->GetExcludedFromSim() },
                                          { wxS( "Exclude From Position Files" ), v->GetExcludedFromPosFiles() } } );
}
