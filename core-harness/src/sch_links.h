/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: where a schematic's items lead: a text's hyperlink, the web addresses in texts and fields, a global
 * label's other sheets, and a symbol's datasheet (eeschema's SCH_NAVIGATE_TOOL::HypertextCommand(), SCH_FIELD's and
 * SCH_TEXT's DoHypertextAction(), and SCH_INSPECTION_TOOL::ShowDatasheet()). The page opens them.
 */

#ifndef SHAREDCOPPER_SCH_LINKS_H
#define SHAREDCOPPER_SCH_LINKS_H

#include <nlohmann/json_fwd.hpp>

#include <string>

class SCHEMATIC;
class SCH_ITEM;
class SCH_SYMBOL;

namespace SHAREDCOPPER
{
/// A link is {"label"} with one of "url" (http, https, ftp), "page" (the path of a sheet to show), "file" (the name of an
/// embedded file: SchLinkFile()), or "message" (why it can't be opened).
nlohmann::json SchLinksOf( SCHEMATIC& aSch, const SCH_ITEM& aItem );

/// The symbol's datasheet as a link; with "message" when it has none.
nlohmann::json SchDatasheet( SCHEMATIC& aSch, const SCH_SYMBOL& aSymbol );

/// An embedded file of the schematic or of @a aItem's symbol (null: the schematic's only): {"name", "data" (base64)}, or
/// null.
nlohmann::json SchLinkFile( SCHEMATIC& aSch, const SCH_ITEM* aItem, const std::string& aName );
} // namespace SHAREDCOPPER

#endif
