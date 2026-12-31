/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper's pin planner on the schematic (plans/pin-planner.md): what is on a chip's pins, and a plan put onto the
 * symbol. The core knows no chips: the page has them (chips/) and works the plan out.
 *
 * Compiled against eeschema's headers only.
 */

#ifndef SHAREDCOPPER_SCH_PINS_H
#define SHAREDCOPPER_SCH_PINS_H

#include <string>

namespace SHAREDCOPPER
{
/// The schematic's parts: {"ok": true, "parts": [{"ref", "value", "symbol": the library symbol's name, "uuids": its
/// placed units}]}.
std::string SchParts( int aSch );

/// A part's pins by pad number: {"ok": true, "ref", "field": the text of its field @a aField, "problem": why a plan
/// cannot be put onto it, or "", "pins": [{"number", "name", "alt", "alternates", "net": "" if nothing is connected}]},
/// or {"ok": false, "error"}.
std::string SchPartPins( int aSch, const std::string& aRef, const std::string& aField );

/// Put a plan onto a part, all in one step: {"ref", "moves": [{"from", "to"}] (nets that go from one pin to another, a
/// permutation), "alts": {pin: alternate, or "" for the pin's own name}, "field": {"name", "text"}}. An empty text takes
/// the field away. -> {"ok": true, "ops"}, or {"ok": false, "error"} with nothing changed.
std::string SchPlanPins( int aSch, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
