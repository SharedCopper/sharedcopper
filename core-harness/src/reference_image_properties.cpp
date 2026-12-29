/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's Reference Image Properties dialog (reference_image_properties.h):
 * DIALOG_REFERENCE_IMAGE_PROPERTIES' TransferDataToWindow() and TransferDataFromWindow(), with
 * PANEL_IMAGE_EDITOR's buttons and CheckValues().
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "reference_image_properties.h"
#include "capture.h"
#include "harness.h"
#include "text_controls.h"
#include "viewer.h"

#include <bitmap_base.h>
#include <board.h>
#include <board_commit.h>
#include <footprint.h>
#include <pcb_group.h>
#include <pcb_reference_image.h>
#include <pcb_shape.h>
#include <reference_image.h>
#include <reporter.h>

#include <nlohmann/json.hpp>

#include <cmath>

using json = nlohmann::json;
namespace TC = SHAREDCOPPER::TEXT_CONTROLS;

namespace
{

std::string err( const std::string& aMessage )
{
    return json{ { "ok", false }, { "error", aMessage }, { "ops", json::array() } }.dump();
}


std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


PCB_REFERENCE_IMAGE* imageOf( BOARD* aBoard, const json& aReq )
{
    if( !aReq.is_object() || !aReq.contains( "kiid" ) || !aReq["kiid"].is_string() )
        return nullptr;

    BOARD_ITEM* item = aBoard->ResolveItem( KIID( aReq["kiid"].get<std::string>() ), true );

    if( !item || item->Type() != PCB_REFERENCE_IMAGE_T )
        return nullptr;

    return static_cast<PCB_REFERENCE_IMAGE*>( item );
}


bool number( const json& aControls, const char* aKey )
{
    return aControls.contains( aKey ) && aControls[aKey].is_number() && std::isfinite( aControls[aKey].get<double>() );
}


/// A "#rrggbb" colour
bool colourOf( const json& aValue, wxColour& aColour )
{
    if( !aValue.is_string() )
        return false;

    const std::string& s = aValue.get_ref<const std::string&>();

    if( s.size() != 7 || s[0] != '#' || s.find_first_not_of( "0123456789abcdefABCDEF", 1 ) != std::string::npos )
        return false;

    unsigned long rgb = std::stoul( s.substr( 1 ), nullptr, 16 );
    aColour.Set( ( rgb >> 16 ) & 0xFF, ( rgb >> 8 ) & 0xFF, rgb & 0xFF );
    return true;
}


/// The controls' checks before anything changes ("" or the error)
std::string validate( BOARD* aBoard, const json& c )
{
    for( const char* key : { "x", "y", "rotation", "opacity", "scale" } )
    {
        if( !number( c, key ) )
            return std::string( "bad " ) + key;
    }

    int layer = c.value( "layer", -1 );

    if( !c.contains( "layer" ) || !c["layer"].is_number_integer() || layer < 0 || layer >= PCB_LAYER_ID_COUNT
            || !aBoard->IsLayerEnabled( ToLAYER_ID( layer ) ) )
    {
        return "bad layer";
    }

    if( c.contains( "locked" ) && !c["locked"].is_boolean() )
        return "bad locked";

    double opacity = c["opacity"].get<double>();

    if( opacity < 0.0 || opacity > 1.0 )
        return "bad opacity";

    if( c.contains( "edits" ) )
    {
        if( !c["edits"].is_array() )
            return "bad edits";

        for( const json& edit : c["edits"] )
        {
            wxColour colour;

            if( edit == "greyscale" || edit == "invert" )
                continue;

            if( edit.is_object() && edit.size() == 1 && edit.contains( "removeBackground" )
                    && colourOf( edit["removeBackground"], colour ) )
            {
                continue;
            }

            return "bad edits";
        }
    }

    return "";
}

} // namespace


