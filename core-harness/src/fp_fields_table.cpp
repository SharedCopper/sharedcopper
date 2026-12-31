/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: Bulk Edit Footprint Fields of a footprint library (lib_fields_table.h). What the dialog does around
 * KiCad's model follows pcbnew/dialogs/dialog_lib_footprint_fields_table.cpp at the pinned commit (Copyright The KiCad
 * Developers, GPL-3.0-or-later).
 */

#include "fp_library.h"
#include "lib_fields_table.h"

#include <footprint.h>
#include <footprint_fields_data_model.h>
#include <pcb_field.h>

#include <wx/translation.h>

#include <map>

using json = nlohmann::json;
using namespace SHAREDCOPPER;

namespace
{
using BASE = LIB_FOOTPRINT_FIELDS_EDITOR_GRID_DATA_MODEL;


std::set<wxString> userFields( const FOOTPRINT& aFootprint )
{
    std::set<wxString> names;

    for( const PCB_FIELD* field : aFootprint.GetFields() )
    {
        if( !field->IsMandatory() && !field->IsPrivate() )
            names.insert( field->GetName() );
    }

    return names;
}


class MODEL : public LIB_MODEL<BASE, FOOTPRINT_REF>
{
public:
    using LIB_MODEL::LIB_MODEL;

    std::vector<FOOTPRINT_REF>& Footprints() { return m_footprintsList; }

    /// LIB_FOOTPRINT_FIELDS_EDITOR_GRID_DATA_MODEL::ApplyData() of one footprint, in place: KiCad's puts a changed copy
    /// there, items and all, and the canvas may show the ones that were.
    void ApplyTo( const FOOTPRINT_REF& aRef )
    {
        FOOTPRINT& footprint = aRef.GetFootprint();
        wxString   value;

        if( getStoredFieldValue( aRef, FOOTPRINT_KEYWORDS, value ) )
            footprint.SetKeywords( value );

        if( getStoredFieldValue( aRef, FOOTPRINT_LIBRARY_DESCRIPTION, value ) )
            footprint.SetLibDescription( value );

        FOOTPRINT_FIELDS_EDITOR_GRID_DATA_MODEL::applyDataToFootprint( aRef, footprint, nullptr, wxEmptyString );
        acceptDataStoreItem( aRef );
    }
};


std::vector<FOOTPRINT_REF> refsOf( int aLib )
{
    std::vector<FOOTPRINT_REF> refs;

    for( FOOTPRINT* footprint : FpLibAll( aLib ) )
        refs.emplace_back( *footprint );

    return refs;
}


class FP_FIELDS_TABLE : public LIB_FIELDS_TABLE
{
public:
    FP_FIELDS_TABLE( int aLib ) :
            m_lib( aLib ),
            m_model( FOOTPRINT_REFERENCE_LIST() )
    {
        m_model.SetItems( m_model.Footprints(), refsOf( aLib ) );
        loadFieldNames();
        m_model.Refresh( m_model.Footprints() );
    }

    MODEL&                  Model() override { return m_model; }
    ROW_STATE               RowState( int aRow ) override { return m_model.GetRowState( aRow ); }
    size_t                  Count() override { return m_model.Footprints().size(); }
    std::vector<BOM_PRESET> BuiltInPresets() override { return FpFieldsPresets(); }

    bool Sync() override
    {
        if( !FpLibOpen( m_lib ) )
            return false;

        m_model.SetItems( m_model.Footprints(), refsOf( m_lib ) );

        // (A column that was taken away stays away, unless a footprint gets such a field anew)
        for( const FOOTPRINT_REF& ref : m_model.Footprints() )
        {
            std::set<wxString>  now = userFields( ref.GetFootprint() );
            std::set<wxString>& known = m_known[ref.GetFootprint().m_Uuid];

            for( const wxString& name : now )
            {
                if( !known.contains( name ) )
                    AddField( name, GetGeneratedFieldDisplayName( name ), false );
            }

            known = std::move( now );
        }

        m_model.Refresh( m_model.Footprints() );
        m_model.RebuildRows();
        return true;
    }

    /// (KiCad's dialog has the one)
    std::string SetScope( const json& aScope ) override
    {
        const std::string name = aScope.value( "scope", "all" );

        if( name != "all" )
            return "unknown scope '" + name + "'";

        m_model.RebuildRows();
        return "";
    }

