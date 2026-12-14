/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: Edit Text and Graphics Properties (global_edit.h): DIALOG_GLOBAL_EDIT_TEXT_AND_GRAPHICS's
 * TransferDataFromWindow(), visitItem() and processItem() with the dialog's controls as a request, and
 * what its TransferDataToWindow() shows. Derived from KiCad sources (Copyright The KiCad Developers,
 * GPL-3.0-or-later).
 */

#include "global_edit.h"
#include "capture.h"
#include "harness.h"

#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <eda_text.h>
#include <font/font.h>
#include <font/fontconfig.h>
#include <font/kicad_font_name.h>
#include <footprint.h>
#include <pcb_barcode.h>
#include <pcb_dimension.h>
#include <pcb_field.h>
#include <pcb_group.h>
#include <pcb_shape.h>
#include <pcb_table.h>
#include <pcb_text.h>
#include <pcb_tablecell.h>
#include <pgm_base.h>
#include <string_utils.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <optional>
#include <set>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


std::string err( const std::string& aMessage )
{
    return json{ { "ok", false }, { "error", aMessage }, { "ops", json::array() } }.dump();
}


/// The dialog's controls, as a request gives them (left out: "-- leave unchanged --")
struct SETTINGS
{
    bool references = false, values = false, otherFields = false, footprintTexts = false,
         footprintGraphics = false, footprintDimensions = false, boardTexts = false, boardGraphics = false,
         boardDimensions = false;

    std::optional<int>            layerFilter;
    wxString                      referenceFilter, footprintFilter;
    std::optional<std::set<KIID>> selected;

    bool                    specified = true;
    std::optional<int>      layer, lineWidth, textWidth, textHeight, thickness;
    bool                    autoThickness = false, centerOnFootprint = false;
    std::optional<bool>     bold, italic, keepUpright, visible;
    std::optional<wxString> font;
};


class EDIT_TEXT_AND_GRAPHICS
{
public:
    EDIT_TEXT_AND_GRAPHICS( BOARD& aBoard, const SETTINGS& aSettings ) : m_board( aBoard ), m_s( aSettings ) {}

    int Count() const { return m_count; }

    /// DIALOG_GLOBAL_EDIT_TEXT_AND_GRAPHICS::TransferDataFromWindow()'s walk over the board
    void Run( BOARD_COMMIT& aCommit )
    {
        for( FOOTPRINT* fp : m_board.Footprints() )
        {
            if( m_s.references )
                visitItem( aCommit, &fp->Reference() );

            if( m_s.values )
                visitItem( aCommit, &fp->Value() );

            for( PCB_FIELD* field : fp->GetFields() )
            {
                if( !field || field->IsReference() || field->IsValue() )
                    continue;

                if( m_s.otherFields )
                    visitItem( aCommit, field );
                else if( m_s.references && field->GetText() == wxT( "${REFERENCE}" ) )
                    visitItem( aCommit, field );
                else if( m_s.values && field->GetText() == wxT( "${VALUE}" ) )
                    visitItem( aCommit, field );
            }

            for( BOARD_ITEM* boardItem : fp->GraphicalItems() )
            {
                KICAD_T itemType = boardItem->Type();

                if( itemType == PCB_TEXT_T || itemType == PCB_TEXTBOX_T )
                {
                    EDA_TEXT* textItem = dynamic_cast<EDA_TEXT*>( boardItem );

                    if( m_s.footprintTexts )
                        visitItem( aCommit, boardItem );
                    else if( m_s.references && textItem->GetText() == wxT( "${REFERENCE}" ) )
                        visitItem( aCommit, boardItem );
                    else if( m_s.values && textItem->GetText() == wxT( "${VALUE}" ) )
                        visitItem( aCommit, boardItem );
                }
                else if( itemType == PCB_TABLE_T )
                {
                    boardItem->RunOnChildren(
                            [&]( BOARD_ITEM* child )
                            {
                                if( child->Type() == PCB_TABLECELL_T && m_s.footprintTexts )
                                    visitItem( aCommit, child );
                            },
                            RECURSE_MODE::NO_RECURSE );
                }
                else if( BaseType( itemType ) == PCB_DIMENSION_T )
                {
                    if( m_s.footprintDimensions )
                        visitItem( aCommit, boardItem );
                }
                else if( itemType == PCB_SHAPE_T || itemType == PCB_BARCODE_T )
                {
                    if( m_s.footprintGraphics )
                        visitItem( aCommit, boardItem );
                }
            }
        }

        for( BOARD_ITEM* boardItem : m_board.Drawings() )
        {
            KICAD_T itemType = boardItem->Type();

            if( itemType == PCB_TEXT_T || itemType == PCB_TEXTBOX_T )
            {
                if( m_s.boardTexts )
                    visitItem( aCommit, boardItem );
            }
            else if( itemType == PCB_TABLE_T )
            {
                boardItem->RunOnChildren(
                        [&]( BOARD_ITEM* child )
                        {
                            if( child->Type() == PCB_TABLECELL_T && m_s.boardTexts )
                                visitItem( aCommit, child );
                        },
                        RECURSE_MODE::NO_RECURSE );
            }
            else if( BaseType( itemType ) == PCB_DIMENSION_T )
            {
                if( m_s.boardDimensions )
                    visitItem( aCommit, boardItem );
            }
            else if( itemType == PCB_SHAPE_T || itemType == PCB_BARCODE_T )
            {
                if( m_s.boardGraphics )
                    visitItem( aCommit, boardItem );
            }
        }
    }

private:
    bool isSelected( const EDA_ITEM* aItem ) const { return m_s.selected->contains( aItem->m_Uuid ); }

