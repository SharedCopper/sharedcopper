/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: KiCad's Table Properties dialog on JSON, for a board's table (text_properties.cpp) and a schematic's
 * (sch_table_properties.cpp): pcbnew and eeschema have a DIALOG_TABLE_PROPERTIES each that does the same with a table
 * class of its own. text_properties.h describes the JSON. Lengths are nm; @a aNm is what one of the table's units is.
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#ifndef SHAREDCOPPER_TABLE_CONTROLS_H
#define SHAREDCOPPER_TABLE_CONTROLS_H

#include <eda_item_flags.h>
#include <stroke_params.h>
#include <wx/string.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cmath>
#include <functional>
#include <string>
#include <utility>
#include <vector>

namespace SHAREDCOPPER::TABLE_CONTROLS
{

/// The line styles the dialogs' style choices list (lineTypeNames, in its order)
inline const std::vector<std::pair<LINE_STYLE, std::string>>& lineStyleIds()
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


inline nlohmann::json lineStyles()
{
    nlohmann::json out = nlohmann::json::array();

    for( const auto& [style, id] : lineStyleIds() )
        out.push_back( { { "id", id }, { "label", std::string( lineTypeNames.at( style ).name.utf8_str() ) } } );

    return out;
}


/// The style choice's id of @a aStyle (DEFAULT shows as Solid, as the dialogs do)
inline std::string styleId( LINE_STYLE aStyle )
{
    for( const auto& [style, id] : lineStyleIds() )
    {
        if( style == aStyle )
            return id;
    }

    return "solid";
}


/// The style chosen (an unknown choice is Solid, as the dialogs' end-of-list case)
inline LINE_STYLE styleOf( const nlohmann::json& aControls, const char* aKey )
{
    const std::string id = aControls.value( aKey, std::string() );

    for( const auto& [style, name] : lineStyleIds() )
    {
        if( name == id )
            return style;
    }

    return LINE_STYLE::SOLID;
}


/// TransferDataToWindow(): the dialog without its layers and default line width. @a aCell: the cell at a row and column
/// of the dialog's grid; @a aShown: a cell's text as people read it (cross-references by name).
template <class TABLE, class CELL>
nlohmann::json tableDialog( const TABLE& aTable, double aNm, const std::function<CELL*( int, int )>& aCell,
                            const std::function<wxString( const wxString& )>& aShown )
{
    using json = nlohmann::json;

    json c, cells = json::array(), covered = json::array();

    for( int row = 0; row < aTable.GetRowCount(); ++row )
    {
        json texts = json::array();
        json cov = json::array();

        for( int col = 0; col < aTable.GetColCount(); ++col )
        {
            const CELL* cell = aCell( row, col );
            const bool  isCovered = cell->GetColSpan() == 0 || cell->GetRowSpan() == 0;

            texts.push_back( isCovered ? std::string() : std::string( aShown( cell->GetText() ).utf8_str() ) );
            cov.push_back( isCovered );
        }

        cells.push_back( texts );
        covered.push_back( cov );
    }

    auto width = [&]( const STROKE_PARAMS& aStroke )
    {
        return aStroke.GetWidth() >= 0 ? json( aStroke.GetWidth() * aNm ) : json( nullptr );
    };

    c["cells"] = cells;
    c["locked"] = aTable.IsLocked();
    c["border"] = aTable.StrokeExternal();
    c["headerBorder"] = aTable.StrokeHeaderSeparator();
    c["borderWidth"] = width( aTable.GetBorderStroke() );
    c["borderStyle"] = styleId( aTable.GetBorderStroke().GetLineStyle() );
    c["rowSeparators"] = aTable.StrokeRows() && aTable.GetSeparatorsStroke().GetWidth() >= 0;
    c["colSeparators"] = aTable.StrokeColumns() && aTable.GetSeparatorsStroke().GetWidth() >= 0;
    c["separatorsWidth"] = width( aTable.GetSeparatorsStroke() );
    c["separatorsStyle"] = styleId( aTable.GetSeparatorsStroke().GetLineStyle() );

    json rowHeights = json::array();

    for( int row = 0; row < aTable.GetRowCount(); ++row )
        rowHeights.push_back( aTable.GetRowHeight( row ) * aNm );

    return { { "ok", true },          { "kind", "table" },     { "title", "Table Properties" }, { "controls", c },
             { "covered", covered },  { "rowHeights", rowHeights }, { "lineStyles", lineStyles() } };
}


/// TransferDataFromWindow() (no commit: the caller's), but for the layer: "" or why not, with nothing changed.
/// @a aStored: a text as the file keeps it (cross-references by KIID).
template <class TABLE, class CELL>
std::string applyTable( TABLE& aTable, const nlohmann::json& c, double aNm,
                        const std::function<CELL*( int, int )>& aCell,
                        const std::function<wxString( const wxString& )>& aStored )
{
    const char* const    mismatch = "The table's cells do not match it.";
    const nlohmann::json cells = c.contains( "cells" ) ? c["cells"] : nlohmann::json();

    if( !cells.is_array() || (int) cells.size() != aTable.GetRowCount() )
        return mismatch;

    for( const nlohmann::json& row : cells )
    {
        if( !row.is_array() || (int) row.size() != aTable.GetColCount() )
            return mismatch;

        for( const nlohmann::json& cell : row )
        {
            if( !cell.is_string() )
                return mismatch;
        }
    }

    // Set IN_EDIT flag to force undo/redo/abort proper operation and avoid new calls to
    // SaveCopyInUndoList for the same text if is moved, and then rotated, edited, etc....
    if( aTable.GetEditFlags() != 0 )
        aTable.SetFlags( IN_EDIT );

    for( int row = 0; row < aTable.GetRowCount(); ++row )
    {
        for( int col = 0; col < aTable.GetColCount(); ++col )
        {
            CELL*    cell = aCell( row, col );
            wxString txt = wxString::FromUTF8( cells[row][col].get<std::string>() );

            // Don't insert grey colour value back in to table cell
            if( cell->GetColSpan() == 0 || cell->GetRowSpan() == 0 )
                txt = wxEmptyString;

            // convert any text variable cross-references to their UUIDs
            txt = aStored( txt );
            txt.Replace( wxT( "\r\n" ), wxT( "\n" ) );
            txt.Replace( wxT( "\r" ), wxT( "\n" ) );

            cell->SetText( txt );
        }
    }

    // (GetIntValue() of a blank control is 0; -1: no line)
    auto stroke = [&]( STROKE_PARAMS aStroke, bool aOn, const char* aWidth, const char* aStyle )
    {
        const bool given = c.contains( aWidth ) && c[aWidth].is_number();

        aStroke.SetWidth( !aOn ? -1 : given ? std::max( 0, (int) std::llround( c[aWidth].get<double>() / aNm ) ) : 0 );
        aStroke.SetLineStyle( styleOf( c, aStyle ) );
        return aStroke;
    };

    const bool border = c.value( "border", false );
    const bool header = c.value( "headerBorder", false );
    const bool rows = c.value( "rowSeparators", false );
    const bool cols = c.value( "colSeparators", false );

    aTable.SetLocked( c.value( "locked", false ) );
    aTable.SetStrokeExternal( border );
    aTable.SetStrokeHeaderSeparator( header );
    aTable.SetBorderStroke( stroke( aTable.GetBorderStroke(), border || header, "borderWidth", "borderStyle" ) );
    aTable.SetStrokeRows( rows );
    aTable.SetStrokeColumns( cols );
    aTable.SetSeparatorsStroke(
            stroke( aTable.GetSeparatorsStroke(), rows || cols, "separatorsWidth", "separatorsStyle" ) );
    return "";
}

} // namespace SHAREDCOPPER::TABLE_CONTROLS

#endif