    json Apply() override
    {
        std::map<KIID, FOOTPRINT_REF> edited;
        std::set<KIID>                ids;

        for( const FOOTPRINT_REF& ref : m_model.Edited( m_model.Footprints() ) )
        {
            edited.emplace( ref.GetFootprint().m_Uuid, ref );
            ids.insert( ref.GetFootprint().m_Uuid );
        }

        const json ops = FpLibCaptureFields(
                m_lib, ids, [&]( FOOTPRINT& aFootprint ) { m_model.ApplyTo( edited.at( aFootprint.m_Uuid ) ); } );

        m_model.Applied();
        Sync();
        return { { "ok", true }, { "ops", ops } };
    }

private:
    /// DIALOG_LIB_FOOTPRINT_FIELDS_TABLE::LoadFieldNames()
    void loadFieldNames()
    {
        AddField( BASE::FOOTPRINT_NAME, _( "Footprint Name" ), false );

        for( FIELD_T id : { FIELD_T::REFERENCE, FIELD_T::VALUE, FIELD_T::FOOTPRINT, FIELD_T::DATASHEET,
                            FIELD_T::DESCRIPTION } )
        {
            AddMandatoryField( id );
        }

        AddField( BASE::FOOTPRINT_KEYWORDS, _( "Keywords" ), false );
        AddField( wxS( "${EXCLUDE_FROM_BOM}" ), _( "Exclude From BOM" ), false );
        AddField( wxS( "${EXCLUDE_FROM_SIM}" ), _( "Exclude From Simulation" ), false );
        AddField( wxS( "${EXCLUDE_FROM_BOARD}" ), _( "Exclude From Board" ), false );
        AddField( wxS( "${EXCLUDE_FROM_POS_FILES}" ), _( "Exclude From Position Files" ), false );

        std::set<wxString> names;

        for( const FOOTPRINT_REF& ref : m_model.Footprints() )
        {
            std::set<wxString>& own = m_known[ref.GetFootprint().m_Uuid];
            own = userFields( ref.GetFootprint() );
            names.insert( own.begin(), own.end() );
        }

        for( const wxString& name : names )
            AddField( name, GetGeneratedFieldDisplayName( name ), false );
    }

    int                                m_lib;
    MODEL                              m_model;
    std::map<KIID, std::set<wxString>> m_known;   ///< each footprint's fields when last looked at
};
} // namespace


std::unique_ptr<LIB_FIELDS_TABLE> SHAREDCOPPER::FpFieldsTable( int aLib )
{
    return FpLibOpen( aLib ) ? std::make_unique<FP_FIELDS_TABLE>( aLib ) : nullptr;
}


std::vector<BOM_PRESET> SHAREDCOPPER::FpFieldsPresets()
{
    // DIALOG_LIB_FOOTPRINT_FIELDS_TABLE::getBuiltInBomPresets()
    std::vector<BOM_PRESET> presets = BOM_PRESET::BuiltInPresets();

    for( BOM_PRESET& preset : presets )
    {
        NameInsteadOfReference( preset, BASE::FOOTPRINT_NAME, wxS( "Footprint Name" ) );

        if( preset.name == BOM_PRESET::DefaultEditing().name )
        {
            preset.groupSymbols = false;
            preset.fieldsOrdered = {
                { BASE::FOOTPRINT_NAME, wxS( "Footprint Name" ), true, false },
                { GetDefaultFieldName( FIELD_T::REFERENCE, UNTRANSLATED ), wxS( "Reference" ), false, false },
                { GetDefaultFieldName( FIELD_T::VALUE, UNTRANSLATED ), wxS( "Value" ), true, false },
                { GetDefaultFieldName( FIELD_T::FOOTPRINT, UNTRANSLATED ), wxS( "Footprint" ), true, false },
                { GetDefaultFieldName( FIELD_T::DATASHEET, UNTRANSLATED ), wxS( "Datasheet" ), true, false },
                { GetDefaultFieldName( FIELD_T::DESCRIPTION, UNTRANSLATED ), wxS( "Description" ), false, false },
                { BASE::FOOTPRINT_KEYWORDS, wxS( "Keywords" ), true, false },
                { wxS( "${EXCLUDE_FROM_BOM}" ), wxS( "Exclude From BOM" ), true, false },
                { wxS( "${EXCLUDE_FROM_SIM}" ), wxS( "Exclude From Simulation" ), true, false },
                { wxS( "${EXCLUDE_FROM_BOARD}" ), wxS( "Exclude From Board" ), true, false },
                { wxS( "${EXCLUDE_FROM_POS_FILES}" ), wxS( "Exclude From Position Files" ), true, false },
            };
        }
    }

    return presets;
}