    /// visitItem(): the filters; "selected" as the dialog's IsSelected() over the page's selection
    void visitItem( BOARD_COMMIT& aCommit, BOARD_ITEM* aItem )
    {
        if( m_s.selected )
        {
            EDA_ITEM* candidate = aItem;

            if( !isSelected( candidate ) )
            {
                if( candidate->GetParent() && candidate->GetParent()->Type() == PCB_FOOTPRINT_T )
                    candidate = candidate->GetParent();
            }

            if( !isSelected( candidate ) )
            {
                candidate = ( candidate->GetParentGroup() ? candidate->GetParentGroup()->AsEdaItem() : nullptr );

                while( candidate && !isSelected( candidate ) && candidate->GetParentGroup() )
                    candidate = candidate->GetParentGroup()->AsEdaItem();

                if( !candidate || !isSelected( candidate ) )
                    return;
            }
        }

        if( m_s.layerFilter && *m_s.layerFilter != UNDEFINED_LAYER )
        {
            if( aItem->GetLayer() != *m_s.layerFilter )
                return;
        }

        if( !m_s.referenceFilter.IsEmpty() )
        {
            if( FOOTPRINT* fp = aItem->GetParentFootprint() )
            {
                if( !WildCompareString( m_s.referenceFilter, fp->GetReference(), false ) )
                    return;
            }
        }

        if( !m_s.footprintFilter.IsEmpty() )
        {
            if( FOOTPRINT* fp = aItem->GetParentFootprint() )
            {
                if( !WildCompareString( m_s.footprintFilter, fp->GetFPID().Format(), false ) )
                    return;
            }
        }

        processItem( aCommit, aItem );
    }

    /// processItem()
    void processItem( BOARD_COMMIT& aCommit, BOARD_ITEM* aItem )
    {
        m_count++;
        aCommit.Modify( aItem );

        PCB_FIELD*          field = dynamic_cast<PCB_FIELD*>( aItem );
        EDA_TEXT*           text = dynamic_cast<EDA_TEXT*>( aItem );
        PCB_SHAPE*          shape = dynamic_cast<PCB_SHAPE*>( aItem );
        PCB_DIMENSION_BASE* dimension = dynamic_cast<PCB_DIMENSION_BASE*>( aItem );
        PCB_BARCODE*        barcode = dynamic_cast<PCB_BARCODE*>( aItem );
        FOOTPRINT*          parentFP = aItem->GetParentFootprint();

        if( !m_s.specified )
        {
            aItem->StyleFromSettings( m_board.GetDesignSettings(), false );
            return;
        }

        if( m_s.layer && *m_s.layer != UNDEFINED_LAYER )
            aItem->SetLayer( ToLAYER_ID( *m_s.layer ) );

        if( text )
        {
            if( m_s.textWidth )
                text->SetTextSize( VECTOR2I( *m_s.textWidth, text->GetTextSize().y ) );

            if( m_s.textHeight )
                text->SetTextSize( VECTOR2I( text->GetTextSize().x, *m_s.textHeight ) );

            if( m_s.autoThickness )
                text->SetAutoThickness( true );
            else if( m_s.thickness )
                text->SetTextThickness( *m_s.thickness );

            // Must be after SetTextSize()
            if( m_s.bold )
                text->SetBold( *m_s.bold );

            if( m_s.italic )
                text->SetItalic( *m_s.italic );

            // Must come after setting bold & italic (FONT_CHOICE::GetFontSelection())
            if( m_s.font )
            {
                text->SetFont( KIFONT::FONT::GetFont( *m_s.font, text->IsBold(), text->IsItalic() ) );
            }
            else if( m_s.italic || m_s.bold )
            {
                if( !text->GetFontName().IsEmpty() )
                {
                    text->SetFont( KIFONT::FONT::GetFont( text->GetFontName(), text->IsBold(), text->IsItalic(),
                                                          m_board.GetEmbeddedFiles()->GetFontFiles() ) );
                }
            }

            if( parentFP )
            {
                if( m_s.keepUpright )
                    text->SetKeepUpright( *m_s.keepUpright );

                if( m_s.centerOnFootprint )
                    text->SetTextPos( aItem->GetParent()->GetCenter() );
            }
        }

        if( barcode )
        {
            if( m_s.textHeight )
                barcode->SetTextSize( *m_s.textHeight );
            else if( m_s.textWidth )
                barcode->SetTextSize( *m_s.textWidth );
        }

        if( field && m_s.visible )
            field->SetVisible( *m_s.visible );

        if( m_s.lineWidth )
        {
            if( shape )
            {
                STROKE_PARAMS stroke = shape->GetStroke();
                stroke.SetWidth( *m_s.lineWidth );
                shape->SetStroke( stroke );
            }

            if( dimension )
                dimension->SetLineThickness( *m_s.lineWidth );
        }
    }

