/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a drawing sheet as a collaborative document (wks_document.h).
 * Derived from KiCad's drawing sheet editor (pagelayout_editor/pl_draw_panel_gal.cpp, pl_editor_frame.cpp,
 * pl_properties.cpp, tools/pl_edit_tool.cpp) and common/drawing_sheet/ds_painter.cpp (Copyright The KiCad Developers,
 * GPL-3.0-or-later).
 */

#include "wks_document.h"
#include "base64.h"
#include "drawing_sheets.h"
#include "global_edit.h"
#include "sch_collab.h"

#include <base_units.h>
#include <bitmap_base.h>
#include <callback_gal.h>
#include <common.h>
#include <drawing_sheet/ds_data_item.h>
#include <drawing_sheet/ds_data_model.h>
#include <drawing_sheet/ds_draw_item.h>
#include <font/font.h>
#include <gal/gal_display_options.h>
#include <io/kicad/kicad_io_utils.h>
#include <kiid.h>
#include <page_info.h>
#include <title_block.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <vector>

#include <wx/base64.h>
#include <wx/mstream.h>

using json = nlohmann::json;

namespace
{
const char* const SETUP = "sheet-setup";

/// What reads back from KiCad's file is what was set.
constexpr double UNIT = 1e6;

/// A place on no page there is, but one KiCad's integer units still hold (mm).
constexpr double FAR = 100000;

struct ITEM
{
    json state;

