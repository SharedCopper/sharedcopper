/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: Bulk Edit Symbol Fields of a symbol library (lib_fields_table.h). What the dialog does around KiCad's
 * model follows eeschema/dialogs/dialog_lib_fields_table.cpp at the pinned commit (Copyright The KiCad Developers,
 * GPL-3.0-or-later).
 */

#include "lib_fields_table.h"
#include "sym_library.h"

#include <lib_fields_data_model.h>
#include <lib_symbol.h>
#include <sch_field.h>
#include <string_utils.h>

#include <wx/translation.h>

#include <map>

using json = nlohmann::json;
using namespace SHAREDCOPPER;

namespace
{
using BASE = LIB_FIELDS_EDITOR_GRID_DATA_MODEL;


std::string utf8( const wxString& aStr )
{
    return aStr.ToStdString( wxConvUTF8 );
}


std::set<wxString> userFields( LIB_SYMBOL& aSymbol )
{
    std::set<wxString>      names;
    std::vector<SCH_FIELD*> fields;
    aSymbol.GetFields( fields );

    for( const SCH_FIELD* field : fields )
    {
        if( !field->IsMandatory() && !field->IsPrivate() )
            names.insert( field->GetName() );
    }

    return names;
}


class MODEL : public LIB_MODEL<BASE, LIB_SYMBOL*>
{
public:
    using LIB_MODEL::LIB_MODEL;

    std::vector<LIB_SYMBOL*>& Symbols() { return m_symbolsList; }
};


class SYM_FIELDS_TABLE : public LIB_FIELDS_TABLE
{
public:
    SYM_FIELDS_TABLE( int aLib ) :
            m_lib( aLib ),
            m_model( std::vector<LIB_SYMBOL*>() )
    {
        m_model.SetItems( m_model.Symbols(), SymLibAll( aLib ) );
        loadFieldNames();
        m_model.Refresh( m_model.Symbols() );
    }

    MODEL&                  Model() override { return m_model; }
    ROW_STATE               RowState( int aRow ) override { return m_model.GetRowState( aRow ); }
    size_t                  Count() override { return m_model.Symbols().size(); }
    std::vector<BOM_PRESET> BuiltInPresets() override { return SymFieldsPresets(); }

    bool Sync() override
    {
        if( !SymLibOpen( m_lib ) )
            return false;

        m_model.SetItems( m_model.Symbols(), SymLibAll( m_lib ) );

        // (A column that was taken away stays away, unless a symbol gets such a field anew)
        for( LIB_SYMBOL* symbol : m_model.Symbols() )
        {
            std::set<wxString>  now = userFields( *symbol );
            std::set<wxString>& known = m_known[symbol->m_Uuid];

            for( const wxString& name : now )
            {
                if( !known.contains( name ) )
                    AddField( name, GetGeneratedFieldDisplayName( name ), false );
            }

            known = std::move( now );
        }

        m_model.Refresh( m_model.Symbols() );
        setScope();
        m_model.RebuildRows();
        return true;
    }

    /// DIALOG_LIB_FIELDS_TABLE::setScope()
    std::string SetScope( const json& aScope ) override
    {
        const std::string name = aScope.value( "scope", "all" );
        const json        items = aScope.value( "items", json::array() );

        if( name != "all" && name != "related" )
            return "unknown scope '" + name + "'";

        m_related = name == "related";
        m_relatedTo = items.empty() ? niluuid : KIID( items[0].get<std::string>() );
        setScope();
        m_model.RebuildRows();
        return "";
    }

    json Apply() override
    {
        // DIALOG_LIB_FIELDS_TABLE::TransferDataFromWindow(), of the symbols with edits
        const std::vector<LIB_SYMBOL*> all = m_model.Symbols();
        const std::vector<LIB_SYMBOL*> edited = m_model.Edited( all );
        std::set<KIID>                 ids;
        wxString                       name, error;

        m_model.Symbols() = edited;

        if( !m_model.ValidateReferences( name, error ) )
        {
            m_model.Symbols() = all;
            return FieldsTableError(
                    utf8( wxString::Format( _( "Invalid reference for symbol '%s'." ), name ) + wxS( " " ) + error ) );
        }

        for( const LIB_SYMBOL* symbol : edited )
            ids.insert( symbol->m_Uuid );

        const json ops = SymLibCapture( m_lib, ids, [&]() { applyTo( edited ); } );

        m_model.Symbols() = all;
        m_model.Applied();
        Sync();
        return { { "ok", true }, { "ops", ops } };
    }

private:
    void applyTo( const std::vector<LIB_SYMBOL*>& aSymbols )
    {
        std::map<LIB_SYMBOL*, std::set<wxString>> had;

        for( LIB_SYMBOL* symbol : aSymbols )
            had[symbol] = userFields( *symbol );

        m_model.ApplyData( []( LIB_SYMBOL* ) {} );

        // KiCad shows a field made here, over the symbol's drawing. One added in the symbol's own dialog is hidden.
        for( const auto& [symbol, names] : had )
        {
            for( const wxString& field : userFields( *symbol ) )
            {
                if( !names.contains( field ) )
                    symbol->GetField( field )->SetVisible( false );
            }
        }
    }

