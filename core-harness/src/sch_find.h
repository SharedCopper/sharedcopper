/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: eeschema's Find / Find and Replace and the net navigator without a frame (M10 e).
 *
 * Find is SCH_FIND_REPLACE_TOOL's model: the items of a sheet as nextMatch() lists them (each item, a symbol's
 * fields and pins, a sheet's fields and pins, a label's fields; ordered by position, then KIID), the sheets in
 * page order (SCH_SHEET_LIST::SortByPageNumbers), every candidate tested with KiCad's own Matches() on
 * SCH_SEARCH_DATA (the Find dialog's options). The page gets every match at once and steps through them as
 * FindNext() would (wrapping at the end). Replace is ReplaceAndFindNext()'s and Replace All ReplaceAll()'s,
 * KiCad's Replace() on each item, in one capturing commit: one op group.
 *
 * The net navigator is SCH_EDIT_FRAME::RefreshNetNavigator()'s data: the net names (NAVIGATION_QUERY), and
 * for a net its items per sheet (NetItems()) with the tree's text (GetNetNavigatorItemText(), KiCad patch
 * 0076), lines, junctions and bus entries left out, as MakeNetNavigatorNode() does.
 *
 * Options (JSON): {"matchCase", "wholeWords", "regex", "pins" (Search pin names and numbers), "hiddenFields"
 * (Include hidden fields), "currentSheetOnly" (with "sheet": the KIID path of the sheet shown),
 * "selectedOnly", "netNames" (Search net names), "replaceReferences" (Replace matches in reference
 * designators)}.
 */

#ifndef SHAREDCOPPER_SCH_FIND_H
#define SHAREDCOPPER_SCH_FIND_H

#include <string>

namespace SHAREDCOPPER
{
/// Every match: {"find", "options"} -> {"ok", "matches": [{"sheet" (KIID path), "page", "kiid" (the top-level
/// item), "sub" (a field's index, a pin's or sheet pin's KIID, or ""), "type", "text" (KiCad's description of
/// the item), "x", "y" (its centre, nm), "bbox" ([x, y, w, h] nm, as the viewer's)}], "message"?}.
std::string SchFind( int aSch, const std::string& aJson );

/// Replace one match (as Replace does with the current match): {"find", "replace", "options", "match": a
/// match of SchFind()} -> {"ok", "ops", "replaced"}.
std::string SchReplace( int aSch, const std::string& aJson );

/// Replace All: {"find", "replace", "options"} -> {"ok", "ops", "count"} (one op group).
std::string SchReplaceAll( int aSch, const std::string& aJson );

/// The net navigator's nets: {"ok", "nets": [names, sorted, as KiCad shows them]}.
std::string SchNetNavigatorNets( int aSch );

/// One net's items by sheet: {"ok", "net", "sheets": [{"path", "name" (the tree's sheet text), "items":
/// [{"kiid", "text", "x", "y", "bbox"}] (sorted by text)}] (sorted by name)}.
std::string SchNetNavigatorNet( int aSch, const std::string& aNet );

/// The hierarchy navigator's Rename and Edit Page Number (HIERARCHY_PANE::renameSheet(), EDIT_PAGE_NUMBER) on
/// a sub-sheet: {"path" (KIID path), "name"} or {"path", "page"} -> {"ok", "ops"} (the sheet symbol in its
/// parent's file, one op group). The page number is letters and digits only (the dialog's validator).
std::string SchSheetRename( int aSch, const std::string& aJson );
std::string SchSheetSetPage( int aSch, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
