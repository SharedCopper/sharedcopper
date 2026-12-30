/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper design blocks on a sheet (see sch_design_blocks.h). Derived from KiCad sources
 * (eeschema/sch_design_block_utils.cpp; Copyright The KiCad Developers, GPL-3.0-or-later).
 *
 * Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sch_design_blocks.h"
#include "base64.h"
#include "sch_collab.h"
#include "sch_exports.h"
#include "schematic.h"

#include <ki_exception.h>
#include <richio.h>
#include <sch_group.h>
#include <sch_io/kicad_sexpr/sch_io_kicad_sexpr.h>
#include <sch_pin.h>
#include <sch_screen.h>
#include <sch_sheet.h>
#include <sch_sheet_path.h>
#include <sch_symbol.h>
#include <schematic.h>
#include <tools/sch_paste_ops.h>
#include <tools/sch_selection.h>

#include <wx/filename.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <fstream>
#include <map>
#include <memory>
#include <vector>

using json = nlohmann::json;

namespace
{

const char* const NESTED = "A design block can't have sheets in it. Select items other than sheets, or save a sheet that has none.";


std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


std::string errorText( const std::string& aWhy )
{
    return json{ { "ok", false }, { "error", aWhy } }.dump();
}


std::string sheetText( SCHEMATIC& aSch, SCH_SHEET* aSheet )
{
    STRING_FORMATTER   formatter;
    SCH_IO_KICAD_SEXPR io;
    io.FormatSchematicToFormatter( &formatter, aSheet, &aSch );
    return formatter.GetString();
}


bool hasSheets( SCH_SCREEN* aScreen )
{
    std::vector<SCH_ITEM*> sheets;
    aScreen->GetSheets( &sheets );
    return !sheets.empty();
}


/// SaveSheetAsDesignBlock(): the sheet's file, its name, and its own fields
json wholeSheet( SCHEMATIC& aSch, SCH_SHEET* aSheet )
{
    json fields = json::array();

    for( const SCH_FIELD& field : aSheet->GetFields() )
    {
        if( field.GetId() != FIELD_T::SHEET_NAME && field.GetId() != FIELD_T::SHEET_FILENAME )
            fields.push_back( json::array( { utf8( field.GetUntranslatedName() ), utf8( field.GetText() ) } ) );
    }

    return { { "ok", true },
             { "text", sheetText( aSch, aSheet ) },
             { "name", utf8( aSheet->GetName() ) },
             { "fields", fields } };
}


/// A block's schematic, opened by itself
class OPEN_BLOCK
{
public:
    /// @a aSch is where it goes, or 0
    OPEN_BLOCK( int aSch, const SHAREDCOPPER::DESIGN_BLOCK_REF& aRef, std::string* aError )
    {
        std::string text;

        if( !SHAREDCOPPER::DesignBlockText( aSch, aRef, "kicad_sch", &text, aError ) )
            return;

        // In a project of its own: without one next to it, KiCad would open it in the open project
        const wxString dir = wxFileName::GetTempDir() + wxS( "/sharedcopper-block" );
        const wxString file = dir + wxS( "/block.kicad_sch" );
        wxFileName::Mkdir( dir, wxS_DIR_DEFAULT, wxPATH_MKDIR_FULL );

        write( dir + wxS( "/block.kicad_pro" ), "{}" );
        write( file, text );

        wxString why;
        m_handle = SHAREDCOPPER::SchLoad( file, false, &why );
        SCHEMATIC* sch = Schematic();

        if( !sch || sch->Hierarchy().empty() )
        {
            *aError = "The schematic of '" + aRef.name + "' can't be read.";
            return;
        }

        sch->SetCurrentSheet( sch->Hierarchy()[0] );

        if( hasSheets( Screen() ) )
        {
            *aError = NESTED;
            return;
        }

        m_ok = true;
    }

    ~OPEN_BLOCK()
    {
        if( m_handle )
            SHAREDCOPPER::SchFree( m_handle );
    }

    OPEN_BLOCK( const OPEN_BLOCK& ) = delete;

    explicit operator bool() const { return m_ok; }

    int         Handle() const { return m_handle; }
    SCHEMATIC*  Schematic() const { return m_handle ? SHAREDCOPPER::GetSchematic( m_handle ) : nullptr; }
    SCH_SCREEN* Screen() const { return Schematic()->CurrentSheet().LastScreen(); }

