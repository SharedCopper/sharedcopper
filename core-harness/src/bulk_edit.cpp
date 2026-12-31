/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's bulk edits without a frame (bulk_edit.h): the dialogs' own logic with their controls as a
 * request. Derived from KiCad sources (dialogs/dialog_unused_pad_layers.cpp, dialogs/dialog_global_deletion.cpp,
 * tools/global_edit_tool.cpp; Copyright The KiCad Developers, GPL-3.0-or-later).
 *
 * Unlike pcbnew's, an edit takes only the items that it changes, so that it doesn't hold back other people's edits of
 * the rest; Global Deletions deletes text also when graphics are chosen (the dialog forgets it then); and one switch
 * says whether locked items go, of every kind.
 *
 * Embed 3D Models (PCB_CONTROL::CollectAndEmbed3DModels()) gets the files from the page, which fetches them, and gives
 * two different files of one name two names, where pcbnew takes the first one for both.
 */

#include "base64.h"
#include "bulk_edit.h"
#include "capture.h"
#include "collab.h"
#include "embedded_piece.h"
#include "harness.h"
#include "viewer.h"

#include <board.h>
#include <board_commit.h>
#include <embedded_files.h>
#include <footprint.h>
#include <pad.h>
#include <pcb_generator.h>
#include <pcb_group.h>
#include <pcb_track.h>
#include <wildcards_and_files_ext.h>
#include <zone.h>

#include <nlohmann/json.hpp>

#include <functional>
#include <map>
#include <optional>
#include <set>
#include <vector>

using json = nlohmann::json;

namespace
{

json errJson( const std::string& aMessage )
{
    return json{ { "ok", false }, { "error", aMessage }, { "ops", json::array() } };
}


bool flagOf( const json& aObject, const char* aKey )
{
    return aObject.contains( aKey ) && aObject[aKey].is_boolean() && aObject[aKey].get<bool>();
}


/// The commit, unless it's a dry run or there is nothing to do; and the count
json finish( int aBoard, const json& aIn, size_t aCount, const wxString& aMessage,
             const std::function<void( BOARD_COMMIT& )>& aEdit )
{
    json result = { { "ok", true }, { "ops", json::array() } };

    if( aCount && !flagOf( aIn, "dryRun" ) )
        result = SHAREDCOPPER::PushEdit( aBoard, aEdit, aMessage );

    result["count"] = aCount;
    return result;
}


/// The item, its footprint, or a group they are in is among @a aIds
bool isAmong( BOARD_ITEM* aItem, const std::set<KIID>& aIds )
{
    if( aIds.contains( aItem->m_Uuid ) )
        return true;

    if( FOOTPRINT* footprint = aItem->GetParentFootprint(); footprint && footprint != aItem )
        return isAmong( footprint, aIds );

    for( EDA_GROUP* group = aItem->GetParentGroup(); group; group = group->AsEdaItem()->GetParentGroup() )
    {
        if( aIds.contains( group->AsEdaItem()->m_Uuid ) )
            return true;
    }

    return false;
}


/// DIALOG_UNUSED_PAD_LAYERS' viaHasPotentiallyUnusedLayers
bool canBeUnused( const BOARD& aBoard, const PCB_VIA& aVia )
{
    if( aVia.GetViaType() != VIATYPE::THROUGH )
    {
        const PCB_LAYER_ID start = aVia.Padstack().StartLayer();
        const PCB_LAYER_ID end = aVia.Padstack().EndLayer();

        if( start >= 0 && end >= 0 )
            return aBoard.LayerDepth( start, end ) > 1;
    }

    return aBoard.GetCopperLayerCount() > 2;
}

} // namespace


