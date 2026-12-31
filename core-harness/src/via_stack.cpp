/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's microvia stacks without a frame (via_stack.h). Derived from KiCad sources
 * (dialogs/dialog_microvia_stack.cpp, tools/generator_tool.cpp; Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "via_stack.h"

#include "capture.h"
#include "harness.h"

#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <board_design_settings_defaults.h>
#include <generators/pcb_via_stack.h>
#include <pcb_track.h>
#include <tools/generator_tool.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cmath>
#include <initializer_list>
#include <limits>
#include <optional>
#include <vector>

using json = nlohmann::json;

namespace
{
std::string utf8( const wxString& aText )
{
    return std::string( aText.utf8_str() );
}


std::string err( const std::string& aMessage )
{
    return json{ { "ok", false }, { "error", aMessage }, { "ops", json::array() } }.dump();
}


/// The stack a request names: the stack {"kiid"}, or the stack a via or a track {"kiid"} belongs to
PCB_VIA_STACK* stackOf( BOARD* aBoard, const json& aReq )
{
    if( !aReq.is_object() || !aReq.contains( "kiid" ) || !aReq["kiid"].is_string() )
        return nullptr;

    BOARD_ITEM* item = aBoard->ResolveItem( KIID( aReq["kiid"].get<std::string>() ), true );

    if( !item )
        return nullptr;

    if( PCB_VIA_STACK* stack = dynamic_cast<PCB_VIA_STACK*>( item ) )
        return stack;

    EDA_GROUP* parent = item->GetParentGroup();
    return parent ? dynamic_cast<PCB_VIA_STACK*>( parent->AsEdaItem() ) : nullptr;
}
} // namespace


json SHAREDCOPPER::ViaStackDialogOf( BOARD* aBoard, const PCB_VIA_STACK* aStack )
{
    // TransferDataToWindow() (a size that was never given starts as the net class' one)
    auto [size, drill] = PCB_VIA_STACK::GetNetclassViaSize( aBoard, aStack->GetNetCode() );

    json controls = { { "startLayer", (int) aStack->GetStartLayer() },
                      { "endLayer", (int) aStack->GetEndLayer() },
                      { "staggered", aStack->GetStyle() == VIA_STACK_STYLE::STAGGERED },
                      { "useNetclass", aStack->GetUseNetclass() },
                      { "viaSize", aStack->GetViaSize() > 0 ? aStack->GetViaSize() : size },
                      { "viaDrill", aStack->GetViaDrill() > 0 ? aStack->GetViaDrill() : drill },
                      { "filled", aStack->IsFilled() },
                      { "capped", aStack->IsCapped() },
                      { "pitch", aStack->GetPitch() } };

    return json{ { "ok", true },
                 { "kind", "viaStack" },
                 { "title", "Microvia Stack Properties" },
                 { "preset", utf8( aStack->GetPresetName() ) },
                 { "netclassVia", json::array( { size, drill } ) },
                 { "controls", controls } };
}


std::string SHAREDCOPPER::ViaStackDialogApply( BOARD* aBoard, PCB_VIA_STACK* aStack, const json& aControls )
{
    if( !aControls.is_object() )
        return "controls: an object";

    VIA_STACK_PRESET next = aStack->ToPreset();

    auto flag = [&]( const char* aKey, bool& aValue )
    {
        if( aControls.contains( aKey ) && aControls[aKey].is_boolean() )
            aValue = aControls[aKey].get<bool>();
    };

    flag( "staggered", next.m_Staggered );
    flag( "useNetclass", next.m_UseNetclass );
    flag( "filled", next.m_Filled );
    flag( "capped", next.m_Capped );

    using LENGTH = std::pair<const char*, int*>;

    for( const LENGTH& l : std::initializer_list<LENGTH>{
                 { "viaSize", &next.m_ViaSize }, { "viaDrill", &next.m_ViaDrill }, { "pitch", &next.m_Pitch } } )
    {
        if( !aControls.contains( l.first ) )
            continue;

        const json&  v = aControls[l.first];
        const double d = v.is_number() ? v.get<double>() : -1;

        if( !( d >= 0 && d <= std::numeric_limits<int>::max() ) )
            return std::string( l.first ) + ": a length";

        *l.second = static_cast<int>( std::lround( d ) );
    }

    using LAYER = std::pair<const char*, PCB_LAYER_ID*>;

    for( const LAYER& l : std::initializer_list<LAYER>{ { "startLayer", &next.m_StartLayer },
                                                        { "endLayer", &next.m_EndLayer } } )
    {
        if( !aControls.contains( l.first ) )
            continue;

        const json& v = aControls[l.first];

        if( !v.is_number_integer() || !IsCopperLayer( v.get<int>() ) )
            return "Select a start and an end layer present on this board.";

        *l.second = ToLAYER_ID( v.get<int>() );
    }

    // TransferDataFromWindow()
    if( next.m_StartLayer == next.m_EndLayer )
        return "The start and end layers must be different.";

    if( !PCB_VIA_STACK::IsSpanValid( aBoard, next.m_StartLayer, next.m_EndLayer ) )
        return "Select a start and an end layer present on this board.";

    if( next.m_Staggered && next.m_Pitch <= 0 )
        return "Staggered stacks need a pitch greater than zero.";

    if( next.m_Pitch > pcbIUScale.mmToIU( MAX_MICROVIA_STACK_PITCH_MM ) )
    {
        return "The pitch must be " + utf8( wxString::Format( "%g", (double) MAX_MICROVIA_STACK_PITCH_MM ) )
               + " mm or less.";
    }

    // Stacked stacks land on filled copper, so fill is forced on
    if( !next.m_Staggered )
        next.m_Filled = true;

    if( next.m_UseNetclass )
    {
        next.m_ViaSize = 0;
        next.m_ViaDrill = 0;
    }
    else if( std::optional<PCB_VIA::VIA_PARAMETER_ERROR> error = PCB_VIA::ValidateViaParameters(
                     next.m_ViaSize, next.m_ViaDrill, next.m_StartLayer, next.m_EndLayer ) )
    {
        return utf8( error->m_Message );
    }

    aStack->ApplyPreset( next );
    return "";
}


json SHAREDCOPPER::ViaStackPresets( BOARD* aBoard )
{
    const std::vector<VIA_STACK_PRESET>& presets = aBoard->GetDesignSettings().m_ViaStackPresets;
    json                                 list = json::array();

    for( const VIA_STACK_PRESET& p : presets )
    {
        list.push_back( { { "name", utf8( p.m_Name ) },
                          { "from", utf8( aBoard->GetLayerName( p.m_StartLayer ) ) },
                          { "to", utf8( aBoard->GetLayerName( p.m_EndLayer ) ) },
                          { "staggered", p.m_Staggered },
                          { "available", PCB_VIA_STACK::IsSpanValid( aBoard, p.m_StartLayer, p.m_EndLayer ) } } );
    }

    const int last = std::max( 0, (int) presets.size() - 1 );
    return json{ { "preset", std::clamp( aBoard->GetDesignSettings().GetViaStackIndex(), 0, last ) },
                 { "presets", list } };
}


std::string SHAREDCOPPER::BoardViaStackProperties( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "bad board handle" );

    PCB_VIA_STACK* stack = stackOf( board, json::parse( aJson, nullptr, false ) );

    if( !stack )
        return err( "That microvia stack no longer exists." );

    json j = ViaStackDialogOf( board, stack );
    j["kiid"] = utf8( stack->m_Uuid.AsString() );
    return j.dump();
}


