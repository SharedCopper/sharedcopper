/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a schematic table's properties (see sch_table_properties.h).
 *
 * Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sch_table_properties.h"
#include "sch_collab.h"
#include "schematic.h"
#include "table_controls.h"

#include <eeschema_settings.h>
#include <pgm_base.h>
#include <sch_commit.h>
#include <sch_screen.h>
#include <sch_sheet_path.h>
#include <sch_table.h>
#include <sch_tablecell.h>
#include <schematic.h>
#include <settings/settings_manager.h>

using json = nlohmann::json;

namespace
{

/// A schematic's internal unit
constexpr double NM = 100;


std::function<SCH_TABLECELL*( int, int )> cellsOf( const SCH_TABLE& aTable )
{
    return [&aTable]( int aRow, int aCol )
    {
        return aTable.GetCell( aRow, aCol );
    };
}


std::string err( const std::string& aMessage )
{
    return json{ { "ok", false }, { "error", aMessage }, { "ops", json::array() } }.dump();
}


/// The table {"kiid"}, on the sheet shown; a cell's is the one it is in
SCH_TABLE* tableOf( SCHEMATIC* aSch, const json& in )
{
    if( !aSch || !in.is_object() )
        return nullptr;

    EDA_ITEM* item = aSch->CurrentSheet().ResolveItem( KIID( wxString::FromUTF8( in.value( "kiid", "" ) ) ) );

    if( item && item->Type() == SCH_TABLECELL_T )
        item = item->GetParent();

    return dynamic_cast<SCH_TABLE*>( item );
}

} // namespace


json SHAREDCOPPER::SchTableDialogOf( SCHEMATIC& aSch, SCH_TABLE& aTable )
{
    json d = TABLE_CONTROLS::tableDialog<SCH_TABLE, SCH_TABLECELL>(
            aTable, NM, cellsOf( aTable ), [&]( const wxString& aText ) { return aSch.ConvertKIIDsToRefs( aText ); } );

    json colWidths = json::array();

    for( int col = 0; col < aTable.GetColCount(); ++col )
        colWidths.push_back( aTable.GetColWidth( col ) * NM );

    d["colWidths"] = colWidths;
    d["layers"] = json::array();
    d["controls"]["layer"] = 0;

    if( EESCHEMA_SETTINGS* cfg = GetAppSettings<EESCHEMA_SETTINGS>( "eeschema" ) )
        d["defaultLineWidth"] = schIUScale.MilsToIU( cfg->m_Drawing.default_line_thickness ) * NM;

    return d;
}


std::string SHAREDCOPPER::SchTableApply( SCHEMATIC& aSch, SCH_TABLE& aTable, const json& aControls )
{
    if( !aControls.is_object() )
        return "bad controls";

    return TABLE_CONTROLS::applyTable<SCH_TABLE, SCH_TABLECELL>(
            aTable, aControls, NM, cellsOf( aTable ),
            [&]( const wxString& aText ) { return aSch.ConvertRefsToKIIDs( aText ); } );
}


std::string SHAREDCOPPER::SchTableProperties( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    SCH_TABLE* table = tableOf( sch, json::parse( aJson, nullptr, false ) );
    return table ? SchTableDialogOf( *sch, *table ).dump() : err( "No table with that id." );
}


std::string SHAREDCOPPER::SchSetTableProperties( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    const json in = json::parse( aJson, nullptr, false );
    SCH_TABLE* table = tableOf( sch, in );

    if( !table )
        return err( "No table with that id." );

    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
    commit->Modify( table, sch->CurrentSheet().LastScreen() );

    const std::string error = SchTableApply( *sch, *table, in.value( "controls", json() ) );

    if( !error.empty() )
    {
        commit->Revert();
        return err( error );
    }

    return json{ { "ok", true }, { "ops", SchPushCaptured( aSch, *commit, wxS( "Edit Table" ) ) } }.dump();
}
