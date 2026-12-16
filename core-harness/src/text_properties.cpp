/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's text dialogs (text_properties.h): DIALOG_TEXT_PROPERTIES',
 * DIALOG_TEXTBOX_PROPERTIES' and DIALOG_TABLE_PROPERTIES' constructors, TransferDataToWindow() and
 * TransferDataFromWindow() with the controls as JSON. Derived from KiCad sources (Copyright The KiCad
 * Developers, GPL-3.0-or-later).
 */

#include "text_properties.h"
#include "text_controls.h"
#include "capture.h"
#include "global_edit.h"
#include "harness.h"

#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <eda_text.h>
#include <font/font.h>
#include <font/kicad_font_name.h>
#include <footprint.h>
#include <gr_text.h>
#include <layer_ids.h>
#include <pcb_field.h>
#include <pcb_table.h>
#include <pcb_tablecell.h>
#include <pcb_text.h>
#include <pcb_textbox.h>
#include <stroke_params.h>
#include <string_utils.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cmath>
#include <cstdio>

using json = nlohmann::json;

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


/// The line styles the dialogs' style choices list (lineTypeNames, in its order)
const std::vector<std::pair<LINE_STYLE, std::string>>& lineStyleIds()
{
    static const std::vector<std::pair<LINE_STYLE, std::string>> ids = {
        { LINE_STYLE::SOLID, "solid" },
        { LINE_STYLE::DASH, "dash" },
        { LINE_STYLE::DOT, "dot" },
        { LINE_STYLE::DASHDOT, "dashDot" },
        { LINE_STYLE::DASHDOTDOT, "dashDotDot" },
    };
    return ids;
}


json lineStyles()
{
    json out = json::array();

    for( const auto& [style, id] : lineStyleIds() )
        out.push_back( { { "id", id }, { "label", utf8( lineTypeNames.at( style ).name ) } } );

    return out;
}


/// The style choice's id of @a aStyle (DEFAULT shows as Solid, as the dialogs do)
std::string styleId( LINE_STYLE aStyle )
{
    for( const auto& [style, id] : lineStyleIds() )
    {
        if( style == aStyle )
            return id;
    }

    return "solid";
}


/// The style chosen (an unknown choice is Solid, as the dialogs' end-of-list case)
LINE_STYLE styleOf( const json& aControls, const char* aKey )
{
    const std::string id = aControls.value( aKey, std::string() );

    for( const auto& [style, name] : lineStyleIds() )
    {
        if( name == id )
            return style;
    }

    return LINE_STYLE::SOLID;
}


/// The layers the layer choice lists: the board's (and the item's own if not enabled, as
/// ShowNonActivatedLayers())
json layersFor( BOARD* aBoard, PCB_LAYER_ID aItemLayer )
{
    LSET layers = aBoard->GetEnabledLayers();

    if( aItemLayer >= 0 && aItemLayer < PCB_LAYER_ID_COUNT )
        layers.set( aItemLayer );

    json out = json::array();

    for( PCB_LAYER_ID layer : layers.UIOrder() )
        out.push_back( { { "id", (int) layer }, { "name", utf8( aBoard->GetLayerName( layer ) ) } } );

    return out;
}


/// The font choice: KiCad's font is the first entry (its selection gives no font, as
/// FONT_CHOICE::GetFontSelection()), a font that is not found is left as it is (null)
json fontControl( const EDA_TEXT& aText )
{
    KIFONT::FONT* font = aText.GetFont();

    if( !font )
        return utf8( KICAD_FONT_NAME );

    std::vector<std::string> names = SHAREDCOPPER::FontNames();
    const std::string        name = utf8( font->GetName() );

    if( std::find( names.begin(), names.end(), name ) == names.end() )
        return nullptr;

    return name;
}


const char* hAlignId( GR_TEXT_H_ALIGN_T aAlign )
{
    switch( aAlign )
    {
    case GR_TEXT_H_ALIGN_LEFT: return "left";
    case GR_TEXT_H_ALIGN_CENTER: return "center";
    case GR_TEXT_H_ALIGN_RIGHT: return "right";
    default: return "";
    }
}