    /// (made once: the image of this state's data, at scale 1)
    std::shared_ptr<BITMAP_BASE> image;
};

struct SHEET_DOC
{
    std::string           file; ///< its name
    json                  setup;
    std::map<KIID, ITEM>  items;
};

std::map<int, std::unique_ptr<SHEET_DOC>> g_docs;
int                                       g_next = 1;
std::string                               g_error;


std::string utf8( const wxString& aText )
{
    return std::string( aText.utf8_str() );
}


wxString wx( const std::string& aText )
{
    return wxString::FromUTF8( aText );
}


std::string kiidStr( const KIID& aId )
{
    return utf8( aId.AsString() );
}


/// (KIID's constructor takes other texts too, and gives them a random one)
bool isKiid( const std::string& aText )
{
    return KIID::SniffTest( wx( aText ) );
}


std::string hashOf( const std::string& aText )
{
    uint64_t h = 1469598103934665603ULL;

    for( unsigned char c : aText )
    {
        h ^= c;
        h *= 1099511628211ULL;
    }

    char buf[17];
    std::snprintf( buf, sizeof( buf ), "%016llx", (unsigned long long) h );
    return buf;
}


std::string failure( const std::string& aError, int aIndex = -1, const std::string& aInvalid = "" )
{
    json j = { { "ok", false }, { "error", aError } };

    if( aIndex >= 0 )
        j["index"] = aIndex;

    if( !aInvalid.empty() )
        j["invalid"] = aInvalid;

    return j.dump();
}


SHEET_DOC* docOf( int aSheet )
{
    auto it = g_docs.find( aSheet );
    return it == g_docs.end() ? nullptr : it->second.get();
}


double rounded( double aValue )
{
    const double value = std::round( aValue * UNIT ) / UNIT;
    return value == 0 ? 0.0 : value; // (no -0.0, which would be another text)
}


// ---------------------------------------------------------------------------------------------
// States

/// A state (or what an edit says of one) that can't be: what a person reads, and the key.
struct REFUSED
{
    std::string error;
    std::string invalid;
};


double number( const json& aState, const char* aKey, double aDefault, double aMin = -FAR, double aMax = FAR )
{
    if( !aState.contains( aKey ) )
        return rounded( aDefault );

    const json& value = aState[aKey];

    if( !value.is_number() || !std::isfinite( value.get<double>() ) )
        throw REFUSED{ "Enter a number.", std::string( "/" ) + aKey };

    return rounded( std::clamp( value.get<double>(), aMin, aMax ) );
}


int count( const json& aState, const char* aKey, int aDefault, int aMin, int aMax )
{
    return (int) std::lround( number( aState, aKey, aDefault, aMin, aMax ) );
}


bool flag( const json& aState, const char* aKey )
{
    return aState.contains( aKey ) && aState[aKey].is_boolean() && aState[aKey].get<bool>();
}


std::string text( const json& aState, const char* aKey, const char* aDefault = "" )
{
    if( !aState.contains( aKey ) )
        return aDefault;

    if( !aState[aKey].is_string() )
        throw REFUSED{ "Enter a text.", std::string( "/" ) + aKey };

    return aState[aKey].get<std::string>();
}


std::string oneOf( const json& aState, const char* aKey, std::initializer_list<const char*> aChoices, const char* aDefault )
{
    const std::string value = text( aState, aKey, aDefault );

    for( const char* choice : aChoices )
    {
        if( value == choice )
            return value;
    }

    throw REFUSED{ "Choose one of the values offered.", std::string( "/" ) + aKey };
}


json place( const json& aState, const char* aKey, const char* aCorner )
{
    const json at = aState.contains( aKey ) && aState[aKey].is_object() ? aState[aKey] : json::object();

    return { { "x", number( at, "x", 0 ) },
             { "y", number( at, "y", 0 ) },
             { "corner", oneOf( at, "corner", { "lt", "rt", "lb", "rb" }, aCorner ) } };
}


std::string colorText( const KIGFX::COLOR4D& aColor )
{
    if( aColor == KIGFX::COLOR4D::UNSPECIFIED )
        return "";

    auto byte = []( double aValue ) { return std::to_string( std::clamp( (int) std::lround( aValue * 255 ), 0, 255 ) ); };
    const double alpha = std::clamp( std::round( aColor.a * 1e4 ) / 1e4, 0.0, 1.0 );
    std::string  out = byte( aColor.r ) + ", " + byte( aColor.g ) + ", " + byte( aColor.b );

    return alpha == 1.0 ? "rgb(" + out + ")" : "rgba(" + out + ", " + utf8( wxString::FromCDouble( alpha ) ) + ")";
}


/// Of what colorText() writes, or a hex color. Its alpha as it is written (wxColour has 8 bits for it).
KIGFX::COLOR4D colorOf( const std::string& aText )
{
    KIGFX::COLOR4D color( KIGFX::COLOR4D::UNSPECIFIED );

    if( aText.empty() )
        return color;

    if( !color.SetFromHexString( wx( aText ) ) && !color.SetFromWxString( wx( aText ) ) )
        throw REFUSED{ "This isn't a color.", "/color" };

    double alpha = 1;

    if( aText.starts_with( "rgba" ) && wx( aText ).AfterLast( ',' ).BeforeFirst( ')' ).Trim( false ).ToCDouble( &alpha ) )
        color.a = std::clamp( alpha, 0.0, 1.0 );

    return color;
}


bool isShape( const std::string& aType )
{
    return aType == "line" || aType == "rect";
}


/// The state with every key there is, in the one form it has.
json settled( const json& aState )
{
    if( !aState.is_object() )
        throw REFUSED{ "This isn't an item of a drawing sheet.", "" };

    const std::string type = oneOf( aState, "type", { "line", "rect", "text", "polygon", "bitmap" }, "" );

    // (KiCad measures new items from the right bottom corner, as a title block is)
    json out = { { "type", type },
                 { "name", text( aState, "name" ) },
                 { "comment", text( aState, "comment" ) },
                 { "page", oneOf( aState, "page", { "all", "first", "later" }, "all" ) },
                 { "start", place( aState, "start", "rb" ) },
                 { "repeat", count( aState, "repeat", 1, 1, DS_MAX_REPEAT_COUNT ) },
                 { "stepX", number( aState, "stepX", 0 ) },
                 { "stepY", number( aState, "stepY", 0 ) },
                 { "order", number( aState, "order", 0, -1e9, 1e9 ) } };

    if( isShape( type ) )
        out["end"] = place( aState, "end", "rb" );

    if( type != "bitmap" )
        out["lineWidth"] = number( aState, "lineWidth", 0, 0 );

    if( type == "text" || type == "polygon" )
        out["rotation"] = number( aState, "rotation", 0, -1e6, 1e6 );

    if( type == "text" )
    {
        out["text"] = text( aState, "text" );
        out["font"] = text( aState, "font" );
        out["width"] = number( aState, "width", 0, 0 );
        out["height"] = number( aState, "height", 0, 0 );
        out["bold"] = flag( aState, "bold" );
        out["italic"] = flag( aState, "italic" );
        out["h"] = oneOf( aState, "h", { "left", "center", "right" }, "left" );
        out["v"] = oneOf( aState, "v", { "top", "center", "bottom" }, "center" );
        out["color"] = colorText( colorOf( text( aState, "color" ) ) );
        out["maxWidth"] = number( aState, "maxWidth", 0, 0 );
        out["maxHeight"] = number( aState, "maxHeight", 0, 0 );
        out["labelStep"] = count( aState, "labelStep", 1, -1000000, 1000000 );
    }

    if( type == "polygon" )
    {
        json outlines = json::array();

        for( const json& outline : aState.value( "points", json::array() ) )
        {
            json points = json::array();

            for( const json& point : outline )
            {
                if( !point.is_array() || point.size() != 2 || !point[0].is_number() || !point[1].is_number() )
                    throw REFUSED{ "A shape's point is two numbers.", "/points" };

                points.push_back( { rounded( std::clamp( point[0].get<double>(), -FAR, FAR ) ),
                                    rounded( std::clamp( point[1].get<double>(), -FAR, FAR ) ) } );
            }

            // (KiCad can't close an outline that has no point)
            if( !points.empty() )
                outlines.push_back( points );
        }

        out["points"] = outlines;
    }

    if( type == "bitmap" )
    {
        out["data"] = text( aState, "data" );
        out["scale"] = number( aState, "scale", 1, 1e-4, 1e4 );
    }

    return out;
}


json setupOf( DS_DATA_MODEL& aModel )
{
    return { { "left", rounded( aModel.GetLeftMargin() ) },
             { "right", rounded( aModel.GetRightMargin() ) },
             { "top", rounded( aModel.GetTopMargin() ) },
             { "bottom", rounded( aModel.GetBottomMargin() ) },
             { "lineWidth", rounded( aModel.m_DefaultLineWidth ) },
             { "textWidth", rounded( aModel.m_DefaultTextSize.x ) },
             { "textHeight", rounded( aModel.m_DefaultTextSize.y ) },
             { "textThickness", rounded( aModel.m_DefaultTextThickness ) } };
}


json settledSetup( const json& aState )
{
    if( !aState.is_object() )
        throw REFUSED{ "These aren't a drawing sheet's settings.", "" };

    DS_DATA_MODEL model;
    json          out = setupOf( model );

    for( auto& [key, value] : out.items() )
    {
        const bool margin = key == "left" || key == "right" || key == "top" || key == "bottom";
        value = number( aState, key.c_str(), value.get<double>(), margin ? -FAR : 0 );
    }

    return out;
}


void setSetup( DS_DATA_MODEL& aModel, const json& aSetup )
{
    aModel.SetLeftMargin( aSetup["left"].get<double>() );
    aModel.SetRightMargin( aSetup["right"].get<double>() );
    aModel.SetTopMargin( aSetup["top"].get<double>() );
    aModel.SetBottomMargin( aSetup["bottom"].get<double>() );
    aModel.m_DefaultLineWidth = aSetup["lineWidth"].get<double>();
    aModel.m_DefaultTextSize = VECTOR2D( aSetup["textWidth"].get<double>(), aSetup["textHeight"].get<double>() );
    aModel.m_DefaultTextThickness = aSetup["textThickness"].get<double>();
    aModel.AllowVoidList( true );
}


// ---------------------------------------------------------------------------------------------
// States and KiCad's items

const std::pair<const char*, int> CORNERS[] = { { "rb", RB_CORNER }, { "rt", RT_CORNER }, { "lb", LB_CORNER }, { "lt", LT_CORNER } };


POINT_COORD coordOf( const json& aPlace )
{
    const std::string corner = aPlace["corner"].get<std::string>();
    POINT_COORD       coord;
    coord.m_Pos = VECTOR2D( aPlace["x"].get<double>(), aPlace["y"].get<double>() );

    for( const auto& [name, id] : CORNERS )
    {
        if( corner == name )
            coord.m_Anchor = id;
    }

    return coord;
}


json placeOf( const POINT_COORD& aCoord )
{
    const char* corner = "rb";

    for( const auto& [name, id] : CORNERS )
    {
        if( aCoord.m_Anchor == id )
            corner = name;
    }

    return { { "x", aCoord.m_Pos.x }, { "y", aCoord.m_Pos.y }, { "corner", corner } };
}


std::shared_ptr<BITMAP_BASE> readImage( const std::string& aData )
{
    wxMemoryBuffer buffer = wxBase64Decode( wx( aData ) );
    auto           image = std::make_shared<BITMAP_BASE>();

    // (ReadImageFile() reads the whole buffer, not its data alone)
    wxMemoryInputStream stream( buffer.GetData(), buffer.GetDataLen() );

    return buffer.GetDataLen() && image->ReadImageFile( stream ) ? image : nullptr;
}


/// KiCad's items, and the images in them (a DS_DATA_ITEM_BITMAP doesn't delete its own).
struct KICAD_SHEET
{
    DS_DATA_MODEL                             model;
    std::vector<std::unique_ptr<BITMAP_BASE>> images;

