/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: Import Graphics into a schematic or a symbol (import_graphics_sch.h).
 */

#include "import_graphics_sch.h"

#include <import_gfx/graphics_importer_lib_symbol.h>
#include <import_gfx/graphics_importer_sch.h>
#include <io/kicad/kicad_io_utils.h>
#include <lib_symbol.h>
#include <pgm_base.h>
#include <project.h>
#include <richio.h>
#include <sch_group.h>
#include <sch_io/kicad_sexpr/sch_io_kicad_sexpr.h>
#include <sch_screen.h>
#include <sch_sheet_path.h>
#include <schematic.h>
#include <settings/settings_manager.h>
#include <tools/sch_selection.h>

#include <cstdlib>
#include <vector>

namespace
{
/// The importer's items; seeded (KICAD_WEB_SEED, import_graphics.cpp), they take their UUIDs again, in its order
std::vector<std::unique_ptr<SCH_ITEM>> takeItems( GRAPHICS_IMPORTER& aImporter )
{
    std::vector<std::unique_ptr<SCH_ITEM>> items;

    for( std::unique_ptr<EDA_ITEM>& ptr : aImporter.GetItems() )
    {
        if( SCH_ITEM* item = dynamic_cast<SCH_ITEM*>( ptr.get() ) )
        {
            ptr.release();

            if( std::getenv( "KICAD_WEB_SEED" ) )
                const_cast<KIID&>( item->m_Uuid ) = KIID();

            items.emplace_back( item );
        }
    }

    aImporter.ClearItems();
    return items;
}


std::string pretty( std::string aText )
{
    KICAD_FORMAT::Prettify( aText, KICAD_FORMAT::FORMAT_MODE::COMPACT_TEXT_PROPERTIES );
    return aText;
}


class SHEET_GRAPHICS : public SHAREDCOPPER::SCH_GRAPHICS
{
public:
    GRAPHICS_IMPORTER& Importer() override { return m_importer; }

    std::string Text( bool aGroup, size_t& aCount ) override
    {
        std::vector<std::unique_ptr<SCH_ITEM>> items = takeItems( m_importer );
        SCHEMATIC                              schematic( &Pgm().GetSettingsManager().Prj() );
        std::unique_ptr<SCH_GROUP>             group;
        SCH_SELECTION                          selection;

        aCount = items.size();
        schematic.CreateDefaultScreens();
        selection.SetScreen( schematic.CurrentSheet().LastScreen() );

        if( aGroup && items.size() >= 2 )
        {
            group = std::make_unique<SCH_GROUP>( selection.GetScreen() );
            selection.Add( group.get() );
        }

        for( std::unique_ptr<SCH_ITEM>& item : items )
        {
            if( group )
                group->AddItem( item.get() );

            selection.Add( item.get() );
        }

        // SCH_PASTE_OPS::FormatSelection()
        STRING_FORMATTER   formatter;
        SCH_IO_KICAD_SEXPR io;
        SCH_SHEET_PATH     path = schematic.CurrentSheet();

        if( aCount )
            io.Format( &selection, &path, schematic, &formatter, true );

        if( group )
            group->RemoveAll();

        schematic.SetProject( nullptr );
        return pretty( formatter.GetString() );
    }

private:
    GRAPHICS_IMPORTER_SCH m_importer;
};


class SYMBOL_GRAPHICS : public SHAREDCOPPER::SCH_GRAPHICS
{
public:
    SYMBOL_GRAPHICS() :
            m_symbol( wxS( "graphics" ) ),
            m_importer( &m_symbol, 1 ) // (a paste puts what has a unit in the unit being edited)
    {
    }

    GRAPHICS_IMPORTER& Importer() override { return m_importer; }

    std::string Text( bool aGroup, size_t& aCount ) override
    {
        std::vector<std::unique_ptr<SCH_ITEM>> items = takeItems( m_importer );

        aCount = items.size();

        for( std::unique_ptr<SCH_ITEM>& item : items )
            m_symbol.AddDrawItem( item.release() );

        STRING_FORMATTER formatter;

        if( aCount )
            SCH_IO_KICAD_SEXPR::FormatLibSymbol( &m_symbol, formatter );

        return pretty( formatter.GetString() );
    }

private:
    LIB_SYMBOL                   m_symbol;
    GRAPHICS_IMPORTER_LIB_SYMBOL m_importer;
};
} // namespace


std::unique_ptr<SHAREDCOPPER::SCH_GRAPHICS> SHAREDCOPPER::MakeSchGraphics( bool aSymbol )
{
    if( aSymbol )
        return std::make_unique<SYMBOL_GRAPHICS>();

    return std::make_unique<SHEET_GRAPHICS>();
}
