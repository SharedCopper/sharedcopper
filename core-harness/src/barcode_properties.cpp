/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's Barcode Properties dialog (barcode_properties.h): DIALOG_BARCODE_PROPERTIES'
 * TransferDataToWindow() and transferDataToBarcode(), and what DRAWING_TOOL::DrawBarcode() adds.
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "barcode_properties.h"
#include "capture.h"
#include "harness.h"
#include "text_controls.h"

#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <footprint.h>
#include <pcb_barcode.h>

#include <nlohmann/json.hpp>

#include <cmath>
#include <sstream>

using json = nlohmann::json;
namespace TC = SHAREDCOPPER::TEXT_CONTROLS;

namespace
{
/// A new barcode's side: KiCad's own 40 mm is more than many boards have
constexpr int NEW_SIZE_MM = 10;

const std::vector<std::pair<const char*, BARCODE_T>> KINDS = { { "code39", BARCODE_T::CODE_39 },
                                                               { "code128", BARCODE_T::CODE_128 },
                                                               { "dataMatrix", BARCODE_T::DATA_MATRIX },
                                                               { "qr", BARCODE_T::QR_CODE },
                                                               { "microQr", BARCODE_T::MICRO_QR_CODE } };

const std::vector<std::pair<const char*, BARCODE_ECC_T>> CORRECTIONS = { { "L", BARCODE_ECC_T::L },
                                                                         { "M", BARCODE_ECC_T::M },
                                                                         { "Q", BARCODE_ECC_T::Q },
                                                                         { "H", BARCODE_ECC_T::H } };


template <typename T>
const char* nameOf( const std::vector<std::pair<const char*, T>>& aNames, T aValue )
{
    for( const auto& [name, value] : aNames )
    {
        if( value == aValue )
            return name;
    }

    return aNames.front().first;
}


template <typename T>
bool valueOf( const std::vector<std::pair<const char*, T>>& aNames, const json& aControls, const char* aKey, T& aOut )
{
    for( const auto& [name, value] : aNames )
    {
        if( aControls.contains( aKey ) && aControls[aKey] == name )
        {
            aOut = value;
            return true;
        }
    }

    return false;
}


std::string err( const std::string& aMessage )
{
    return json{ { "ok", false }, { "error", aMessage }, { "ops", json::array() } }.dump();
}


std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


PCB_BARCODE* barcodeOf( BOARD* aBoard, const json& aReq )
{
    BOARD_ITEM* item = aBoard->ResolveItem( KIID( aReq["kiid"].get<std::string>() ), true );

    return item && item->Type() == PCB_BARCODE_T ? static_cast<PCB_BARCODE*>( item ) : nullptr;
}


bool namesBarcode( const json& aReq )
{
    return aReq.is_object() && aReq.contains( "kiid" ) && aReq["kiid"].is_string();
}


/// The footprint of the footprint editor, or the board
BOARD_ITEM_CONTAINER* parentOf( BOARD* aBoard )
{
    return aBoard->IsFootprintHolder() ? static_cast<BOARD_ITEM_CONTAINER*>( aBoard->GetFirstFootprint() ) : aBoard;
}


json controlsOf( const PCB_BARCODE& aBarcode )
{
    return { { "text", utf8( aBarcode.GetText() ) },
             { "kind", nameOf( KINDS, aBarcode.GetKind() ) },
             { "errorCorrection", nameOf( CORRECTIONS, aBarcode.GetErrorCorrection() ) },
             { "layer", static_cast<int>( aBarcode.GetLayer() ) },
             { "locked", aBarcode.IsLocked() },
             { "x", aBarcode.GetPosition().x },
             { "y", aBarcode.GetPosition().y },
             { "width", aBarcode.GetWidth() },
             { "height", aBarcode.GetHeight() },
             { "rotation", aBarcode.GetAngle().AsDegrees() },
             { "showText", aBarcode.GetShowText() },
             { "textSize", aBarcode.GetTextSize() },
             { "knockout", aBarcode.IsKnockout() },
             { "marginX", aBarcode.GetMargin().x },
             { "marginY", aBarcode.GetMargin().y } };
}


/// transferDataToBarcode(), once every control is known to be good: the error, or "" with @a aBarcode as they say
std::string apply( BOARD* aBoard, PCB_BARCODE& aBarcode, const json& c )
{
    BARCODE_T     kind = BARCODE_T::QR_CODE;
    BARCODE_ECC_T correction = BARCODE_ECC_T::L;
    PCB_LAYER_ID  layer = aBarcode.GetLayer();
    std::string   error;

    if( !c.contains( "text" ) || !c["text"].is_string() )
        return "bad text";

    if( !valueOf( KINDS, c, "kind", kind ) )
        return "bad kind";

    if( !valueOf( CORRECTIONS, c, "errorCorrection", correction ) )
        return "bad errorCorrection";

    for( const char* key : { "locked", "showText", "knockout" } )
    {
        if( !c.contains( key ) || !c[key].is_boolean() )
            return std::string( "bad " ) + key;
    }

    if( !TC::LayerOf( aBoard, c, layer, layer, error ) )
        return error;

    int x, y, width, height, textSize, marginX, marginY;

    if( !TC::LengthOf( c, "x", x, error, "Position X" ) || !TC::LengthOf( c, "y", y, error, "Position Y" )
        || !TC::LengthOf( c, "width", width, error, "Width" ) || !TC::LengthOf( c, "height", height, error, "Height" )
        || !TC::LengthOf( c, "textSize", textSize, error, "Text size" )
        || !TC::LengthOf( c, "marginX", marginX, error, "Margin X" )
        || !TC::LengthOf( c, "marginY", marginY, error, "Margin Y" ) )
    {
        return error;
    }

    if( width <= 0 || height <= 0 )
        return "Enter a size above zero.";

    if( marginX < 0 || marginY < 0 )
        return "The margins can't be negative.";

    if( !c.contains( "rotation" ) || !c["rotation"].is_number() || !std::isfinite( c["rotation"].get<double>() ) )
        return "Orientation: enter an angle.";

    aBarcode.SetKind( kind );
    aBarcode.SetErrorCorrection( correction );
    aBarcode.SetText( wxString::FromUTF8( c["text"].get<std::string>() ) );

    // (the footprint editor's dialog leaves Locked alone)
    if( !aBoard->IsFootprintHolder() )
        aBarcode.SetLocked( c["locked"].get<bool>() );

    aBarcode.SetLayer( layer );
    aBarcode.SetPosition( VECTOR2I( x, y ) );
    aBarcode.SetWidth( width );
    aBarcode.SetHeight( height );
    aBarcode.SetTextSize( textSize );

    const EDA_ANGLE turn = EDA_ANGLE( c["rotation"].get<double>(), DEGREES_T ) - aBarcode.GetAngle();

    if( turn != ANGLE_0 )
        aBarcode.Rotate( aBarcode.GetPosition(), turn );

    aBarcode.SetIsKnockout( c["knockout"].get<bool>() );
    aBarcode.SetMargin( VECTOR2I( marginX, marginY ) );
    aBarcode.SetShowText( c["showText"].get<bool>() );
    aBarcode.AssembleBarcode();

    if( aBarcode.GetShownText( FOR_CANVAS ).IsEmpty() )
        return "Enter the text to encode.";

    if( aBarcode.GetSymbolPoly().OutlineCount() == 0 )
    {
        const std::string why = utf8( aBarcode.GetLastError() );
        return why.empty() ? "This text can't be encoded in this type of barcode." : why;
    }

    return "";
}


/// The board (or the footprint shown in the footprint editor) that a request is for
BOARD* boardOf( int aBoard )
{
    BOARD* board = SHAREDCOPPER::GetBoard( aBoard );
    return board && parentOf( board ) ? board : nullptr;
}
} // namespace