    /// (an image that couldn't be read is none, as KiCad drops it)
    DS_DATA_ITEM* Add( const ITEM& aItem )
    {
        const json&                   s = aItem.state;
        const std::string             type = s["type"].get<std::string>();
        std::unique_ptr<DS_DATA_ITEM> item;

        if( isShape( type ) )
        {
            item = std::make_unique<DS_DATA_ITEM>( type == "line" ? DS_DATA_ITEM::DS_SEGMENT : DS_DATA_ITEM::DS_RECT );
            item->m_End = coordOf( s["end"] );
        }
        else if( type == "text" )
        {
            auto              t = std::make_unique<DS_DATA_ITEM_TEXT>( wx( s["text"].get<std::string>() ) );
            const std::string h = s["h"].get<std::string>(), v = s["v"].get<std::string>(), font = s["font"].get<std::string>();

            t->m_TextSize = VECTOR2D( s["width"].get<double>(), s["height"].get<double>() );
            t->m_BoundingBoxSize = VECTOR2D( s["maxWidth"].get<double>(), s["maxHeight"].get<double>() );
            t->m_Orient = s["rotation"].get<double>();
            t->m_Bold = s["bold"].get<bool>();
            t->m_Italic = s["italic"].get<bool>();
            t->m_Hjustify = h == "left" ? GR_TEXT_H_ALIGN_LEFT : h == "right" ? GR_TEXT_H_ALIGN_RIGHT : GR_TEXT_H_ALIGN_CENTER;
            t->m_Vjustify = v == "top" ? GR_TEXT_V_ALIGN_TOP : v == "bottom" ? GR_TEXT_V_ALIGN_BOTTOM : GR_TEXT_V_ALIGN_CENTER;
            t->m_TextColor = colorOf( s["color"].get<std::string>() );
            t->m_IncrementLabel = s["labelStep"].get<int>();

            if( !font.empty() )
                t->m_Font = KIFONT::FONT::GetFont( wx( font ), t->m_Bold, t->m_Italic );

            item = std::move( t );
        }
        else if( type == "polygon" )
        {
            auto polygon = std::make_unique<DS_DATA_ITEM_POLYGONS>();
            polygon->m_Orient = EDA_ANGLE( s["rotation"].get<double>(), DEGREES_T );

            for( const json& outline : s["points"] )
            {
                for( const json& point : outline )
                    polygon->AppendCorner( VECTOR2D( point[0].get<double>(), point[1].get<double>() ) );

                polygon->CloseContour();
            }

            polygon->SetBoundingBox();
            item = std::move( polygon );
        }
        else
        {
            if( !aItem.image )
                return nullptr;

            images.push_back( std::make_unique<BITMAP_BASE>( *aItem.image ) );
            images.back()->SetScale( s["scale"].get<double>() );
            item = std::make_unique<DS_DATA_ITEM_BITMAP>( images.back().get() );
        }

        const std::string page = s["page"].get<std::string>();

        item->m_Name = wx( s["name"].get<std::string>() );
        item->m_Info = wx( s["comment"].get<std::string>() );
        item->m_Pos = coordOf( s["start"] );
        item->m_LineWidth = s.value( "lineWidth", 0.0 );
        item->m_RepeatCount = s["repeat"].get<int>();
        item->m_IncrementVector = VECTOR2D( s["stepX"].get<double>(), s["stepY"].get<double>() );
        item->SetPage1Option( page == "first" ? FIRST_PAGE_ONLY : page == "later" ? SUBSEQUENT_PAGES : ALL_PAGES );

        model.Append( item.get() );
        return item.release();
    }
};


json stateOf( DS_DATA_ITEM& aItem )
{
    json s = { { "name", utf8( aItem.m_Name ) },
               { "comment", utf8( aItem.m_Info ) },
               { "page", aItem.GetPage1Option() == FIRST_PAGE_ONLY    ? "first"
                         : aItem.GetPage1Option() == SUBSEQUENT_PAGES ? "later"
                                                                      : "all" },
               { "start", placeOf( aItem.m_Pos ) },
               { "repeat", aItem.m_RepeatCount },
               { "stepX", aItem.m_IncrementVector.x },
               { "stepY", aItem.m_IncrementVector.y },
               { "lineWidth", aItem.m_LineWidth } };

    switch( aItem.GetType() )
    {
    case DS_DATA_ITEM::DS_SEGMENT:
    case DS_DATA_ITEM::DS_RECT:
        s["type"] = aItem.GetType() == DS_DATA_ITEM::DS_SEGMENT ? "line" : "rect";
        s["end"] = placeOf( aItem.m_End );
        break;

    case DS_DATA_ITEM::DS_TEXT:
    {
        const DS_DATA_ITEM_TEXT& t = static_cast<DS_DATA_ITEM_TEXT&>( aItem );
        s["type"] = "text";
        s["text"] = utf8( t.m_TextBase );
        s["font"] = t.m_Font ? utf8( t.m_Font->GetName() ) : std::string();
        s["width"] = t.m_TextSize.x;
        s["height"] = t.m_TextSize.y;
        s["bold"] = t.m_Bold;
        s["italic"] = t.m_Italic;
        s["h"] = t.m_Hjustify == GR_TEXT_H_ALIGN_LEFT ? "left" : t.m_Hjustify == GR_TEXT_H_ALIGN_RIGHT ? "right" : "center";
        s["v"] = t.m_Vjustify == GR_TEXT_V_ALIGN_TOP ? "top" : t.m_Vjustify == GR_TEXT_V_ALIGN_BOTTOM ? "bottom" : "center";
        s["color"] = colorText( t.m_TextColor );
        s["maxWidth"] = t.m_BoundingBoxSize.x;
        s["maxHeight"] = t.m_BoundingBoxSize.y;
        s["rotation"] = t.m_Orient;
        s["labelStep"] = t.m_IncrementLabel;
        break;
    }

    case DS_DATA_ITEM::DS_POLYPOLYGON:
    {
        const DS_DATA_ITEM_POLYGONS& p = static_cast<DS_DATA_ITEM_POLYGONS&>( aItem );
        json                         outlines = json::array();

        for( int i = 0; i < p.GetPolyCount(); i++ )
        {
            json points = json::array();

            // (ints: an outline without a point ends before it starts)
            for( int k = (int) p.GetPolyIndexStart( i ); k <= (int) p.GetPolyIndexEnd( i ); k++ )
                points.push_back( { p.m_Corners[k].x, p.m_Corners[k].y } );

            outlines.push_back( points );
        }

        s["type"] = "polygon";
        s["points"] = outlines;
        s["rotation"] = p.m_Orient.AsDegrees();
        break;
    }

    case DS_DATA_ITEM::DS_BITMAP:
    {
        const BITMAP_BASE*   image = static_cast<DS_DATA_ITEM_BITMAP&>( aItem ).m_ImageBitmap;
        wxMemoryOutputStream stream;
        image->SaveImageData( stream );

        const wxStreamBuffer* buffer = stream.GetOutputStreamBuffer();
        s["type"] = "bitmap";
        s["data"] = utf8( wxBase64Encode( buffer->GetBufferStart(), buffer->GetBufferSize() ) );
        s["scale"] = image->GetScale();
        break;
    }
    }

    return settled( s );
}


/// The states of a model just read, in its order, and its images freed.
std::vector<json> statesOf( DS_DATA_MODEL& aModel )
{
    std::vector<json> states;

    for( DS_DATA_ITEM* item : aModel.GetItems() )
    {
        states.push_back( stateOf( *item ) );

        if( item->GetType() == DS_DATA_ITEM::DS_BITMAP )
            delete static_cast<DS_DATA_ITEM_BITMAP*>( item )->m_ImageBitmap;
    }

    return states;
}


/// The state's item. An image that can't be read is refused.
ITEM itemOf( const json& aState )
{
    ITEM item{ settled( aState ), nullptr };

    if( item.state["type"] == "bitmap" )
    {
        item.image = readImage( item.state["data"].get<std::string>() );

        if( !item.image )
            throw REFUSED{ "This image can't be read.", "/data" };
    }

    return item;
}


/// @a aItem with @a aChange's keys (a place's too, one by one).
ITEM changed( const ITEM& aItem, const json& aChange )
{
    json state = aItem.state;

    for( const auto& [key, value] : aChange.items() )
    {
        if( key == "type" || !state.contains( key ) )
            throw REFUSED{ "This item has no such property.", "/" + key };

        if( state[key].is_object() && value.is_object() )
            state[key].update( value );
        else
            state[key] = value;
    }

    if( state["type"] == "bitmap" && state["data"] != aItem.state["data"] )
        return itemOf( state );

    return { settled( state ), aItem.image };
}


/// The items in their order.
std::vector<std::pair<KIID, const ITEM*>> inOrder( const SHEET_DOC& aDoc )
{
    std::vector<std::pair<KIID, const ITEM*>> items;

    for( const auto& [id, item] : aDoc.items )
        items.emplace_back( id, &item );

    // (two people who add at the same moment give one number twice: the KIIDs settle it)
    std::stable_sort( items.begin(), items.end(),
                      []( const auto& a, const auto& b )
                      {
                          return a.second->state["order"].template get<double>()
                                 < b.second->state["order"].template get<double>();
                      } );
    return items;
}


double nextOrder( const SHEET_DOC& aDoc )
{
    double last = -1;

    for( const auto& [id, item] : aDoc.items )
        last = std::max( last, item.state["order"].get<double>() );

    return std::floor( last ) + 1;
}


// ---------------------------------------------------------------------------------------------
// Files

/// The file in {"files"}: its name, setup and states. False: g_error says why.
bool readFile( const json& aIn, SHEET_DOC& aDoc, std::vector<json>& aStates )
{
    if( !aIn.is_object() || !aIn.contains( "files" ) || !aIn["files"].is_object() || aIn["files"].size() != 1
        || !aIn["files"].begin()->is_string() )
    {
        g_error = "a drawing sheet is {\"files\": {\"<name>\": text}}, one file";
        return false;
    }

    aDoc.file = aIn["files"].begin().key();

    DS_DATA_MODEL                     model;
    SHAREDCOPPER::DRAWING_SHEET_SCOPE scope( model );
    g_error = SHAREDCOPPER::ReadDrawingSheet( model, aIn["files"].begin()->get<std::string>() );

    if( !g_error.empty() )
        return false;

    aDoc.setup = settledSetup( setupOf( model ) );
    aStates = statesOf( model );
    return true;
}


int opened( std::unique_ptr<SHEET_DOC> aDoc )
{
    g_docs[g_next] = std::move( aDoc );
    return g_next++;
}


bool sameButOrder( json aA, json aB )
{
    aA.erase( "order" );
    aB.erase( "order" );
    return aA == aB;
}


/// The orders of a file's items of which @a aLive has some: theirs, and between them for the others. When that isn't the
/// file's order, 0, 1, 2 …
std::vector<double> ordersLike( const std::vector<std::optional<double>>& aLive )
{
    std::vector<double> orders( aLive.size() );
    std::optional<double> last;

    for( size_t i = 0; i < aLive.size(); )
    {
        if( aLive[i] )
        {
            if( last && *aLive[i] <= *last )
                break;

            last = orders[i] = *aLive[i];

            if( ++i == aLive.size() )
                return orders;

            continue;
        }

        size_t end = i;

        while( end < aLive.size() && !aLive[end] )
            end++;

        const double from = last.value_or( end < aLive.size() ? *aLive[end] - 1.0 - (double) ( end - i ) : -1.0 );
        const double step = end < aLive.size() ? ( *aLive[end] - from ) / (double) ( end - i + 1 ) : 1.0;

        if( step < 1e-4 )
            break;

        for( ; i < end; i++ )
            last = orders[i] = rounded( last ? *last + step : from + step );

        if( end == aLive.size() )
            return orders;
    }

    for( size_t i = 0; i < orders.size(); i++ )
        orders[i] = (double) i;

    return orders;
}

} // namespace


