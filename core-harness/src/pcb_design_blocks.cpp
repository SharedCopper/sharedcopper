/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper design blocks on a board (see pcb_design_blocks.h). Derived from KiCad sources
 * (pcbnew/pcb_design_block_utils.cpp, pcbnew/tools/pcb_control.cpp; Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "pcb_design_blocks.h"
#include "basics.h"
#include "capture.h"
#include "collab.h"
#include "design_blocks.h"
#include "harness.h"

#include <board.h>
#include <board_commit.h>
#include <board_connected_item.h>
#include <board_design_settings.h>
#include <footprint.h>
#include <geometry/shape_poly_set.h>
#include <kicad_clipboard.h>
#include <netinfo.h>
#include <pad.h>
#include <pcb_generator.h>
#include <pcb_group.h>
#include <pcb_track.h>
#include <tools/repeat_layout.h>
#include <zone.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <map>
#include <memory>
#include <set>
#include <unordered_set>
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
    return json{ { "ok", false }, { "error", aWhy } }.dump();
}


/// A board file's text, as KiCad writes the clipboard's: a whole .kicad_pcb
std::string boardText( BOARD& aBoard )
{
    wxString     text;
    CLIPBOARD_IO io;
    io.SetBoard( &aBoard );
    io.SetWriter( [&]( const wxString& aData ) { text = aData; } );
    io.SaveBoard( wxEmptyString, aBoard );
    return utf8( text );
}


/// The items of a selection on a board of their own (saveSelectionToDesignBlock())
std::unique_ptr<BOARD> boardOf( BOARD& aSource, const std::vector<BOARD_ITEM*>& aItems )
{
    auto board = std::make_unique<BOARD>();
    board->SetDesignSettings( aSource.GetDesignSettings() );
    board->SetProject( aSource.GetProject(), true );
    board->SynchronizeProperties();

    // Layer names live on the BOARD, not in the design settings, so copy them over
    for( PCB_LAYER_ID layer : aSource.GetEnabledLayers().Seq() )
        board->SetLayerName( layer, aSource.GetLayerName( layer ) );

    auto takeNet = [&]( BOARD_ITEM* aItem )
    {
        BOARD_CONNECTED_ITEM* item = dynamic_cast<BOARD_CONNECTED_ITEM*>( aItem );

        if( !item || !item->GetNet() )
            return;

        const wxString name = item->GetNet()->GetNetname();
        NETINFO_ITEM*  net = board->FindNet( name );

        if( !net )
        {
            net = new NETINFO_ITEM( board.get(), name );
            board->Add( net );
        }

        item->SetNet( net );
    };

    for( BOARD_ITEM* item : aItems )
    {
        // A group or a generator comes with copies of its members
        if( item->Type() == PCB_GROUP_T || item->Type() == PCB_GENERATOR_T )
        {
            PCB_GROUP* copy = item->Type() == PCB_GENERATOR_T ? static_cast<PCB_GENERATOR*>( item )->DeepClone()
                                                              : static_cast<PCB_GROUP*>( item )->DeepClone();
            copy->SetParentGroup( nullptr );
            board->Add( copy, ADD_MODE::APPEND, false );

            copy->RunOnChildren(
                    [&]( BOARD_ITEM* aChild )
                    {
                        board->Add( aChild, ADD_MODE::APPEND, false );

                        if( aChild->Type() == PCB_FOOTPRINT_T )
                            aChild->RunOnChildren( takeNet, RECURSE_MODE::NO_RECURSE );
                        else
                            takeNet( aChild );
                    },
                    RECURSE_MODE::RECURSE );
            continue;
        }

        BOARD_ITEM* copy = static_cast<BOARD_ITEM*>( item->Clone() );
        copy->SetParentGroup( nullptr );
        board->Add( copy, ADD_MODE::APPEND, false );

        if( copy->Type() == PCB_FOOTPRINT_T )
            copy->RunOnChildren( takeNet, RECURSE_MODE::NO_RECURSE );
        else
            takeNet( copy );
    }

    return board;
}


