/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: base64, as items' states and files travel in JSON.
 */

#ifndef SHAREDCOPPER_BASE64_H
#define SHAREDCOPPER_BASE64_H

#include <string>

namespace SHAREDCOPPER
{
std::string Base64Encode( const std::string& aBytes );

/// (Padding and white space are skipped)
std::string Base64Decode( const std::string& aText );
} // namespace SHAREDCOPPER

#endif