const char* vAlignId( GR_TEXT_V_ALIGN_T aAlign )
{
    switch( aAlign )
    {
    case GR_TEXT_V_ALIGN_TOP: return "top";
    case GR_TEXT_V_ALIGN_CENTER: return "center";
    case GR_TEXT_V_ALIGN_BOTTOM: return "bottom";
    default: return "";
    }
}


/// The text controls both text dialogs have
void textControls( const EDA_TEXT& aText, json& c )
{
    c["font"] = fontControl( aText );
    c["width"] = aText.GetTextSize().x;
    c["height"] = aText.GetTextSize().y;
    c["autoThickness"] = aText.GetAutoThickness();

    // Show the base width (frozen if auto is unchecked); Bold scales it at render time.
    c["thickness"] = aText.GetAutoThickness() ? GetPenSizeForNormal( aText.GetTextWidth() ) : aText.GetTextThickness();
    c["bold"] = aText.IsBold();
    c["italic"] = aText.IsItalic();
    c["hAlign"] = hAlignId( aText.GetHorizJustify() );
    c["vAlign"] = vAlignId( aText.GetVertJustify() );
    c["mirrored"] = aText.IsMirrored();
    c["orientation"] = aText.GetTextAngle().Normalize180().AsDegrees();
}


json textDialog( BOARD* aBoard, PCB_TEXT* aText )
{
    FOOTPRINT* parentFP = aText->GetParentFootprint();
    json       d = { { "ok", true }, { "kind", "text" } };
    json       c;

    std::string title = "Text Properties";
    std::string label = "Text";
    bool        visible = false;

    if( parentFP )
    {
        if( aText->Type() == PCB_FIELD_T )
        {
            PCB_FIELD* field = static_cast<PCB_FIELD*>( aText );
            visible = true;

            if( field->IsReference() )
            {
                title = "Footprint Reference Properties";
                label = "Reference";
            }
            else if( field->IsValue() )
            {
                title = "Footprint Value Properties";
                label = "Value";
            }
            else
            {
                title = "Footprint Field Properties";
            }
        }
        else
        {
            title = "Footprint Text Properties";
        }

        char status[512];
        std::snprintf( status, sizeof( status ), "Footprint %s (%s), %s, rotated %.1f deg",
                       utf8( parentFP->GetReference() ).c_str(), utf8( parentFP->GetValue() ).c_str(),
                       parentFP->IsFlipped() ? "back side (mirrored)" : "front side",
                       parentFP->GetOrientation().AsDegrees() );
        d["status"] = status;
    }

    d["title"] = title;
    d["textLabel"] = label;
    d["multiLine"] = !parentFP;
    d["relative"] = parentFP != nullptr;

    // show text variable cross-references in a human-readable format
    c["text"] = utf8( aBoard->ConvertKIIDsToCrossReferences( UnescapeString( aText->GetText() ) ) );
    c["locked"] = aText->IsLocked();
    c["layer"] = (int) aText->GetLayer();
    c["knockout"] = aText->IsKnockout();
    textControls( *aText, c );
    c["x"] = aText->GetFPRelativePosition().x;
    c["y"] = aText->GetFPRelativePosition().y;

    if( visible )
        c["visible"] = aText->IsVisible();

    if( parentFP )
        c["keepUpright"] = aText->IsKeepUpright();

    d["controls"] = c;
    d["layers"] = layersFor( aBoard, aText->GetLayer() );
    d["fonts"] = SHAREDCOPPER::FontNames();
    return d;
}