int SHAREDCOPPER::WksLoad( const std::string& aJson )
{
    g_error.clear();
    const json in = json::parse( aJson, nullptr, false );
    auto       doc = std::make_unique<SHEET_DOC>();

    try
    {
        if( in.is_object() && in.contains( "items" ) )
        {
            doc->file = in.at( "file" ).get<std::string>();
            doc->setup = settledSetup( in.at( "setup" ) );

            for( const json& item : in["items"] )
            {
                const std::string kiid = item.at( "kiid" ).get<std::string>();

                if( !isKiid( kiid ) || !doc->items.emplace( KIID( wx( kiid ) ), itemOf( item.at( "state" ) ) ).second )
                {
                    g_error = "two items of the drawing sheet's save have one id";
                    return 0;
                }
            }

            return opened( std::move( doc ) );
        }

        std::vector<json> states;

        if( !readFile( in, *doc, states ) )
            return 0;

        for( size_t i = 0; i < states.size(); i++ )
        {
            states[i]["order"] = (double) i;
            doc->items.emplace( KIID(), itemOf( states[i] ) );
        }
    }
    catch( const REFUSED& refused )
    {
        g_error = refused.error;
        return 0;
    }
    catch( const json::exception& e )
    {
        g_error = e.what();
        return 0;
    }

    return opened( std::move( doc ) );
}


int SHAREDCOPPER::WksLoadLike( int aLive, const std::string& aJson )
{
    g_error.clear();
    const SHEET_DOC* live = docOf( aLive );

    if( !live )
    {
        g_error = "no such drawing sheet";
        return 0;
    }

    auto              doc = std::make_unique<SHEET_DOC>();
    std::vector<json> states;

    if( !readFile( json::parse( aJson, nullptr, false ), *doc, states ) )
        return 0;

    std::vector<std::pair<KIID, const ITEM*>> left = inOrder( *live );
    std::vector<std::optional<KIID>>          ids( states.size() );
    std::vector<std::optional<double>>        orders( states.size() );

    for( const bool same : { true, false } )
    {
        for( size_t i = 0; i < states.size(); i++ )
        {
            if( ids[i] )
                continue;

            auto it = std::find_if( left.begin(), left.end(),
                                    [&]( const auto& aOld )
                                    {
                                        return same ? sameButOrder( aOld.second->state, states[i] )
                                                    : aOld.second->state["type"] == states[i]["type"];
                                    } );

            if( it == left.end() )
                continue;

            ids[i] = it->first;
            orders[i] = it->second->state["order"].get<double>();
            left.erase( it );
        }
    }

    const std::vector<double> settledOrders = ordersLike( orders );

    try
    {
        for( size_t i = 0; i < states.size(); i++ )
        {
            states[i]["order"] = settledOrders[i];
            doc->items.emplace( ids[i].value_or( KIID() ), itemOf( states[i] ) );
        }
    }
    catch( const REFUSED& refused )
    {
        g_error = refused.error;
        return 0;
    }

    return opened( std::move( doc ) );
}


