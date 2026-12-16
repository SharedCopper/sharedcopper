/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's Dimension Properties dialog (dimension_properties.h): DIALOG_DIMENSION_PROPERTIES'
 * constructor, TransferDataToWindow(), TransferDataFromWindow() and updatePreviewText() with the controls as
 * JSON. Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "dimension_properties.h"
#include "capture.h"
#include "global_edit.h"
#include "harness.h"
#include "text_controls.h"
#include "viewer.h"

#include <base_units.h>
#include <board.h>
#include <board_commit.h>
#include <common.h>
#include <constraints/board_constraint_adapter.h>
#include <constraints/constraint_builder.h>
#include <constraints/pcb_constraint.h>
#include <eda_units.h>
#include <pcb_dimension.h>

#include <nlohmann/json.hpp>

#include <cmath>

using json = nlohmann::json;
namespace TC = SHAREDCOPPER::TEXT_CONTROLS;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


wxString wx( const std::string& aStr )
{
    return wxString::FromUTF8( aStr );
}


std::string err( const std::string& aMessage )
{
    return json{ { "ok", false }, { "error", aMessage }, { "ops", json::array() } }.dump();
}


const char* typeId( KICAD_T aType )
{
    switch( aType )
    {
    case PCB_DIM_ALIGNED_T: return "aligned";
    case PCB_DIM_ORTHOGONAL_T: return "orthogonal";
    case PCB_DIM_CENTER_T: return "center";
    case PCB_DIM_RADIAL_T: return "radial";
    case PCB_DIM_LEADER_T: return "leader";
    default: return "";
    }
}


/// DIALOG_DIMENSION_PROPERTIES::hasValueModeChoice()
bool hasValueModeChoice( const PCB_DIMENSION_BASE* aDim )
{
    switch( aDim->Type() )
    {
    case PCB_DIM_ALIGNED_T:
    case PCB_DIM_ORTHOGONAL_T:
    case PCB_DIM_RADIAL_T: return true;
    default: return false;
    }
}


const char* valueModeId( DIM_VALUE_MODE aMode )
{
    switch( aMode )
    {
    case DIM_VALUE_MODE::DRIVING: return "driving";
    case DIM_VALUE_MODE::ARBITRARY: return "arbitrary";
    default: return "driven";
    }
}


/// The value mode the controls choose, as selectedValueMode() (Driving only where it is offered)
DIM_VALUE_MODE valueModeOf( BOARD* aBoard, const PCB_DIMENSION_BASE* aDim, const json& c )
{
    const std::string mode = c.value( "valueMode", std::string( "driven" ) );

    if( mode == "arbitrary" )
        return DIM_VALUE_MODE::ARBITRARY;

    if( mode == "driving" && DimensionCanDrive( aBoard, aDim ) )
        return DIM_VALUE_MODE::DRIVING;

    return DIM_VALUE_MODE::DRIVEN;
}


const char* unitsModeId( DIM_UNITS_MODE aMode )
{
    switch( aMode )
    {
    case DIM_UNITS_MODE::INCH: return "in";
    case DIM_UNITS_MODE::MILS: return "mils";
    case DIM_UNITS_MODE::MM: return "mm";
    default: return "auto";
    }
}


const char* textPositionId( DIM_TEXT_POSITION aPos )
{
    switch( aPos )
    {
    case DIM_TEXT_POSITION::INLINE: return "inline";
    case DIM_TEXT_POSITION::MANUAL: return "manual";
    default: return "outside";
    }
}


const char* unitsId( EDA_UNITS aUnits )
{
    switch( aUnits )
    {
    case EDA_UNITS::INCH: return "in";
    case EDA_UNITS::MILS: return "mils";
    default: return "mm";
    }
}


/// parseDrivingLength(): the Value field as a positive length in the dimension's units
bool drivingLength( const PCB_DIMENSION_BASE* aDim, const json& c, int& aLengthIU )
{
    double iu = EDA_UNIT_UTILS::UI::DoubleValueFromString( pcbIUScale, aDim->GetUnits(),
                                                           wx( c.value( "value", std::string() ) ) );

    if( !( iu > 0.0 ) )
        return false;

    aLengthIU = KiROUND( iu );
    return true;
}