std::string SHAREDCOPPER::BoardReferenceImageProperties( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "bad board handle" );

    PCB_REFERENCE_IMAGE* image = imageOf( board, json::parse( aJson, nullptr, false ) );

    if( !image )
        return err( "No reference image with that id." );

    const REFERENCE_IMAGE& ref = image->GetReferenceImage();
    const BITMAP_BASE&     bitmap = ref.GetImage();
    BITMAP_BASE            unit( bitmap );

    unit.SetScale( 1.0 );

    VECTOR2I pixels = bitmap.GetSizePixels();
    VECTOR2I unitSize = unit.GetSize();

    json d;
    d["ok"] = true;
    d["kind"] = "referenceImage";
    d["title"] = "Reference Image Properties";
    d["footprintHolder"] = board->IsFootprintHolder();
    d["pixels"] = { pixels.x, pixels.y };
    d["ppi"] = bitmap.GetPPI();
    d["unitSize"] = { unitSize.x, unitSize.y };
    d["layers"] = TC::LayersFor( board, image->GetLayer() );
    d["controls"] = { { "x", image->GetPosition().x },
                      { "y", image->GetPosition().y },
                      { "rotation", ref.GetOrientation().AsDegrees() },
                      { "opacity", ref.GetOpacity() },
                      { "layer", static_cast<int>( image->GetLayer() ) },
                      { "locked", image->IsLocked() },
                      { "scale", bitmap.GetScale() } };
    return d.dump();
}


std::string SHAREDCOPPER::BoardSetReferenceImageProperties( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "bad board handle" );

    json                 req = json::parse( aJson, nullptr, false );
    PCB_REFERENCE_IMAGE* image = imageOf( board, req );

    if( !image )
        return err( "No reference image with that id." );

    if( !req.contains( "controls" ) || !req["controls"].is_object() )
        return err( "bad controls" );

    const json& c = req["controls"];

    if( std::string error = validate( board, c ); !error.empty() )
        return err( error );

    // PANEL_IMAGE_EDITOR's working copy: its buttons change it, OK takes it (TransferToImage())
    BITMAP_BASE working( image->GetReferenceImage().GetImage() );

    if( c.contains( "edits" ) )
    {
        for( const json& edit : c["edits"] )
        {
            wxColour colour;

            if( edit == "greyscale" )
                working.ConvertToGreyscale();
            else if( edit == "invert" )
                working.InvertColors();
            else if( colourOf( edit["removeBackground"], colour ) )
                working.ConvertColourToAlpha( colour );
        }
    }

    // PANEL_IMAGE_EDITOR::CheckValues() (pcbnew draws images at 300 PPI)
    const int MIN_SIZE = 15;   // Min size in pixels after scaling (50 mils)
    const int MAX_SIZE = 6000; // Max size in pixels after scaling (20 inches)
    double    scale = c["scale"].get<double>();

    if( scale < 0.0 )
        return err( utf8( _( "Scale must be a positive number." ) ) );

    VECTOR2I psize = working.GetSizePixels();
    int      size_min = (int) std::min( ( psize.x * scale ), ( psize.y * scale ) );

    if( size_min < MIN_SIZE )
    {
        return err( utf8( wxString::Format( _( "This scale results in an image which is too small "
                                               "(%.2f mm or %.1f mil)." ),
                                            25.4 / 300 * size_min, 1000.0 / 300.0 * size_min ) ) );
    }

    int size_max = (int) std::max( ( psize.x * scale ), ( psize.y * scale ) );

    if( size_max > MAX_SIZE && !c.value( "confirmLarge", false ) )
    {
        return json{ { "ok", false },
                     { "confirm", utf8( wxString::Format( _( "This scale results in an image which is very large "
                                                             "(%.1f mm or %.2f in). Are you sure?" ),
                                                          25.4 / 300 * size_max, size_max / 300.0 ) ) },
                     { "ops", json::array() } }
                .dump();
    }

    std::vector<json>        groups;
    std::vector<BOARD_ITEM*> orphans;

    {
        std::unique_ptr<BOARD_COMMIT> commit = MakeCaptureCommit( GetToolManager( aBoard ), &groups, &orphans );
        commit->Modify( image );

        // DIALOG_REFERENCE_IMAGE_PROPERTIES::TransferDataFromWindow()
        working.SetScale( scale );
        image->GetReferenceImage().MutableImage().ImportData( working );

        image->SetPosition( VECTOR2I( KiROUND( c["x"].get<double>() ), KiROUND( c["y"].get<double>() ) ) );
        image->GetReferenceImage().SetOrientation( EDA_ANGLE( c["rotation"].get<double>(), DEGREES_T ) );
        image->GetReferenceImage().SetOpacity( c["opacity"].get<double>() );
        image->SetLayer( ToLAYER_ID( c["layer"].get<int>() ) );

        // Only save locked status on non-footprint editor windows
        if( !board->IsFootprintHolder() && c.contains( "locked" ) )
            image->SetLocked( c["locked"].get<bool>() );

        commit->Push( _( "Edit Reference Image Properties" ) );
    }

    json ops = MergeOpGroups( aBoard, groups );

    for( BOARD_ITEM* item : orphans )
        delete item;

    // The bitmap is cached in the GAL: as ShowReferenceImagePropertiesDialog()'s RecacheAllItems()
    ViewerAfterCommit( aBoard );
    return json{ { "ok", true }, { "ops", ops } }.dump();
}