    /// What is on it, in KIID order
    std::vector<SCH_ITEM*> Items() const
    {
        std::vector<SCH_ITEM*> items;

        for( SCH_ITEM* item : Screen()->Items() )
        {
            if( item->Type() != SCH_MARKER_T )
                items.push_back( item );
        }

        std::sort( items.begin(), items.end(), []( SCH_ITEM* a, SCH_ITEM* b ) { return a->m_Uuid < b->m_Uuid; } );
        return items;
    }

private:
    static void write( const wxString& aPath, const std::string& aText )
    {
        std::ofstream( aPath.ToStdString( wxConvUTF8 ), std::ios::binary ) << aText;
    }

    int  m_handle = 0;
    bool m_ok = false;
};

} // namespace


std::string SHAREDCOPPER::SchBlockText( int aSch, const std::string& aKiidsJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    json       ids = json::parse( aKiidsJson, nullptr, false );

    if( !sch )
        return errorText( "bad schematic handle" );

    if( !ids.is_array() )
        return errorText( "Please select some items to save as a design block." );

    SCH_SCREEN* screen = sch->CurrentSheet().LastScreen();

    try
    {
        if( ids.empty() )
        {
            if( hasSheets( screen ) )
                return errorText( NESTED );

            return wholeSheet( *sch, sch->CurrentSheet().Last() ).dump();
        }

        std::vector<SCH_ITEM*> items;

        for( const json& id : ids )
        {
            SCH_ITEM* item = id.is_string() ? sch->CurrentSheet().ResolveItem(
                                                      KIID( wxString::FromUTF8( id.get<std::string>() ) ) )
                                            : nullptr;

            if( !item )
                return errorText( "no item " + id.dump() + " on this sheet" );

            // (a pin, a field or a table's cell is saved with what it is part of)
            while( item->GetParent() && item->GetParent()->Type() != SCH_SCREEN_T
                   && dynamic_cast<SCH_ITEM*>( item->GetParent() ) && item->GetParent()->Type() != SCHEMATIC_T )
            {
                item = static_cast<SCH_ITEM*>( item->GetParent() );
            }

            if( std::find( items.begin(), items.end(), item ) == items.end() )
                items.push_back( item );
        }

        json r = { { "ok", true }, { "fields", json::array() } };

        if( items.size() == 1 && items.front()->Type() == SCH_SHEET_T )
        {
            SCH_SHEET* sheet = static_cast<SCH_SHEET*>( items.front() );

            if( !sheet->GetScreen() || hasSheets( sheet->GetScreen() ) )
                return errorText( NESTED );

            return wholeSheet( *sch, sheet ).dump();
        }

        // A single group is the block: its members are saved, without the group. Not recursive: of a group of
        // groups, the inner ones are probably meant to be saved.
        if( items.size() == 1 && items.front()->Type() == SCH_GROUP_T )
        {
            SCH_GROUP* group = static_cast<SCH_GROUP*>( items.front() );
            items.clear();

            for( EDA_ITEM* member : group->GetItems() )
                items.push_back( static_cast<SCH_ITEM*>( member ) );

            DescribeBlockGroup( *group, &r );
        }

        // The copies are on a sheet of their own, which frees them
        SCH_SHEET   block( sch );
        SCH_SCREEN* blockScreen = new SCH_SCREEN( sch );
        block.SetScreen( blockScreen );

        for( SCH_ITEM* item : items )
        {
            // What is in a group that is saved too comes with the group
            bool inGroup = false;

            for( EDA_GROUP* g = item->GetParentGroup(); g; g = g->AsEdaItem()->GetParentGroup() )
                inGroup |= std::find( items.begin(), items.end(), g->AsEdaItem() ) != items.end();

            if( inGroup )
                continue;

            if( item->Type() == SCH_GROUP_T )
            {
                SCH_GROUP* copy = static_cast<SCH_GROUP*>( item )->DeepClone();
                copy->SetParentGroup( nullptr );
                blockScreen->Append( copy );

                copy->RunOnChildren(
                        [&]( EDA_ITEM* aChild )
                        {
                            blockScreen->Append( static_cast<SCH_ITEM*>( aChild ) );
                        },
                        RECURSE_MODE::RECURSE );
                continue;
            }

            SCH_ITEM* copy = static_cast<SCH_ITEM*>( item->Clone() );
            copy->SetParentGroup( nullptr );
            blockScreen->Append( copy );
        }

        if( hasSheets( blockScreen ) )
            return errorText( NESTED );

        r["text"] = sheetText( *sch, &block );
        return r.dump();
    }
    catch( const IO_ERROR& e )
    {
        return errorText( utf8( e.What() ) );
    }
}