/// The controls' checks before anything changes ("" or the error)
std::string validate( BOARD* aBoard, const PCB_DIMENSION_BASE* aDim, const json& c )
{
    if( !c.is_object() )
        return "bad controls";

    PCB_LAYER_ID layer;
    std::string  error;
    int          n = 0;

    if( !TC::LayerOf( aBoard, c, aDim->GetLayer(), layer, error ) )
        return error;

    for( auto [key, label] : { std::pair<const char*, const char*>{ "width", "Width" }, { "height", "Height" },
                               { "lineThickness", "Line thickness" }, { "arrowLength", "Arrow length" },
                               { "extensionOffset", "Extension line offset" } } )
    {
        if( !TC::LengthOf( c, key, n, error, label ) )
            return error;
    }

    if( !c.value( "autoThickness", false ) && !TC::LengthOf( c, "thickness", n, error, "Thickness" ) )
        return error;

    if( c.value( "textPosition", std::string() ) == "manual"
        && ( !TC::LengthOf( c, "x", n, error, "Position X" ) || !TC::LengthOf( c, "y", n, error, "Position Y" ) ) )
    {
        return error;
    }

    if( dynamic_cast<const PCB_DIM_ALIGNED*>( aDim )
        && !TC::LengthOf( c, "extensionOvershoot", n, error, "Extension line overshoot" ) )
    {
        return error;
    }

    if( !c.contains( "orientation" ) || !c["orientation"].is_number() )
        return "Orientation: enter an angle.";

    for( const char* key : { "unitsFormat", "precision" } )
    {
        if( !c.contains( key ) || !c[key].is_number_integer() )
            return std::string( "bad " ) + key;
    }

    if( int f = c["unitsFormat"].get<int>(); f < 0 || f > (int) DIM_UNITS_FORMAT::PAREN_SUFFIX )
        return "bad unitsFormat";

    if( int p = c["precision"].get<int>(); p < 0 || p > (int) DIM_PRECISION::V_VVVVV )
        return "bad precision";

    // Non positive length keeps dialog open avoids collapsing constraint to zero
    if( hasValueModeChoice( aDim ) && valueModeOf( aBoard, aDim, c ) == DIM_VALUE_MODE::DRIVING
        && !drivingLength( aDim, c, n ) )
    {
        return "Enter a positive length for a driving dimension.";
    }

    return "";
}