json textBoxDialog( BOARD* aBoard, PCB_TEXTBOX* aBox )
{
    json d = { { "ok", true }, { "kind", "textbox" }, { "title", "Text Box Properties" } };
    json c;

    c["text"] = utf8( aBoard->ConvertKIIDsToCrossReferences( UnescapeString( aBox->GetText() ) ) );
    c["locked"] = aBox->IsLocked();
    c["layer"] = (int) aBox->GetLayer();
    c["knockout"] = aBox->IsKnockout();
    textControls( *aBox, c );

    STROKE_PARAMS stroke = aBox->GetStroke();
    c["border"] = aBox->IsBorderEnabled();
    c["borderWidth"] = aBox->IsBorderEnabled() ? json( stroke.GetWidth() ) : json( nullptr );
    c["borderStyle"] = styleId( stroke.GetLineStyle() );

    d["controls"] = c;
    d["layers"] = layersFor( aBoard, aBox->GetLayer() );
    d["fonts"] = SHAREDCOPPER::FontNames();
    d["lineStyles"] = lineStyles();
    d["defaultLineWidth"] = aBoard->GetDesignSettings().GetLineThickness( aBox->GetLayer() );
    return d;
}


/// The cell the dialog's grid shows at @a aRow, @a aCol (a back layer's table mirrored)
PCB_TABLECELL* gridCell( PCB_TABLE* aTable, int aRow, int aCol )
{
    if( IsBackLayer( aTable->GetLayer() ) )
        return aTable->GetCell( aRow, aTable->GetColCount() - 1 - aCol );

    return aTable->GetCell( aRow, aCol );
}


json tableDialog( BOARD* aBoard, PCB_TABLE* aTable )
{
    json d = { { "ok", true }, { "kind", "table" }, { "title", "Table Properties" } };
    json c;

    json cells = json::array();
    json covered = json::array();

    for( int row = 0; row < aTable->GetRowCount(); ++row )
    {
        json texts = json::array();
        json cov = json::array();

        for( int col = 0; col < aTable->GetColCount(); ++col )
        {
            PCB_TABLECELL* cell = gridCell( aTable, row, col );
            bool           isCovered = cell->GetColSpan() == 0 || cell->GetRowSpan() == 0;

            // show text variable cross-references in a human-readable format
            texts.push_back( isCovered ? std::string() : utf8( aBoard->ConvertKIIDsToCrossReferences( cell->GetText() ) ) );
            cov.push_back( isCovered );
        }

        cells.push_back( texts );
        covered.push_back( cov );
    }

    json colWidths = json::array();
    json rowHeights = json::array();

    for( int col = 0; col < aTable->GetColCount(); ++col )
        colWidths.push_back( aTable->GetColWidth( IsBackLayer( aTable->GetLayer() ) ? aTable->GetColCount() - 1 - col : col ) );

    for( int row = 0; row < aTable->GetRowCount(); ++row )
        rowHeights.push_back( aTable->GetRowHeight( row ) );

    c["cells"] = cells;
    c["layer"] = (int) aTable->GetLayer();
    c["locked"] = aTable->IsLocked();
    c["border"] = aTable->StrokeExternal();
    c["headerBorder"] = aTable->StrokeHeaderSeparator();
    c["borderWidth"] = aTable->GetBorderStroke().GetWidth() >= 0 ? json( aTable->GetBorderStroke().GetWidth() ) : json( nullptr );
    c["borderStyle"] = styleId( aTable->GetBorderStroke().GetLineStyle() );

    bool rows = aTable->StrokeRows() && aTable->GetSeparatorsStroke().GetWidth() >= 0;
    bool cols = aTable->StrokeColumns() && aTable->GetSeparatorsStroke().GetWidth() >= 0;

    c["rowSeparators"] = rows;
    c["colSeparators"] = cols;
    c["separatorsWidth"] = aTable->GetSeparatorsStroke().GetWidth() >= 0 ? json( aTable->GetSeparatorsStroke().GetWidth() )
                                                                         : json( nullptr );
    c["separatorsStyle"] = styleId( aTable->GetSeparatorsStroke().GetLineStyle() );

    d["controls"] = c;
    d["covered"] = covered;
    d["colWidths"] = colWidths;
    d["rowHeights"] = rowHeights;
    d["layers"] = layersFor( aBoard, aTable->GetLayer() );
    d["lineStyles"] = lineStyles();
    d["defaultLineWidth"] = aBoard->GetDesignSettings().GetLineThickness( aTable->GetLayer() );
    return d;
}


