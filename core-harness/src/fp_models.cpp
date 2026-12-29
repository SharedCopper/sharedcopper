/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a footprint's 3D models (see fp_models.h). The steps follow PANEL_FP_PROPERTIES_3D_MODEL,
 * PANEL_EMBEDDED_FILES, and PANEL_PREVIEW_3D_MODEL. Derived from KiCad sources (Copyright The KiCad Developers,
 * GPL-3.0-or-later).
 */

#include "fp_models.h"
#include "board_scene.h"
#include "capture.h"
#include "embedded_piece.h"
#include "harness.h"

#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <board_stackup_manager/board_stackup.h>
#include <footprint.h>
#include <layer_ids.h>
#include <pcb_3d_body.h>

#include <wx/base64.h>

#include <algorithm>
#include <memory>

using json = nlohmann::json;
using namespace SHAREDCOPPER;

namespace
{

[[noreturn]] void refuse( const std::string& aError, const std::string& aAt )
{
    throw FP_REFUSED{ aError, aAt };
}


json fail( const std::string& aError, const std::string& aAt = "" )
{
    json out = { { "ok", false }, { "error", aError } };

    if( !aAt.empty() )
        out["at"] = aAt;

    return out;
}


std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


wxString text( const json& aValue )
{
    return aValue.is_string() ? wxString::FromUTF8( aValue.get<std::string>() ) : wxString();
}


wxString trimmed( const json& aValue )
{
    return text( aValue ).Trim().Trim( false );
}


int length( const json& aValue )
{
    return KiROUND( aValue.get<double>() );
}


std::string base64( const std::string& aBytes )
{
    return utf8( wxBase64Encode( aBytes.data(), aBytes.size() ) );
}


std::string bytesOf( const json& aBase64 )
{
    const wxMemoryBuffer bytes = wxBase64Decode( text( aBase64 ), wxBase64DecodeMode_SkipWS );
    return std::string( static_cast<const char*>( bytes.GetData() ), bytes.GetDataLen() );
}


json vectorJson( const VECTOR3D& aVector )
{
    return json::array( { aVector.x, aVector.y, aVector.z } );
}


VECTOR3D vectorOf( const json& aValue )
{
    return VECTOR3D( aValue.at( 0 ).get<double>(), aValue.at( 1 ).get<double>(), aValue.at( 2 ).get<double>() );
}


struct NAMED_LAYER
{
    const char*  name;
    PCB_LAYER_ID layer;
};

/// PANEL_FP_PROPERTIES_3D_MODEL's outline sources
const NAMED_LAYER BODY_LAYERS[] = { { "auto", UNDEFINED_LAYER },
                                    { "courtyard", F_CrtYd },
                                    { "fab", F_Fab },
                                    { "silkscreen", F_SilkS },
                                    { "pads", UNSELECTED_LAYER } };

/// EXTRUSION_MATERIAL's
const char* const MATERIALS[] = { "plastic", "matte", "metal", "copper" };


void changeModels( FOOTPRINT& f, const json& aModels )
{
    std::vector<FP_3DMODEL> models;

    for( const json& row : aModels )
    {
        FP_3DMODEL model;
        model.m_Filename = trimmed( row.at( "file" ) );
        model.m_Show = row.value( "show", true );
        model.m_Opacity = std::clamp( row.value( "opacity", 1.0 ), 0.0, 1.0 );

        // PANEL_FP_PROPERTIES_3D_MODEL::cleanupFilename()
        for( const wxString& c : { wxS( "\n" ), wxS( "\r" ), wxS( "\t" ) } )
            model.m_Filename.Replace( c, wxEmptyString );

        model.m_Filename.Replace( wxS( "\\" ), wxS( "/" ) );

        if( model.m_Filename.IsEmpty() )
            refuse( "A 3D model needs a file name.", "models" );

        if( row.contains( "offset" ) )
            model.m_Offset = vectorOf( row["offset"] );

        if( row.contains( "scale" ) )
            model.m_Scale = vectorOf( row["scale"] );

        if( row.contains( "rotation" ) )
            model.m_Rotation = vectorOf( row["rotation"] );

        models.push_back( model );
    }

    f.Models() = std::move( models );
}


void changeBody( FOOTPRINT& f, const json& c )
{
    if( c.is_null() )
    {
        f.ClearBody();
        return;
    }

    EXTRUDED_3D_BODY body = f.GetBody() ? *f.GetBody()->GetExtruded() : EXTRUDED_3D_BODY();

    if( c.contains( "height" ) )
        body.m_height = length( c["height"] );

    if( c.contains( "standoff" ) )
        body.m_standoff = std::max( 0, length( c["standoff"] ) );

    if( body.m_height <= 0 )
        refuse( "Overall height must be greater than zero.", "body" );

    if( body.m_standoff >= body.m_height )
        refuse( utf8( _( "Standoff height must be less than the overall height." ) ), "body" );

    if( c.contains( "layer" ) )
    {
        for( const NAMED_LAYER& source : BODY_LAYERS )
        {
            if( c["layer"].get<std::string>() == source.name )
                body.m_layer = source.layer;
        }
    }

    if( c.contains( "material" ) )
    {
        for( int i = 0; i < 4; ++i )
        {
            if( c["material"].get<std::string>() == MATERIALS[i] )
                body.m_material = static_cast<EXTRUSION_MATERIAL>( i );
        }
    }

    if( c.contains( "color" ) )
    {
        body.m_color = KIGFX::COLOR4D::UNSPECIFIED;

        if( !text( c["color"] ).IsEmpty() && !body.m_color.SetFromHexString( text( c["color"] ) ) )
            refuse( "The body's color must be a hex color, such as #B3B3B3. Leave it empty for the material's own.", "body" );
    }

    if( c.contains( "show" ) )
        body.m_show = c["show"].get<bool>();

    if( c.contains( "offset" ) )
        body.m_offset = vectorOf( c["offset"] );

    if( c.contains( "scale" ) )
        body.m_scale = vectorOf( c["scale"] );

    if( c.contains( "rotation" ) )
        body.m_rotation = vectorOf( c["rotation"] );

    *f.EnsureBody().MutableExtruded() = body;
}


void changeEmbedded( FOOTPRINT& f, const json& c )
{
    json state = EmbeddedJson( f );

    if( c.contains( "fonts" ) )
        state["embedded_fonts"] = c["fonts"].get<bool>();

    for( const json& name : c.value( "remove", json::array() ) )
        state["files"].erase( name.get<std::string>() );

    for( const json& add : c.value( "add", json::array() ) )
    {
        const std::string name = add.value( "name", "" );
        std::string       error;
        json              entry = EmbeddedEntry( name, bytesOf( add.value( "data", json( "" ) ) ), &error );

        if( entry.is_null() )
            refuse( error, "embedded" );

        state["files"][name] = entry;
    }

    std::string invalid;

    if( std::string error = EmbeddedCheck( state, &invalid ); !error.empty() )
        refuse( error, "embedded" );

    EmbeddedSet( f, state );
}


FOOTPRINT* footprintOf( BOARD& aBoard, const std::string& aKiid )
{
    // (a library's: the one footprint its board holds)
    if( aBoard.IsFootprintHolder() )
        return aBoard.GetFirstFootprint();

    return aKiid.empty() ? nullptr : dynamic_cast<FOOTPRINT*>( aBoard.ResolveItem( KIID( aKiid ), true ) );
}


json step( int aBoard, const json& in )
{
    const std::string op = in.value( "op", "" );
    BOARD*            board = GetBoard( aBoard );
    FOOTPRINT*        footprint = board ? footprintOf( *board, in.value( "kiid", "" ) ) : nullptr;

    if( !footprint )
        return fail( "That footprint isn't on the board anymore" );

    if( op == "get" )
    {
        return { { "ok", true },
                 { "reference", utf8( footprint->GetReference() ) },
                 { "name", utf8( footprint->GetFPID().GetUniStringLibItemName() ) },
                 { "height", footprint->GetHeight() },
                 { "models", FpModelsJson( *footprint ) },
                 { "body", FpBodyJson( *footprint ) },
                 { "embedded", EmbeddedView( *footprint, EmbeddedJson( *footprint ) ) } };
    }

    if( op == "set" )
    {
        const json changes = in.value( "changes", json::object() );

        // On a copy first, so that a change that is refused leaves the footprint as it was
        std::unique_ptr<FOOTPRINT> copy( static_cast<FOOTPRINT*>( footprint->Clone() ) );
        copy->SetParent( nullptr );
        FpChangeModels( *copy, changes );

        return PushEdit( aBoard,
                         [&]( BOARD_COMMIT& aCommit )
                         {
                             aCommit.Modify( footprint );
                             FpChangeModels( *footprint, changes );
                         },
                         _( "Edit 3D Models" ) );
    }

    if( op == "file" )
    {
        const std::string name = in.value( "name", "" );
        std::string       bytes;

        if( !EmbeddedBytes( *footprint, name, &bytes ) && !EmbeddedBytes( *board->GetEmbeddedFiles(), name, &bytes ) )
            return fail( "Neither the footprint nor the board has a file of this name embedded" );

        return { { "ok", true }, { "data", base64( bytes ) } };
    }

    return fail( "no such step" );
}

} // namespace