std::string SHAREDCOPPER::BoardBarcodeProperties( int aBoard, const std::string& aJson )
{
    BOARD*                       board = boardOf( aBoard );
    const json                   req = json::parse( aJson, nullptr, false );
    std::unique_ptr<PCB_BARCODE> fresh;
    PCB_BARCODE*                 barcode = nullptr;

    if( !board || !req.is_object() )
        return err( "bad board handle" );

    if( namesBarcode( req ) )
    {
        barcode = barcodeOf( board, req );

        if( !barcode )
            return err( "This barcode isn't on the board any more." );
    }
    else
    {
        // DRAWING_TOOL::DrawBarcode()'s new one
        PCB_LAYER_ID layer = F_SilkS;
        std::string  error;

        if( !TC::LayerOf( board, req, layer, layer, error ) )
            return err( error );

        const int side = pcbIUScale.mmToIU( NEW_SIZE_MM );

        fresh = std::make_unique<PCB_BARCODE>( parentOf( board ) );
        barcode = fresh.get();
        barcode->SetLayer( layer );
        barcode->SetWidth( side );
        barcode->SetHeight( side );
        barcode->SetPosition( VECTOR2I( KiROUND( req.value( "x", 0.0 ) ), KiROUND( req.value( "y", 0.0 ) ) ) );
        barcode->SetTextSize( board->GetDesignSettings().GetTextSize( layer ).y );
    }

    return json{ { "ok", true },
                 { "footprintHolder", board->IsFootprintHolder() },
                 { "layers", TC::LayersFor( board, barcode->GetLayer() ) },
                 { "controls", controlsOf( *barcode ) } }
            .dump();
}


