/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: Bulk Edit Footprint Fields (board_fields_table.h). What the dialog does around KiCad's model follows
 * pcbnew/dialogs/dialog_footprint_fields_table.cpp at the pinned commit (Copyright The KiCad Developers,
 * GPL-3.0-or-later).
 */

#include "board_fields_table.h"
#include "capture.h"
#include "fields_table.h"
#include "harness.h"

#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <footprint.h>
#include <footprint_fields_data_model.h>
#include <pcb_field.h>
#include <project.h>
#include <project/project_file.h>

#include <wx/translation.h>

#include <map>
#include <memory>
#include <unordered_set>

using json = nlohmann::json;
using namespace SHAREDCOPPER;

namespace
{
std::string utf8( const wxString& aStr )
{
    return aStr.ToStdString( wxConvUTF8 );
}


class MODEL : public LASTING_MODEL<FOOTPRINT_FIELDS_EDITOR_GRID_DATA_MODEL>
{
public:
    using LASTING_MODEL::LASTING_MODEL;

    /// Someone's change to @a aWas came as @a aNow in its place (collabApply()): what waits here for it stays.
    void Replaced( FOOTPRINT& aWas, FOOTPRINT& aNow )
    {
        KIID_PATH key;
        key.push_back( aNow.m_Uuid );

        auto waiting = std::move( m_dataStore[key] );

        RemoveFootprint( FOOTPRINT_REF( aWas ) );
        m_dataStore[key] = std::move( waiting );
        UpdateReferences( { FOOTPRINT_REF( aNow ) } );
    }
};


class BOARD_FIELDS_TABLE : public FIELDS_TABLE_SESSION, public BOARD_LISTENER
{
public:
    BOARD_FIELDS_TABLE( BOARD& aBoard ) :
            m_board( aBoard ),
            m_templates( aBoard.GetProject()->GetProjectFile().m_TemplateFieldNames )
    {
        FOOTPRINT_REFERENCE_LIST footprints;

        for( FOOTPRINT* footprint : m_board.Footprints() )
            footprints.emplace_back( *footprint );

        m_model = std::make_unique<MODEL>( footprints );
        loadFieldNames( footprints );
        m_board.AddListener( this );
    }

    ~BOARD_FIELDS_TABLE() override { m_board.RemoveListener( this ); }

    MODEL&                           Model() override { return *m_model; }
    ROW_STATE                        RowState( int aRow ) override { return m_model->GetRowState( aRow ); }
    const FIELDS_TABLE_BOM_SETTINGS& Settings() override { return m_board.GetDesignSettings(); }
    size_t                           Count() override { return m_model->GetReferenceList().size(); }
    TEMPLATES&                       Templates() { return m_templates; }

    /// DIALOG_FOOTPRINT_FIELDS_TABLE::setScope()
    std::string SetScope( const json& aScope ) override
    {
        using SCOPE = FOOTPRINT_FIELDS_EDITOR_GRID_DATA_MODEL::SCOPE;
        const std::string name = aScope.value( "scope", "all" );
        SCOPE             scope = SCOPE::SCOPE_ALL;

        if( name == "selection" )
            scope = SCOPE::SCOPE_SELECTION;
        else if( name == "sheet" )
            scope = SCOPE::SCOPE_SHEET;
        else if( name == "sheetRecursive" )
            scope = SCOPE::SCOPE_SHEET_RECURSIVE;
        else if( name != "all" )
            return "unknown scope '" + name + "'";

        // (a footprint's path leaves out the root sheet)
        KIID_PATH path( wxString::FromUTF8( aScope.value( "path", std::string() ) ) );

        if( !path.empty() )
            path.erase( path.begin() );

        std::unordered_set<KIID_PATH> items;

        for( const json& item : aScope.value( "items", json::array() ) )
        {
            KIID_PATH key;
            key.push_back( KIID( item.get<std::string>() ) );
            items.insert( key );
        }

        m_model->SetSelectionItems( items );
        m_model->SetPath( path );
        m_model->SetScope( scope );
        m_model->RebuildRows();
        return "";
    }

    // BOARD_LISTENER: OnBoardItemsAdded / Removed / Changed. The rows are built when the table is looked at.
    void OnBoardItemAdded( BOARD&, BOARD_ITEM* aItem ) override { changed( aItem, false ); }
    void OnBoardItemChanged( BOARD&, BOARD_ITEM* aItem ) override { changed( aItem, true ); }
    void OnBoardItemRemoved( BOARD&, BOARD_ITEM* aItem ) override { removed( aItem ); }

    void OnBoardItemsAdded( BOARD&, std::vector<BOARD_ITEM*>& aItems ) override
    {
        for( BOARD_ITEM* item : aItems )
            changed( item, false );
    }

    void OnBoardItemsChanged( BOARD&, std::vector<BOARD_ITEM*>& aItems ) override
    {
        for( BOARD_ITEM* item : aItems )
            changed( item, true );
    }