json SHAREDCOPPER::FpModelsJson( const FOOTPRINT& f )
{
    json models = json::array();

    for( const FP_3DMODEL& model : f.Models() )
    {
        models.push_back( { { "file", utf8( model.m_Filename ) },
                                 { "show", model.m_Show },
                                 { "opacity", model.m_Opacity },
                                 { "offset", vectorJson( model.m_Offset ) },
                                 { "scale", vectorJson( model.m_Scale ) },
                                 { "rotation", vectorJson( model.m_Rotation ) } } );
    }

    return models;
}


json SHAREDCOPPER::FpBodyJson( const FOOTPRINT& f )
{
    const EXTRUDED_3D_BODY* body = f.GetBody() ? f.GetBody()->GetExtruded() : nullptr;

    if( !body )
        return nullptr;

    std::string layer = "auto", color;

    for( const NAMED_LAYER& source : BODY_LAYERS )
    {
        if( source.layer == body->m_layer )
            layer = source.name;
    }

    if( body->m_color != KIGFX::COLOR4D::UNSPECIFIED )
        color = utf8( body->m_color.ToHexString() );

    return { { "height", body->m_height },
             { "standoff", body->m_standoff },
             { "layer", layer },
             { "color", color },
             { "material", MATERIALS[std::clamp( (int) body->m_material, 0, 3 )] },
             { "show", body->m_show },
             { "offset", vectorJson( body->m_offset ) },
             { "scale", vectorJson( body->m_scale ) },
             { "rotation", vectorJson( body->m_rotation ) } };
}