/// updateDimensionFromDialog(): the controls onto @a aTarget (@a aDim's dialog's)
void update( BOARD* aBoard, const PCB_DIMENSION_BASE* aDim, PCB_DIMENSION_BASE* aTarget, const json& c )
{
    PCB_LAYER_ID layer = aDim->GetLayer();
    std::string  error;
    int          n = 0;

    TC::LayerOf( aBoard, c, aDim->GetLayer(), layer, error );

    auto length = [&]( const char* aKey, int aDefault )
    {
        return TC::LengthOf( c, aKey, n, error, aKey ) ? n : aDefault;
    };

    const wxString value = wx( c.value( "value", std::string() ) );

    if( hasValueModeChoice( aDim ) )
    {
        // Only Arbitrary shows custom text Driven and Driving measure geometry natively
        if( valueModeOf( aBoard, aDim, c ) == DIM_VALUE_MODE::ARBITRARY )
        {
            aTarget->SetOverrideTextEnabled( true );
            aTarget->SetOverrideText( aBoard->ConvertCrossReferencesToKIIDs( value ) );
        }
        else
        {
            aTarget->SetOverrideTextEnabled( false );
        }
    }
    else
    {
        // Centre and leader lack value mode choice preserve existing override state
        aTarget->SetOverrideTextEnabled( aDim->GetOverrideTextEnabled() );

        if( aDim->GetOverrideTextEnabled() )
            aTarget->SetOverrideText( aBoard->ConvertCrossReferencesToKIIDs( value ) );
    }

    aTarget->SetPrefix( aBoard->ConvertCrossReferencesToKIIDs( wx( c.value( "prefix", std::string() ) ) ) );
    aTarget->SetSuffix( aBoard->ConvertCrossReferencesToKIIDs( wx( c.value( "suffix", std::string() ) ) ) );
    aTarget->SetLayer( layer );

    aTarget->SetArrowDirection( c.value( "arrowDirection", std::string() ) == "outward" ? DIM_ARROW_DIRECTION::OUTWARD
                                                                                         : DIM_ARROW_DIRECTION::INWARD );

    const std::string units = c.value( "unitsMode", std::string() );

    if( units == "in" )
        aTarget->SetUnitsMode( DIM_UNITS_MODE::INCH );
    else if( units == "mils" )
        aTarget->SetUnitsMode( DIM_UNITS_MODE::MILS );
    else if( units == "mm" )
        aTarget->SetUnitsMode( DIM_UNITS_MODE::MM );
    else if( units == "auto" )
        aTarget->SetUnitsMode( DIM_UNITS_MODE::AUTOMATIC );

    aTarget->SetUnitsFormat( static_cast<DIM_UNITS_FORMAT>( c.value( "unitsFormat", 0 ) ) );
    aTarget->SetPrecision( static_cast<DIM_PRECISION>( c.value( "precision", 0 ) ) );
    aTarget->SetSuppressZeroes( c.value( "suppressZeroes", false ) );

    const std::string pos = c.value( "textPosition", std::string() );
    DIM_TEXT_POSITION tpm = pos == "inline"   ? DIM_TEXT_POSITION::INLINE
                            : pos == "manual" ? DIM_TEXT_POSITION::MANUAL
                                              : DIM_TEXT_POSITION::OUTSIDE;

    aTarget->SetTextPositionMode( tpm );

    if( tpm == DIM_TEXT_POSITION::MANUAL )
        aTarget->SetTextPos( VECTOR2I( length( "x", aDim->GetTextPos().x ), length( "y", aDim->GetTextPos().y ) ) );

    aTarget->SetKeepTextAligned( c.value( "keepAligned", false ) );
    aTarget->SetTextAngle( EDA_ANGLE( c.value( "orientation", 0.0 ), DEGREES_T ).Normalize() );
    aTarget->SetTextWidth( length( "width", aDim->GetTextWidth() ) );
    aTarget->SetTextHeight( length( "height", aDim->GetTextHeight() ) );

    if( c.value( "autoThickness", false ) )
        aTarget->SetAutoThickness( true );
    else
        aTarget->SetTextThickness( length( "thickness", aDim->GetTextThickness() ) );

    TC::ApplyFont( *aTarget, c );

    // Must come after SetTextWidth/Height()
    aTarget->SetBoldFlag( c.value( "bold", false ) );
    aTarget->SetItalic( c.value( "italic", false ) );

    const std::string h = c.value( "hAlign", std::string() );

    if( h == "left" )
        aTarget->SetHorizJustify( GR_TEXT_H_ALIGN_LEFT );
    else if( h == "center" )
        aTarget->SetHorizJustify( GR_TEXT_H_ALIGN_CENTER );
    else
        aTarget->SetHorizJustify( GR_TEXT_H_ALIGN_RIGHT );

    aTarget->SetMirrored( c.value( "mirrored", false ) );
    aTarget->SetLineThickness( length( "lineThickness", aDim->GetLineThickness() ) );
    aTarget->SetArrowLength( length( "arrowLength", aDim->GetArrowLength() ) );
    aTarget->SetExtensionOffset( length( "extensionOffset", aDim->GetExtensionOffset() ) );

    if( PCB_DIM_ALIGNED* aligned = dynamic_cast<PCB_DIM_ALIGNED*>( aTarget ) )
        aligned->SetExtensionHeight( length( "extensionOvershoot", aligned->GetExtensionHeight() ) );

    if( PCB_DIM_LEADER* leader = dynamic_cast<PCB_DIM_LEADER*>( aTarget ) )
    {
        int frame = c.value( "textFrame", (int) leader->GetTextBorder() );

        if( frame >= 0 && frame <= (int) DIM_TEXT_BORDER::CIRCLE )
            leader->SetTextBorder( static_cast<DIM_TEXT_BORDER>( frame ) );
    }

    aTarget->Update();
}


/// updatePreviewText(): what the dialog's Preview shows for the controls
std::string previewText( BOARD* aBoard, PCB_DIMENSION_BASE* aDim, const json& c )
{
    std::unique_ptr<PCB_DIMENSION_BASE> preview( static_cast<PCB_DIMENSION_BASE*>( aDim->Clone() ) );
    preview->SetParent( aBoard );
    update( aBoard, aDim, preview.get(), c );
    return utf8( preview->GetShownText( FOR_GUI ) );
}


PCB_DIMENSION_BASE* dimensionOf( BOARD* aBoard, const json& aReq )
{
    if( !aReq.is_object() || !aReq.contains( "kiid" ) || !aReq["kiid"].is_string() )
        return nullptr;

    BOARD_ITEM* item = aBoard->ResolveItem( KIID( aReq["kiid"].get<std::string>() ), true );

    if( !item || BaseType( item->Type() ) != PCB_DIMENSION_T )
        return nullptr;

    return static_cast<PCB_DIMENSION_BASE*>( item );
}

} // namespace