    BOARD&          m_board;
    const SETTINGS& m_s;
    int             m_count = 0;
};


/// A length or boolean the request may leave out; false when it is there but not one
template <typename T>
bool optionalOf( const json& aValues, const char* aKey, std::optional<T>& aOut )
{
    if( !aValues.contains( aKey ) || aValues[aKey].is_null() )
        return true;

    if constexpr( std::is_same_v<T, bool> )
    {
        if( !aValues[aKey].is_boolean() )
            return false;

        aOut = aValues[aKey].get<bool>();
    }
    else
    {
        if( !aValues[aKey].is_number() )
            return false;

        aOut = (T) std::llround( aValues[aKey].get<double>() );
    }

    return true;
}

} // namespace


/// The fonts the dialog's font choice lists (FONT_CHOICE::RefreshFonts(): KiCad's, then the system's sorted)
std::vector<std::string> SHAREDCOPPER::FontNames()
{
    std::vector<std::string> names;
    Fontconfig()->ListFonts( names, std::string( Pgm().GetLanguageTag().utf8_str() ) );

    wxArrayString sorted;

    for( const std::string& name : names )
        sorted.Add( wxString::FromUTF8( name ) );

    sorted.Sort();

    std::vector<std::string> out{ utf8( KICAD_FONT_NAME ) };

    for( const wxString& name : sorted )
        out.push_back( utf8( name ) );

    return out;
}


std::string SHAREDCOPPER::BoardTextAndGraphicsInfo( int aBoard )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "bad board handle" );

    json layers = json::array();

    for( PCB_LAYER_ID layer : board->GetEnabledLayers().UIOrder() )
        layers.push_back( { { "id", (int) layer }, { "name", utf8( board->GetLayerName( layer ) ) } } );

    // TransferDataToWindow()'s grid: the layer classes' defaults
    const BOARD_DESIGN_SETTINGS& bds = board->GetDesignSettings();
    const struct
    {
        const char* name;
        int         cls;
        bool        text;
    } rows[] = { { "Silk Layers", LAYER_CLASS_SILK, true },        { "Copper Layers", LAYER_CLASS_COPPER, true },
                 { "Edge Cuts", LAYER_CLASS_EDGES, false },        { "Courtyards", LAYER_CLASS_COURTYARD, false },
                 { "Fab Layers", LAYER_CLASS_FAB, true },          { "Other Layers", LAYER_CLASS_OTHERS, true } };

    json defaults = json::array();

    for( const auto& row : rows )
    {
        json r = { { "name", row.name }, { "lineThickness", bds.m_LineThickness[row.cls] } };

        if( row.text )
        {
            r["textWidth"] = bds.m_TextSize[row.cls].x;
            r["textHeight"] = bds.m_TextSize[row.cls].y;
            r["textThickness"] = bds.m_TextThickness[row.cls];
            r["italic"] = bds.m_TextItalic[row.cls];
            r["upright"] = bds.m_TextUpright[row.cls];
        }

        defaults.push_back( r );
    }

    return json{ { "ok", true }, { "layers", layers }, { "fonts", SHAREDCOPPER::FontNames() }, { "defaults", defaults } }.dump();
}