/// A length control (nm), or an error
bool lengthOf( const json& c, const char* aKey, int& aOut, std::string& aError, const char* aLabel )
{
    if( !c.contains( aKey ) || !c[aKey].is_number() )
    {
        aError = std::string( aLabel ) + ": enter a length.";
        return false;
    }

    aOut = (int) std::llround( c[aKey].get<double>() );
    return true;
}


/// The text size controls, validated as the dialogs' m_textWidth / m_textHeight
bool textSizeOf( const json& c, VECTOR2I& aSize, std::string& aError )
{
    int w = 0, h = 0;

    if( !lengthOf( c, "width", w, aError, "Width" ) || !lengthOf( c, "height", h, aError, "Height" ) )
        return false;

    const int minSize = pcbIUScale.mmToIU( TEXT_MIN_SIZE_MM );
    const int maxSize = pcbIUScale.mmToIU( TEXT_MAX_SIZE_MM );

    for( auto [value, label] : { std::pair<int, const char*>{ w, "Width" }, { h, "Height" } } )
    {
        if( value < minSize )
        {
            aError = std::string( label ) + " must be at least 0.001 mm.";
            return false;
        }

        if( value > maxSize )
        {
            aError = std::string( label ) + " must be less than 250 mm.";
            return false;
        }
    }

    aSize = VECTOR2I( w, h );
    return true;
}


/// The font chosen: false if it is to be left as it is (no selection, or a font not found)
bool fontChosen( const json& c, std::string& aName )
{
    if( !c.contains( "font" ) || !c["font"].is_string() )
        return false;

    aName = c["font"].get<std::string>();
    std::vector<std::string> names = SHAREDCOPPER::FontNames();
    return std::find( names.begin(), names.end(), aName ) != names.end();
}


/// FONT_CHOICE::GetFontSelection(): KiCad's font (the first entry) is no font
KIFONT::FONT* fontOf( const std::string& aName, bool aBold, bool aItalic )
{
    if( aName == utf8( KICAD_FONT_NAME ) )
        return nullptr;

    return KIFONT::FONT::GetFont( wx( aName ), aBold, aItalic );
}


/// The text attributes both text dialogs set, in their order
void applyTextAttributes( EDA_TEXT& aText, const json& c, const VECTOR2I& aSize, json& aWarnings )
{
    const bool bold = c.value( "bold", false );
    const bool italic = c.value( "italic", false );

    std::string fontName;

    if( fontChosen( c, fontName ) )
        aText.SetFont( fontOf( fontName, bold, italic ) );

    aText.SetTextSize( aSize );

    if( c.value( "autoThickness", false ) )
    {
        aText.SetAutoThickness( true );
    }
    else
    {
        aText.SetTextThickness( (int) std::llround( c.value( "thickness", 0.0 ) ) );

        // Test for acceptable values for thickness and size and clamp if fails
        int maxPenWidth = ClampTextPenSize( aText.GetTextThickness(), aText.GetTextSize() );

        if( aText.GetTextThickness() > maxPenWidth )
        {
            aWarnings.push_back( "The text thickness is too large for the text size.\nIt will be clamped." );
            aText.SetTextThickness( maxPenWidth );
        }
    }
}


void applyJustification( EDA_TEXT& aText, const json& c )
{
    const std::string h = c.value( "hAlign", std::string() );
    const std::string v = c.value( "vAlign", std::string() );

    if( h == "left" )
        aText.SetHorizJustify( GR_TEXT_H_ALIGN_LEFT );
    else if( h == "center" )
        aText.SetHorizJustify( GR_TEXT_H_ALIGN_CENTER );
    else
        aText.SetHorizJustify( GR_TEXT_H_ALIGN_RIGHT );

    if( v == "bottom" )
        aText.SetVertJustify( GR_TEXT_V_ALIGN_BOTTOM );
    else if( v == "center" )
        aText.SetVertJustify( GR_TEXT_V_ALIGN_CENTER );
    else
        aText.SetVertJustify( GR_TEXT_V_ALIGN_TOP );
}


