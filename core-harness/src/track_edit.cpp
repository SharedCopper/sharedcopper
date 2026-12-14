/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's track and via edits without a frame (track_edit.h): Edit Track & Via
 * Properties is DIALOG_GLOBAL_EDIT_TRACKS_AND_VIAS's TransferDataFromWindow(), visitItem() and
 * processItem() with the dialog's controls as a request, and what its constructor and
 * TransferDataToWindow() show; the size steps are BOARD_EDITOR_CONTROL's (KiCad's
 * tools/track_via_size_ops.h). Derived from KiCad sources (Copyright The KiCad Developers,
 * GPL-3.0-or-later).
 */

#include "track_edit.h"
#include "capture.h"
#include "harness.h"

#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <netclass.h>
#include <netinfo.h>
#include <pcb_group.h>
#include <pcb_track.h>
#include <project/net_settings.h>
#include <tools/track_via_size_ops.h>
#include <via_protection_ui_mixin.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cmath>
#include <optional>
#include <set>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


std::string err( const std::string& aMessage )
{
    return json{ { "ok", false }, { "error", aMessage }, { "ops", json::array() } }.dump();
}


template <typename T>
bool optionalOf( const json& aValues, const char* aKey, std::optional<T>& aOut )
{
    if( !aValues.contains( aKey ) || aValues[aKey].is_null() )
        return true;

    if( !aValues[aKey].is_number() )
        return false;

    aOut = (T) std::llround( aValues[aKey].get<double>() );
    return true;
}


/// The via protection presets and their setter, as the dialog has them (its mixin)
class VIA_PROTECTION : public VIA_PROTECTION_UI_MIXIN
{
public:
    /// The dialog's choices: the presets before CUSTOM, in order
    json Choices() const
    {
        json out = json::array();

        for( const auto& [preset, name] : m_IPC4761Names )
        {
            if( preset < IPC4761_PRESET::CUSTOM )
                out.push_back( { { "id", (int) preset }, { "name", utf8( name ) } } );
        }

        return out;
    }

    static bool Valid( int aId ) { return aId >= 0 && aId < (int) IPC4761_PRESET::CUSTOM; }

    void Apply( PCB_VIA* aVia, int aId ) { setViaConfiguration( aVia, static_cast<IPC4761_PRESET>( aId ) ); }
};


/// The dialog's controls, as a request gives them (left out: "-- leave unchanged --")
struct SETTINGS
{
    bool tracks = false, throughVias = false, microVias = false, blindVias = false, buriedVias = false;

    std::optional<int>            netFilter;      // a net code
    std::optional<wxString>       netclassFilter;
    std::optional<int>            layerFilter, trackWidthFilter, viaSizeFilter;
    std::optional<std::set<KIID>> selected;

    bool               specified = true;
    std::optional<int> trackWidthIndex, viaSizeIndex, annularRings, protection, layer;
};


class EDIT_TRACKS_AND_VIAS
{
public:
    EDIT_TRACKS_AND_VIAS( BOARD& aBoard, const SETTINGS& aSettings ) : m_board( aBoard ), m_s( aSettings ) {}

    int Count() const { return m_count; }

    /// TransferDataFromWindow()'s walk over the board's tracks
    void Run( BOARD_COMMIT& aCommit )
    {
        for( PCB_TRACK* track : m_board.Tracks() )
        {
            if( ( track->Type() == PCB_TRACE_T || track->Type() == PCB_ARC_T ) && m_s.tracks )
            {
                visitItem( aCommit, track );
            }
            else if( track->Type() == PCB_VIA_T )
            {
                PCB_VIA* via = static_cast<PCB_VIA*>( track );

                if( ( via->GetViaType() == VIATYPE::THROUGH && m_s.throughVias )
                    || ( via->GetViaType() == VIATYPE::MICROVIA && m_s.microVias )
                    || ( via->GetViaType() == VIATYPE::BLIND && m_s.blindVias )
                    || ( via->GetViaType() == VIATYPE::BURIED && m_s.buriedVias ) )
                {
                    visitItem( aCommit, via );
                }
            }
        }
    }

private:
    bool isSelected( const EDA_ITEM* aItem ) const { return m_s.selected->contains( aItem->m_Uuid ); }

