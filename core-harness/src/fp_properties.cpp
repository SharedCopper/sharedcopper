/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: Footprint Properties, the Footprint Checker and Cleanup Graphics (see fp_properties.h). The steps
 * follow DIALOG_FOOTPRINT_PROPERTIES_FP_EDITOR, PANEL_FP_PROPERTIES_3D_MODEL, DIALOG_FOOTPRINT_CHECKER and
 * DIALOG_CLEANUP_GRAPHICS. Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "fp_properties.h"
#include "base64.h"
#include "capture.h"
#include "embedded_piece.h"
#include "fp_library.h"
#include "fp_models.h"
#include "fp_pads.h"
#include "harness.h"
#include "sch_collab.h"

#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <cleanup_item.h>
#include <drc/drc_item.h>
#include <footprint.h>
#include <footprint_utils.h>
#include <gr_text.h>
#include <graphics_cleaner.h>
#include <jumper_group.h>
#include <layer_ids.h>
#include <layer_utils.h>
#include <pad.h>
#include <pcb_field.h>
#include <string_utils.h>
#include <template_fieldnames.h>
#include <tool/tool_manager.h>
#include <tools/pcb_selection_tool.h>
#include <units_provider.h>
#include <view/view.h>
#include <wildcards_and_files_ext.h>
#include <zones.h>

#include <wx/tokenzr.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <functional>
#include <memory>
#include <optional>
#include <set>
#include <vector>

using json = nlohmann::json;
using namespace SHAREDCOPPER;

