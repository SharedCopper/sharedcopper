/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: where a schematic's items lead (see sch_links.h). Derived from KiCad sources (Copyright The KiCad
 * Developers, GPL-3.0-or-later).
 *
 * Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sch_links.h"
#include "base64.h"
#include "embedded_piece.h"
#include "sch_collab.h"
#include "sch_design_blocks.h"
#include "sch_tool_state.h"

#include <common.h>
#include <embedded_files.h>
#include <lib_symbol.h>
#include <project.h>
#include <sch_field.h>
#include <sch_label.h>
#include <sch_sheet.h>
#include <sch_sheet_path.h>
#include <sch_symbol.h>
#include <sch_text.h>
#include <sch_textbox.h>
#include <schematic.h>
#include <string_utils.h>
#include <wildcards_and_files_ext.h>

#include <nlohmann/json.hpp>

#include <regex>
#include <set>
#include <vector>

using json = nlohmann::json;
using namespace SHAREDCOPPER;
using SHAREDCOPPER::SCH_TOOL::utf8;

namespace
{

/// Where embedded files are looked for, the last first (ShowDatasheet()'s stack)
std::vector<EMBEDDED_FILES*> filesFor( SCHEMATIC& aSch, const SCH_ITEM* aItem )
{
    std::vector<EMBEDDED_FILES*> stack = { aSch.GetEmbeddedFiles() };

    if( aItem && aItem->Type() != SCH_SYMBOL_T )
        aItem = dynamic_cast<const SCH_ITEM*>( aItem->GetParent() );

    // (Its files are only read)
    if( SCH_SYMBOL* symbol = const_cast<SCH_SYMBOL*>( dynamic_cast<const SCH_SYMBOL*>( aItem ) ) )
    {
        if( symbol->GetLibSymbolRef() )
            symbol->GetLibSymbolRef()->AppendParentEmbeddedFiles( stack );

        if( EMBEDDED_FILES* files = symbol->GetEmbeddedFiles() )
            stack.push_back( files );
    }

    return stack;
}


/// GetAssociatedDocument() and HypertextCommand(): where @a aHref leads.
json linkOf( SCHEMATIC& aSch, const wxString& aHref )
{
    const wxString    href = ResolveUriByEnvVars( aHref, &aSch.Project() );
    const std::string shown = utf8( href );
    const wxString    embedded = FILEEXT::KiCadUriPrefix + wxS( "://" );
    wxString          pageNumber;

    if( EDA_TEXT::IsGotoPageHref( href, &pageNumber ) && !pageNumber.IsEmpty() )
    {
        for( const SCH_SHEET_PATH& sheet : aSch.Hierarchy() )
        {
            if( sheet.GetPageNumber() == pageNumber )
            {
                const std::string name = utf8( sheet.Last()->GetName() );
                return { { "label", "Page " + utf8( pageNumber ) + ( name.empty() ? "" : " (" + name + ")" ) },
                         { "page", utf8( sheet.Path().AsString() ) } };
            }
        }

        return { { "label", "Page " + utf8( pageNumber ) },
                 { "message", "This schematic has no page " + utf8( pageNumber ) + "." } };
    }

    if( href.Lower().StartsWith( embedded ) )
    {
        const std::string name = utf8( href.Mid( embedded.length() ) );
        return { { "label", name }, { "file", name } };
    }

    static const std::regex web( R"(^(https?|ftp)://\S+$)", std::regex::icase );

    if( std::regex_match( shown, web ) )
        return { { "label", shown }, { "url", shown } };

    return { { "label", shown }, { "message", "\"" + shown + "\" isn't a web address, so it can't be opened here." } };
}


/// IsURL()'s addresses, all that are in the text
void addUrls( SCHEMATIC& aSch, const wxString& aText, json& aLinks )
{
    static const std::regex url( R"((https?|ftp)://[^\s<>"]*[^\s<>".,:;)])", std::regex::icase );
    const std::string       text = utf8( aText );

    for( auto it = std::sregex_iterator( text.begin(), text.end(), url ); it != std::sregex_iterator(); ++it )
        aLinks.push_back( linkOf( aSch, wxString::FromUTF8( it->str() ) ) );
}


void addField( SCHEMATIC& aSch, const SCH_FIELD& aField, json& aLinks )
{
    const SCH_SHEET_PATH& sheet = aSch.CurrentSheet();

    if( aField.GetId() == FIELD_T::INTERSHEET_REFS )
    {
        std::vector<std::pair<wxString, wxString>> pages;

        // (It only reads, though it isn't const)
        if( const SCH_LABEL_BASE* label = dynamic_cast<const SCH_LABEL_BASE*>( aField.GetParent() ) )
            const_cast<SCH_LABEL_BASE*>( label )->GetIntersheetRefs( &sheet, &pages );

        for( const auto& [number, name] : pages )
            aLinks.push_back( linkOf( aSch, wxS( "#" ) + number ) );
    }
    else
    {
        addUrls( aSch, aField.GetShownText( &sheet, FOR_GUI ), aLinks );
    }
}

} // namespace