    void visitItem( BOARD_COMMIT& aCommit, PCB_TRACK* aItem )
    {
        if( m_s.selected && !isSelected( aItem ) )
        {
            EDA_GROUP* group = aItem->GetParentGroup();

            while( group && !isSelected( group->AsEdaItem() ) )
                group = group->AsEdaItem()->GetParentGroup();

            if( !group )
                return;
        }

        if( m_s.netFilter && aItem->GetNetCode() != *m_s.netFilter )
            return;

        if( m_s.netclassFilter && !m_s.netclassFilter->IsEmpty() )
        {
            NETCLASS* netclass = aItem->GetEffectiveNetClass();

            if( !netclass->ContainsNetclassWithName( *m_s.netclassFilter ) )
                return;
        }

        if( m_s.layerFilter && *m_s.layerFilter != UNDEFINED_LAYER && aItem->GetLayer() != *m_s.layerFilter )
            return;

        if( aItem->Type() == PCB_VIA_T )
        {
            PCB_VIA* via = static_cast<PCB_VIA*>( aItem );

            if( m_s.viaSizeFilter && via->GetWidth( PADSTACK::ALL_LAYERS ) != *m_s.viaSizeFilter )
                return;
        }
        else if( m_s.trackWidthFilter && aItem->GetWidth() != *m_s.trackWidthFilter )
        {
            return;
        }

        processItem( aCommit, aItem );
    }

    void processItem( BOARD_COMMIT& aCommit, PCB_TRACK* aItem )
    {
        BOARD_DESIGN_SETTINGS& bds = m_board.GetDesignSettings();
        const bool             isVia = aItem->Type() == PCB_VIA_T;
        auto                   modify = [&]( PCB_TRACK* aTrack )
        {
            aCommit.Modify( aTrack );
        };

        m_count++;

        if( m_s.specified )
        {
            if( !isVia && m_s.trackWidthIndex )
            {
                int prevTrackWidthIndex = bds.GetTrackWidthIndex();

                bds.SetTrackWidthIndex( *m_s.trackWidthIndex );
                SetTrackSegmentWidth( bds, aItem, false, modify );
                bds.SetTrackWidthIndex( prevTrackWidthIndex );
            }

            if( isVia && m_s.viaSizeIndex )
            {
                int prevViaSizeIndex = bds.GetViaSizeIndex();

                bds.SetViaSizeIndex( *m_s.viaSizeIndex );
                SetTrackSegmentWidth( bds, aItem, false, modify );
                bds.SetViaSizeIndex( prevViaSizeIndex );
            }

            if( isVia && m_s.annularRings )
            {
                static const UNCONNECTED_LAYER_MODE modes[] = { UNCONNECTED_LAYER_MODE::KEEP_ALL,
                                                                UNCONNECTED_LAYER_MODE::REMOVE_EXCEPT_START_AND_END,
                                                                UNCONNECTED_LAYER_MODE::REMOVE_ALL,
                                                                UNCONNECTED_LAYER_MODE::START_END_ONLY };
                PCB_VIA* via = static_cast<PCB_VIA*>( aItem );

                if( via->Padstack().UnconnectedLayerMode() != modes[*m_s.annularRings] )
                {
                    aCommit.Modify( via );
                    via->Padstack().SetUnconnectedLayerMode( modes[*m_s.annularRings] );
                }
            }

            if( isVia && m_s.protection )
            {
                // The dialog compares nothing first: a modify whose via does not change is no op
                aCommit.Modify( aItem );
                m_protection.Apply( static_cast<PCB_VIA*>( aItem ), *m_s.protection );
            }

            if( !isVia && m_s.layer && *m_s.layer != UNDEFINED_LAYER && aItem->GetLayer() != *m_s.layer )
            {
                aCommit.Modify( aItem );
                aItem->SetLayer( ToLAYER_ID( *m_s.layer ) );
            }
        }
        else
        {
            SetTrackSegmentWidth( bds, aItem, true, modify );
        }
    }

    BOARD&          m_board;
    const SETTINGS& m_s;
    VIA_PROTECTION  m_protection;
    int             m_count = 0;
};

} // namespace