/// The multi-line text controls' new lines are \n (wx's \r dropped, as on Windows and macOS)
wxString multiLine( const json& c )
{
    wxString txt = wx( c.value( "text", std::string() ) );
    txt.Replace( wxT( "\r\n" ), wxT( "\n" ) );
    txt.Replace( wxT( "\r" ), wxT( "\n" ) );
    return txt;
}


bool layerOf( BOARD* aBoard, const json& c, PCB_LAYER_ID aCurrent, PCB_LAYER_ID& aOut, std::string& aError )
{
    if( !c.contains( "layer" ) || !c["layer"].is_number_integer() )
    {
        aError = "Layer: choose a layer.";
        return false;
    }

    int layer = c["layer"].get<int>();

    if( layer < 0 || layer >= PCB_LAYER_ID_COUNT
        || ( !aBoard->IsLayerEnabled( ToLAYER_ID( layer ) ) && layer != aCurrent ) )
    {
        aError = "Layer: the board has no such layer.";
        return false;
    }

    aOut = ToLAYER_ID( layer );
    return true;
}


/// DIALOG_TEXT_PROPERTIES::TransferDataFromWindow()
std::string applyText( BOARD* aBoard, PCB_TEXT* aText, const json& c, json& aWarnings )
{
    VECTOR2I     size;
    PCB_LAYER_ID layer;
    std::string  error;
    int          x = 0, y = 0;

    if( !textSizeOf( c, size, error ) || !layerOf( aBoard, c, aText->GetLayer(), layer, error )
        || !lengthOf( c, "x", x, error, aText->GetParentFootprint() ? "Offset X" : "Position X" )
        || !lengthOf( c, "y", y, error, aText->GetParentFootprint() ? "Offset Y" : "Position Y" ) )
    {
        return error;
    }

    if( !c.contains( "orientation" ) || !c["orientation"].is_number() )
        return "Orientation: enter an angle.";

    // Set IN_EDIT flag to force undo/redo/abort proper operation and avoid new calls to
    // SaveCopyInUndoList for the same text if is moved, and then rotated, edited, etc....
    if( aText->GetEditFlags() != 0 )
        aText->SetFlags( IN_EDIT );

    const bool multi = !aText->GetParentFootprint();
    wxString   txt = multi ? multiLine( c ) : wx( c.value( "text", std::string() ) );

    // Set the new text content
    if( !txt.IsEmpty() )
    {
        // convert any text variable cross-references to their UUIDs
        txt = aBoard->ConvertCrossReferencesToKIIDs( txt );
        aText->SetText( multi ? EscapeString( txt, CTX_QUOTED_STR ) : txt );
    }

    aText->SetLocked( c.value( "locked", false ) );
    aText->SetLayer( layer );
    aText->SetIsKnockout( c.value( "knockout", false ) );

    applyTextAttributes( *aText, c, size, aWarnings );

    aText->SetFPRelativePosition( VECTOR2I( x, y ) );
    aText->SetTextAngle( EDA_ANGLE( c["orientation"].get<double>(), DEGREES_T ).Normalize() );

    if( aText->Type() == PCB_FIELD_T && aText->GetParentFootprint() && c.contains( "visible" ) )
        aText->SetVisible( c.value( "visible", true ) );

    if( aText->GetParentFootprint() && c.contains( "keepUpright" ) )
        aText->SetKeepUpright( c.value( "keepUpright", true ) );

    aText->SetBoldFlag( c.value( "bold", false ) );
    aText->SetItalicFlag( c.value( "italic", false ) );
    applyJustification( *aText, c );
    aText->SetMirrored( c.value( "mirrored", false ) );
    return "";
}