std::string SHAREDCOPPER::BoardEmbedModels( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   in = json::parse( aJson, nullptr, false );

    if( !board )
        return errJson( "bad board handle" ).dump();

    if( !in.is_object() )
        return errJson( "expected a JSON object" ).dump();

    const auto utf8 = []( const wxString& aText )
    {
        return std::string( aText.utf8_str() );
    };

    const wxString prefix = wxString( FILEEXT::KiCadUriPrefix ) + wxS( "://" );

    std::map<std::string, std::vector<FOOTPRINT*>> named;
    std::map<std::string, std::string>             taken; // embedded files' checksums, by name

    const auto take = [&]( EMBEDDED_FILES* aFiles )
    {
        for( const auto& [name, file] : aFiles->EmbeddedFileMap() )
        {
            if( file )
                taken.emplace( utf8( name ), file->data_hash );
        }
    };

    take( board->GetEmbeddedFiles() );

    for( FOOTPRINT* footprint : board->Footprints() )
    {
        // (a footprint's link means its own file of the name before the board's)
        take( footprint->GetEmbeddedFiles() );

        for( const FP_3DMODEL& model : footprint->Models() )
        {
            if( model.m_Filename.IsEmpty() || model.m_Filename.StartsWith( prefix ) )
                continue;

            std::vector<FOOTPRINT*>& users = named[utf8( model.m_Filename )];

            if( users.empty() || users.back() != footprint )
                users.push_back( footprint );
        }
    }

    if( flagOf( in, "dryRun" ) )
    {
        json models = json::array();

        for( const auto& [name, users] : named )
        {
            json ids = json::array();

            for( const FOOTPRINT* footprint : users )
                ids.push_back( utf8( footprint->m_Uuid.AsString() ) );

            models.push_back( { { "file", name }, { "footprints", ids } } );
        }

        return json{ { "ok", true }, { "ops", json::array() }, { "models", models } }.dump();
    }

    json                            changes = json::object();
    std::map<std::string, wxString> links;

    for( const json& model : in.value( "models", json::array() ) )
    {
        const std::string file = model.value( "file", "" );

        if( !named.contains( file ) )
            continue;

        std::vector<std::pair<wxFileName, json>> entries;

        for( const json& part : model.value( "parts", json::array() ) )
        {
            const std::string name = part.value( "name", "" );
            std::string       error;
            json              entry = EmbeddedEntry( name, Base64Decode( part.value( "data", "" ) ), &error );

            if( entry.is_null() )
                return errJson( error ).dump();

            entries.emplace_back( wxFileName( wxEmptyString, wxString::FromUTF8( name.c_str() ) ), std::move( entry ) );
        }

        if( entries.empty() )
            continue;

        // A name that is free, or has the same file: the same one for a VRML model and its STEP file
        std::vector<std::string> names;

        for( int number = 1; names.empty(); ++number )
        {
            for( const auto& [fn, entry] : entries )
            {
                wxFileName numbered( fn );

                if( number > 1 )
                    numbered.SetName( wxString::Format( wxS( "%s_%d" ), fn.GetName(), number ) );

                const std::string name = utf8( numbered.GetFullName() );
                const auto        there = taken.find( name );

                if( there != taken.end() && there->second != entry["checksum"].get<std::string>() )
                {
                    names.clear();
                    break;
                }

                names.push_back( name );
            }
        }

        for( size_t i = 0; i < names.size(); ++i )
        {
            taken[names[i]] = entries[i].second["checksum"].get<std::string>();

            if( !board->GetEmbeddedFiles()->HasFile( wxString::FromUTF8( names[i].c_str() ) ) )
                changes[( json::json_pointer( "/files" ) / names[i] ).to_string()] = std::move( entries[i].second );
        }

        links[file] = prefix + wxString::FromUTF8( names[0].c_str() );
    }

    json ops = json::array();

    if( !changes.empty() )
    {
        json request = { { "kiid", "board-embedded-files" }, { "changes", std::move( changes ) } };
        json set = json::parse( BoardProjectPieceSet( aBoard, request.dump() ) );

        if( !set.value( "ok", false ) )
            return errJson( set.value( "error", "" ) ).dump();

        ops = std::move( set["ops"] );
    }

    std::set<FOOTPRINT*> users;

    for( const auto& [file, link] : links )
        users.insert( named[file].begin(), named[file].end() );

    json result = finish( aBoard, in, users.size(), wxS( "Embed 3D Models" ),
                          [&]( BOARD_COMMIT& aCommit )
                          {
                              for( FOOTPRINT* footprint : users )
                              {
                                  aCommit.Modify( footprint );

                                  for( FP_3DMODEL& model : footprint->Models() )
                                  {
                                      if( auto it = links.find( utf8( model.m_Filename ) ); it != links.end() )
                                          model.m_Filename = it->second;
                                  }
                              }
                          } );

    for( json& op : result["ops"] )
        ops.push_back( std::move( op ) );

    result["ops"] = std::move( ops );
    return result.dump();
}