/// One of the preview's layers, as flat [x, y, …] outlines (nm), a hole cut into its outline
json polysJson( SHAPE_POLY_SET& aPolys )
{
    json out = json::array();
    aPolys.Simplify();
    aPolys.Fracture();

    for( int o = 0; o < aPolys.OutlineCount(); o++ )
    {
        const SHAPE_LINE_CHAIN& chain = aPolys.COutline( o );
        json                    pts = json::array();

        for( int i = 0; i < chain.PointCount(); i++ )
        {
            pts.push_back( chain.CPoint( i ).x );
            pts.push_back( chain.CPoint( i ).y );
        }

        out.push_back( std::move( pts ) );
    }

    return out;
}

} // namespace


std::string SHAREDCOPPER::BoardBlockText( int aBoard, const std::string& aKiidsJson )
{
    BOARD* board = GetBoard( aBoard );
    json   ids = json::parse( aKiidsJson, nullptr, false );

    if( !board || board->IsFootprintHolder() )
        return errorText( "bad board handle" );

    if( !ids.is_array() )
        return errorText( "Please select some items to save as a design block." );

    json r = { { "ok", true } };

    try
    {
        if( ids.empty() )
        {
            r["text"] = boardText( *board );
            r["count"] = board->GetItemSet().size();
            return r.dump();
        }

        std::vector<BOARD_ITEM*> items;

        for( const json& id : ids )
        {
            BOARD_ITEM* item =
                    id.is_string() ? board->ResolveItem( KIID( wxString::FromUTF8( id.get<std::string>() ) ), true )
                                   : nullptr;

            if( !item )
                return errorText( "no item " + id.dump() );

            // (a footprint's text is saved with its footprint)
            if( FOOTPRINT* parent = item->GetParentFootprint() )
                item = parent;

            if( std::find( items.begin(), items.end(), item ) == items.end() )
                items.push_back( item );
        }

        // A single group is the block: its members are saved, without the group. Not recursive: of a group of
        // groups, the inner ones are probably meant to be saved.
        if( items.size() == 1 && items.front()->Type() == PCB_GROUP_T )
        {
            PCB_GROUP* group = static_cast<PCB_GROUP*>( items.front() );
            items.clear();

            for( EDA_ITEM* member : group->GetItems() )
                items.push_back( static_cast<BOARD_ITEM*>( member ) );

            DescribeBlockGroup( *group, &r );
        }

        // What is in a group that is saved too comes with the group
        const std::vector<BOARD_ITEM*> all = items;

        std::erase_if( items,
                       [&]( BOARD_ITEM* aItem )
                       {
                           for( EDA_GROUP* g = aItem->GetParentGroup(); g; g = g->AsEdaItem()->GetParentGroup() )
                           {
                               if( std::find( all.begin(), all.end(), g->AsEdaItem() ) != all.end() )
                                   return true;
                           }

                           return false;
                       } );

        std::unique_ptr<BOARD> block = boardOf( *board, items );
        r["text"] = boardText( *block );
        r["count"] = items.size();
    }
    catch( const IO_ERROR& e )
    {
        return errorText( utf8( e.What() ) );
    }

    return r.dump();
}


