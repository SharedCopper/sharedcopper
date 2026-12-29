/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a sheet's images (SCH_BITMAP). eeschema's Convert to Outlines (SCH_EDIT_TOOL::ConvertImageToOutlines())
 * without its dialog: the picture as the dialog previews it, and what its OK does, as one commit.
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#ifndef SHAREDCOPPER_SCH_IMAGES_H
#define SHAREDCOPPER_SCH_IMAGES_H

#include "image_preview.h"

#include <string>

namespace SHAREDCOPPER
{
/// {"kiid", and image_preview.h's settings}: an image of the sheet shown
IMAGE_PREVIEW SchImagePreview( int aSch, const std::string& aJson );

/// {"kiid", "threshold", "invert"}: the image becomes a group of filled polygons. {"ok", "ops", "kiids": the group,
/// "count": how many polygons, "warnings": what could not be traced}, or an error.
std::string SchImageToOutlines( int aSch, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