std::string SHAREDCOPPER::BoardEditTextAndGraphics( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   in = json::parse( aJson, nullptr, false );

    if( !board )
        return err( "bad board handle" );

    if( !in.is_object() )
        return err( "{scope, filter, action, values}" );

    SETTINGS   s;
    const json scope = in.value( "scope", json::object() );
    const json filter = in.value( "filter", json::object() );
    const json values = in.value( "values", json::object() );

    if( !scope.is_object() || !filter.is_object() || !values.is_object() )
        return err( "{scope, filter, action, values}" );

    auto flag = [&]( const char* aKey )
    {
        return scope.contains( aKey ) && scope[aKey].is_boolean() && scope[aKey].get<bool>();
    };

    s.references = flag( "references" );
    s.values = flag( "values" );
    s.otherFields = flag( "otherFields" );
    s.footprintTexts = flag( "footprintTexts" );
    s.footprintGraphics = flag( "footprintGraphics" );
    s.footprintDimensions = flag( "footprintDimensions" );
    s.boardTexts = flag( "boardTexts" );
    s.boardGraphics = flag( "boardGraphics" );
    s.boardDimensions = flag( "boardDimensions" );

    if( !optionalOf( filter, "layer", s.layerFilter ) )
        return err( "filter.layer: a layer id" );

    if( filter.contains( "reference" ) && filter["reference"].is_string() )
        s.referenceFilter = wxString::FromUTF8( filter["reference"].get<std::string>() );

    if( filter.contains( "footprint" ) && filter["footprint"].is_string() )
        s.footprintFilter = wxString::FromUTF8( filter["footprint"].get<std::string>() );

    if( filter.contains( "selected" ) && !filter["selected"].is_null() )
    {
        if( !filter["selected"].is_array() )
            return err( "filter.selected: item ids" );

        s.selected.emplace();

        for( const json& kiid : filter["selected"] )
        {
            if( kiid.is_string() )
                s.selected->insert( KIID( wxString::FromUTF8( kiid.get<std::string>() ) ) );
        }
    }

    const std::string action = in.value( "action", "" );

    if( action != "specified" && action != "defaults" )
        return err( "action: \"specified\" or \"defaults\"" );

    s.specified = action == "specified";

    if( !optionalOf( values, "layer", s.layer ) || !optionalOf( values, "lineWidth", s.lineWidth )
        || !optionalOf( values, "textWidth", s.textWidth ) || !optionalOf( values, "textHeight", s.textHeight )
        || !optionalOf( values, "thickness", s.thickness ) || !optionalOf( values, "bold", s.bold )
        || !optionalOf( values, "italic", s.italic ) || !optionalOf( values, "keepUpright", s.keepUpright )
        || !optionalOf( values, "visible", s.visible ) )
    {
        return err( "values: lengths in nm, layer ids and booleans" );
    }

    s.autoThickness = values.value( "autoThickness", false );
    s.centerOnFootprint = values.value( "centerOnFootprint", false );

    if( s.layer && *s.layer != UNDEFINED_LAYER && !board->IsLayerEnabled( ToLAYER_ID( *s.layer ) ) )
        return err( "Layer: not a layer of this board." );

    if( values.contains( "font" ) && !values["font"].is_null() )
    {
        std::vector<std::string> fonts = SHAREDCOPPER::FontNames();

        if( !values["font"].is_string()
            || std::find( fonts.begin(), fonts.end(), values["font"].get<std::string>() ) == fonts.end() )
        {
            return err( "Font: '"
                        + ( values["font"].is_string() ? values["font"].get<std::string>() : values["font"].dump() )
                        + "' is not available." );
        }

        s.font = wxString::FromUTF8( values["font"].get<std::string>() );
    }

    // UNIT_BINDER::Validate( TEXT_MIN_SIZE_MM, TEXT_MAX_SIZE_MM ) of the text size (only applied when
    // setting specified values, but the dialog checks it either way)
    const int minTextSize = pcbIUScale.mmToIU( TEXT_MIN_SIZE_MM );
    const int maxTextSize = pcbIUScale.mmToIU( TEXT_MAX_SIZE_MM );

    for( const auto& [label, size] : { std::pair{ "Text width", s.textWidth }, std::pair{ "Text height", s.textHeight } } )
    {
        if( size && *size < minTextSize )
            return err( std::string( label ) + " must be at least 0.001 mm." );

        if( size && *size > maxTextSize )
            return err( std::string( label ) + " must be less than 250 mm." );
    }

    EDIT_TEXT_AND_GRAPHICS edit( *board, s );
    json                   result = PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& aCommit )
            {
                edit.Run( aCommit );
            },
            wxS( "Edit Text and Graphics" ) );

    result["count"] = edit.Count();
    return result.dump();
}