std::string SHAREDCOPPER::BoardTracksAndViasInfo( int aBoard )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "bad board handle" );

    const BOARD_DESIGN_SETTINGS& bds = board->GetDesignSettings();

    json layers = json::array();

    for( PCB_LAYER_ID layer : LSET::AllCuMask( bds.GetCopperLayerCount() ).UIOrder() )
        layers.push_back( { { "id", (int) layer }, { "name", utf8( board->GetLayerName( layer ) ) } } );

    // buildFilterLists(): the default net class, then the others
    json netclasses = json::array( { utf8( bds.m_NetSettings->GetDefaultNetclass()->GetName() ) } );

    for( const auto& [name, netclass] : bds.m_NetSettings->GetNetclasses() )
        netclasses.push_back( utf8( name ) );

    std::vector<std::string> netNames;

    for( NETINFO_ITEM* net : board->GetNetInfo() )
    {
        if( net->GetNetCode() > 0 )
            netNames.push_back( utf8( net->GetNetname() ) );
    }

    std::sort( netNames.begin(), netNames.end() );

    // UpdateTrackWidthSelectBox() / UpdateViaSizeSelectBox() without the net class's entry
    json widths = json::array();

    for( size_t i = 1; i < bds.m_TrackWidthList.size(); ++i )
        widths.push_back( { { "index", i }, { "width", bds.m_TrackWidthList[i] } } );

    json vias = json::array();

    for( size_t i = 1; i < bds.m_ViasDimensionsList.size(); ++i )
    {
        vias.push_back( { { "index", i },
                          { "diameter", bds.m_ViasDimensionsList[i].m_Diameter },
                          { "drill", bds.m_ViasDimensionsList[i].m_Drill } } );
    }

    return json{ { "ok", true },
                 { "layers", layers },
                 { "netclasses", netclasses },
                 { "netclass", utf8( bds.GetCurrentNetClassName() ) },
                 { "nets", netNames },
                 { "trackWidths", widths },
                 { "viaSizes", vias },
                 { "annularRings",
                   { "All copper layers", "Start, end, and connected layers", "Connected layers only",
                     "Start and end layers only" } },
                 { "protections", VIA_PROTECTION().Choices() } }
            .dump();
}


std::string SHAREDCOPPER::BoardEditTracksAndVias( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   in = json::parse( aJson, nullptr, false );

    if( !board )
        return err( "bad board handle" );

    if( !in.is_object() )
        return err( "{scope, filter, action, values}" );

    const BOARD_DESIGN_SETTINGS& bds = board->GetDesignSettings();
    SETTINGS                     s;
    const json                   scope = in.value( "scope", json::object() );
    const json                   filter = in.value( "filter", json::object() );
    const json                   values = in.value( "values", json::object() );

    if( !scope.is_object() || !filter.is_object() || !values.is_object() )
        return err( "{scope, filter, action, values}" );

    auto flag = [&]( const char* aKey )
    {
        return scope.contains( aKey ) && scope[aKey].is_boolean() && scope[aKey].get<bool>();
    };

    s.tracks = flag( "tracks" );
    s.throughVias = flag( "throughVias" );
    s.microVias = flag( "microVias" );
    s.blindVias = flag( "blindVias" );
    s.buriedVias = flag( "buriedVias" );

    if( filter.contains( "net" ) && !filter["net"].is_null() )
    {
        if( !filter["net"].is_string() )
            return err( "filter.net: a net name" );

        NETINFO_ITEM* net = board->FindNet( wxString::FromUTF8( filter["net"].get<std::string>() ) );

        if( !net )
            return err( "Net '" + filter["net"].get<std::string>() + "' is not on this board." );

        s.netFilter = net->GetNetCode();
    }

    if( filter.contains( "netclass" ) && !filter["netclass"].is_null() )
    {
        if( !filter["netclass"].is_string() )
            return err( "filter.netclass: a net class name" );

        s.netclassFilter = wxString::FromUTF8( filter["netclass"].get<std::string>() );
    }

    if( !optionalOf( filter, "layer", s.layerFilter ) || !optionalOf( filter, "trackWidth", s.trackWidthFilter )
        || !optionalOf( filter, "viaSize", s.viaSizeFilter ) )
    {
        return err( "filter: a layer id and lengths in nm" );
    }

    if( filter.contains( "selected" ) && !filter["selected"].is_null() )
    {
        if( !filter["selected"].is_array() )
            return err( "filter.selected: item ids" );

        s.selected.emplace();

        for( const json& kiid : filter["selected"] )
        {
            if( kiid.is_string() )
                s.selected->insert( KIID( wxString::FromUTF8( kiid.get<std::string>() ) ) );
        }
    }

    const std::string action = in.value( "action", "" );

    if( action != "specified" && action != "rules" )
        return err( "action: \"specified\" or \"rules\"" );

    s.specified = action == "specified";

    if( !optionalOf( values, "trackWidthIndex", s.trackWidthIndex )
        || !optionalOf( values, "viaSizeIndex", s.viaSizeIndex )
        || !optionalOf( values, "annularRings", s.annularRings ) || !optionalOf( values, "protection", s.protection )
        || !optionalOf( values, "layer", s.layer ) )
    {
        return err( "values: indices and a layer id" );
    }

    if( s.trackWidthIndex && ( *s.trackWidthIndex < 1 || *s.trackWidthIndex >= (int) bds.m_TrackWidthList.size() ) )
        return err( "Track width is not a pre-defined size on this board." );

    if( s.viaSizeIndex && ( *s.viaSizeIndex < 1 || *s.viaSizeIndex >= (int) bds.m_ViasDimensionsList.size() ) )
        return err( "Via size is not a pre-defined size on this board." );

    if( s.annularRings && ( *s.annularRings < 0 || *s.annularRings > 3 ) )
        return err( "Via annular rings: invalid option." );

    if( s.protection && !VIA_PROTECTION::Valid( *s.protection ) )
        return err( "Via protection features: invalid option." );

    if( s.layer && *s.layer != UNDEFINED_LAYER
        && !( IsCopperLayer( *s.layer ) && board->IsLayerEnabled( ToLAYER_ID( *s.layer ) ) ) )
    {
        return err( "Layer is not a copper layer of this board." );
    }

    EDIT_TRACKS_AND_VIAS edit( *board, s );
    json                 result = PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& aCommit )
            {
                edit.Run( aCommit );
            },
            wxS( "Edit Track and Via Properties" ) );

    result["count"] = edit.Count();
    return result.dump();
}


