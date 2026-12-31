/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the fields of every symbol of a symbol library, or footprint of a footprint library, as a table
 * (fields_table.h): eeschema's DIALOG_LIB_FIELDS_TABLE and pcbnew's DIALOG_LIB_FOOTPRINT_FIELDS_TABLE without the
 * dialogs. A library tells nobody of its changes, so each call looks at what it holds now.
 *
 * Beside the fields, the columns are the part's name (read only), its keywords, a symbol's parent, root and power
 * flags. A field of a derived symbol that is empty has its parent's text, so setting it to "" goes back
 * to that; its flags are its root's.
 *
 * KiCad keeps these tables' presets with the user, not with the library, so the page keeps them: they come and go as
 * {"bom": {name: BOM_PRESET JSON}, "formats": {name: BOM_FMT_PRESET JSON}}.
 */

#ifndef SHAREDCOPPER_LIB_FIELDS_TABLE_H
#define SHAREDCOPPER_LIB_FIELDS_TABLE_H

#include <algorithm>
#include <memory>
#include <set>
#include <string>
#include <vector>

#include "fields_table.h"

namespace SHAREDCOPPER
{
class LIB_FIELDS_TABLE : public FIELDS_TABLE_SESSION
{
public:
    /// Take the library as it is now. @return false if it isn't open anymore.
    virtual bool Sync() = 0;
    /// The table's edits, made in the library: {"ok", "ops"}
    virtual nlohmann::json Apply() = 0;

    const FIELDS_TABLE_BOM_SETTINGS& Settings() override { return m_settings; }
    bool ExportsBom() override { return false; }

private:
    FIELDS_TABLE_BOM_SETTINGS m_settings;   ///< (none: the page has them)
};


/// One of KiCad's library models, whose list of parts is told anew at each call.
template <typename MODEL, typename ITEM>
class LIB_MODEL : public LASTING_MODEL<MODEL>
{
public:
    using LASTING_MODEL<MODEL>::LASTING_MODEL;

    /// The parts now. The rows, which hold the ones that were, are gone until RebuildRows().
    void SetItems( std::vector<ITEM>& aList, std::vector<ITEM> aNow )
    {
        std::set<KIID_PATH> keys;
        this->m_rows.clear();
        aList = std::move( aNow );

        for( const ITEM& item : aList )
            keys.insert( keyOf( item ) );

        std::erase_if( this->m_dataStore, [&]( const auto& aEntry ) { return !keys.contains( aEntry.first ); } );
    }

    /// What the parts have now: a change made there wins over an edit that waits here for the same cell.
    void Refresh( const std::vector<ITEM>& aList )
    {
        for( const ITEM& item : aList )
        {
            if( this->m_dataStore.contains( keyOf( item ) ) )
                this->refreshDataStoreItem( item );
            else
                this->initializeDataStoreItem( item );
        }

        this->updateEditedState();
    }

    /// The parts that edits wait for.
    std::vector<ITEM> Edited( const std::vector<ITEM>& aList ) const
    {
        std::vector<ITEM> out;

        for( const ITEM& item : aList )
        {
            auto it = this->m_dataStore.find( keyOf( item ) );

            if( it == this->m_dataStore.end() )
                continue;

            for( const auto& [name, field] : it->second )
            {
                if( waits( field ) )
                {
                    out.push_back( item );
                    break;
                }
            }
        }

        return out;
    }

private:
    KIID_PATH keyOf( const ITEM& aItem ) const
    {
        return static_cast<const FIELDS_TABLE_DATA_MODEL<ITEM>*>( this )->getDataStoreKey( aItem );
    }

    static bool waits( const FIELD_STORE_VALUE& aField )
    {
        if( aField.m_present != aField.m_baselinePresent )
            return true;

        for( const auto& [variant, state] : aField.m_variants )
        {
            if( state.m_value != state.m_baseline )
                return true;
        }

        return false;
    }
};


std::unique_ptr<LIB_FIELDS_TABLE> SymFieldsTable( int aLib );
std::unique_ptr<LIB_FIELDS_TABLE> FpFieldsTable( int aLib );
std::vector<BOM_PRESET>           SymFieldsPresets();
std::vector<BOM_PRESET>           FpFieldsPresets();

// @a aKind: "symbol" or "footprint", the library's. As sch_fields_table.h's functions, with SetScope()'s "scope" "all",
// or "related": the symbols with the same root as {"items": [a symbol's KIID]}.
std::string LibFieldsTableOpen( const std::string& aKind, int aLib, const std::string& aRequestJson );
std::string LibFieldsTableView( const std::string& aKind, int aLib );
std::string LibFieldsTableDo( const std::string& aKind, int aLib, const std::string& aActionsJson );
std::string LibFieldsTableApply( const std::string& aKind, int aLib );
std::string LibFieldsTableExport( const std::string& aKind, int aLib, const std::string& aFormatJson );
void        LibFieldsTableClose( const std::string& aKind, int aLib );

/// BomPresetsJson() with the user's own, @a aOwnJson.
std::string LibFieldsPresets( const std::string& aKind, const std::string& aOwnJson );
/// BomPresetSave() on the user's own: {"ok", "own"}
std::string LibFieldsPresetSave( const std::string& aOwnJson, const std::string& aChangeJson );
} // namespace SHAREDCOPPER

#endif
