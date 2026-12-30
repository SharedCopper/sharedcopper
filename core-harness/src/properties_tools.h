/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's Find by Properties (DIALOG_FIND_BY_PROPERTIES) and Match Properties (MATCH_PROPERTIES_TOOL)
 * without a frame. What may be copied from one item to another, and how, is KiCad's catalog
 * (tools/match_properties.h); what an expression means is its design rules' evaluator.
 */

#ifndef SHAREDCOPPER_PROPERTIES_TOOLS_H
#define SHAREDCOPPER_PROPERTIES_TOOLS_H

#include <string>

namespace SHAREDCOPPER
{
/// The items like others, or the ones an expression is true for:
///   {"like": [KIIDs], "same": [names], "different": [names]}: of the kinds of the items named, those that have the
///     value these share in every property of "same", and another one in every property of "different"
///     (BoardItemProperties() lists the names); "query" in the answer is the same as an expression, and "skipped" are
///     the properties an expression can't have.
///   {"query"}: a design rule's condition on one item, A. A field of any footprint can be written as A.Its_Name. With
///     "check": true it is only read, not tried on the items.
/// {"ok", "count", "bbox"?: [x, y, w, h] nm of them all}, and with "select": true they are selected ("add": besides
/// what is) and the selection's reply (selection.h) is in it. A bad expression: {"ok": false, "error"}.
std::string BoardFindByProperties( int aBoard, const std::string& aJson );

/// What can follow "A." in such an expression: {"ok", "properties": [names], "functions": [as KiCad lists them, such as
/// "inDiffPair('x')"]}.
std::string BoardExpressionNames( int aBoard );

/// What Match Properties can copy from an item: {"ok", "kind": "Tracks and Arcs", "properties": [{"key", "label",
/// "default"}]}, by label. {"ok": false} for an item it doesn't take.
std::string BoardMatchInfo( int aBoard, const std::string& aKiid );

/// The items it can copy to, of those under the pointer {"source", "x", "y"} (one at most) or in a box {"source",
/// "from": [x, y], "to": [x, y]} (left to right: what is inside, else what it touches): {"ok", "items": [KIIDs],
/// "text"?: KiCad's description of the one}.
std::string BoardMatchTargets( int aBoard, const std::string& aJson );

/// Copy: {"source", "targets": [KIIDs], "keys": [of BoardMatchInfo()]}, one commit: {"ok", "ops", "changed": how many
/// items, "message"?: why some were left as they are}.
std::string BoardMatchApply( int aBoard, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