    /// DIALOG_LIB_FIELDS_TABLE::LoadFieldNames()
    void loadFieldNames()
    {
        AddField( BASE::SYMBOL_NAME, _( "Symbol Name" ), false );
        AddField( BASE::SYMBOL_PARENT, _( "Parent Symbol" ), false );
        AddField( BASE::SYMBOL_ROOT, _( "Root Symbol" ), false );

        for( FIELD_T id : { FIELD_T::REFERENCE, FIELD_T::VALUE, FIELD_T::FOOTPRINT, FIELD_T::DATASHEET,
                            FIELD_T::DESCRIPTION } )
        {
            AddMandatoryField( id );
        }

        AddField( BASE::SYMBOL_KEYWORDS, _( "Keywords" ), false );
        AddField( wxS( "${EXCLUDE_FROM_BOM}" ), _( "Exclude From BOM" ), false );
        AddField( wxS( "${EXCLUDE_FROM_SIM}" ), _( "Exclude From Simulation" ), false );
        AddField( wxS( "${EXCLUDE_FROM_BOARD}" ), _( "Exclude From Board" ), false );
        AddField( wxS( "${EXCLUDE_FROM_POS_FILES}" ), _( "Exclude From Position Files" ), false );
        AddField( BASE::SYMBOL_IS_POWER, _( "Power Symbol" ), false );
        AddField( BASE::SYMBOL_IS_LOCAL_POWER, _( "Local Power Symbol" ), false );

        std::set<wxString> names;

        for( LIB_SYMBOL* symbol : m_model.Symbols() )
        {
            std::set<wxString>& own = m_known[symbol->m_Uuid];
            own = userFields( *symbol );
            names.insert( own.begin(), own.end() );
        }

        for( const wxString& name : names )
            AddField( name, GetGeneratedFieldDisplayName( name ), false );
    }

    /// (the root symbol by its name now)
    void setScope()
    {
        m_model.SetScope( m_related ? BASE::SCOPE_RELATED_SYMBOLS : BASE::SCOPE_LIBRARY );

        const LIB_SYMBOL* symbol = m_related ? SymLibSymbol( m_lib, m_relatedTo ) : nullptr;
        m_model.SetRelatedSymbolRoot( symbol ? symbol->GetRootSymbol()->GetName() : wxString() );
    }

    int                                m_lib;
    MODEL                              m_model;
    std::map<KIID, std::set<wxString>> m_known;               ///< each symbol's fields when last looked at
    bool                               m_related = false;     ///< the scope is ...
    KIID                               m_relatedTo = niluuid; ///< ... this symbol's family
};
} // namespace


std::unique_ptr<LIB_FIELDS_TABLE> SHAREDCOPPER::SymFieldsTable( int aLib )
{
    return SymLibOpen( aLib ) ? std::make_unique<SYM_FIELDS_TABLE>( aLib ) : nullptr;
}


std::vector<BOM_PRESET> SHAREDCOPPER::SymFieldsPresets()
{
    // DIALOG_LIB_FIELDS_TABLE::getBuiltInBomPresets()
    std::vector<BOM_PRESET> presets = BOM_PRESET::BuiltInPresets();

    for( BOM_PRESET& preset : presets )
    {
        NameInsteadOfReference( preset, BASE::SYMBOL_NAME, wxS( "Symbol Name" ) );

        if( preset.name == BOM_PRESET::DefaultEditing().name )
        {
            preset.groupSymbols = false;
            preset.fieldsOrdered = {
                { BASE::SYMBOL_NAME, wxS( "Symbol Name" ), true, false },
                { BASE::SYMBOL_PARENT, wxS( "Parent Symbol" ), false, false },
                { BASE::SYMBOL_ROOT, wxS( "Root Symbol" ), false, false },
                { GetDefaultFieldName( FIELD_T::REFERENCE, UNTRANSLATED ), wxS( "Reference" ), false, false },
                { GetDefaultFieldName( FIELD_T::VALUE, UNTRANSLATED ), wxS( "Value" ), true, false },
                { GetDefaultFieldName( FIELD_T::FOOTPRINT, UNTRANSLATED ), wxS( "Footprint" ), true, false },
                { GetDefaultFieldName( FIELD_T::DATASHEET, UNTRANSLATED ), wxS( "Datasheet" ), true, false },
                { GetDefaultFieldName( FIELD_T::DESCRIPTION, UNTRANSLATED ), wxS( "Description" ), false, false },
                { BASE::SYMBOL_KEYWORDS, wxS( "Keywords" ), true, false },
                { wxS( "${EXCLUDE_FROM_BOM}" ), wxS( "Exclude From BOM" ), true, false },
                { wxS( "${EXCLUDE_FROM_SIM}" ), wxS( "Exclude From Simulation" ), true, false },
                { wxS( "${EXCLUDE_FROM_BOARD}" ), wxS( "Exclude From Board" ), true, false },
                { wxS( "${EXCLUDE_FROM_POS_FILES}" ), wxS( "Exclude From Position Files" ), true, false },
                { BASE::SYMBOL_IS_POWER, wxS( "Power Symbol" ), true, false },
                { BASE::SYMBOL_IS_LOCAL_POWER, wxS( "Local Power Symbol" ), true, false },
            };
        }
    }

    return presets;
}