std::string SHAREDCOPPER::WksError()
{
    return g_error;
}


void SHAREDCOPPER::WksFree( int aSheet )
{
    g_docs.erase( aSheet );
}


std::string SHAREDCOPPER::WksSave( int aSheet )
{
    const SHEET_DOC* doc = docOf( aSheet );

    if( !doc )
        return "";

    json items = json::array();

    for( const auto& [id, item] : doc->items )
        items.push_back( { { "kiid", kiidStr( id ) }, { "state", item.state } } );

    return json{ { "file", doc->file }, { "setup", doc->setup }, { "items", items } }.dump();
}


std::string SHAREDCOPPER::WksExport( int aSheet )
{
    const SHEET_DOC* doc = docOf( aSheet );

    if( !doc )
        return failure( "no such drawing sheet" );

    KICAD_SHEET         sheet;
    DRAWING_SHEET_SCOPE scope( sheet.model );
    setSetup( sheet.model, doc->setup );

    for( const auto& [id, item] : inOrder( *doc ) )
        sheet.Add( *item );

    // DS_DATA_MODEL::Save()
    wxString out;
    sheet.model.SaveInString( &out );
    std::string file = utf8( out );
    KICAD_FORMAT::Prettify( file );

    return json{ { "ok", true }, { "files", { { doc->file, file } } } }.dump();
}


// ---------------------------------------------------------------------------------------------
// Ops

namespace
{
std::string encoded( const json& aState )
{
    return SHAREDCOPPER::Base64Encode( aState.dump() );
}


std::string classOf( const json& aState )
{
    const std::string type = aState["type"].get<std::string>();
    return type == "line" ? "DS_LINE" : type == "rect" ? "DS_RECT" : type == "text" ? "DS_TEXT" : type == "polygon" ? "DS_POLYGON" : "DS_BITMAP";
}


json changedKeys( const json& aBefore, const json& aAfter )
{
    json keys = json::array();

    for( const auto& [key, value] : aAfter.items() )
    {
        if( aBefore[key] != value )
            keys.push_back( key );
    }

    return keys;
}


/// What a group leaves of the document: the items it changes (none: removed), and the setup.
struct CHANGE
{
    std::map<KIID, std::optional<ITEM>> items;
    std::optional<json>                 setup;
};


/// The change made, as captured ops.
json commit( SHEET_DOC& aDoc, CHANGE& aChange )
{
    json ops = json::array();

    if( aChange.setup && *aChange.setup != aDoc.setup )
    {
        ops.push_back( { { "kind", "modify" },
                         { "kiid", SETUP },
                         { "type", "DS_SETUP" },
                         { "before", encoded( aDoc.setup ) },
                         { "after", encoded( *aChange.setup ) },
                         { "props", changedKeys( aDoc.setup, *aChange.setup ) },
                         { "complete", true } } );
        aDoc.setup = *aChange.setup;
    }

    for( auto& [id, after] : aChange.items )
    {
        auto it = aDoc.items.find( id );
        json op = { { "kiid", kiidStr( id ) } };

        if( it == aDoc.items.end() )
        {
            if( !after )
                continue;

            op.update( { { "kind", "add" }, { "type", classOf( after->state ) }, { "after", encoded( after->state ) } } );
            aDoc.items.emplace( id, std::move( *after ) );
        }
        else if( !after )
        {
            op.update( { { "kind", "remove" }, { "type", classOf( it->second.state ) }, { "before", encoded( it->second.state ) } } );
            aDoc.items.erase( it );
        }
        else
        {
            const json before = it->second.state;

            if( before == after->state )
                continue;

            // (an item that became one of another type, as a restore may make it, is whole)
            const bool same = before["type"] == after->state["type"];

            op.update( { { "kind", "modify" },
                         { "type", classOf( after->state ) },
                         { "before", encoded( before ) },
                         { "after", encoded( after->state ) },
                         { "props", same ? changedKeys( before, after->state ) : json::array() },
                         { "complete", same } } );
            it->second = std::move( *after );
        }

        ops.push_back( op );
    }

    return ops;
}


json done( const json& aOps )
{
    return { { "ok", true }, { "ops", aOps } };
}

} // namespace


std::string SHAREDCOPPER::WksApply( int aSheet, const std::string& aOpsJson, bool aCapture )
{
    SHEET_DOC* doc = docOf( aSheet );
    const json ops = json::parse( aOpsJson, nullptr, false );

    if( !doc )
        return failure( "no such drawing sheet" );

    if( !ops.is_array() )
        return failure( "ops: a JSON array" );

    CHANGE change;

    for( int i = 0; i < (int) ops.size(); i++ )
    {
        const json&       op = ops[i];
        const std::string kind = op.is_object() ? op.value( "kind", "" ) : "";
        const std::string kiid = op.is_object() ? op.value( "kiid", "" ) : "";
        const bool        setup = kiid == SETUP;

        if( kind != "add" && kind != "modify" && kind != "props" && kind != "remove" )
            return failure( "kind: add, modify, props or remove", i );

        if( !setup && !isKiid( kiid ) )
            return failure( kind + ": no KIID", i );

        if( setup && ( kind == "add" || kind == "remove" ) )
            return failure( kind + ": a drawing sheet always has its settings", i );

        const json state = kind == "remove" ? json()
                                            : json::parse( SHAREDCOPPER::Base64Decode( op.value( "state", "" ) ), nullptr, false );

        if( kind != "remove" && !state.is_object() )
            return failure( kind + ": the state can't be read", i );

        // What of the item changes: "props" its keys alone
        json keys = state;

        if( kind == "props" )
        {
            keys = json::object();

            for( const json& key : op.value( "props", json::array() ) )
            {
                if( key.is_string() && state.contains( key.get<std::string>() ) )
                    keys[key.get<std::string>()] = state[key.get<std::string>()];
            }
        }

        try
        {
            if( setup )
            {
                json now = change.setup.value_or( doc->setup );
                now.update( keys );
                change.setup = settledSetup( now );
                continue;
            }

            const KIID  id( wx( kiid ) );
            const auto  live = doc->items.find( id );
            const auto  planned = change.items.find( id );
            const ITEM* now = planned != change.items.end() ? ( planned->second ? &*planned->second : nullptr )
                              : live != doc->items.end()    ? &live->second
                                                            : nullptr;

            if( kind == "add" ? now != nullptr : now == nullptr )
                return failure( kind + ( now ? ": the drawing sheet already has this item" : ": no such item (deleted?)" ), i );

            if( kind == "remove" )
                change.items[id] = std::nullopt;
            else if( kind == "props" )
                change.items[id] = changed( *now, keys );
            else if( now && now->image && now->state["data"] == state.value( "data", json() ) )
                change.items[id] = ITEM{ settled( state ), now->image };
            else
                change.items[id] = itemOf( state );
        }
        catch( const REFUSED& refused )
        {
            return failure( kind + ": " + refused.error, i, refused.invalid );
        }
    }

    const json captured = commit( *doc, change );
    return done( aCapture ? captured : json::array() ).dump();
}