json SHAREDCOPPER::DimensionDialogOf( BOARD* aBoard, PCB_DIMENSION_BASE* aDim )
{
    if( !aBoard || !aDim )
        return nullptr;

    json d = { { "ok", true }, { "kind", "dimension" }, { "type", typeId( aDim->Type() ) },
               { "title", "Dimension Properties" } };
    json c;

    const bool valueModes = hasValueModeChoice( aDim );

    // Value mode choice offered only for aligned orthogonal and radial
    if( valueModes )
    {
        json modes = { "driven" };

        if( DimensionCanDrive( aBoard, aDim ) )
            modes.push_back( "driving" );

        modes.push_back( "arbitrary" );
        d["valueModes"] = modes;

        DIM_VALUE_MODE mode = DimensionValueMode( aBoard, aDim );

        // Driving may not be offered (endpoints not both bound); fall back to Driven.
        if( mode == DIM_VALUE_MODE::DRIVING && !DimensionCanDrive( aBoard, aDim ) )
            mode = DIM_VALUE_MODE::DRIVEN;

        c["valueMode"] = valueModeId( mode );
    }

    c["unitsMode"] = unitsModeId( aDim->GetUnitsMode() );
    c["arrowDirection"] = aDim->GetArrowDirection() == DIM_ARROW_DIRECTION::OUTWARD ? "outward" : "inward";
    c["unitsFormat"] = static_cast<int>( aDim->GetUnitsFormat() );
    c["precision"] = static_cast<int>( aDim->GetPrecision() );
    c["prefix"] = utf8( aBoard->ConvertKIIDsToCrossReferences( aDim->GetPrefix() ) );
    c["suffix"] = utf8( aBoard->ConvertKIIDsToCrossReferences( aDim->GetSuffix() ) );
    c["layer"] = (int) aDim->GetLayer();
    c["suppressZeroes"] = aDim->GetSuppressZeroes();
    c["font"] = TC::FontControl( *aDim );
    c["width"] = aDim->GetTextSize().x;
    c["height"] = aDim->GetTextSize().y;

    // Must match EDA_TEXT::SetAutoThickness() so unchecking auto keeps the rendered width
    c["autoThickness"] = aDim->GetAutoThickness();
    c["thickness"] = aDim->GetAutoThickness() ? GetPenSizeForNormal( aDim->GetTextWidth() ) : aDim->GetTextThickness();
    c["x"] = aDim->GetTextPos().x;
    c["y"] = aDim->GetTextPos().y;
    c["textPosition"] = textPositionId( aDim->GetTextPositionMode() );
    c["orientation"] = aDim->GetTextAngle().Normalize180().AsDegrees();
    c["keepAligned"] = aDim->GetKeepTextAligned();
    c["bold"] = aDim->IsBold();
    c["italic"] = aDim->IsItalic();
    c["hAlign"] = TC::HAlignId( aDim->GetHorizJustify() );
    c["mirrored"] = aDim->IsMirrored();
    c["lineThickness"] = aDim->GetLineThickness();
    c["arrowLength"] = aDim->GetArrowLength();
    c["extensionOffset"] = aDim->GetExtensionOffset();

    if( PCB_DIM_ALIGNED* aligned = dynamic_cast<PCB_DIM_ALIGNED*>( aDim ) )
        c["extensionOvershoot"] = aligned->GetExtensionHeight();

    // Do this last; it depends on the other settings
    if( valueModes && c["valueMode"] == "driving" )
    {
        // Shows constraint length not geometry to prevent silent restage on OK
        PCB_CONSTRAINT*       lengthConstraint = FindDimensionLengthConstraint( aBoard, aDim );
        std::optional<double> value = lengthConstraint ? lengthConstraint->GetValue() : std::nullopt;

        if( value )
            c["value"] = utf8( EDA_UNIT_UTILS::UI::StringFromValue( pcbIUScale, aDim->GetUnits(), *value ) );
        else
            c["value"] = utf8( aDim->GetValueText() );
    }
    else if( aDim->GetOverrideTextEnabled() )
    {
        c["value"] = utf8( aBoard->ConvertKIIDsToCrossReferences( aDim->GetOverrideText() ) );
    }
    else
    {
        c["value"] = utf8( aDim->GetValueText() );
    }

    if( PCB_DIM_LEADER* leader = dynamic_cast<PCB_DIM_LEADER*>( aDim ) )
        c["textFrame"] = static_cast<int>( leader->GetTextBorder() );

    d["controls"] = c;
    d["units"] = unitsId( aDim->GetUnits() );
    d["measured"] = utf8( aDim->GetValueText() );
    d["preview"] = previewText( aBoard, aDim, c );
    d["layers"] = TC::LayersFor( aBoard, aDim->GetLayer() );
    d["fonts"] = SHAREDCOPPER::FontNames();
    return d;
}


