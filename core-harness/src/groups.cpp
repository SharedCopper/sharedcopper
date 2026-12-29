/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper groups: GROUP_TOOL's Ungroup(), AddToGroup() and RemoveFromGroup() and PCB_GROUP_TOOL's Group(), each
 * one capturing commit (collaboration ops). Derived from KiCad sources (Copyright The KiCad Developers,
 * GPL-3.0-or-later).
 */

#include "groups.h"
#include "capture.h"
#include "harness.h"
#include "selection.h"

#include <board.h>
#include <board_commit.h>
#include <footprint.h>
#include <lib_id.h>
#include <pcb_group.h>

#include <nlohmann/json.hpp>

#include <map>
#include <vector>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


std::string errorText( const std::string& aWhy )
{
    return json{ { "ok", false }, { "error", aWhy }, { "ops", json::array() } }.dump();
}


/// PCB_GROUP_TOOL::canGroupItem(), with its messages
bool canGroup( const BOARD_ITEM& aItem, std::string& aNotice )
{
    if( aItem.GetParentFootprint() && !SHAREDCOPPER::InFootprintEditor( &aItem ) )
    {
        aNotice = "Footprint items cannot be grouped separately from their parent footprint.";
        return false;
    }

    if( !aItem.IsGroupableType() )
    {
        aNotice = "Some selected items cannot be grouped.";
        return false;
    }

    return true;
}


/// The group is staged without its members, which don't change with it
void stageGroup( BOARD_COMMIT& aCommit, EDA_GROUP* aGroup )
{
    if( aGroup )
        aCommit.Modify( aGroup->AsEdaItem(), nullptr, RECURSE_MODE::NO_RECURSE );
}


/// Take a group apart; what was in it
std::vector<BOARD_ITEM*> dissolve( int aBoard, BOARD_COMMIT& aCommit, PCB_GROUP& aGroup )
{
    SHAREDCOPPER::SelectionReleaseGroup( aBoard, &aGroup );
    std::vector<BOARD_ITEM*> members;

    for( EDA_ITEM* member : aGroup.GetItems() )
        members.push_back( static_cast<BOARD_ITEM*>( member ) );

    // (a group in a group: the outer one changes too)
    stageGroup( aCommit, aGroup.GetParentGroup() );
    aCommit.Remove( &aGroup );

    for( BOARD_ITEM* member : members )
        aCommit.Modify( member, nullptr, RECURSE_MODE::NO_RECURSE );

    aGroup.RemoveAll();
    return members;
}


json idsOf( const std::vector<BOARD_ITEM*>& aItems )
{
    json ids = json::array();

    for( const BOARD_ITEM* item : aItems )
        ids.push_back( utf8( item->m_Uuid.AsString() ) );

    return ids;
}


/// The design block a group is linked to, "library:block"
LIB_ID blockLink( const std::string& aId )
{
    const size_t colon = aId.find( ':' );

    if( colon == std::string::npos )
        return LIB_ID();

    return LIB_ID( wxString::FromUTF8( aId.substr( 0, colon ) ), wxString::FromUTF8( aId.substr( colon + 1 ) ) );
}

} // namespace