std::string SHAREDCOPPER::BoardRemoveUnusedPads( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   in = json::parse( aJson, nullptr, false );

    if( !board )
        return errJson( "bad board handle" ).dump();

    if( !in.is_object() )
        return errJson( "{pads, vias, keepOutside, restore, selected}" ).dump();

    const UNCONNECTED_LAYER_MODE mode = flagOf( in, "restore" ) ? UNCONNECTED_LAYER_MODE::KEEP_ALL
                                        : flagOf( in, "keepOutside" )
                                                ? UNCONNECTED_LAYER_MODE::REMOVE_EXCEPT_START_AND_END
                                                : UNCONNECTED_LAYER_MODE::REMOVE_ALL;

    std::optional<std::set<KIID>> selected;

    if( in.contains( "selected" ) && in["selected"].is_array() )
    {
        selected.emplace();

        for( const json& kiid : in["selected"] )
        {
            if( kiid.is_string() )
                selected->insert( KIID( wxString::FromUTF8( kiid.get<std::string>() ) ) );
        }
    }

    std::vector<PAD*>     pads;
    std::vector<PCB_VIA*> vias;

    if( flagOf( in, "pads" ) )
    {
        for( FOOTPRINT* footprint : board->Footprints() )
        {
            for( PAD* pad : footprint->Pads() )
            {
                if( pad->GetAttribute() == PAD_ATTRIB::PTH && pad->GetUnconnectedLayerMode() != mode
                    && ( !selected || isAmong( pad, *selected ) ) )
                {
                    pads.push_back( pad );
                }
            }
        }
    }

    if( flagOf( in, "vias" ) )
    {
        for( PCB_TRACK* track : board->Tracks() )
        {
            if( track->Type() != PCB_VIA_T )
                continue;

            PCB_VIA* via = static_cast<PCB_VIA*>( track );

            if( canBeUnused( *board, *via ) && via->Padstack().UnconnectedLayerMode() != mode
                && ( !selected || isAmong( via, *selected ) ) )
            {
                vias.push_back( via );
            }
        }
    }

    return finish( aBoard, in, pads.size() + vias.size(), wxS( "Remove Unused Pads" ),
                   [&]( BOARD_COMMIT& aCommit )
                   {
                       for( PAD* pad : pads )
                       {
                           aCommit.Modify( pad );
                           pad->SetUnconnectedLayerMode( mode );
                       }

                       for( PCB_VIA* via : vias )
                       {
                           aCommit.Modify( via );
                           via->Padstack().SetUnconnectedLayerMode( mode );
                       }
                   } )
            .dump();
}


std::string SHAREDCOPPER::BoardSwapLayers( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   in = json::parse( aJson, nullptr, false );

    if( !board )
        return errJson( "bad board handle" ).dump();

    if( !in.is_object() || !in.contains( "layers" ) || !in["layers"].is_array() )
        return errJson( "{layers: [[from, to], ...]}" ).dump();

    std::map<PCB_LAYER_ID, PCB_LAYER_ID> to;

    for( const json& pair : in["layers"] )
    {
        if( !pair.is_array() || pair.size() != 2 || !pair[0].is_number_integer() || !pair[1].is_number_integer() )
            return errJson( "{layers: [[from, to], ...]}" ).dump();

        const int a = pair[0].get<int>();
        const int b = pair[1].get<int>();

        for( int layer : { a, b } )
        {
            if( !IsCopperLayer( layer ) || !board->IsLayerEnabled( ToLAYER_ID( layer ) ) )
                return errJson( "Layer is not a copper layer of this board." ).dump();
        }

        to[ToLAYER_ID( a )] = ToLAYER_ID( b );
    }

    const auto map = [&]( PCB_LAYER_ID aLayer )
    {
        auto it = to.find( aLayer );
        return it == to.end() ? aLayer : it->second;
    };

    const auto mapped = [&]( const BOARD_ITEM* aItem )
    {
        LSET layers;

        for( PCB_LAYER_ID layer : aItem->GetLayerSet() )
            layers.set( map( layer ) );

        return layers;
    };

    std::vector<PCB_VIA*>    vias;
    std::vector<BOARD_ITEM*> items;

    const auto take = [&]( BOARD_ITEM* aItem )
    {
        if( mapped( aItem ) != aItem->GetLayerSet() )
            items.push_back( aItem );
    };

    for( PCB_TRACK* track : board->Tracks() )
    {
        // (A generator's own come with it)
        if( dynamic_cast<PCB_GENERATOR*>( track->GetParentGroup() ) )
            continue;

        if( track->Type() != PCB_VIA_T )
        {
            take( track );
            continue;
        }

        PCB_VIA*     via = static_cast<PCB_VIA*>( track );
        PCB_LAYER_ID top, bottom;
        via->LayerPair( &top, &bottom );

        if( via->GetViaType() != VIATYPE::THROUGH && ( map( top ) != top || map( bottom ) != bottom ) )
            vias.push_back( via );
    }

    for( PCB_GENERATOR* generator : board->Generators() )
        take( generator );

    for( ZONE* zone : board->Zones() )
        take( zone );

    for( BOARD_ITEM* drawing : board->Drawings() )
        take( drawing );

    return finish( aBoard, in, vias.size() + items.size(), wxS( "Swap Layers" ),
                   [&]( BOARD_COMMIT& aCommit )
                   {
                       for( PCB_VIA* via : vias )
                       {
                           PCB_LAYER_ID top, bottom;
                           via->LayerPair( &top, &bottom );
                           aCommit.Modify( via );
                           via->SetLayerPair( map( top ), map( bottom ) );
                       }

                       for( BOARD_ITEM* item : items )
                       {
                           aCommit.Modify( item, nullptr, RECURSE_MODE::RECURSE );
                           item->SetLayerSet( mapped( item ) );
                       }
                   } )
            .dump();
}