SHAREDCOPPER::IMAGE_PREVIEW SHAREDCOPPER::BoardImagePreview( int aBoard, const std::string& aJson )
{
    const json           req = json::parse( aJson, nullptr, false );
    BOARD*               board = GetBoard( aBoard );
    PCB_REFERENCE_IMAGE* image = board ? imageOf( board, req ) : nullptr;
    const wxImage*       source = image ? image->GetReferenceImage().GetImage().GetImageData() : nullptr;

    return source ? PreviewImage( *source, req ) : IMAGE_PREVIEW();
}


std::string SHAREDCOPPER::BoardImageToOutlines( int aBoard, const std::string& aJson )
{
    const json           req = json::parse( aJson, nullptr, false );
    BOARD*               board = GetBoard( aBoard );
    PCB_REFERENCE_IMAGE* image = board ? imageOf( board, req ) : nullptr;

    if( !image )
        return err( "This image isn't on the board any more." );

    PCB_LAYER_ID layer = image->GetLayer();
    std::string  error;

    if( !TC::LayerOf( board, req, layer, layer, error ) )
        return err( error );

    WX_STRING_REPORTER reporter;
    SHAPE_POLY_SET     traced = TraceReferenceImage( image->GetReferenceImage(),
                                                     req.value( "threshold", DEFAULT_TRACE_THRESHOLD ),
                                                     req.value( "invert", false ), reporter );
    const std::string  warnings = utf8( wxString( reporter.GetMessages() ).Trim() );

    if( traced.IsEmpty() )
        return err( warnings.empty() ? "Nothing to trace at this threshold." : warnings );

    // DRAWING_TOOL::ConvertImageToOutlines()
    BOARD_ITEM_CONTAINER* model = board;

    if( InFootprintEditor( image ) )
        model = board->GetFirstFootprint();

    PCB_GROUP* group = new PCB_GROUP( model );

    json r = PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& c )
            {
                for( int ii = 0; ii < traced.OutlineCount(); ii++ )
                {
                    PCB_SHAPE* shape = new PCB_SHAPE( model );

                    shape->SetShape( SHAPE_T::POLY );
                    shape->SetFilled( true );
                    shape->SetLayer( layer );
                    shape->SetPolyShape( traced.Outline( ii ) );
                    shape->SetStroke( STROKE_PARAMS( 0 ) );

                    group->AddItem( shape );
                    c.Add( shape );
                }

                // (The image may be in a group, whose member the outlines become)
                if( EDA_GROUP* parent = image->GetParentGroup() )
                {
                    c.Modify( parent->AsEdaItem(), nullptr, RECURSE_MODE::NO_RECURSE );
                    parent->RemoveItem( image );
                    parent->AddItem( group );
                }

                c.Remove( image );
                c.Add( group );
            },
            wxS( "Convert Image to Outlines" ) );

    r["kiids"] = { utf8( group->m_Uuid.AsString() ) };
    r["count"] = traced.OutlineCount();
    r["warnings"] = warnings;
    return r.dump();
}