namespace
{

/// The board in a board file's text, or null
std::unique_ptr<BOARD> readBoard( const std::string& aText )
{
    CLIPBOARD_IO io;
    io.SetReader( [&]() { return wxString::FromUTF8( aText ); } );
    std::unique_ptr<BOARD_ITEM> parsed( io.Parse() );

    if( !parsed || parsed->Type() != PCB_T )
        return nullptr;

    return std::unique_ptr<BOARD>( static_cast<BOARD*>( parsed.release() ) );
}


/// What a board looks like, as FootprintPreview()
json previewOf( BOARD& board )
{
    const int maxError = 10000; // 10 µm: plenty for a preview

    struct LAYER_CLASS
    {
        const char* name;
        LSET        layers;
    };

    const LAYER_CLASS classes[] = { { "back", LSET( { B_Cu } ) },
                                    { "inner", LSET::InternalCuMask() },
                                    { "copper", LSET( { F_Cu } ) },
                                    { "fab", LSET( { F_Fab } ) },
                                    { "courtyard", LSET( { F_CrtYd } ) },
                                    { "silk", LSET( { F_SilkS } ) },
                                    { "edge", LSET( { Edge_Cuts } ) } };
    json              layers = json::object();
    const LSET        enabled = board.GetEnabledLayers();

    for( const LAYER_CLASS& lc : classes )
    {
        SHAPE_POLY_SET polys;

        for( PCB_LAYER_ID layer : LSET( lc.layers & enabled ).Seq() )
        {
            auto add = [&]( BOARD_ITEM* aItem )
            {
                if( aItem->Type() != PCB_REFERENCE_IMAGE_T && aItem->IsOnLayer( layer ) )
                    aItem->TransformShapeToPolygon( polys, layer, 0, maxError, ERROR_INSIDE );
            };

            for( FOOTPRINT* footprint : board.Footprints() )
            {
                for( PAD* pad : footprint->Pads() )
                    add( pad );

                for( BOARD_ITEM* item : footprint->GraphicalItems() )
                    add( item );
            }

            for( PCB_TRACK* track : board.Tracks() )
                add( track );

            for( BOARD_ITEM* item : board.Drawings() )
                add( item );

            for( ZONE* zone : board.Zones() )
            {
                if( zone->GetIsRuleArea() || !zone->IsOnLayer( layer ) )
                    continue;

                // (one that was never filled shows the area it would fill)
                if( zone->HasFilledPolysForLayer( layer ) )
                    polys.Append( *zone->GetFilledPolysList( layer ) );
                else
                    polys.Append( *zone->Outline() );
            }
        }

        layers[lc.name] = polysJson( polys );
    }

    BOX2I box;

    for( BOARD_ITEM* item : board.GetItemSet() )
    {
        if( item->Type() == PCB_FOOTPRINT_T )
            box.Merge( static_cast<FOOTPRINT*>( item )->GetBoundingBox( false ) );
        else if( item->Type() != PCB_NETINFO_T && item->Type() != PCB_MARKER_T && item->Type() != PCB_CONSTRAINT_T )
            box.Merge( item->GetBoundingBox() );
    }

    return json{ { "ok", true },
                 { "bbox", { box.GetX(), box.GetY(), box.GetWidth(), box.GetHeight() } },
                 { "layers", layers },
                 { "footprints", board.Footprints().size() },
                 { "copperLayers", board.GetCopperLayerCount() } };
}

} // namespace


std::string SHAREDCOPPER::BoardBlockPreview( int aSch, const std::string& aRefJson )
{
    DESIGN_BLOCK_REF ref;
    std::string      text, err;

    if( !ParseDesignBlockRef( json::parse( aRefJson, nullptr, false ), &ref ) )
        return errorText( "no design block" );

    if( !DesignBlockText( aSch, ref, "kicad_pcb", &text, &err ) )
        return errorText( err );

    std::unique_ptr<BOARD> board = readBoard( text );
    return board ? previewOf( *board ).dump() : errorText( "The layout of '" + ref.name + "' can't be read." );
}


std::string SHAREDCOPPER::BoardAppendPreview( int aBoard, const std::string& aText )
{
    BOARD*                 board = GetBoard( aBoard );
    std::unique_ptr<BOARD> other = readBoard( aText );

    if( !board || board->IsFootprintHolder() )
        return errorText( "bad board handle" );

    if( !other )
        return errorText( "This board can't be read." );

    json               r = previewOf( *other );
    std::set<wxString> references, both;

    for( const FOOTPRINT* footprint : board->Footprints() )
        references.insert( footprint->GetReference() );

    for( const FOOTPRINT* footprint : other->Footprints() )
    {
        // (a logo's or a mounting hole's "REF**" says nothing)
        const wxString& ref = footprint->GetReference();

        if( !ref.IsEmpty() && wxIsdigit( ref.Last() ) && references.count( ref ) )
            both.insert( ref );
    }

    r["sameReferences"] = json::array();

    for( const wxString& ref : both )
        r["sameReferences"].push_back( utf8( ref ) );

    r["copperLayersHere"] = board->GetCopperLayerCount();
    r["items"] = other->GetItemSet().size();
    return r.dump();
}