std::string SHAREDCOPPER::SchBlockPreview( int aSch, const std::string& aRefJson )
{
    DESIGN_BLOCK_REF ref;
    std::string      err;

    if( !ParseDesignBlockRef( json::parse( aRefJson, nullptr, false ), &ref ) )
        return errorText( "no design block" );

    OPEN_BLOCK block( aSch, ref, &err );

    if( !block )
        return errorText( err );

    BOX2I box;
    int   symbols = 0;

    for( SCH_ITEM* item : block.Items() )
    {
        box.Merge( item->GetBoundingBox() );

        if( item->Type() == SCH_SYMBOL_T )
            symbols++;
    }

    const json plot = json::parse( SchPlotJob( block.Handle(), json{ { "format", "svg" },
                                                                     { "exclude-drawing-sheet", true },
                                                                     { "no-background-color", true } }
                                                                       .dump() ) );

    if( !plot.value( "ok", false ) || plot["files"].empty() )
        return errorText( "The schematic of '" + ref.name + "' can't be drawn." );

    // The sheet's units are 100 nm, the plot's mm
    auto mm = []( int aValue )
    {
        return aValue / 10000.0;
    };

    return json{ { "ok", true },
                 { "svg", SHAREDCOPPER::Base64Decode( plot["files"][0]["data"].get<std::string>() ) },
                 { "bbox", { mm( box.GetX() ), mm( box.GetY() ), mm( box.GetWidth() ), mm( box.GetHeight() ) } },
                 { "symbols", symbols } }
            .dump();
}


bool SHAREDCOPPER::SchBlockContent( int aSch, const DESIGN_BLOCK_REF& aRef, std::string* aItems, std::string* aSheet,
                                    std::string* aError )
{
    OPEN_BLOCK block( aSch, aRef, aError );

    if( !block )
        return false;

    SCHEMATIC*                   sch = block.Schematic();
    const std::vector<SCH_ITEM*> items = block.Items();

    if( items.empty() )
    {
        *aError = "The design block '" + aRef.name + "' is empty.";
        return false;
    }

    // Two placements of a block must not share KIIDs. Its symbols' references are in their fields: the sheet they
    // were annotated on is not where they go.
    for( SCH_ITEM* item : items )
    {
        const_cast<KIID&>( item->m_Uuid ) = KIID();

        // (a group's children are items of the sheet)
        if( item->Type() != SCH_GROUP_T )
        {
            item->RunOnChildren(
                    []( SCH_ITEM* aChild )
                    {
                        const_cast<KIID&>( aChild->m_Uuid ) = KIID();
                    },
                    RECURSE_MODE::RECURSE );
        }

        if( item->Type() == SCH_SYMBOL_T )
        {
            SCH_SYMBOL*    symbol = static_cast<SCH_SYMBOL*>( item );
            const wxString reference = symbol->GetRef( &sch->CurrentSheet() );
            const int      unit = symbol->GetUnitSelection( &sch->CurrentSheet() );

            while( !symbol->GetInstances().empty() )
                symbol->RemoveInstance( KIID_PATH( symbol->GetInstances().front().m_Path ) );

            symbol->GetField( FIELD_T::REFERENCE )->SetText( reference );
            symbol->SetUnit( unit );
        }
    }

    try
    {
        if( aSheet )
            *aSheet = sheetText( *sch, sch->CurrentSheet().Last() );

        if( aItems )
        {
            SCH_SELECTION                   selection;
            std::map<wxString, SCH_SCREEN*> sheets;

            for( SCH_ITEM* item : items )
                selection.Add( item );

            *aItems = SCH_PASTE_OPS::FormatSelection( selection, *sch, sheets );
        }
    }
    catch( const IO_ERROR& e )
    {
        *aError = utf8( e.What() );
        return false;
    }

    return true;
}