std::string SHAREDCOPPER::WksStateOf( int aSheet, const std::string& aKiid )
{
    const SHEET_DOC* doc = docOf( aSheet );

    if( !doc )
        return "null";

    auto reply = [&]( const std::string& aType, const json& aState )
    {
        const std::string bytes = aState.dump();
        return json{ { "kiid", aKiid }, { "type", aType }, { "parent", "" }, { "state", SHAREDCOPPER::Base64Encode( bytes ) }, { "fp", hashOf( bytes ) } }.dump();
    };

    if( aKiid == SETUP )
        return reply( "DS_SETUP", doc->setup );

    auto it = isKiid( aKiid ) ? doc->items.find( KIID( wx( aKiid ) ) ) : doc->items.end();
    return it == doc->items.end() ? "null" : reply( classOf( it->second.state ), it->second.state );
}


std::string SHAREDCOPPER::WksItems( int aSheet )
{
    const SHEET_DOC* doc = docOf( aSheet );

    if( !doc )
        return "[]";

    json items = json::array( { { { "kiid", SETUP }, { "class", "DS_SETUP" }, { "parent", "" }, { "ref", "" } } } );

    for( const auto& [id, item] : inOrder( *doc ) )
    {
        items.push_back( { { "kiid", kiidStr( id ) },
                           { "class", classOf( item->state ) },
                           { "parent", "" },
                           { "ref", item->state.value( "text", item->state["name"].get<std::string>() ) } } );
    }

    return items.dump();
}


// ---------------------------------------------------------------------------------------------
// Edits

namespace
{
/// PL_PROPERTIES_DESC's validators, for the keys an edit sets.
void checkRanges( const json& aChange, bool aSetup )
{
    struct RANGE
    {
        const char* key;
        const char* label;
        double      min;
        double      max;
        const char* unit;
    };

    static const std::vector<RANGE> item = { { "lineWidth", "Line width", 0, 10, " mm" },
                                             { "width", "Text width", 0, 100, " mm" },
                                             { "height", "Text height", 0, 100, " mm" },
                                             { "repeat", "Count", 1, DS_MAX_REPEAT_COUNT, "" } };
    static const std::vector<RANGE> setup = { { "textWidth", "Text width", 0.01, 100, " mm" },
                                              { "textHeight", "Text height", 0.01, 100, " mm" },
                                              { "lineWidth", "Line width", 0, 10, " mm" },
                                              { "textThickness", "Text thickness", 0, 5, " mm" } };

    for( const RANGE& range : aSetup ? setup : item )
    {
        if( !aChange.contains( range.key ) || !aChange[range.key].is_number() )
            continue;

        const double value = aChange[range.key].get<double>();

        if( value < range.min || value > range.max )
        {
            throw REFUSED{ std::string( range.label ) + " must be between " + utf8( wxString::FromCDouble( range.min ) )
                                   + " and " + utf8( wxString::FromCDouble( range.max ) ) + range.unit + ".",
                           std::string( "/" ) + range.key };
        }
    }

    for( const char* key : { "maxWidth", "maxHeight" } )
    {
        if( aChange.contains( key ) && aChange[key].is_number() && aChange[key].get<double>() < 0 )
            throw REFUSED{ "Maximum size can't be negative.", std::string( "/" ) + key };
    }

    if( aChange.contains( "scale" ) && aChange["scale"].is_number() && aChange["scale"].get<double>() <= 0 )
        throw REFUSED{ "Image size must be more than 0.", "/scale" };
}


/// @a aEdit ("set", "add", "remove") as a change of the document; @a aAdded: the new items' KIIDs.
CHANGE planned( const SHEET_DOC& aDoc, const json& aEdit, std::vector<KIID>& aAdded )
{
    CHANGE change;
    double order = nextOrder( aDoc );

    const json set = aEdit.value( "set", json::object() );

    for( const auto& [kiid, keys] : set.items() )
    {
        if( !keys.is_object() )
            throw REFUSED{ "set: {\"<kiid>\": {<keys>}}", "" };

        checkRanges( keys, kiid == SETUP );

        if( kiid == SETUP )
        {
            json now = aDoc.setup;
            now.update( keys );
            change.setup = settledSetup( now );
            continue;
        }

        auto it = isKiid( kiid ) ? aDoc.items.find( KIID( wx( kiid ) ) ) : aDoc.items.end();

        // (Someone deleted it: the rest of the edit is still wanted)
        if( it != aDoc.items.end() )
            change.items[it->first] = changed( it->second, keys );
    }

    for( const json& kiid : aEdit.value( "remove", json::array() ) )
    {
        if( kiid.is_string() && isKiid( kiid.get<std::string>() ) )
            change.items[KIID( wx( kiid.get<std::string>() ) )] = std::nullopt;
    }

    for( json state : aEdit.value( "add", json::array() ) )
    {
        if( state.is_object() )
            state["order"] = order++;

        const KIID id;
        change.items[id] = itemOf( state );
        aAdded.push_back( id );
    }

    return change;
}

} // namespace


std::string SHAREDCOPPER::WksEdit( int aSheet, const std::string& aJson )
{
    SHEET_DOC*        doc = docOf( aSheet );
    const json        in = json::parse( aJson, nullptr, false );
    const std::string op = in.is_object() ? in.value( "op", "" ) : "";

    if( !doc )
        return failure( "no such drawing sheet" );

    if( op == "edit" )
    {
        try
        {
            std::vector<KIID> added;
            CHANGE            change = planned( *doc, in, added );
            json              out = done( commit( *doc, change ) );
            out["kiids"] = json::array();

            for( const KIID& id : added )
                out["kiids"].push_back( kiidStr( id ) );

            return out.dump();
        }
        catch( const REFUSED& refused )
        {
            return failure( refused.error, -1, refused.invalid );
        }
    }

    if( op == "copy" )
    {
        // PL_EDIT_TOOL::Copy()
        const std::vector<std::string> wanted = in.value( "kiids", std::vector<std::string>() );
        KICAD_SHEET                    sheet;
        DRAWING_SHEET_SCOPE            scope( sheet.model );
        std::vector<DS_DATA_ITEM*>     items;
        wxString                       out;
        setSetup( sheet.model, doc->setup );

        for( const auto& [id, item] : inOrder( *doc ) )
        {
            if( std::find( wanted.begin(), wanted.end(), kiidStr( id ) ) == wanted.end() )
                continue;

            if( DS_DATA_ITEM* copy = sheet.Add( *item ) )
                items.push_back( copy );
        }

        sheet.model.SaveInString( items, &out );
        json reply = done( json::array() );
        reply["text"] = utf8( out );
        return reply.dump();
    }

    if( op == "read" )
    {
        DS_DATA_MODEL       model;
        DRAWING_SHEET_SCOPE scope( model );
        const std::string   problem = ReadDrawingSheet( model, in.value( "text", "" ) );

        if( !problem.empty() )
            return failure( problem );

        try
        {
            json reply = done( json::array() );
            reply["items"] = statesOf( model );
            return reply.dump();
        }
        catch( const REFUSED& refused )
        {
            return failure( refused.error );
        }
    }

    return failure( "op: edit, copy or read" );
}