std::string SHAREDCOPPER::BoardSetViaStackProperties( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "bad board handle" );

    json           req = json::parse( aJson, nullptr, false );
    PCB_VIA_STACK* stack = stackOf( board, req );

    if( !stack )
        return err( "That microvia stack no longer exists." );

    // As ShowPropertiesDialog(): the dialog edits a copy
    PCB_VIA_STACK edited( board, stack->GetLayer() );
    edited.ApplyPreset( stack->ToPreset() );
    edited.SetNetCode( stack->GetNetCode() );

    if( std::string e = ViaStackDialogApply( board, &edited, req.value( "controls", json() ) ); !e.empty() )
        return err( e );

    return PushEdit(
                   aBoard,
                   [&]( BOARD_COMMIT& aCommit )
                   {
                       stack->ChangeSettings( edited.ToPreset(), GetGeneratorTool( aBoard ), &aCommit );
                   },
                   stack->GetCommitMessage() )
            .dump();
}


std::string SHAREDCOPPER::BoardCreateViaStack( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "bad board handle" );

    json                     req = json::parse( aJson, nullptr, false );
    std::vector<BOARD_ITEM*> items;

    if( req.is_object() && req.contains( "kiids" ) && req["kiids"].is_array() )
    {
        for( const json& kiid : req["kiids"] )
        {
            BOARD_ITEM* item = kiid.is_string() ? board->ResolveItem( KIID( kiid.get<std::string>() ), true ) : nullptr;

            if( item && ( item->Type() == PCB_VIA_T || item->Type() == PCB_TRACE_T ) )
                items.push_back( item );
        }
    }

    // GENERATOR_TOOL::MakeViaStackFromSelection()
    std::vector<BOARD_ITEM*> members;
    wxString                 error;
    PCB_VIA_STACK*           stack = PCB_VIA_STACK::CreateFromItems( items, board, &members, &error );

    if( !stack )
    {
        if( !error.IsEmpty() )
            return err( utf8( error ) );

        return err( "A microvia stack needs two or more microvias on the same net, each spanning one layer step, with no "
                    "gap between them." );
    }

    const std::string kiid = utf8( stack->m_Uuid.AsString() );

    json r = PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& aCommit )
            {
                aCommit.Add( stack );

                for( BOARD_ITEM* item : members )
                {
                    if( EDA_GROUP* existingGroup = item->GetParentGroup() )
                        aCommit.Modify( existingGroup->AsEdaItem(), nullptr, RECURSE_MODE::NO_RECURSE );

                    aCommit.Modify( item );
                    stack->AddItem( item );
                }
            },
            _( "Create Microvia Stack" ) );

    r["kiid"] = kiid;
    return r.dump();
}