void SHAREDCOPPER::FpChangeModels( FOOTPRINT& f, const json& c )
{
    if( c.contains( "embedded" ) )
        changeEmbedded( f, c["embedded"] );

    if( c.contains( "models" ) )
        changeModels( f, c["models"] );

    if( c.contains( "body" ) )
        changeBody( f, c["body"] );
}


std::string SHAREDCOPPER::BoardFootprintModels( int aBoard, const std::string& aJson )
{
    json in = json::parse( aJson, nullptr, false );

    if( !in.is_object() )
        return fail( "a step is a JSON object" ).dump();

    try
    {
        return step( aBoard, in ).dump();
    }
    catch( const FP_REFUSED& e )
    {
        return fail( e.error, e.at ).dump();
    }
    catch( const json::exception& e )
    {
        return fail( std::string( "a value of the wrong kind: " ) + e.what() ).dump();
    }
}


std::vector<uint8_t> SHAREDCOPPER::FootprintScene( int aBoard, const std::string& aJson, std::string* aError )
{
    auto no = [&]( const std::string& aWhy ) -> std::vector<uint8_t>
    {
        if( aError )
            *aError = aWhy;

        return {};
    };

    const json in = json::parse( aJson, nullptr, false );
    BOARD*     board = GetBoard( aBoard );

    if( !board || !in.is_object() )
        return no( "bad board handle" );

    FOOTPRINT* footprint = footprintOf( *board, in.value( "kiid", "" ) );

    if( !footprint )
        return no( "That footprint isn't on the board anymore" );

    // PANEL_PREVIEW_3D_MODEL's dummy board
    BOARD alone;
    alone.SetProject( board->GetProject(), true );
    alone.SetEmbeddedFilesDelegate( board );
    alone.SetBoardUse( BOARD_USE::FPHOLDER );

    BOARD_DESIGN_SETTINGS& settings = alone.GetDesignSettings();
    settings.SetBoardThickness( board->GetDesignSettings().GetBoardThickness() );
    settings.SetEnabledLayers( LSET::FrontMask() | LSET::BackMask() );
    settings.GetStackupDescriptor().RemoveAll();
    settings.GetStackupDescriptor().BuildDefaultStackupList( &settings, 2 );

    FOOTPRINT* copy = new FOOTPRINT( *footprint );
    copy->SetParentGroup( nullptr );
    copy->SetParent( &alone );

    if( copy->IsFlipped() )
        copy->Flip( copy->GetPosition(), FLIP_DIRECTION::TOP_BOTTOM );

    copy->SetOrientation( ANGLE_0 );
    alone.Add( copy );

    try
    {
        json changes = json::object();

        if( in.contains( "models" ) )
        {
            changes["models"] = json::array();

            // (A row whose file isn't typed in yet has nothing to show)
            for( const json& model : in["models"] )
            {
                if( !trimmed( model.at( "file" ) ).IsEmpty() )
                    changes["models"].push_back( model );
            }
        }

        if( in.contains( "body" ) )
            changes["body"] = in["body"];

        FpChangeModels( *copy, changes );
        return SceneOf( alone, "{}", aError );
    }
    catch( const FP_REFUSED& e )
    {
        return no( e.error );
    }
    catch( const json::exception& e )
    {
        return no( std::string( "a value of the wrong kind: " ) + e.what() );
    }
}