// ---------------------------------------------------------------------------------------------
// What the editor draws

namespace
{
std::string mmText( int aIU )
{
    return utf8( wxString::FromCDouble( aIU / drawSheetIUScale.IU_PER_MM ) );
}


/// Paths in mm, and the box around them.
class PATHS
{
public:
    void Line( const VECTOR2I& aFrom, const VECTOR2I& aTo )
    {
        if( m_d.empty() || aFrom != m_last )
            point( 'M', aFrom );

        point( 'L', aTo );
    }

    void Outline( const SHAPE_LINE_CHAIN& aOutline )
    {
        for( int i = 0; i < aOutline.PointCount(); i++ )
            point( i ? 'L' : 'M', aOutline.CPoint( i ) );

        if( aOutline.PointCount() )
            m_d += 'Z';
    }

    void Rect( const VECTOR2I& aStart, const VECTOR2I& aEnd )
    {
        point( 'M', aStart );
        point( 'L', VECTOR2I( aEnd.x, aStart.y ) );
        point( 'L', aEnd );
        point( 'L', VECTOR2I( aStart.x, aEnd.y ) );
        m_d += 'Z';
    }

    /// @a aWidth: the stroke's; 0: filled
    void End( int aWidth, const std::string& aColor = "" )
    {
        if( m_d.empty() )
            return;

        json path = { { "d", m_d } };

        if( aWidth )
            path["width"] = aWidth / drawSheetIUScale.IU_PER_MM;

        if( !aColor.empty() )
            path["color"] = aColor;

        m_paths.push_back( path );
        m_box.Inflate( aWidth / 2 );
        m_all = m_hasBox ? m_all.Merge( m_box ) : m_box;
        m_hasBox = true;
        m_d.clear();
    }

    void Box( const BOX2I& aBox )
    {
        m_all = m_hasBox ? m_all.Merge( aBox ) : aBox;
        m_hasBox = true;
    }

    json Copy( const DS_DRAW_ITEM_BASE& aItem ) const
    {
        const VECTOR2I at = aItem.GetPosition();
        const BOX2I    box = m_hasBox ? m_all : BOX2I( at, VECTOR2I( 0, 0 ) );

        return { { "n", aItem.GetIndexInPeer() },
                 { "x", at.x / drawSheetIUScale.IU_PER_MM },
                 { "y", at.y / drawSheetIUScale.IU_PER_MM },
                 { "box", { box.GetX() / drawSheetIUScale.IU_PER_MM, box.GetY() / drawSheetIUScale.IU_PER_MM,
                            box.GetWidth() / drawSheetIUScale.IU_PER_MM, box.GetHeight() / drawSheetIUScale.IU_PER_MM } },
                 { "paths", m_paths } };
    }

private:
    void point( char aVerb, const VECTOR2I& aAt )
    {
        if( m_d.empty() )
            m_box = BOX2I( aAt, VECTOR2I( 0, 0 ) );
        else
            m_box.Merge( aAt );

        m_d += aVerb + mmText( aAt.x ) + " " + mmText( aAt.y );
        m_last = aAt;
    }

    json        m_paths = json::array();
    std::string m_d;
    VECTOR2I    m_last;
    BOX2I       m_box;
    BOX2I       m_all;
    bool        m_hasBox = false;
};


/// DS_PAINTER::draw(), one draw item's.
json drawn( const DS_DRAW_ITEM_BASE& aItem )
{
    PATHS paths;

    switch( aItem.Type() )
    {
    case WSG_LINE_T:
    {
        const auto& line = static_cast<const DS_DRAW_ITEM_LINE&>( aItem );
        paths.Line( line.GetStart(), line.GetEnd() );
        paths.End( line.GetPenWidth() );
        break;
    }

    case WSG_RECT_T:
    {
        const auto& rect = static_cast<const DS_DRAW_ITEM_RECT&>( aItem );
        paths.Rect( rect.GetStart(), rect.GetEnd() );
        paths.End( rect.GetPenWidth() );
        break;
    }

    case WSG_POLY_T:
    {
        const SHAPE_POLY_SET& polygons = static_cast<const DS_DRAW_ITEM_POLYPOLYGONS&>( aItem ).m_Polygons;

        for( int i = 0; i < polygons.OutlineCount(); i++ )
        {
            paths.Outline( polygons.COutline( i ) );
            paths.End( 0 );
        }

        break;
    }

    case WSG_TEXT_T:
    {
        const auto&    item = static_cast<const DS_DRAW_ITEM_TEXT&>( aItem );
        KIFONT::FONT*  font = item.GetFont();
        TEXT_ATTRIBUTES attrs = item.GetAttributes();
        attrs.m_StrokeWidth = std::max( item.GetEffectiveTextPenWidth(), 1 );

        if( !font )
            font = KIFONT::FONT::GetFont( wxEmptyString, item.IsBold(), item.IsItalic(), nullptr, true );

        PATHS*                      out = &paths;
        KIGFX::GAL_DISPLAY_OPTIONS  options;
        std::vector<SHAPE_LINE_CHAIN> outlines;
        CALLBACK_GAL                gal( options,
                                         [&]( const VECTOR2I& aFrom, const VECTOR2I& aTo ) { out->Line( aFrom, aTo ); },
                                         [&]( const SHAPE_LINE_CHAIN& aOutline ) { outlines.push_back( aOutline ); } );

        font->Draw( &gal, item.GetShownText( FOR_CANVAS ), item.GetTextPos(), attrs, item.GetFontMetrics() );

        const std::string color = colorText( item.GetTextColor() );
        paths.End( attrs.m_StrokeWidth, color );

        for( const SHAPE_LINE_CHAIN& outline : outlines )
            paths.Outline( outline );

        paths.End( 0, color );
        break;
    }

    case WSG_BITMAP_T:
        paths.Box( aItem.GetBoundingBox() );
        break;

    default:
        break;
    }

    return paths.Copy( aItem );
}


/// An image as a browser shows it: its file, or a PNG of one of a kind browsers don't have.
json imageFile( const BITMAP_BASE& aImage, const std::string& aData )
{
    if( aImage.GetImageType() == wxBITMAP_TYPE_PNG || aImage.GetImageType() == wxBITMAP_TYPE_JPEG )
        return { { "type", aImage.GetImageType() == wxBITMAP_TYPE_PNG ? "image/png" : "image/jpeg" }, { "data", aData } };

    wxMemoryOutputStream stream;
    aImage.GetImageData()->SaveFile( stream, wxBITMAP_TYPE_PNG );
    const wxStreamBuffer* buffer = stream.GetOutputStreamBuffer();

    return { { "type", "image/png" }, { "data", utf8( wxBase64Encode( buffer->GetBufferStart(), buffer->GetBufferSize() ) ) } };
}

} // namespace


