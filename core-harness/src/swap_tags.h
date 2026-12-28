/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper pin swaps, the tag (plans/autoroute.md "Pin swaps"): a symbol's "Swap" field says ahead of time
 * which of its pins may trade nets. An ordinary KiCad field, so the files stay KiCad's own. This is the one place
 * that reads its text; what the names mean on a symbol is sch_swap.h's.
 *
 *   AA4 AB4 W4 AB5; Y2 AC2 V1 AE1   groups of pin numbers: pins trade only within their group
 *   units                           all units of the part that are alike may trade places, whole
 */

#ifndef SHAREDCOPPER_SWAP_TAGS_H
#define SHAREDCOPPER_SWAP_TAGS_H

#include <string>
#include <vector>

namespace SHAREDCOPPER
{
/// The field's name. (KiCad keeps the case a name was typed in: any case will do.)
inline constexpr const char* SWAP_FIELD = "Swap";

struct SWAP_TAG
{
    bool                                  units = false; ///< alike units trade places
    std::vector<std::vector<std::string>> groups;        ///< pin numbers (UTF-8), at least two in each
    std::vector<std::string>              errors;        ///< what is wrong with the text, to follow the part's name

    bool Empty() const { return !units && groups.empty() && errors.empty(); }
};

/// Read a tag's text (UTF-8). A text of nothing but spaces and semicolons is no tag.
SWAP_TAG ParseSwapTag( const std::string& aText );
} // namespace SHAREDCOPPER

#endif