std::string SHAREDCOPPER::EditAppendDrag( int aBoard, const std::string& aText, const std::string& aJson, double aX,
                                          double aY )
{
    const json  in = json::parse( aJson, nullptr, false );
    BLOCK_PLACE place;

    if( !in.is_object() )
        return errorText( "no board to append" );

    place.board = true;
    place.ref.name = in.value( "name", "" );
    place.group = in.value( "group", false );

    return EditPlaceDrag( aBoard,
                          [&]()
                          {
                              return EditPasteBlock( aBoard, aText, aX, aY, place );
                          } );
}


std::string SHAREDCOPPER::EditBlockDrag( int aBoard, int aSch, const std::string& aJson, double aX, double aY )
{
    const json  in = json::parse( aJson, nullptr, false );
    BLOCK_PLACE block;
    std::string text, err;

    if( !ParseDesignBlockRef( in, &block.ref ) )
        return errorText( "no design block" );

    if( !DesignBlockText( aSch, block.ref, "kicad_pcb", &text, &err ) )
        return errorText( err );

    block.group = in.value( "group", false );

    return EditPlaceDrag( aBoard,
                          [&]()
                          {
                              return EditPasteBlock( aBoard, text, aX, aY, block );
                          } );
}

namespace
{

/// The items of a block's layout, taken out of its board: @a aBoard is their parent, but they are not on it.
class BLOCK_ITEMS
{
public:
    /// A net of the block that the board has too is the board's, unless its name is automatic ("Net-(R1-Pad1)"): then
    /// it is another part's. The others are the block's own.
    BLOCK_ITEMS( BOARD& aBoard, BOARD& aBlock )
    {
        std::map<NETINFO_ITEM*, NETINFO_ITEM*> nets;
        int                                    code = 0;

        for( NETINFO_ITEM* net : aBoard.GetNetInfo() )
            code = std::max( code, net->GetNetCode() );

        for( NETINFO_ITEM* net : aBlock.GetNetInfo() )
        {
            const wxString& name = net->GetNetname();
            NETINFO_ITEM*   there = net->GetNetCode() <= 0 ? aBoard.FindNet( NETINFO_LIST::UNCONNECTED ) : nullptr;

            if( !there && !name.StartsWith( wxS( "Net-(" ) ) && !name.StartsWith( wxS( "unconnected-" ) ) )
                there = aBoard.FindNet( name );

            if( !there )
            {
                m_nets.push_back( std::make_unique<NETINFO_ITEM>( &aBoard, name, ++code ) );
                there = m_nets.back().get();
            }

            nets[net] = there;
        }

        for( BOARD_CONNECTED_ITEM* item : aBlock.AllConnectedItems() )
        {
            auto it = nets.find( item->GetNet() );
            item->SetNet( it != nets.end() ? it->second : aBoard.FindNet( NETINFO_LIST::UNCONNECTED ) );
        }

        for( BOARD_ITEM* item : aBlock.GetItemSet() )
        {
            if( item->Type() != PCB_MARKER_T && item->Type() != PCB_CONSTRAINT_T )
                m_items.push_back( item );
        }

        aBlock.RemoveAll();
        aBlock.RemoveAll( { PCB_POINT_T } ); // (not among its defaults)

        // The block may be on the board already
        std::set<BOARD_ITEM*> done;

        auto rename = [&]( BOARD_ITEM* aItem )
        {
            if( done.insert( aItem ).second )
                aItem->ResetUuidDirect();
        };

        for( BOARD_ITEM* item : m_items )
        {
            item->SetParent( &aBoard );
            rename( item );
            item->RunOnChildren( rename, RECURSE_MODE::RECURSE );
        }

        SHAREDCOPPER::PruneItemLayers( aBoard, m_items );
    }

    ~BLOCK_ITEMS()
    {
        for( BOARD_ITEM* item : m_items )
        {
            if( EDA_GROUP* group = dynamic_cast<EDA_GROUP*>( item ) )
                group->RemoveAll();
        }

        for( BOARD_ITEM* item : m_items )
            delete item;
    }

    std::unordered_set<EDA_ITEM*> Items() const { return { m_items.begin(), m_items.end() }; }