std::string SHAREDCOPPER::WksDraw( int aSheet, const std::string& aJson )
{
    const SHEET_DOC* doc = docOf( aSheet );
    const json       in = json::parse( aJson, nullptr, false );

    if( !doc )
        return failure( "no such drawing sheet" );

    if( !in.is_object() )
        return failure( "bad request" );

    std::vector<KIID> added;
    CHANGE            change;

    try
    {
        change = planned( *doc, in, added );
    }
    catch( const REFUSED& refused )
    {
        return failure( refused.error, -1, refused.invalid );
    }

    const json& setup = change.setup ? *change.setup : doc->setup;
    PAGE_INFO   page;
    TITLE_BLOCK title;
    PageSet( page, title, in.value( "page", json::object() ) );

    // The project's text variables. (KiCad asks its PROJECT for them, after the sheet's own and the title block's; there
    // is none here.)
    std::map<wxString, wxString> vars;
    const json                   texts = in.value( "vars", json::object() );
    const bool                   edit = in.value( "edit", false );
    wxArrayString                own;
    DS_DRAW_ITEM_LIST::GetTextVars( &own );

    for( const auto& [name, value] : texts.items() )
    {
        if( value.is_string() && own.Index( wx( name ) ) == wxNOT_FOUND )
            vars[wx( name )] = wx( value.get<std::string>() );
    }

    std::function<bool( wxString* )> projectVar = [&]( wxString* aToken )
    {
        auto it = vars.find( *aToken );

        if( it != vars.end() )
            *aToken = it->second;

        return it != vars.end();
    };

    auto expanded = [&]( const wxString& aText )
    {
        return edit || vars.empty() ? aText : ExpandTextVars( aText, &projectVar, INTERNAL );
    };

    title.SetTitle( expanded( title.GetTitle() ) );
    title.SetDate( expanded( title.GetDate() ) );
    title.SetRevision( expanded( title.GetRevision() ) );
    title.SetCompany( expanded( title.GetCompany() ) );

    for( int i = 0; i < 9; i++ )
        title.SetComment( i, expanded( title.GetComment( i ) ) );

    // PL_DRAW_PANEL_GAL::DisplayDrawingSheet(), with a page to show the texts of
    KICAD_SHEET         sheet;
    DRAWING_SHEET_SCOPE scope( sheet.model );
    const bool          first = in.value( "firstPage", true );
    DS_DRAW_ITEM_LIST   list( drawSheetIUScale, FOR_CANVAS );

    setSetup( sheet.model, setup );
    sheet.model.m_EditMode = edit;
    sheet.model.SetupDrawEnvironment( page, drawSheetIUScale.IU_PER_MILS );
    list.SetPaperFormat( page.GetTypeAsString() );
    list.SetTitleBlock( &title );
    list.SetFileName( wx( in.value( "fileName", "" ) ) );
    list.SetSheetName( wx( in.value( "sheetName", "" ) ) );
    list.SetSheetPath( wx( in.value( "sheetPath", "" ) ) );
    list.SetPageNumber( wx( in.value( "pageNumber", "1" ) ) );
    list.SetSheetCount( in.value( "pageCount", 1 ) );
    list.SetIsFirstPage( first );

    json                  items = json::array(), images = json::object();
    const json            known = in.value( "known", json::array() );
    std::set<std::string> have;

    for( const json& key : known )
        have.insert( key.get<std::string>() );

    auto draw = [&]( const std::string& aKiid, const ITEM& aItem )
    {
        json copies = json::array(), row = { { "kiid", aKiid } };

        if( DS_DATA_ITEM* item = sheet.Add( aItem ) )
        {
            if( DS_DATA_ITEM_TEXT* text = dynamic_cast<DS_DATA_ITEM_TEXT*>( item ) )
                text->m_TextBase = expanded( text->m_TextBase );

            item->SyncDrawItems( &list, nullptr );

            for( const DS_DRAW_ITEM_BASE* copy : item->GetDrawItems() )
                copies.push_back( drawn( *copy ) );
        }

        json state = aItem.state;

        if( aItem.image )
        {
            const std::string data = state["data"].get<std::string>(), key = hashOf( data );
            const wxImage*    pixels = aItem.image->GetImageData();
            state.erase( "data" );
            row["image"] = { { "key", key },
                             { "width", pixels->GetWidth() },
                             { "height", pixels->GetHeight() },
                             { "ppi", aItem.image->GetPPI() } };

            if( have.insert( key ).second )
                images[key] = imageFile( *aItem.image, data );
        }

        const std::string option = state["page"].get<std::string>();
        row["state"] = state;
        row["shown"] = option == "all" || ( option == "first" ) == first;
        row["copies"] = copies;
        items.push_back( row );
    };

    std::optional<std::set<std::string>> only;

    if( in.contains( "only" ) )
        only = in["only"].get<std::set<std::string>>();

    for( const auto& [id, item] : inOrder( *doc ) )
    {
        const std::string kiid = kiidStr( id );

        if( only && !only->count( kiid ) )
            continue;

        auto preview = change.items.find( id );

        if( preview == change.items.end() )
            draw( kiid, *item );
        else if( preview->second )
            draw( kiid, *preview->second );
    }

    for( size_t i = 0; i < added.size(); i++ )
        draw( "new-" + std::to_string( i ), *change.items.at( added[i] ) );

    return json{ { "ok", true },
                 { "page", { { "width", rounded( page.GetWidthMils() * 0.0254 ) }, { "height", rounded( page.GetHeightMils() * 0.0254 ) } } },
                 { "setup", setup },
                 { "items", items },
                 { "images", images } }
            .dump();
}


std::string SHAREDCOPPER::WksChoices()
{
    json          out = PagePapers( MAX_PAGE_SIZE_EESCHEMA_MILS );
    json          vars = json::array();
    wxArrayString names;
    DS_DRAW_ITEM_LIST::GetTextVars( &names );

    for( const wxString& name : names )
        vars.push_back( utf8( name ) );

    DS_DATA_MODEL       model;
    DRAWING_SHEET_SCOPE scope( model );
    model.SetDefaultLayout();

    out["vars"] = vars;
    out["fonts"] = FontNames();
    out["defaults"] = settledSetup( setupOf( model ) );
    return out.dump();
}