std::string SHAREDCOPPER::DimensionDialogApply( BOARD* aBoard, PCB_DIMENSION_BASE* aDim, const json& aControls,
                                                const std::function<std::unique_ptr<BOARD_COMMIT>()>& aCommits )
{
    if( !aBoard || !aDim )
        return "No such dimension.";

    if( std::string error = validate( aBoard, aDim, aControls ); !error.empty() )
        return error;

    if( !aCommits )
    {
        update( aBoard, aDim, aDim, aControls );
        return "";
    }

    PCB_CONSTRAINT* drivingConstraint = nullptr;

    {
        std::unique_ptr<BOARD_COMMIT> commit = aCommits();
        commit->Modify( aDim );
        update( aBoard, aDim, aDim, aControls );

        // stageValueModeConstraint(): value dimensions own their commit, so the constraint stages and pushes here
        if( hasValueModeChoice( aDim ) )
        {
            DIM_VALUE_MODE     mode = valueModeOf( aBoard, aDim, aControls );
            std::optional<int> length;
            int                lengthIU = 0;

            if( mode == DIM_VALUE_MODE::DRIVING && drivingLength( aDim, aControls, lengthIU ) )
                length = lengthIU;

            // Override text already written by update() skip here
            drivingConstraint = SetDimensionValueMode( aBoard, aDim, mode, length, std::nullopt,
                                                       [&]( BOARD_ITEM* aItem ) { commit->Modify( aItem ); },
                                                       [&]( BOARD_ITEM* aItem ) { commit->Add( aItem ); },
                                                       [&]( BOARD_ITEM* aItem ) { commit->Remove( aItem ); } );
        }

        commit->Push( _( "Edit Dimension Properties" ) );
    }

    // resolveDrivingConstraint(): the driving length moves the far endpoint and coincident geometry, folded into
    // the edit (APPEND_UNDO)
    if( drivingConstraint )
    {
        std::unique_ptr<BOARD_COMMIT> commit = aCommits();
        std::vector<PCB_SHAPE*>       modified;

        ApplyConstraintImmediately( aBoard, drivingConstraint, &modified,
                                    [&]( BOARD_ITEM* aItem ) { commit->Modify( aItem ); } );

        if( !commit->Empty() )
            commit->Push( _( "Apply Dimension Length" ), APPEND_UNDO );
    }

    return "";
}


std::string SHAREDCOPPER::BoardDimensionProperties( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "bad board handle" );

    PCB_DIMENSION_BASE* dim = dimensionOf( board, json::parse( aJson, nullptr, false ) );

    if( !dim )
        return err( "No dimension with that id." );

    return DimensionDialogOf( board, dim ).dump();
}


std::string SHAREDCOPPER::BoardSetDimensionProperties( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "bad board handle" );

    json                req = json::parse( aJson, nullptr, false );
    PCB_DIMENSION_BASE* dim = dimensionOf( board, req );

    if( !dim )
        return err( "No dimension with that id." );

    if( !req.contains( "controls" ) || !req["controls"].is_object() )
        return err( "bad controls" );

    if( req.value( "preview", false ) )
        return json{ { "ok", true }, { "preview", previewText( board, dim, req["controls"] ) } }.dump();

    // The dialog refuses before it changes anything
    if( std::string error = validate( board, dim, req["controls"] ); !error.empty() )
        return err( error );

    std::vector<json>        groups;
    std::vector<BOARD_ITEM*> orphans;
    TOOL_MANAGER*            tools = GetToolManager( aBoard );

    DimensionDialogApply( board, dim, req["controls"],
                          [&]()
                          {
                              return MakeCaptureCommit( tools, &groups, &orphans );
                          } );

    json ops = MergeOpGroups( aBoard, groups );

    for( BOARD_ITEM* item : orphans )
        delete item;

    ViewerAfterCommit( aBoard );
    return json{ { "ok", true }, { "ops", ops } }.dump();
}