    void OnBoardItemsRemoved( BOARD&, std::vector<BOARD_ITEM*>& aItems ) override
    {
        for( BOARD_ITEM* item : aItems )
            removed( item );
    }

    void OnBoardCompositeUpdate( BOARD& aBoard, std::vector<BOARD_ITEM*>& aAdded, std::vector<BOARD_ITEM*>& aRemoved,
                                 std::vector<BOARD_ITEM*>& aChanged ) override
    {
        std::map<KIID, FOOTPRINT*> gone;

        for( BOARD_ITEM* item : aRemoved )
        {
            if( item->Type() == PCB_FOOTPRINT_T )
                gone[item->m_Uuid] = static_cast<FOOTPRINT*>( item );
        }

        for( BOARD_ITEM* item : aAdded )
        {
            auto was = gone.find( item->m_Uuid );

            if( was == gone.end() )
            {
                changed( item, false );
                continue;
            }

            addFieldsOf( *static_cast<FOOTPRINT*>( item ) );
            m_model->Replaced( *was->second, *static_cast<FOOTPRINT*>( item ) );
            gone.erase( was );
        }

        for( const auto& [id, footprint] : gone )
            removed( footprint );

        OnBoardItemsChanged( aBoard, aChanged );
    }

    void Refresh()
    {
        m_model->SetCurrentVariant( m_board.GetCurrentVariant() );
        m_model->RebuildRows();
    }

private:
    /// DIALOG_FOOTPRINT_FIELDS_TABLE::LoadFieldNames()
    void loadFieldNames( const FOOTPRINT_REFERENCE_LIST& aFootprints )
    {
        for( FIELD_T id : { FIELD_T::REFERENCE, FIELD_T::VALUE, FIELD_T::FOOTPRINT, FIELD_T::DATASHEET,
                            FIELD_T::DESCRIPTION } )
        {
            AddMandatoryField( id );
        }

        AddField( FOOTPRINT_FIELDS_EDITOR_GRID_DATA_MODEL::QUANTITY_VARIABLE, _( "Qty" ), false );
        AddField( FOOTPRINT_FIELDS_EDITOR_GRID_DATA_MODEL::ITEM_NUMBER_VARIABLE, _( "#" ), false );

        std::set<wxString> userFieldNames;

        for( const FOOTPRINT_REF& ref : aFootprints )
        {
            for( const PCB_FIELD* field : ref.GetFootprint().GetFields() )
            {
                if( !field->IsMandatory() && !field->IsPrivate() )
                    userFieldNames.insert( field->GetName() );
            }
        }

        for( const wxString& name : userFieldNames )
            AddField( name, GetGeneratedFieldDisplayName( name ), false );

        for( const TEMPLATE_FIELDNAME& templateField : m_templates.GetResolvedTemplateFieldNames() )
        {
            if( !userFieldNames.contains( templateField.m_Name ) )
                AddField( templateField.m_Name, GetGeneratedFieldDisplayName( templateField.m_Name ), false );
        }
    }

    /// (it may have a new one)
    void addFieldsOf( const FOOTPRINT& aFootprint )
    {
        for( const PCB_FIELD* field : aFootprint.GetFields() )
        {
            if( !field->IsMandatory() && !field->IsPrivate() )
                AddField( field->GetUntranslatedName(), field->GetName(), false );
        }
    }

    void changed( BOARD_ITEM* aItem, bool aWasThere )
    {
        if( aItem->Type() != PCB_FOOTPRINT_T )
            return;

        const FOOTPRINT_REF ref( *static_cast<FOOTPRINT*>( aItem ) );

        addFieldsOf( ref.GetFootprint() );

        if( aWasThere )
            m_model->UpdateReferences( { ref } );
        else
            m_model->AddReferences( { ref } );
    }

    void removed( BOARD_ITEM* aItem )
    {
        if( aItem->Type() == PCB_FOOTPRINT_T )
            m_model->RemoveFootprint( FOOTPRINT_REF( *static_cast<FOOTPRINT*>( aItem ) ) );
    }

    BOARD&                 m_board;
    TEMPLATES&             m_templates;
    std::unique_ptr<MODEL> m_model;
};


std::map<int, std::unique_ptr<BOARD_FIELDS_TABLE>> g_tables;

const char* const NOT_OPEN = "no Footprint Fields Table is open";


/// The open table, as the board is now.
BOARD_FIELDS_TABLE* tableOf( int aBoard )
{
    auto it = g_tables.find( aBoard );

    if( it == g_tables.end() )
        return nullptr;

    it->second->Refresh();
    return it->second.get();
}


template <typename PRESET>
json byName( const std::vector<PRESET>& aPresets )
{
    json out = json::object();

    for( const PRESET& preset : aPresets )
        out[utf8( preset.name )] = preset;

    return out;
}


template <typename PRESET>
std::vector<PRESET> listed( const json& aState, const char* aKey )
{
    std::vector<PRESET> out;

    if( aState.contains( aKey ) && aState[aKey].is_object() )
    {
        for( const auto& [name, state] : aState[aKey].items() )
        {
            if( !state.is_object() )
                continue;

            PRESET preset = state.get<PRESET>();
            preset.name = wxString::FromUTF8( name );
            preset.readOnly = false;
            out.push_back( preset );
        }
    }

    return out;
}
} // namespace