std::string SHAREDCOPPER::BoardGlobalDeletions( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   in = json::parse( aJson, nullptr, false );

    if( !board )
        return errJson( "bad board handle" ).dump();

    const bool everything = in.is_object() && flagOf( in, "everything" );

    if( !in.is_object() || ( !everything && ( !in.contains( "what" ) || !in["what"].is_array() ) ) )
        return errJson( "{what: [...], everything, locked, layer}" ).dump();

    std::set<std::string> what;

    if( !everything )
    {
        for( const json& kind : in["what"] )
        {
            if( kind.is_string() )
                what.insert( kind.get<std::string>() );
        }
    }

    LSET layers = LSET().set();

    if( in.contains( "layer" ) && in["layer"].is_number_integer() )
    {
        const int layer = in["layer"].get<int>();

        if( layer < 0 || layer >= PCB_LAYER_ID_COUNT || !board->IsLayerEnabled( ToLAYER_ID( layer ) ) )
            return errJson( "Layer is not on this board." ).dump();

        layers = LSET( { ToLAYER_ID( layer ) } );
    }

    const bool               locked = flagOf( in, "locked" );
    std::vector<BOARD_ITEM*> going;
    std::set<EDA_ITEM*>      goes;
    size_t                   left = 0;

    const auto add = [&]( BOARD_ITEM* aItem )
    {
        going.push_back( aItem );
        goes.insert( aItem );
    };

    const auto take = [&]( BOARD_ITEM* aItem, bool aWanted )
    {
        if( !( everything || aWanted ) || !( aItem->GetLayerSet() & layers ).any() )
            return;

        if( aItem->IsLocked() && !locked )
            left++;
        else
            add( aItem );
    };

    for( ZONE* zone : board->Zones() )
        take( zone, what.contains( zone->IsTeardropArea() ? "teardrops" : "zones" ) );

    for( BOARD_ITEM* item : board->Drawings() )
    {
        // (As in pcbnew, graphics on copper stay: they connect, or are an antenna)
        if( item->Type() == PCB_SHAPE_T )
        {
            take( item, what.contains( item->IsOnLayer( Edge_Cuts ) ? "outline" : "graphics" )
                                && !IsCopperLayer( item->GetLayer() ) );
        }
        else
        {
            take( item, what.contains( "text" ) && ( item->Type() == PCB_TEXT_T || item->Type() == PCB_TEXTBOX_T ) );
        }
    }

    for( FOOTPRINT* footprint : board->Footprints() )
        take( footprint, what.contains( "footprints" ) );

    for( PCB_TRACK* track : board->Tracks() )
        take( track, what.contains( track->Type() == PCB_VIA_T ? "vias" : "tracks" ) );

    const size_t count = going.size();

    // Groups and generators that have nothing left go too, the inner ones first
    const auto emptied = [&]( EDA_GROUP* aGroup )
    {
        if( aGroup->GetItems().empty() || goes.contains( aGroup->AsEdaItem() ) )
            return false;

        for( EDA_ITEM* member : aGroup->GetItems() )
        {
            if( !goes.contains( member ) )
                return false;
        }

        return true;
    };

    for( bool more = true; more; )
    {
        more = false;

        for( PCB_GROUP* group : board->Groups() )
        {
            if( emptied( group ) )
            {
                add( group );
                more = true;
            }
        }

        for( PCB_GENERATOR* generator : board->Generators() )
        {
            if( emptied( generator ) )
            {
                add( generator );
                more = true;
            }
        }
    }

    json result = finish( aBoard, in, count, wxS( "Global Deletions" ),
                          [&]( BOARD_COMMIT& aCommit )
                          {
                              for( BOARD_ITEM* item : going )
                                  aCommit.Remove( item );
                          } );
    result["left"] = left;
    return result.dump();
}