json SHAREDCOPPER::SchLinksOf( SCHEMATIC& aSch, const SCH_ITEM& aItem )
{
    const SCH_SHEET_PATH& sheet = aSch.CurrentSheet();
    json                  found = json::array();

    if( const SCH_LABEL_BASE* label = dynamic_cast<const SCH_LABEL_BASE*>( &aItem ) )
    {
        for( const SCH_FIELD& field : label->GetFields() )
            addField( aSch, field, found );
    }
    else if( const SCH_SYMBOL* symbol = dynamic_cast<const SCH_SYMBOL*>( &aItem ) )
    {
        // (The datasheet has a command of its own)
        for( const SCH_FIELD& field : symbol->GetFields() )
        {
            if( field.GetId() != FIELD_T::DATASHEET )
                addField( aSch, field, found );
        }
    }
    else if( const SCH_SHEET* subsheet = dynamic_cast<const SCH_SHEET*>( &aItem ) )
    {
        for( const SCH_FIELD& field : subsheet->GetFields() )
            addField( aSch, field, found );
    }
    else if( const SCH_FIELD* field = dynamic_cast<const SCH_FIELD*>( &aItem ) )
    {
        addField( aSch, *field, found );
    }
    else if( const EDA_TEXT* text = dynamic_cast<const EDA_TEXT*>( &aItem ) )
    {
        if( text->HasHyperlink() )
            found.push_back( linkOf( aSch, text->GetHyperlink() ) );

        if( const SCH_TEXT* item = dynamic_cast<const SCH_TEXT*>( &aItem ) )
            addUrls( aSch, item->GetShownText( &sheet, FOR_GUI ), found );
        else if( const SCH_TEXTBOX* box = dynamic_cast<const SCH_TEXTBOX*>( &aItem ) )
            addUrls( aSch, box->GetShownText( nullptr, &sheet, FOR_GUI ), found );
    }

    json                  links = json::array();
    std::set<std::string> labels;

    for( json& link : found )
    {
        if( labels.insert( link["label"].get<std::string>() ).second )
            links.push_back( std::move( link ) );
    }

    return links;
}


json SHAREDCOPPER::SchDatasheet( SCHEMATIC& aSch, const SCH_SYMBOL& aSymbol )
{
    // Use GetShownText() to resolve any text variables
    const SCH_FIELD* field = aSymbol.GetField( FIELD_T::DATASHEET );
    const wxString   href = field ? field->GetShownText( &aSch.CurrentSheet(), FOR_GUI ) : wxString();

    if( href.IsEmpty() || href == wxS( "~" ) )
        return { { "label", "" }, { "message", "This symbol has no datasheet." } };

    return linkOf( aSch, href );
}


json SHAREDCOPPER::SchLinkFile( SCHEMATIC& aSch, const SCH_ITEM* aItem, const std::string& aName )
{
    std::vector<EMBEDDED_FILES*> stack = filesFor( aSch, aItem );
    std::string                  bytes;

    for( auto files = stack.rbegin(); files != stack.rend(); ++files )
    {
        if( *files && EmbeddedBytes( **files, aName, &bytes ) )
            return { { "name", aName }, { "data", SHAREDCOPPER::Base64Encode( bytes ) } };
    }

    return nullptr;
}