json SHAREDCOPPER::BoardBomPresetsJson( BOARD& aBoard )
{
    const BOARD_DESIGN_SETTINGS& bds = aBoard.GetDesignSettings();
    return { { "bom", byName( bds.m_BomPresets ) }, { "formats", byName( bds.m_BomFmtPresets ) } };
}


std::set<std::string> SHAREDCOPPER::BoardBomPresetsSet( BOARD& aBoard, const json& aState )
{
    if( BoardBomPresetsJson( aBoard ) == aState )
        return {};

    BOARD_DESIGN_SETTINGS& bds = aBoard.GetDesignSettings();
    bds.m_BomPresets = listed<BOM_PRESET>( aState, "bom" );
    bds.m_BomFmtPresets = listed<BOM_FMT_PRESET>( aState, "formats" );
    return { "bom_presets", "bom_fmt_presets" };
}


std::string SHAREDCOPPER::BoardBomPresetsCheck( const json& aState, std::string* aInvalid )
{
    for( const char* list : { "bom", "formats" } )
    {
        const json::json_pointer ptr( std::string( "/" ) + list );
        *aInvalid = ptr.to_string();

        if( !aState.contains( list ) || !aState[list].is_object() )
            return "Presets are kept by name.";

        for( const auto& [name, preset] : aState[list].items() )
        {
            *aInvalid = ( ptr / name ).to_string();

            // (the checks of saving one, on a list of its own)
            FIELDS_TABLE_BOM_SETTINGS none;
            json                      named = preset;

            if( !named.is_object() )
                return "A preset is an object.";

            named["name"] = name;

            if( std::string err = BomPresetSave( none, { { ptr.back() == "bom" ? "bom" : "format", named } } ); !err.empty() )
                return err;
        }
    }

    return "";
}


std::string SHAREDCOPPER::BoardFieldsTableOpen( int aBoard, const std::string& aRequestJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return FieldsTableError( "bad board handle" ).dump();

    json req = json::parse( aRequestJson.empty() ? "{}" : aRequestJson, nullptr, false );

    if( !req.is_object() )
        return FieldsTableError( "expected a JSON object" ).dump();

    g_tables.erase( aBoard );
    auto table = std::make_unique<BOARD_FIELDS_TABLE>( *board );
    table->Model().SetCurrentVariant( board->GetCurrentVariant() );

    if( std::string err = table->Start( req ); !err.empty() )
        return FieldsTableError( err ).dump();

    json out = table->View();
    g_tables[aBoard] = std::move( table );
    return out.dump();
}


std::string SHAREDCOPPER::BoardFieldsTableView( int aBoard )
{
    BOARD_FIELDS_TABLE* table = tableOf( aBoard );
    return ( table ? table->View() : FieldsTableError( NOT_OPEN ) ).dump();
}


std::string SHAREDCOPPER::BoardFieldsTableDo( int aBoard, const std::string& aActionsJson )
{
    BOARD_FIELDS_TABLE* table = tableOf( aBoard );
    return ( table ? table->Do( aActionsJson ) : FieldsTableError( NOT_OPEN ) ).dump();
}


std::string SHAREDCOPPER::BoardFieldsTableExport( int aBoard, const std::string& aFormatJson )
{
    BOARD_FIELDS_TABLE* table = tableOf( aBoard );
    return ( table ? table->Export( aFormatJson ) : FieldsTableError( NOT_OPEN ) ).dump();
}


std::string SHAREDCOPPER::BoardFieldsTableApply( int aBoard )
{
    BOARD_FIELDS_TABLE* table = tableOf( aBoard );

    if( !table )
        return FieldsTableError( NOT_OPEN ).dump();

    // DIALOG_FOOTPRINT_FIELDS_TABLE::TransferDataFromWindow()
    json result = PushEdit(
            aBoard, [&]( BOARD_COMMIT& aCommit ) { table->Model().ApplyData( aCommit, table->Templates() ); },
            wxS( "Footprint Fields Table Edit" ) );
    table->Model().Applied();

    result["changed"] = !result["ops"].empty();
    table->Model().RebuildRows();
    return result.dump();
}


void SHAREDCOPPER::BoardFieldsTableClose( int aBoard )
{
    g_tables.erase( aBoard );
}


std::string SHAREDCOPPER::BoardBomPresets( int aBoard )
{
    BOARD* board = GetBoard( aBoard );
    return ( board ? BomPresetsJson( board->GetDesignSettings(), BOM_PRESET::BuiltInPresets() )
                   : FieldsTableError( "bad board handle" ) )
            .dump();
}