std::string SHAREDCOPPER::BoardStepTrackViaSize( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   in = json::parse( aJson, nullptr, false );

    if( !board )
        return err( "bad board handle" );

    if( !in.is_object() || !in.contains( "items" ) || !in["items"].is_array() || !in.contains( "increase" )
        || !in["increase"].is_boolean() )
    {
        return err( "{items, what, increase}" );
    }

    const std::string what = in.value( "what", "" );
    const bool        increase = in["increase"].get<bool>();

    if( what != "trackWidth" && what != "viaSize" )
        return err( "what: \"trackWidth\" or \"viaSize\"" );

    // SELECTION_CONDITIONS::OnlyTypes( { PCB_TRACE_T, PCB_ARC_T, PCB_VIA_T } )
    std::vector<EDA_ITEM*> items;

    for( const json& id : in["items"] )
    {
        BOARD_ITEM* item =
                id.is_string() ? board->ResolveItem( KIID( wxString::FromUTF8( id.get<std::string>() ) ), true ) : nullptr;

        if( !item )
            return err( "no such item: " + id.dump() );

        if( !item->IsType( { PCB_TRACE_T, PCB_ARC_T, PCB_VIA_T } ) )
            return err( "Only tracks and vias can be resized." );

        items.push_back( item );
    }

    if( items.empty() )
        return err( "no items" );

    const BOARD_DESIGN_SETTINGS& bds = board->GetDesignSettings();
    int                          changed = 0;
    int                          complexPadstacks = 0;
    wxString                     message;

    if( what == "trackWidth" )
        message = increase ? wxS( "Increase Track Width" ) : wxS( "Decrease Track Width" );
    else
        message = increase ? wxS( "Increase Via Size" ) : wxS( "Decrease Via Size" );

    json result = PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& aCommit )
            {
                if( what == "trackWidth" )
                    changed = StepTrackWidths( aCommit, bds, items, increase );
                else
                    changed = StepViaSizes( aCommit, bds, items, increase, complexPadstacks );
            },
            message );

    result["changed"] = changed;
    result["complexPadstacks"] = complexPadstacks;
    return result.dump();
}
