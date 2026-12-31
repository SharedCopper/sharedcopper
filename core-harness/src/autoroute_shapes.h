/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper autorouting: the shapes on a board that a Specctra design lacks or has otherwise than KiCad's DRC sees
 * them: rule areas, holes, cutouts, copper that is no track, openings in the solder mask, and pads.
 */

#ifndef SHAREDCOPPER_AUTOROUTE_SHAPES_H
#define SHAREDCOPPER_AUTOROUTE_SHAPES_H

#include "autoroute_custom.h"

namespace SHAREDCOPPER
{
/// Adds "ruleAreas", "keepouts", "copper", "pads", "padShapes", and more "noPour" to @a aOut (autoroute_rules.h).
void AddRouterShapes( const ROUTER_DESIGN& aDesign, CUSTOM_LIMITS& aLimits, nlohmann::json& aOut );
} // namespace SHAREDCOPPER

#endif