namespace
{

[[noreturn]] void refuse( const std::string& aError, const std::string& aAt )
{
    throw FP_REFUSED{ aError, aAt };
}


json fail( const std::string& aError, const std::string& aAt = "" )
{
    json out = { { "ok", false }, { "error", aError } };

    if( !aAt.empty() )
        out["at"] = aAt;

    return out;
}


UNITS_PROVIDER& units()
{
    static UNITS_PROVIDER provider( pcbIUScale, EDA_UNITS::MM );
    return provider;
}


std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


wxString text( const json& aValue )
{
    return aValue.is_string() ? wxString::FromUTF8( aValue.get<std::string>() ) : wxString();
}


wxString trimmed( const json& aValue )
{
    return text( aValue ).Trim().Trim( false );
}


std::string kiidStr( const KIID& aId )
{
    return utf8( aId.AsString() );
}


int length( const json& aValue )
{
    return KiROUND( aValue.get<double>() );
}


std::optional<int> optionalLength( const json& aValue )
{
    return aValue.is_null() ? std::nullopt : std::optional<int>( length( aValue ) );
}


json orNull( const std::optional<int>& aValue )
{
    return aValue ? json( *aValue ) : json();
}


json layerIds( const LSET& aLayers )
{
    json ids = json::array();

    for( PCB_LAYER_ID layer : aLayers.UIOrder() )
        ids.push_back( (int) layer );

    return ids;
}


json layerChoices( const BOARD& aBoard, const LSET& aLayers )
{
    json rows = json::array();

    for( PCB_LAYER_ID layer : aLayers.UIOrder() )
        rows.push_back( { { "id", (int) layer }, { "name", utf8( aBoard.GetLayerName( layer ) ) } } );

    return rows;
}


/// A request's layer, which has to be among @a aAllowed
PCB_LAYER_ID layerOf( const json& aValue, const LSET& aAllowed, const char* aAt )
{
    const int id = aValue.get<int>();

    if( id < 0 || id >= PCB_LAYER_ID_COUNT || !aAllowed.test( id ) )
        refuse( "That layer can't be used here.", aAt );

    return ToLAYER_ID( id );
}


void clearSelection( TOOL_MANAGER& aTools )
{
    if( PCB_SELECTION_TOOL* selection = aTools.GetTool<PCB_SELECTION_TOOL>() )
        selection->ClearSelection( true );
}


// ---------------------------------------------------------------------------------------------
// Footprint Properties: TransferDataToWindow()

struct NAMED_CONNECTION
{
    const char*     name;
    ZONE_CONNECTION connection;
};

const NAMED_CONNECTION CONNECTIONS[] = { { "inherited", ZONE_CONNECTION::INHERITED },
                                         { "full", ZONE_CONNECTION::FULL },
                                         { "thermal", ZONE_CONNECTION::THERMAL },
                                         { "none", ZONE_CONNECTION::NONE } };


struct FLAG
{
    const char* name;
    int         attribute;
};

const FLAG FLAGS[] = { { "boardOnly", FP_BOARD_ONLY },
                       { "excludeFromPosFiles", FP_EXCLUDE_FROM_POS_FILES },
                       { "excludeFromBOM", FP_EXCLUDE_FROM_BOM },
                       { "excludeFromSim", FP_EXCLUDE_FROM_SIM },
                       { "dnp", FP_DNP } };


json fieldJson( const PCB_FIELD& aField )
{
    const VECTOR2I at = aField.GetFPRelativePosition();

    return { { "kiid", kiidStr( aField.m_Uuid ) },
             { "name", utf8( aField.GetName( false ) ) },
             { "mandatory", aField.IsMandatory() },
             { "text", utf8( aField.GetText() ) },
             { "visible", aField.IsVisible() },
             { "width", aField.GetTextWidth() },
             { "height", aField.GetTextHeight() },
             { "thickness", aField.GetTextThickness() },
             { "italic", aField.IsItalic() },
             { "layer", (int) aField.GetLayer() },
             { "angle", aField.GetTextAngle().AsDegrees() },
             { "upright", aField.IsKeepUpright() },
             { "x", at.x },
             { "y", at.y },
             { "knockout", aField.IsKnockout() },
             { "mirrored", aField.IsMirrored() } };
}


json groupsJson( const JUMPER_GROUP_SET& aGroups )
{
    json rows = json::array();

    for( const JUMPER_GROUP& group : aGroups.GetAll() )
    {
        wxString names;

        for( const wxString& number : group.GetNames() )
            names << ( names.IsEmpty() ? wxS( "" ) : wxS( ", " ) ) << number;

        rows.push_back( utf8( names ) );
    }

    return rows;
}


std::set<wxString> padNumbers( const FOOTPRINT& aFootprint )
{
    std::set<wxString> numbers;

    for( const PAD* pad : aFootprint.Pads() )
    {
        if( !pad->GetNumber().IsEmpty() )
            numbers.insert( pad->GetNumber() );
    }

    return numbers;
}


json stackupJson( int aCopper, const LSET& aLayers )
{
    return { { "copper", aCopper }, { "user", layerIds( aLayers & LSET::UserDefinedLayersMask() ) } };
}


json propertiesJson( const BOARD& aBoard, FOOTPRINT& f )
{
    json j = { { "ok", true },
               { "name", utf8( f.GetFPID().GetUniStringLibItemName() ) },
               { "description", utf8( f.GetLibDescription() ) },
               { "keywords", utf8( f.GetKeywords() ) },
               { "height", f.GetHeight() },
               { "fields", json::array() } };

    for( const PCB_FIELD* field : f.GetFields() )
        j["fields"].push_back( fieldJson( *field ) );

    j["type"] = f.GetAttributes() & FP_THROUGH_HOLE ? "tht" : f.GetAttributes() & FP_SMD ? "smd" : "";

    for( const FLAG& flag : FLAGS )
        j[flag.name] = ( f.GetAttributes() & flag.attribute ) != 0;

    const std::optional<double> ratio = f.GetLocalSolderPasteMarginRatio();

    j["clearance"] = orNull( f.GetLocalClearance() );
    j["solderMaskMargin"] = orNull( f.GetLocalSolderMaskMargin() );
    j["solderPasteMargin"] = orNull( f.GetLocalSolderPasteMargin() );
    j["solderPasteRatio"] = ratio ? json( *ratio * 100.0 ) : json();
    j["zoneConnection"] = "inherited";

    for( const NAMED_CONNECTION& c : CONNECTIONS )
    {
        if( f.GetLocalZoneConnection() == c.connection )
            j["zoneConnection"] = c.name;
    }

    j["allowMissingCourtyard"] = f.AllowMissingCourtyard();
    j["allowSolderMaskBridges"] = f.AllowSolderMaskBridges();
    j["netTieGroups"] = json::array();

    for( const wxString& group : f.GetNetTiePadGroups() )
    {
        if( !group.IsEmpty() )
            j["netTieGroups"].push_back( utf8( group ) );
    }

    j["duplicatePadsAreJumpers"] = f.GetDuplicatePadNumbersAreJumpers();
    j["jumperGroups"] = groupsJson( f.JumperPadGroups() );
    j["pads"] = json::array();

    for( const wxString& number : padNumbers( f ) )
        j["pads"].push_back( utf8( number ) );

    j["privateLayers"] = layerIds( f.GetPrivateLayers() );
    j["stackup"] = nullptr;

    if( f.GetStackupMode() == FOOTPRINT_STACKUP::CUSTOM_LAYERS )
        j["stackup"] = stackupJson( (int) ( f.GetStackupLayers() & LSET::AllCuMask() ).count(), f.GetStackupLayers() );

    const LSET used = LAYER_UTILS::GetUsedFootprintLayers( f );
    j["usedStackup"] = stackupJson( LAYER_UTILS::MinimalCopperLayerCount( used ), used );
    j["models"] = FpModelsJson( f );
    j["body"] = FpBodyJson( f );
    j["embedded"] = EmbeddedView( f, EmbeddedJson( f ) );
    j["layers"] = layerChoices( aBoard, aBoard.GetEnabledLayers() );
    j["userLayers"] = layerChoices( aBoard, LSET::UserDefinedLayersMask() );
    return j;
}


// ---------------------------------------------------------------------------------------------
// Its changes: Validate() and TransferDataFromWindow()

/// PCB_FIELDS_GRID_TABLE::SetValue(), SetValueAsBool() and SetValueAsLong()
void changeField( PCB_FIELD& aField, const json& c, const LSET& aLayers )
{
    auto flag = [&]( const char* aKey, const std::function<void( bool )>& aSet )
    {
        if( c.contains( aKey ) )
            aSet( c[aKey].get<bool>() );
    };

    if( c.contains( "name" ) && !aField.IsMandatory() )
        aField.SetName( trimmed( c["name"] ) );

    if( c.contains( "text" ) )
        aField.SetText( text( c["text"] ) );

    // (a layer sets the mirroring, so it is first)
    if( c.contains( "layer" ) )
    {
        aField.SetLayer( layerOf( c["layer"], aLayers, "fields" ) );
        aField.SetMirrored( IsBackLayer( aField.GetLayer() ) );
    }

    if( c.contains( "width" ) )
        aField.SetTextWidth( length( c["width"] ) );

    if( c.contains( "height" ) )
        aField.SetTextHeight( length( c["height"] ) );

    if( c.contains( "thickness" ) )
        aField.SetTextThickness( length( c["thickness"] ) );

    if( c.contains( "angle" ) )
        aField.SetTextAngle( EDA_ANGLE( c["angle"].get<double>(), DEGREES_T ) );

    if( c.contains( "x" ) || c.contains( "y" ) )
    {
        VECTOR2I at = aField.GetFPRelativePosition();

        if( c.contains( "x" ) )
            at.x = length( c["x"] );

        if( c.contains( "y" ) )
            at.y = length( c["y"] );

        aField.SetFPRelativePosition( at );
    }

    flag( "visible", [&]( bool on ) { aField.SetVisible( on ); } );
    flag( "italic", [&]( bool on ) { aField.SetItalic( on ); } );
    flag( "upright", [&]( bool on ) { aField.SetKeepUpright( on ); } );
    flag( "knockout", [&]( bool on ) { aField.SetIsKnockout( on ); } );
    flag( "mirrored", [&]( bool on ) { aField.SetMirrored( on ); } );
}


/// The dialog's Validate(), for a field
void checkField( const FOOTPRINT& f, PCB_FIELD& aField )
{
    const wxString name = aField.GetName( false );

    if( name.IsEmpty() )
        refuse( utf8( _( "Fields must have a name." ) ), "fields" );

    for( const PCB_FIELD* other : f.GetFields() )
    {
        if( other != &aField && FieldNamesAreDuplicates( name, other->GetName( false ) ) )
            refuse( utf8( wxString::Format( _( "Field name '%s' already in use." ), name ) ), "fields" );
    }

    const int minSize = pcbIUScale.mmToIU( TEXT_MIN_SIZE_MM );
    const int maxSize = pcbIUScale.mmToIU( TEXT_MAX_SIZE_MM );

    auto range = [&]( int aSize, const wxString& aMessage )
    {
        if( aSize < minSize || aSize > maxSize )
        {
            refuse( utf8( name + wxS( ": " )
                          + wxString::Format( aMessage, units().StringFromValue( minSize, true ),
                                              units().StringFromValue( maxSize, true ) ) ),
                    "fields" );
        }
    };

    range( aField.GetTextWidth(), _( "The text width must be between %s and %s." ) );
    range( aField.GetTextHeight(), _( "The text height must be between %s and %s." ) );

    // (KiCad's dialog says so, and clamps it)
    const int widest = ClampTextPenSize( aField.GetTextThickness(), aField.GetTextSize() );

    if( aField.GetTextThickness() > widest )
    {
        refuse( utf8( name + wxS( ": " )
                      + wxString::Format( wxS( "The text thickness is too large for the text size: %s at most." ),
                                          units().StringFromValue( widest, true ) ) ),
                "fields" );
    }
}


/// The embedded file that a text is the address of, or ""
wxString embeddedFileOf( const wxString& aText )
{
    wxString name;
    return aText.StartsWith( wxString::FromUTF8( FILEEXT::KiCadUriPrefix ) + wxS( "://" ), &name ) ? name : wxString();
}


std::set<wxString> filesOfFields( const FOOTPRINT& f )
{
    std::set<wxString> names;

    for( const PCB_FIELD* field : f.GetFields() )
        names.insert( embeddedFileOf( field->GetText() ) );

    return names;
}


PCB_FIELD* fieldOf( const FOOTPRINT& f, const json& aKiid )
{
    for( PCB_FIELD* field : f.GetFields() )
    {
        if( kiidStr( field->m_Uuid ) == aKiid.get<std::string>() )
            return field;
    }

    return nullptr;
}


/// @a aView: where the footprint's fields are drawn, or nullptr for a copy
void changeFields( FOOTPRINT& f, const json& c, const LSET& aLayers, KIGFX::VIEW* aView )
{
    const std::set<wxString> before = filesOfFields( f );

    for( const json& id : c.value( "removedFields", json::array() ) )
    {
        PCB_FIELD* field = fieldOf( f, id );

        if( !field )
            continue;

        if( field->IsMandatory() )
            refuse( "Every footprint has the field " + utf8( field->GetName() ) + ".", "fields" );

        if( aView )
            aView->Remove( field );

        f.Remove( field );
        delete field;
    }

    std::vector<PCB_FIELD*> changed;

    for( const json& change : c.value( "fields", json::array() ) )
    {
        PCB_FIELD* field = nullptr;

        if( !change.contains( "kiid" ) )
        {
            field = new PCB_FIELD( &f, FIELD_T::USER, wxEmptyString );
            f.Add( field, ADD_MODE::APPEND );

            if( aView )
                aView->Add( field );
        }
        else
        {
            field = fieldOf( f, change["kiid"] );
        }

        // (one that someone else deleted meanwhile stays deleted)
        if( !field )
            continue;

        changeField( *field, change, aLayers );
        changed.push_back( field );
    }

    // (after all of them: two fields can trade names)
    for( PCB_FIELD* field : changed )
    {
        checkField( f, *field );

        if( aView )
            aView->Update( field );
    }

    // "Clear out embedded files that are no longer in use"
    const std::set<wxString> after = filesOfFields( f );

    for( const wxString& name : before )
    {
        if( !name.IsEmpty() && !after.count( name ) )
            f.RemoveFile( name );
    }
}


void changeStackup( const BOARD& aBoard, FOOTPRINT& f, const json& aStackup )
{
    if( aStackup.is_null() )
    {
        f.SetStackupMode( FOOTPRINT_STACKUP::EXPAND_INNER_LAYERS );
        return;
    }

    const int copper = aStackup.at( "copper" ).get<int>();

    if( copper < 2 || copper > MAX_CU_LAYERS || copper % 2 )
        refuse( "Copper layers must be an even number from 2 to 32.", "stackup" );

    LSET layers = LSET::AllCuMask( copper );

    for( const json& id : aStackup.at( "user" ) )
        layers.set( layerOf( id, LSET::UserDefinedLayersMask(), "stackup" ) );

    const LSET orphans = LAYER_UTILS::GetOrphanedFootprintLayers( f, layers );

    if( orphans.any() )
    {
        refuse( "The footprint has items on " + utf8( LAYER_UTILS::AccumulateNames( orphans, &aBoard ) )
                        + ". Keep these layers, or first delete what is on them.",
                "stackup" );
    }

    f.SetStackupMode( FOOTPRINT_STACKUP::CUSTOM_LAYERS );
    f.SetStackupLayers( std::move( layers ) );
}


void changeJumpers( FOOTPRINT& f, const json& aGroups )
{
    const std::set<wxString> pads = padNumbers( f );
    JUMPER_GROUP_SET         jumpers;
    int                      row = 0;

    for( const json& group : aGroups )
    {
        ++row;
        wxStringTokenizer  tokenizer( text( group ), ", \t\r\n", wxTOKEN_STRTOK );
        std::set<wxString> names;

        while( tokenizer.HasMoreTokens() )
        {
            const wxString token = tokenizer.GetNextToken();

            if( !pads.count( token ) )
            {
                refuse( utf8( wxString::Format( _( "Pad '%s' in jumper pad group %d does not exist in this footprint." ),
                                                token, row ) ),
                        "jumperGroups" );
            }

            names.insert( token );
        }

        if( std::optional<JUMPER_GROUP> made = JUMPER_GROUP::Make( std::move( names ) ) )
            jumpers.Add( std::move( *made ) );
    }

    f.JumperPadGroups() = std::move( jumpers );
}


/// @a aView as for changeFields()
void changeFootprint( const BOARD& aBoard, FOOTPRINT& f, const json& c, KIGFX::VIEW* aView )
{
    auto flag = [&]( const char* aKey, const std::function<void( bool )>& aSet )
    {
        if( c.contains( aKey ) )
            aSet( c[aKey].get<bool>() );
    };

    if( c.contains( "name" ) )
    {
        LIB_ID id = f.GetFPID();
        id.SetLibItemName( UTF8( trimmed( c["name"] ) ) );
        f.SetFPID( id );
    }

    if( c.contains( "description" ) )
        f.SetLibDescription( text( c["description"] ) );

    if( c.contains( "keywords" ) )
        f.SetKeywords( text( c["keywords"] ) );

    if( c.contains( "height" ) )
        f.SetHeight( length( c["height"] ) );

    if( c.contains( "fields" ) || c.contains( "removedFields" ) )
        changeFields( f, c, aBoard.GetEnabledLayers(), aView );

    FpChangeModels( f, c );

    int attributes = f.GetAttributes();

    if( c.contains( "type" ) )
    {
        attributes &= ~( FP_THROUGH_HOLE | FP_SMD );
        const std::string type = c["type"].get<std::string>();
        attributes |= type == "tht" ? FP_THROUGH_HOLE : type == "smd" ? FP_SMD : 0;
    }

    for( const FLAG& f1 : FLAGS )
    {
        flag( f1.name,
              [&]( bool on )
              {
                  attributes = on ? attributes | f1.attribute : attributes & ~f1.attribute;
              } );
    }

    f.SetAttributes( attributes );

    if( c.contains( "clearance" ) )
    {
        const std::optional<int> clearance = optionalLength( c["clearance"] );

        if( clearance && *clearance < 0 )
            refuse( "The pad clearance can't be less than zero. Leave it empty to use the net class's.", "clearance" );

        f.SetLocalClearance( clearance );
    }

    if( c.contains( "solderMaskMargin" ) )
        f.SetLocalSolderMaskMargin( optionalLength( c["solderMaskMargin"] ) );

    if( c.contains( "solderPasteMargin" ) )
        f.SetLocalSolderPasteMargin( optionalLength( c["solderPasteMargin"] ) );

    if( c.contains( "solderPasteRatio" ) )
    {
        std::optional<double> ratio;

        if( !c["solderPasteRatio"].is_null() )
            ratio = c["solderPasteRatio"].get<double>() / 100.0;

        f.SetLocalSolderPasteMarginRatio( ratio );
    }

    if( c.contains( "zoneConnection" ) )
    {
        for( const NAMED_CONNECTION& connection : CONNECTIONS )
        {
            if( c["zoneConnection"].get<std::string>() == connection.name )
                f.SetLocalZoneConnection( connection.connection );
        }
    }

    flag( "allowMissingCourtyard", [&]( bool on ) { f.SetAllowMissingCourtyard( on ); } );
    flag( "allowSolderMaskBridges", [&]( bool on ) { f.SetAllowSolderMaskBridges( on ); } );
    flag( "duplicatePadsAreJumpers", [&]( bool on ) { f.SetDuplicatePadNumbersAreJumpers( on ); } );

    if( c.contains( "netTieGroups" ) )
    {
        f.ClearNetTiePadGroups();

        for( const json& group : c["netTieGroups"] )
        {
            if( !trimmed( group ).IsEmpty() )
                f.AddNetTiePadGroup( trimmed( group ) );
        }
    }

    if( c.contains( "jumperGroups" ) )
        changeJumpers( f, c["jumperGroups"] );

    if( c.contains( "privateLayers" ) )
    {
        LSET layers;

        for( const json& id : c["privateLayers"] )
            layers.set( layerOf( id, LSET::UserDefinedLayersMask(), "privateLayers" ) );

        f.SetPrivateLayers( layers );
    }

    if( c.contains( "stackup" ) )
        changeStackup( aBoard, f, c["stackup"] );
}


json set( int aLib, FOOTPRINT& f, const json& c )
{
    const int     handle = FpLibBoard( aLib );
    BOARD*        board = GetBoard( handle );
    TOOL_MANAGER* tools = GetToolManager( handle );

    if( c.contains( "name" ) )
    {
        if( std::string error = FpLibNameError( aLib, utf8( trimmed( c["name"] ) ), f.m_Uuid ); !error.empty() )
            refuse( error, "name" );
    }

    // On a copy first, so that a change that is refused leaves the footprint as it was. (It isn't on the board, which
    // would remember a field it got.)
    std::unique_ptr<FOOTPRINT> copy( static_cast<FOOTPRINT*>( f.Clone() ) );
    copy->SetParent( nullptr );
    changeFootprint( *board, *copy, c, nullptr );

    if( c.contains( "removedFields" ) )
        clearSelection( *tools );

    return PushEdit( handle,
                     [&]( BOARD_COMMIT& aCommit )
                     {
                         aCommit.Modify( &f );
                         changeFootprint( *board, f, c, tools->GetView() );
                     },
                     _( "Edit Footprint Properties" ) );
}


/// OnAddField()
json newField( const BOARD& aBoard, FOOTPRINT& f, const json& in )
{
    const BOARD_DESIGN_SETTINGS& settings = aBoard.GetDesignSettings();
    const int                    active = in.value( "layer", (int) UNDEFINED_LAYER );
    PCB_LAYER_ID                 layer = f.GetFields().empty() ? F_Fab : f.GetFields().back()->GetLayer();

    if( active >= 0 && active < PCB_LAYER_ID_COUNT && LSET::AllTechMask().test( active ) )
        layer = ToLAYER_ID( active );

    PCB_FIELD field( &f, FIELD_T::USER,
                     GetUserFieldName( in.value( "count", (int) f.GetFields().size() ), TRANSLATED ) );
    field.SetLayer( layer );
    field.SetTextSize( settings.GetTextSize( layer ) );
    field.SetTextThickness( settings.GetTextThickness( layer ) );
    field.SetItalic( settings.GetTextItalic( layer ) );

    json row = fieldJson( field );
    row.erase( "kiid" );
    return { { "ok", true }, { "field", row } };
}


// ---------------------------------------------------------------------------------------------
// DIALOG_FOOTPRINT_CHECKER::runChecks()

json check( BOARD& aBoard, FOOTPRINT& f )
{
    json violations = json::array();

    auto found = [&]( const BOARD_ITEM* aItemA, const BOARD_ITEM* aItemB, const BOARD_ITEM* aItemC, int aCode,
                      const wxString& aDetail, const VECTOR2I& aAt )
    {
        std::shared_ptr<DRC_ITEM> item = DRC_ITEM::Create( aCode );
        const SEVERITY            severity = aBoard.GetDesignSettings().GetSeverity( aCode );

        if( severity == RPT_SEVERITY_IGNORE )
            return;

        if( !aDetail.IsEmpty() )
            item->SetErrorDetail( aDetail );

        json items = json::array();

        for( const BOARD_ITEM* i : { aItemA, aItemB, aItemC } )
        {
            if( i )
            {
                items.push_back( { { "kiid", kiidStr( i->m_Uuid ) },
                                   { "description", utf8( i->GetItemDescription( &units(), true ) ) } } );
            }
        }

        violations.push_back( { { "severity", severity == RPT_SEVERITY_WARNING ? "warning" : "error" },
                                { "code", utf8( item->GetSettingsKey() ) },
                                { "title", utf8( item->GetErrorText( false ) ) },
                                { "description", utf8( item->GetErrorMessage( false ) ) },
                                { "x", aAt.x },
                                { "y", aAt.y },
                                { "items", items } } );
    };

    OUTLINE_ERROR_HANDLER outline = [&]( const wxString& aMsg, BOARD_ITEM* aItemA, BOARD_ITEM* aItemB, const VECTOR2I& aAt )
    {
        if( !aItemA )
            std::swap( aItemA, aItemB );

        found( aItemA, aItemB, nullptr, DRCE_MALFORMED_COURTYARD, aMsg, aAt );
    };

    f.BuildCourtyardCaches( &outline );

    if( !f.AllowMissingCourtyard() && f.GetCourtyard( F_CrtYd ).OutlineCount() == 0
        && f.GetCourtyard( B_CrtYd ).OutlineCount() == 0 )
    {
        found( &f, nullptr, nullptr, DRCE_MISSING_COURTYARD, wxEmptyString, { 0, 0 } );
    }

    FOOTPRINT_UTILS::CheckFootprintAttributes( f,
            [&]( const wxString& aMsg )
            {
                found( &f, nullptr, nullptr, DRCE_FOOTPRINT_TYPE_MISMATCH, aMsg, { 0, 0 } );
            } );

    FOOTPRINT_UTILS::CheckPads( f, units(),
            [&]( const PAD& aPad, const PAD_UTILS::PAD_CHECK_RESULT& aResult )
            {
                found( &aPad, nullptr, nullptr, ConvertPadCheckToDrcCode( aResult.code ),
                       aResult.message.IsEmpty() ? wxString() : wxString::Format( wxT( "(%s)" ), aResult.message ),
                       aPad.GetPosition() );
            } );

    FOOTPRINT_UTILS::CheckShortingPads( f,
            [&]( const PAD* aPadA, const PAD* aPadB, int aCode, const VECTOR2I& aAt )
            {
                found( aPadA, aPadB, nullptr, aCode, wxEmptyString, aAt );
            } );

    if( f.IsNetTie() )
    {
        FOOTPRINT_UTILS::CheckNetTiePadGroups( f,
                [&]( const wxString& aMsg )
                {
                    found( &f, nullptr, nullptr, DRCE_FOOTPRINT, aMsg, { 0, 0 } );
                } );

        FOOTPRINT_UTILS::CheckNetTies( f,
                [&]( const BOARD_ITEM* aItemA, const BOARD_ITEM* aItemB, const BOARD_ITEM* aItemC, const VECTOR2I& aAt )
                {
                    found( aItemA, aItemB, aItemC, DRCE_SHORTING_ITEMS, wxEmptyString, aAt );
                } );
    }

    FOOTPRINT_UTILS::CheckClippedSilk( f,
            [&]( BOARD_ITEM* aItemA, BOARD_ITEM* aItemB, const VECTOR2I& aAt )
            {
                found( aItemA, aItemB, nullptr, DRCE_SILK_MASK_CLEARANCE, wxEmptyString, aAt );
            } );

    return { { "ok", true }, { "violations", violations } };
}


// ---------------------------------------------------------------------------------------------
// DIALOG_CLEANUP_GRAPHICS::doCleanup()

json cleanup( int aLib, FOOTPRINT& f, const json& in )
{
    const int                                  handle = FpLibBoard( aLib );
    TOOL_MANAGER*                              tools = GetToolManager( handle );
    const bool                                 dryRun = in.value( "dryRun", true );
    std::vector<std::shared_ptr<CLEANUP_ITEM>> items;

    // (merging graphics into pads asks the pad tool)
    FpPadTool( handle );

    auto run = [&]( BOARD_COMMIT& aCommit )
    {
        GRAPHICS_CLEANER cleaner( f.GraphicalItems(), &f, aCommit, tools );
        cleaner.CleanupBoard( dryRun, &items, in.value( "rectangles", false ), in.value( "redundant", false ),
                              in.value( "pads", false ), false, 0 );
    };

    json result = { { "ok", true }, { "ops", json::array() } };

    if( dryRun )
    {
        BOARD_COMMIT commit( tools );
        run( commit );
    }
    else
    {
        clearSelection( *tools );
        result = PushEdit( handle, run, _( "Cleanup Graphics" ) );
    }

    result["items"] = json::array();

    for( const std::shared_ptr<CLEANUP_ITEM>& item : items )
    {
        json kiids = json::array();

        for( const KIID& id : { item->GetMainItemID(), item->GetAuxItemID() } )
        {
            if( id != niluuid )
                kiids.push_back( kiidStr( id ) );
        }

        std::string code;

        switch( item->GetErrorCode() )
        {
        case CLEANUP_NULL_GRAPHIC: code = "null_graphic"; break;
        case CLEANUP_DUPLICATE_GRAPHIC: code = "duplicate_graphic"; break;
        case CLEANUP_LINES_TO_RECT: code = "lines_to_rect"; break;
        case CLEANUP_MERGE_PAD: code = "merge_pad"; break;
        }

        result["items"].push_back( { { "code", code },
                                     { "text", utf8( item->GetErrorMessage( true ) ) },
                                     { "kiids", kiids } } );
    }

    return result;
}


json step( int aLib, const json& in )
{
    const std::string op = in.value( "op", "" );
    const std::string id = in.value( "kiid", "" );
    BOARD*            board = GetBoard( FpLibBoard( aLib ) );
    FOOTPRINT*        footprint = !id.empty() && FpLibShown( aLib ) == id ? FpLibFootprint( aLib, KIID( id ) ) : nullptr;

    if( !footprint || !board )
        return fail( "That footprint isn't in this library anymore" );

    if( op == "get" )
        return propertiesJson( *board, *footprint );

    if( op == "set" )
        return set( aLib, *footprint, in.value( "changes", json::object() ) );

    if( op == "newField" )
        return newField( *board, *footprint, in );

    if( op == "file" )
    {
        std::string bytes;

        if( !EmbeddedBytes( *footprint, in.value( "name", "" ), &bytes ) )
            return fail( "The footprint has no such file" );

        return { { "ok", true }, { "data", SHAREDCOPPER::Base64Encode( bytes ) } };
    }

    if( op == "check" )
        return check( *board, *footprint );

    if( op == "cleanup" )
        return cleanup( aLib, *footprint, in );

    return fail( "no such step" );
}

} // namespace


std::string SHAREDCOPPER::FpProperties( int aLib, const std::string& aJson )
{
    json in = json::parse( aJson, nullptr, false );

    if( !in.is_object() )
        return fail( "a step is a JSON object" ).dump();

    try
    {
        return step( aLib, in ).dump();
    }
    catch( const FP_REFUSED& e )
    {
        return fail( e.error, e.at ).dump();
    }
    catch( const json::exception& e )
    {
        return fail( std::string( "a value of the wrong kind: " ) + e.what() ).dump();
    }
}
