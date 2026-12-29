/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a sheet's images (see sch_images.h). Derived from KiCad sources (eeschema/tools/sch_edit_tool.cpp;
 * Copyright The KiCad Developers, GPL-3.0-or-later).
 *
 * Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sch_images.h"
#include "sch_collab.h"
#include "sch_selection.h"
#include "schematic.h"

#include <bitmap_base.h>
#include <reference_image.h>
#include <reporter.h>
#include <sch_bitmap.h>
#include <sch_commit.h>
#include <sch_group.h>
#include <sch_screen.h>
#include <sch_shape.h>
#include <sch_sheet_path.h>
#include <schematic.h>

#include <nlohmann/json.hpp>

#include <memory>

using json = nlohmann::json;

namespace
{

std::string errorText( const std::string& aWhy )
{
    return json{ { "ok", false }, { "error", aWhy }, { "ops", json::array() } }.dump();
}


SCH_BITMAP* imageOf( int aSch, const json& aRequest )
{
    SCHEMATIC* sch = SHAREDCOPPER::GetSchematic( aSch );

    if( !sch || !aRequest.is_object() || !aRequest.contains( "kiid" ) || !aRequest["kiid"].is_string() )
        return nullptr;

    const wxString id = wxString::FromUTF8( aRequest["kiid"].get<std::string>() );
    SCH_ITEM*      item = sch->CurrentSheet().ResolveItem( KIID( id ) );

    return item && item->Type() == SCH_BITMAP_T ? static_cast<SCH_BITMAP*>( item ) : nullptr;
}

} // namespace


SHAREDCOPPER::IMAGE_PREVIEW SHAREDCOPPER::SchImagePreview( int aSch, const std::string& aJson )
{
    const json     request = json::parse( aJson, nullptr, false );
    SCH_BITMAP*    image = imageOf( aSch, request );
    const wxImage* source = image ? image->GetReferenceImage().GetImage().GetImageData() : nullptr;

    return source ? PreviewImage( *source, request ) : IMAGE_PREVIEW();
}


std::string SHAREDCOPPER::SchImageToOutlines( int aSch, const std::string& aJson )
{
    const json  request = json::parse( aJson, nullptr, false );
    SCH_BITMAP* image = imageOf( aSch, request );

    if( !image )
        return errorText( "This image isn't on the sheet any more." );

    WX_STRING_REPORTER reporter;
    SHAPE_POLY_SET     traced = TraceReferenceImage( image->GetReferenceImage(),
                                                     request.value( "threshold", DEFAULT_TRACE_THRESHOLD ),
                                                     request.value( "invert", false ), reporter );
    const std::string  warnings( wxString( reporter.GetMessages() ).Trim().utf8_str() );

    if( traced.IsEmpty() )
        return errorText( warnings.empty() ? "Nothing to trace at this threshold." : warnings );

    // SCH_EDIT_TOOL::ConvertImageToOutlines()
    SCH_SCREEN*                 screen = GetSchematic( aSch )->CurrentSheet().LastScreen();
    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
    SCH_GROUP*                  group = new SCH_GROUP( screen );

    for( int ii = 0; ii < traced.OutlineCount(); ii++ )
    {
        const SHAPE_LINE_CHAIN& outline = traced.COutline( ii );
        SCH_SHAPE*              shape = new SCH_SHAPE( SHAPE_T::POLY );

        shape->SetFillMode( FILL_T::FILLED_SHAPE );
        shape->SetStroke( STROKE_PARAMS( -1 ) );

        for( int jj = 0; jj < outline.PointCount(); jj++ )
            shape->AddPoint( outline.CPoint( jj ) );

        shape->AddPoint( outline.CPoint( 0 ) );
        group->AddItem( shape );
        commit->Add( shape, screen );
    }

    // (The image may be in a group, which it leaves)
    if( EDA_GROUP* parent = image->GetParentGroup() )
    {
        commit->Modify( parent->AsEdaItem(), screen, RECURSE_MODE::NO_RECURSE );
        parent->RemoveItem( image );
        parent->AddItem( group );
    }

    commit->Remove( image, screen );
    commit->Add( group, screen );

    const std::string kiid( group->m_Uuid.AsString().utf8_str() );
    const json        ops = SchPushCaptured( aSch, *commit, wxS( "Convert Image to Outlines" ) );

    return json{ { "ok", true },
                 { "ops", ops },
                 { "kiids", { kiid } },
                 { "count", traced.OutlineCount() },
                 { "warnings", warnings } }
            .dump();
}