/// DIALOG_TEXTBOX_PROPERTIES::TransferDataFromWindow()
std::string applyTextBox( BOARD* aBoard, PCB_TEXTBOX* aBox, const json& c, json& aWarnings )
{
    VECTOR2I     size;
    PCB_LAYER_ID layer;
    std::string  error;

    if( !textSizeOf( c, size, error ) || !layerOf( aBoard, c, aBox->GetLayer(), layer, error ) )
        return error;

    if( !c.contains( "orientation" ) || !c["orientation"].is_number() )
        return "Orientation: enter an angle.";

    const bool border = c.value( "border", false );
    int        borderWidth = 0;   // a blank control's value

    if( c.contains( "borderWidth" ) && c["borderWidth"].is_number() )
        borderWidth = (int) std::llround( c["borderWidth"].get<double>() );

    // Set IN_EDIT flag to force undo/redo/abort proper operation and avoid new calls to
    // SaveCopyInUndoList for the same text if is moved, and then rotated, edited, etc....
    if( aBox->GetEditFlags() != 0 )
        aBox->SetFlags( IN_EDIT );

    wxString txt = aBoard->ConvertCrossReferencesToKIIDs( multiLine( c ) );

    aBox->SetText( EscapeString( txt, CTX_QUOTED_STR ) );
    aBox->SetLocked( c.value( "locked", false ) );
    aBox->SetLayer( layer );

    applyTextAttributes( *aBox, c, size, aWarnings );

    aBox->SetIsKnockout( c.value( "knockout", false ) );
    aBox->SetTextAngle( EDA_ANGLE( c["orientation"].get<double>(), DEGREES_T ).Normalize() );
    aBox->SetBoldFlag( c.value( "bold", false ) );
    aBox->SetItalicFlag( c.value( "italic", false ) );
    applyJustification( *aBox, c );
    aBox->SetMirrored( c.value( "mirrored", false ) );

    aBox->SetBorderEnabled( border );
    STROKE_PARAMS stroke = aBox->GetStroke();

    // The width control's value, whether the border is on or not (a border that was off shows
    // it blank)
    stroke.SetWidth( borderWidth );

    stroke.SetLineStyle( styleOf( c, "borderStyle" ) );
    aBox->SetStroke( stroke );

    aBox->ClearBoundingBoxCache();
    aBox->ClearRenderCache();

    VECTOR2I minBoxSize = aBox->GetMinSize();
    VECTOR2I start = aBox->GetStart();
    VECTOR2I end = aBox->GetEnd();
    bool     expanded = false;

    if( minBoxSize.x > 0 && std::abs( end.x - start.x ) < minBoxSize.x )
    {
        end.x = ( end.x >= start.x ) ? start.x + minBoxSize.x : start.x - minBoxSize.x;
        expanded = true;
    }

    if( minBoxSize.y > 0 && std::abs( end.y - start.y ) < minBoxSize.y )
    {
        end.y = ( end.y >= start.y ) ? start.y + minBoxSize.y : start.y - minBoxSize.y;
        expanded = true;
    }

    if( expanded )
        aBox->SetEnd( end );

    return "";
}


