/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: an image as the dialogs that trace one show it (Import Graphics, and Convert to Outlines on a board and
 * on a sheet): black where it will be traced, white elsewhere.
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#ifndef SHAREDCOPPER_IMAGE_PREVIEW_H
#define SHAREDCOPPER_IMAGE_PREVIEW_H

#include <bitmap_tracing.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <vector>

namespace SHAREDCOPPER
{
struct IMAGE_PREVIEW
{
    int                        width = 0; ///< 0: no image
    int                        height = 0;
    std::vector<unsigned char> level; ///< a byte a pixel, by row: 0 (traced) to 255
};

/// The dialogs' threshold until it is moved
constexpr double DEFAULT_TRACE_THRESHOLD = 0.5;

/// MakeBilevelPreview() of @a aImage: {"threshold": 0 to 1, "invert", "width", "height": the room for it, in pixels}
inline IMAGE_PREVIEW PreviewImage( const wxImage& aImage, const nlohmann::json& aSettings )
{
    IMAGE_PREVIEW preview;

    if( !aImage.IsOk() )
        return preview;

    const wxSize  room( std::max( 1, aSettings.value( "width", 1 ) ), std::max( 1, aSettings.value( "height", 1 ) ) );
    const wxImage image = MakeBilevelPreview( aImage, aSettings.value( "threshold", DEFAULT_TRACE_THRESHOLD ),
                                              aSettings.value( "invert", false ), room );

    if( !image.IsOk() )
        return preview;

    preview.width = image.GetWidth();
    preview.height = image.GetHeight();
    preview.level.resize( size_t( preview.width ) * preview.height );

    const unsigned char* rgb = image.GetData();

    for( size_t i = 0; i < preview.level.size(); i++ )
        preview.level[i] = rgb[i * 3];

    return preview;
}
} // namespace SHAREDCOPPER

#endif