    std::unordered_set<NETINFO_ITEM*> OwnNets() const
    {
        std::unordered_set<NETINFO_ITEM*> nets;

        for( const std::unique_ptr<NETINFO_ITEM>& net : m_nets )
            nets.insert( net.get() );

        return nets;
    }

private:
    std::vector<BOARD_ITEM*>                   m_items;
    std::vector<std::unique_ptr<NETINFO_ITEM>> m_nets;
};


/// Something in the group, or the group, is locked
bool hasLocked( PCB_GROUP& aGroup )
{
    bool locked = aGroup.IsLocked();

    aGroup.RunOnChildren(
            [&]( BOARD_ITEM* aItem )
            {
                locked |= aItem->IsLocked();
            },
            RECURSE_MODE::RECURSE );

    return locked;
}

} // namespace


std::string SHAREDCOPPER::ApplyBlockLayout( BOARD& aBoard, int aSch, PCB_GROUP& aGroup, BOARD_COMMIT& aCommit,
                                            bool* aNetlessCopper )
{
    json             group;
    DESIGN_BLOCK_REF ref;
    std::string      text, err;

    DescribeBlockGroup( aGroup, &group );

    if( !group.contains( "block" ) || !ParseDesignBlockRef( group["block"], &ref ) )
        return "It isn't linked to a design block.";

    if( hasLocked( aGroup ) )
        return "Something in it is locked.";

    if( !DesignBlockText( aSch, ref, "kicad_pcb", &text, &err ) )
        return err;

    CLIPBOARD_IO io;
    io.SetReader( [&]() { return wxString::FromUTF8( text ); } );
    std::unique_ptr<BOARD_ITEM> parsed( io.Parse() );

    if( !parsed || parsed->Type() != PCB_T )
        return "The layout of '" + ref.name + "' can't be read.";

    BLOCK_ITEMS                       block( aBoard, static_cast<BOARD&>( *parsed ) );
    std::unordered_set<NETINFO_ITEM*> nets = block.OwnNets();
    wxString                          why;

    if( ApplyDesignBlockItems( &aBoard, block.Items(), nets, &aGroup, aCommit, why, aNetlessCopper ) )
        return "";

    // (KiCad's words, one mismatch a line)
    why.Replace( wxS( "\n" ), wxS( " " ) );
    return utf8( why.Left( 1 ).Upper() + why.Mid( 1 ) );
}


std::string SHAREDCOPPER::EditApplyBlockLayout( int aBoard, int aSch, const std::string& aKiidsJson )
{
    BOARD* board = GetBoard( aBoard );
    json   ids = json::parse( aKiidsJson, nullptr, false );

    if( !board || !GetToolManager( aBoard ) )
        return errorText( "bad board handle" );

    std::vector<PCB_GROUP*> groups;

    for( const json& id : ids )
    {
        BOARD_ITEM* item = id.is_string()
                                   ? board->ResolveItem( KIID( wxString::FromUTF8( id.get<std::string>() ) ), true )
                                   : nullptr;

        if( item && item->Type() == PCB_GROUP_T && static_cast<PCB_GROUP*>( item )->HasDesignBlockLink() )
            groups.push_back( static_cast<PCB_GROUP*>( item ) );
    }

    if( groups.empty() )
        return errorText( "Select a group that was placed from a design block." );

    std::string failed;
    size_t      applied = 0;
    bool        netless = false;

    json r = PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& aCommit )
            {
                for( PCB_GROUP* group : groups )
                {
                    const std::string why = ApplyBlockLayout( *board, aSch, *group, aCommit, &netless );

                    if( why.empty() )
                    {
                        applied++;
                        continue;
                    }

                    const std::string name = utf8( group->GetName() );
                    failed += ( failed.empty() ? "" : " " )
                              + ( "Couldn't apply the layout to " + ( name.empty() ? "the group" : "“" + name + "”" ) + ". " )
                              + why;
                }
            },
            wxS( "Apply Design Block Layout" ) );

    if( applied == 0 )
        return errorText( failed );

    json kiids = json::array();

    for( PCB_GROUP* group : groups )
        kiids.push_back( utf8( group->m_Uuid.AsString() ) );

    r["kiids"] = kiids;

    if( !failed.empty() )
        r["notice"] = failed;
    else if( netless )
        r["notice"] = "The copied copper has no net: the block has no footprints that say which.";

    return r.dump();
}