/// DIALOG_TABLE_PROPERTIES::TransferDataFromWindow()
std::string applyTable( BOARD* aBoard, PCB_TABLE* aTable, const json& c )
{
    PCB_LAYER_ID layer;
    std::string  error;

    if( !layerOf( aBoard, c, aTable->GetLayer(), layer, error ) )
        return error;

    const json& cells = c.contains( "cells" ) ? c["cells"] : json();

    if( !cells.is_array() || (int) cells.size() != aTable->GetRowCount() )
        return "The table's cells do not match it.";

    for( const json& row : cells )
    {
        if( !row.is_array() || (int) row.size() != aTable->GetColCount() )
            return "The table's cells do not match it.";

        for( const json& cell : row )
        {
            if( !cell.is_string() )
                return "The table's cells do not match it.";
        }
    }

    const bool border = c.value( "border", false );
    const bool header = c.value( "headerBorder", false );
    const bool rows = c.value( "rowSeparators", false );
    const bool cols = c.value( "colSeparators", false );
    int        borderWidth = 0;
    int        separatorsWidth = 0;

    // GetIntValue() of a blank control is 0
    if( ( border || header ) && c.contains( "borderWidth" ) && c["borderWidth"].is_number() )
        borderWidth = (int) std::llround( c["borderWidth"].get<double>() );

    if( ( rows || cols ) && c.contains( "separatorsWidth" ) && c["separatorsWidth"].is_number() )
        separatorsWidth = (int) std::llround( c["separatorsWidth"].get<double>() );

    // Set IN_EDIT flag to force undo/redo/abort proper operation and avoid new calls to
    // SaveCopyInUndoList for the same text if is moved, and then rotated, edited, etc....
    if( aTable->GetEditFlags() != 0 )
        aTable->SetFlags( IN_EDIT );

    for( int row = 0; row < aTable->GetRowCount(); ++row )
    {
        for( int col = 0; col < aTable->GetColCount(); ++col )
        {
            PCB_TABLECELL* tableCell = gridCell( aTable, row, col );
            wxString       txt = wx( cells[row][col].get<std::string>() );

            // Don't insert grey colour value back in to table cell
            if( tableCell->GetColSpan() == 0 || tableCell->GetRowSpan() == 0 )
                txt = wxEmptyString;

            // convert any text variable cross-references to their UUIDs
            txt = aBoard->ConvertCrossReferencesToKIIDs( txt );
            txt.Replace( wxT( "\r\n" ), wxT( "\n" ) );
            txt.Replace( wxT( "\r" ), wxT( "\n" ) );

            tableCell->SetText( txt );
            tableCell->SetLayer( layer );
        }
    }

    aTable->SetLayer( layer );
    aTable->SetLocked( c.value( "locked", false ) );

    aTable->SetStrokeExternal( border );
    aTable->SetStrokeHeaderSeparator( header );
    {
        STROKE_PARAMS stroke = aTable->GetBorderStroke();

        if( border || header )
            stroke.SetWidth( std::max( 0, borderWidth ) );
        else
            stroke.SetWidth( -1 );

        stroke.SetLineStyle( styleOf( c, "borderStyle" ) );
        aTable->SetBorderStroke( stroke );
    }

    aTable->SetStrokeRows( rows );
    aTable->SetStrokeColumns( cols );
    {
        STROKE_PARAMS stroke = aTable->GetSeparatorsStroke();

        if( rows || cols )
            stroke.SetWidth( std::max( 0, separatorsWidth ) );
        else
            stroke.SetWidth( -1 );

        stroke.SetLineStyle( styleOf( c, "separatorsStyle" ) );
        aTable->SetSeparatorsStroke( stroke );
    }

    return "";
}


/// The items pcbnew's Properties opens these dialogs for (PCB_EDIT_FRAME::OnEditItemRequest())
BOARD_ITEM* dialogItem( BOARD* aBoard, const json& aReq )
{
    if( !aReq.is_object() || !aReq.contains( "kiid" ) || !aReq["kiid"].is_string() )
        return nullptr;

    BOARD_ITEM* item = aBoard->ResolveItem( KIID( aReq["kiid"].get<std::string>() ), true );

    if( !item )
        return nullptr;

    // A table cell: its table's dialog (PCB_EDIT_TABLE_TOOL::EditTable(), Edit Table...)
    if( item->Type() == PCB_TABLECELL_T && item->GetParent() && item->GetParent()->Type() == PCB_TABLE_T )
        return static_cast<BOARD_ITEM*>( item->GetParent() );

    switch( item->Type() )
    {
    case PCB_TEXT_T:
    case PCB_FIELD_T:
    case PCB_TEXTBOX_T:
    case PCB_TABLE_T: return item;
    default: return nullptr;
    }
}

} // namespace


json SHAREDCOPPER::TextDialogOf( BOARD* aBoard, BOARD_ITEM* aItem )
{
    if( !aBoard || !aItem )
        return nullptr;

    switch( aItem->Type() )
    {
    case PCB_TEXT_T:
    case PCB_FIELD_T: return textDialog( aBoard, static_cast<PCB_TEXT*>( aItem ) );
    case PCB_TEXTBOX_T: return textBoxDialog( aBoard, static_cast<PCB_TEXTBOX*>( aItem ) );
    case PCB_TABLE_T: return tableDialog( aBoard, static_cast<PCB_TABLE*>( aItem ) );
    default: return nullptr;
    }
}