std::string SHAREDCOPPER::BoardBarcodePreview( int aBoard, const std::string& aJson )
{
    BOARD*     board = boardOf( aBoard );
    const json req = json::parse( aJson, nullptr, false );

    if( !board || !req.is_object() || !req.contains( "controls" ) || !req["controls"].is_object() )
        return err( "bad controls" );

    PCB_BARCODE barcode( parentOf( board ) );

    if( const std::string error = apply( board, barcode, req["controls"] ); !error.empty() )
        return err( error );

    const SHAPE_POLY_SET& shape = barcode.GetPolyShape();
    const VECTOR2I        at = barcode.GetPosition();
    const BOX2I           box = shape.BBox();
    std::ostringstream    path;

    for( int ii = 0; ii < shape.OutlineCount(); ii++ )
    {
        for( const SHAPE_LINE_CHAIN& chain : shape.CPolygon( ii ) )
        {
            for( int jj = 0; jj < chain.PointCount(); jj++ )
            {
                const VECTOR2I p = chain.CPoint( jj ) - at;
                path << ( jj ? 'L' : 'M' ) << p.x << ' ' << p.y;
            }

            path << 'Z';
        }
    }

    return json{ { "ok", true },
                 { "path", path.str() },
                 { "box", { box.GetX() - at.x, box.GetY() - at.y, box.GetWidth(), box.GetHeight() } } }
            .dump();
}


std::string SHAREDCOPPER::BoardSetBarcodeProperties( int aBoard, const std::string& aJson )
{
    BOARD*     board = boardOf( aBoard );
    const json req = json::parse( aJson, nullptr, false );

    if( !board || !req.is_object() || !req.contains( "controls" ) || !req["controls"].is_object() )
        return err( "bad controls" );

    const json&  controls = req["controls"];
    PCB_BARCODE* barcode = namesBarcode( req ) ? barcodeOf( board, req ) : nullptr;

    if( namesBarcode( req ) && !barcode )
        return err( "This barcode isn't on the board any more." );

    // (the dialog's dummy: nothing changes until the controls are good)
    auto        trial = barcode ? std::make_unique<PCB_BARCODE>( *barcode ) : std::make_unique<PCB_BARCODE>( parentOf( board ) );
    std::string error = apply( board, *trial, controls );

    if( !error.empty() )
        return err( error );

    const std::string kiid = utf8( ( barcode ? barcode : trial.get() )->m_Uuid.AsString() );

    json r = PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& c )
            {
                if( barcode )
                {
                    c.Modify( barcode );
                    apply( board, *barcode, controls );
                }
                else
                {
                    c.Add( trial.release() );
                }
            },
            barcode ? _( "Modify Barcode" ) : _( "Draw Barcode" ) );

    r["kiid"] = kiid;
    return r.dump();
}
