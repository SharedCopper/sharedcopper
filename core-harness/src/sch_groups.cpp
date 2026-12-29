/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper groups on a sheet (see sch_groups.h). Derived from KiCad sources (common/tool/group_tool.cpp,
 * eeschema/tools/sch_group_tool.cpp; Copyright The KiCad Developers, GPL-3.0-or-later).
 *
 * Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sch_groups.h"
#include "sch_collab.h"
#include "sch_selection.h"
#include "schematic.h"

#include <lib_id.h>
#include <sch_commit.h>
#include <sch_group.h>
#include <sch_screen.h>
#include <sch_sheet_path.h>
#include <schematic.h>

#include <nlohmann/json.hpp>

#include <functional>
#include <map>
#include <memory>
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


/// SCH_GROUP_TOOL::canGroupItem(), with its messages
bool canGroup( const SCH_ITEM& aItem, std::string& aNotice )
{
    if( aItem.GetParent() && aItem.GetParent()->Type() != SCH_SCREEN_T )
    {
        aNotice = "Child items cannot be grouped separately from their parent item.";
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
void stageGroup( SCH_COMMIT& aCommit, EDA_GROUP* aGroup, SCH_SCREEN* aScreen )
{
    if( aGroup )
        aCommit.Modify( aGroup->AsEdaItem(), aScreen, RECURSE_MODE::NO_RECURSE );
}


/// Take a group apart; what was in it
std::vector<SCH_ITEM*> dissolve( int aSch, SCH_COMMIT& aCommit, SCH_GROUP& aGroup, SCH_SCREEN* aScreen )
{
    SHAREDCOPPER::SchSelectionReleaseGroup( aSch, &aGroup );
    std::vector<SCH_ITEM*> members;

    for( EDA_ITEM* member : aGroup.GetItems() )
        members.push_back( static_cast<SCH_ITEM*>( member ) );

    // (a group in a group: the outer one changes too)
    stageGroup( aCommit, aGroup.GetParentGroup(), aScreen );
    aCommit.Remove( &aGroup, aScreen );
    aGroup.RemoveAll();
    return members;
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


std::string SHAREDCOPPER::SchEditGroup( int aSch, const std::string& aAction, const std::string& aKiidsJson,
                                        const std::string& aName )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorText( "bad schematic handle" );

    SCH_SCREEN*             screen = sch->CurrentSheet().LastScreen();
    json                    ids = json::parse( aKiidsJson, nullptr, false );
    std::vector<SCH_ITEM*>  items;
    std::vector<SCH_GROUP*> groups;
    std::vector<SCH_ITEM*>  loose;
    std::vector<SCH_ITEM*>  select;
    std::string             notice;
    json                    ops;

    if( !ids.is_array() )
        return errorText( "nothing selected" );

    for( const json& id : ids )
    {
        SCH_ITEM* item = id.is_string()
                                 ? sch->CurrentSheet().ResolveItem( KIID( wxString::FromUTF8( id.get<std::string>() ) ) )
                                 : nullptr;

        if( !item )
            return errorText( "no item " + id.dump() + " on this sheet" );

        items.push_back( item );

        if( item->Type() == SCH_GROUP_T )
            groups.push_back( static_cast<SCH_GROUP*>( item ) );
    }

    // (The members aren't staged: KiCad does it for its undo list, and nothing of theirs changes)
    auto push = [&]( const wxString& aMessage, const std::function<void( SCH_COMMIT& )>& aEdit )
    {
        std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
        aEdit( *commit );
        ops = SchPushCaptured( aSch, *commit, aMessage );
    };

    const LIB_ID link = aAction == "block" ? blockLink( aName ) : LIB_ID();

    if( aAction == "block" && !link.IsValid() )
        return errorText( "no design block " + aName );

    // SCH_EDIT_FRAME::SaveSelectionAsDesignBlock(), once it is saved
    if( aAction == "block" && items.size() == 1 && groups.size() == 1 )
    {
        SCH_GROUP* group = groups.front();

        push( wxS( "Set Group Design Block Link" ),
              [&]( SCH_COMMIT& c )
              {
                  if( group->HasDesignBlockLink() )
                      return;

                  stageGroup( c, group, screen );
                  group->SetDesignBlockLibId( link );
              } );

        select.push_back( group );
    }
    else if( aAction == "group" || aAction == "block" )
    {
        for( SCH_ITEM* item : items )
        {
            if( canGroup( *item, notice ) )
                loose.push_back( item );
        }

        if( loose.size() < ( aAction == "block" ? 1 : 2 ) )
            return errorText( notice.empty() ? "Select two or more items to group." : notice );

        SCH_GROUP* group = new SCH_GROUP( screen );
        group->SetName( link.IsValid() ? link.GetUniStringLibItemName() : wxString::FromUTF8( aName ) );
        group->SetDesignBlockLibId( link );

        push( wxS( "Group Items" ),
              [&]( SCH_COMMIT& c )
              {
                  for( SCH_ITEM* item : loose )
                  {
                      stageGroup( c, item->GetParentGroup(), screen );
                      group->AddItem( item );
                  }

                  c.Add( group, screen );
              } );

        select.push_back( group );
    }
    else if( aAction == "ungroup" )
    {
        if( groups.empty() )
            return errorText( "Select a group to ungroup." );

        push( wxS( "Ungroup Items" ),
              [&]( SCH_COMMIT& c )
              {
                  for( SCH_GROUP* group : groups )
                  {
                      for( SCH_ITEM* member : dissolve( aSch, c, *group, screen ) )
                          select.push_back( member );
                  }
              } );
    }
    else if( aAction == "add" )
    {
        if( groups.size() == 1 )
        {
            for( SCH_ITEM* item : items )
            {
                if( item != groups.front() && item->GetParentGroup() != groups.front() && canGroup( *item, notice ) )
                    loose.push_back( item );
            }
        }

        if( loose.empty() )
            return errorText( notice.empty() ? "Select one group, and the items to add to it." : notice );

        push( wxS( "Add Items to Group" ),
              [&]( SCH_COMMIT& c )
              {
                  stageGroup( c, groups.front(), screen );

                  for( SCH_ITEM* item : loose )
                  {
                      stageGroup( c, item->GetParentGroup(), screen );
                      groups.front()->AddItem( item );
                  }
              } );

        select.push_back( groups.front() );
    }
    else if( aAction == "remove" )
    {
        std::map<SCH_GROUP*, std::vector<SCH_ITEM*>> leaving;

        for( SCH_ITEM* item : items )
        {
            if( SCH_GROUP* group = dynamic_cast<SCH_GROUP*>( item->GetParentGroup() ) )
            {
                leaving[group].push_back( item );
                select.push_back( item );
            }
        }

        if( leaving.empty() )
            return errorText( "Nothing selected is in a group." );

        push( wxS( "Remove Group Items" ),
              [&]( SCH_COMMIT& c )
              {
                  for( const auto& [group, members] : leaving )
                  {
                      if( members.size() >= group->GetItems().size() )
                      {
                          dissolve( aSch, c, *group, screen );
                          continue;
                      }

                      stageGroup( c, group, screen );

                      for( SCH_ITEM* item : members )
                          group->RemoveItem( item );
                  }
              } );
    }
    else
    {
        return errorText( "unknown action " + aAction );
    }

    json kiids = json::array();

    for( const SCH_ITEM* item : select )
        kiids.push_back( utf8( item->m_Uuid.AsString() ) );

    json r = { { "ok", true }, { "ops", ops }, { "kiids", kiids } };

    if( !notice.empty() )
        r["notice"] = notice;

    return r.dump();
}