std::string SHAREDCOPPER::TextDialogApply( BOARD* aBoard, BOARD_ITEM* aItem, const json& aControls, json& aWarnings )
{
    if( !aBoard || !aItem )
        return "No such item.";

    if( !aControls.is_object() )
        return "bad controls";

    switch( aItem->Type() )
    {
    case PCB_TEXT_T:
    case PCB_FIELD_T: return applyText( aBoard, static_cast<PCB_TEXT*>( aItem ), aControls, aWarnings );
    case PCB_TEXTBOX_T: return applyTextBox( aBoard, static_cast<PCB_TEXTBOX*>( aItem ), aControls, aWarnings );
    case PCB_TABLE_T: return applyTable( aBoard, static_cast<PCB_TABLE*>( aItem ), aControls );
    default: return "Not a text, text box or table.";
    }
}


std::string SHAREDCOPPER::BoardTextProperties( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "bad board handle" );

    BOARD_ITEM* item = dialogItem( board, json::parse( aJson, nullptr, false ) );

    if( !item )
        return err( "No text, text box or table with that id." );

    return TextDialogOf( board, item ).dump();
}


std::string SHAREDCOPPER::BoardSetTextProperties( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "bad board handle" );

    json        req = json::parse( aJson, nullptr, false );
    BOARD_ITEM* item = dialogItem( board, req );

    if( !item )
        return err( "No text, text box or table with that id." );

    if( !req.contains( "controls" ) || !req["controls"].is_object() )
        return err( "bad controls" );

    // The dialog refuses before it changes anything: try on a copy first
    std::unique_ptr<BOARD_ITEM> trial( static_cast<BOARD_ITEM*>( item->Clone() ) );
    json                        warnings = json::array();
    std::string                 error = TextDialogApply( board, trial.get(), req["controls"], warnings );

    if( !error.empty() )
        return err( error );

    wxString message = item->Type() == PCB_TEXTBOX_T ? _( "Edit Text Box Properties" )
                       : item->Type() == PCB_TABLE_T ? _( "Edit Table" )
                                                     : _( "Edit Text Properties" );
    warnings = json::array();
    json r = PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& aCommit )
            {
                aCommit.Modify( item );
                TextDialogApply( board, item, req["controls"], warnings );
            },
            message );

    if( !warnings.empty() )
        r["warnings"] = warnings;

    return r.dump();
}


json SHAREDCOPPER::TEXT_CONTROLS::LayersFor( BOARD* aBoard, PCB_LAYER_ID aItemLayer )
{
    return layersFor( aBoard, aItemLayer );
}


json SHAREDCOPPER::TEXT_CONTROLS::FontControl( const EDA_TEXT& aText )
{
    return fontControl( aText );
}


void SHAREDCOPPER::TEXT_CONTROLS::ApplyFont( EDA_TEXT& aText, const json& aControls )
{
    std::string fontName;

    if( fontChosen( aControls, fontName ) )
        aText.SetFont( fontOf( fontName, aControls.value( "bold", false ), aControls.value( "italic", false ) ) );
}


bool SHAREDCOPPER::TEXT_CONTROLS::LengthOf( const json& aControls, const char* aKey, int& aOut, std::string& aError,
                                           const char* aLabel )
{
    return lengthOf( aControls, aKey, aOut, aError, aLabel );
}


bool SHAREDCOPPER::TEXT_CONTROLS::LayerOf( BOARD* aBoard, const json& aControls, PCB_LAYER_ID aCurrent,
                                          PCB_LAYER_ID& aOut, std::string& aError )
{
    return layerOf( aBoard, aControls, aCurrent, aOut, aError );
}


const char* SHAREDCOPPER::TEXT_CONTROLS::HAlignId( GR_TEXT_H_ALIGN_T aAlign )
{
    return hAlignId( aAlign );
}