std::string SHAREDCOPPER::EditGroup( int aBoard, const std::string& aAction, const std::string& aKiidsJson,
                                     const std::string& aName )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errorText( "bad board handle" );

    json                     ids = json::parse( aKiidsJson, nullptr, false );
    std::vector<BOARD_ITEM*> items;
    std::vector<PCB_GROUP*>  groups;
    std::vector<BOARD_ITEM*> loose;
    std::vector<BOARD_ITEM*> select;
    std::string              notice;
    json                     r;

    if( !ids.is_array() )
        return errorText( "nothing selected" );

    for( const json& id : ids )
    {
        BOARD_ITEM* item = id.is_string() ? board->ResolveItem( KIID( wxString::FromUTF8( id.get<std::string>() ) ), true )
                                          : nullptr;

        if( !item )
            return errorText( "no item " + id.dump() );

        items.push_back( item );

        if( item->Type() == PCB_GROUP_T )
            groups.push_back( static_cast<PCB_GROUP*>( item ) );
    }

    const LIB_ID link = aAction == "block" ? blockLink( aName ) : LIB_ID();

    if( aAction == "block" && !link.IsValid() )
        return errorText( "no design block " + aName );

    // PCB_EDIT_FRAME::SaveSelectionAsDesignBlock(), once it is saved
    if( aAction == "block" && items.size() == 1 && groups.size() == 1 )
    {
        PCB_GROUP* group = groups.front();

        r = PushEdit(
                aBoard,
                [&]( BOARD_COMMIT& c )
                {
                    if( group->HasDesignBlockLink() )
                        return;

                    stageGroup( c, group );
                    group->SetDesignBlockLibId( link );
                },
                wxS( "Set Group Design Block Link" ) );

        select.push_back( group );
    }
    else if( aAction == "group" || aAction == "block" )
    {
        for( BOARD_ITEM* item : items )
        {
            if( canGroup( *item, notice ) )
                loose.push_back( item );
        }

        if( loose.size() < ( aAction == "block" ? 1 : 2 ) )
            return errorText( notice.empty() ? "Select two or more items to group." : notice );

        PCB_GROUP* group = InFootprintEditor( loose.front() ) ? new PCB_GROUP( board->GetFirstFootprint() )
                                                              : new PCB_GROUP( board );
        group->SetName( link.IsValid() ? link.GetUniStringLibItemName() : wxString::FromUTF8( aName ) );
        group->SetDesignBlockLibId( link );

        for( BOARD_ITEM* item : loose )
        {
            if( item->IsLocked() )
                group->SetLocked( true );
        }

        r = PushEdit(
                aBoard,
                [&]( BOARD_COMMIT& c )
                {
                    for( BOARD_ITEM* item : loose )
                    {
                        stageGroup( c, item->GetParentGroup() );
                        c.Modify( item );
                        group->AddItem( item );
                    }

                    c.Add( group );
                },
                wxS( "Group Items" ) );

        select.push_back( group );
    }
    else if( aAction == "ungroup" )
    {
        if( groups.empty() )
            return errorText( "Select a group to ungroup." );

        r = PushEdit(
                aBoard,
                [&]( BOARD_COMMIT& c )
                {
                    for( PCB_GROUP* group : groups )
                    {
                        for( BOARD_ITEM* member : dissolve( aBoard, c, *group ) )
                            select.push_back( member );
                    }
                },
                wxS( "Ungroup Items" ) );
    }
    else if( aAction == "add" )
    {
        if( groups.size() == 1 )
        {
            for( BOARD_ITEM* item : items )
            {
                if( item != groups.front() && item->GetParentGroup() != groups.front() && canGroup( *item, notice ) )
                    loose.push_back( item );
            }
        }

        if( loose.empty() )
            return errorText( notice.empty() ? "Select one group, and the items to add to it." : notice );

        r = PushEdit(
                aBoard,
                [&]( BOARD_COMMIT& c )
                {
                    stageGroup( c, groups.front() );

                    for( BOARD_ITEM* item : loose )
                    {
                        stageGroup( c, item->GetParentGroup() );
                        c.Modify( item );
                        groups.front()->AddItem( item );
                    }
                },
                wxS( "Add Items to Group" ) );

        select.push_back( groups.front() );
    }
    else if( aAction == "remove" )
    {
        std::map<PCB_GROUP*, std::vector<BOARD_ITEM*>> leaving;

        for( BOARD_ITEM* item : items )
        {
            // (a generator's members are its own)
            if( PCB_GROUP* group = dynamic_cast<PCB_GROUP*>( item->GetParentGroup() );
                group && group->Type() == PCB_GROUP_T )
            {
                leaving[group].push_back( item );
                select.push_back( item );
            }
        }

        if( leaving.empty() )
            return errorText( "Nothing selected is in a group." );

        r = PushEdit(
                aBoard,
                [&]( BOARD_COMMIT& c )
                {
                    for( const auto& [group, members] : leaving )
                    {
                        if( members.size() >= group->GetItems().size() )
                        {
                            dissolve( aBoard, c, *group );
                            continue;
                        }

                        stageGroup( c, group );

                        for( BOARD_ITEM* item : members )
                        {
                            c.Modify( item );
                            group->RemoveItem( item );
                        }
                    }
                },
                wxS( "Remove Group Items" ) );
    }
    else
    {
        return errorText( "unknown action " + aAction );
    }

    r["kiids"] = idsOf( select );

    if( !notice.empty() )
        r["notice"] = notice;

    return r.dump();
}
