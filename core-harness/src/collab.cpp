/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper collaboration layer in the core (see collab.h and docs/design/collab-protocol.md).
 * The apply path follows KiCad's IPC API handlers (pcbnew/api/api_handler_board.cpp:
 * handleCreateUpdateItemsInternal, deleteItemsInternal): deserialize, then apply inside a
 * BOARD_COMMIT; footprints are replaced as a whole (remove + add), other items by CopyFrom.
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 *
 * Op JSON
 *   in  (CollabApply):  {"kind":"add",    "kiid","state"}
 *                       {"kind":"modify", "kiid","state"}            whole-item replace
 *                       {"kind":"props",  "kiid","state","props":[names]}
 *                                                    set only these properties, taking their
 *                                                    values from "state" (per-property merge)
 *                       {"kind":"remove", "kiid"}
 *                       {"kind":"modify", "kiid":"project-file", "state"}   the board's .kicad_pro
 *                                                    (project_file.h): loaded as opening the
 *                                                    project does (design rules, net classes)
 *                       {"kind":"modify|props", "kiid":<piece>, "state", "props"?}
 *                                                    Board Setup's pieces of the project file
 *                                                    (board_setup.h; "net-settings" and
 *                                                    "text-variables" are the schematic's too,
 *                                                    project_pieces.h), after the whole file
 *                                                    (the board file's pieces too, board_file_setup.h:
 *                                                    stackup, then layers, then the rest; what is left
 *                                                    on layers a group disables is removed)
 *   out (captured):     {"kind":"add|modify|remove","kiid","type",
 *                        "before"?: state, "after"?: state,
 *                        "props"?: [names of the properties that changed (modify)],
 *                        "complete"?: true if setting "props" on "before" gives "after" exactly}
 *   state = base64 of the serialized google.protobuf.Any from BOARD_ITEM::Serialize().
 */

#include "collab.h"
#include "item_changes.h"
#include <string_utils.h>
#include "base64.h"
#include "basics.h"
#include "board_file_setup.h"
#include "board_setup.h"
#include "board_tables.h"
#include "board_variants.h"
#include "capture.h"
#include "constraint_solve.h"
#include "courtyard_conflicts.h"
#include "design_rules.h"
#include "embedded_piece.h"
#include "fp_library.h"
#include "fp_pads.h"
#include "harness.h"
#include "move_aim.h"
#include "project_file.h"
#include "project_pieces.h"
#include "viewer.h"
#include "selection.h"
#include "zones.h"

#include <boost/uuid/name_generator_sha1.hpp>
#include <boost/uuid/string_generator.hpp>
#include <boost/uuid/uuid_io.hpp>
#include <api/api_pcb_utils.h>
#include <api/api_utils.h>
#include <api/board/board_types.pb.h>
#include <board.h>
#include <board_commit.h>
#include <constraints/pcb_constraint.h>
#include <board_design_settings.h>
#include <connectivity/connectivity_algo.h>
#include <connectivity/connectivity_data.h>
#include <diff_merge/property_diff.h>
#include <autorouter/spread_footprints.h>
#include <drc/drc_engine.h>
#include <footprint.h>
#include <pad.h>
#include <tools/pad_tool.h>
#include <tools/pcb_selection_tool.h>
#include <pcb_dimension.h>
#include <pcb_field.h>
#include <pcb_generator.h>
#include <generators/pcb_via_stack.h>
#include <generators/pcb_via_stitch.h>
#include <pcb_grid_item.h>
#include <pcb_group.h>
#include <pcb_point.h>
#include <pcb_io/kicad_sexpr/pcb_io_kicad_sexpr.h>
#include <pcb_marker.h>
#include <pcb_text.h>
#include <pcb_track.h>
#include <pcbnew_settings.h>
#include <project/component_class_settings.h>
#include <project/net_settings.h>
#include <project/tuning_profiles.h>
#include <properties/property_mgr.h>
#include <settings/settings_manager.h>
#include <tool/tool_manager.h>
#include <view/view.h>
#include <zone.h>

#include <google/protobuf/any.pb.h>
#include <nlohmann/json.hpp>

#include <cstdint>
#include <deque>
#include <functional>
#include <map>
#include <memory>
#include <algorithm>
#include <cmath>
#include <optional>
#include <set>

using json = nlohmann::json;

namespace
{

// ---------------------------------------------------------------------------------------------
// Encoding helpers

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.ToUTF8() );
}


std::string kiidStr( const KIID& aId )
{
    return utf8( aId.AsString() );
}


KIID kiidFrom( const std::string& aStr )
{
    return KIID( wxString::FromUTF8( aStr ) );
}


// ---------------------------------------------------------------------------------------------
// Item helpers

std::string serializeState( const BOARD_ITEM* aItem )
{
    google::protobuf::Any any;
    aItem->Serialize( any );
    std::string bytes;
    any.SerializeToString( &bytes );
    return SHAREDCOPPER::Base64Encode( bytes );
}


/// KiCad's own s-expression of one item (the file format), the reference for "same item".
std::string formatItem( const BOARD_ITEM* aItem )
{
    try
    {
        PCB_IO_KICAD_SEXPR io;
        io.Format( aItem );
        return io.GetStringOutput( true );
    }
    catch( const IO_ERROR& e )
    {
        return "<format error: " + utf8( e.What() ) + ">";
    }
}


std::string fingerprint( const std::string& aText )
{
    uint64_t h = 1469598103934665603ULL;

    for( unsigned char c : aText )
    {
        h ^= c;
        h *= 1099511628211ULL;
    }

    char buf[17];
    std::snprintf( buf, sizeof( buf ), "%016llx", (unsigned long long) h );
    return buf;
}


/// Items an op can name: top-level board items (in a footprint holder: the footprint's), not derived data (markers)
/// or nets.
bool isSyncable( const BOARD_ITEM* aItem )
{
    if( !aItem || ( aItem->GetParentFootprint() && !SHAREDCOPPER::InFootprintEditor( aItem ) ) )
        return false;

    switch( aItem->Type() )
    {
    case PCB_MARKER_T:
    case PCB_NETINFO_T:
    case PCB_T: return false;
    default: return true;
    }
}


BOARD_ITEM* resolveTop( BOARD* aBoard, const std::string& aKiid )
{
    BOARD_ITEM* item = aBoard->ResolveItem( kiidFrom( aKiid ), true );
    return isSyncable( item ) ? item : nullptr;
}


/// Two settings states alike: numbers to a nanometre (KiCad keeps lengths as whole ones; the file has mm).
bool sameSettings( const json& a, const json& b )
{
    if( a.is_number() && b.is_number() )
    {
        double x = a.get<double>(), y = b.get<double>();
        return std::fabs( x - y ) <= std::max( 1e-6, 1e-9 * std::max( std::fabs( x ), std::fabs( y ) ) );
    }

    if( a.is_array() && b.is_array() )
        return a.size() == b.size() && std::equal( a.begin(), a.end(), b.begin(), sameSettings );

    if( !a.is_object() || !b.is_object() )
        return a == b;

    if( a.size() != b.size() )
        return false;

    for( const auto& [key, value] : a.items() )
    {
        if( !b.contains( key ) || !sameSettings( value, b[key] ) )
            return false;
    }

    return true;
}


/// The board's project file as KiCad writes it, its design settings and net classes stored into it
/// first (as saving the project does): the "project-file" item's text (project_file.h).
std::string projectFileText( BOARD* aBoard )
{
    PROJECT_FILE& pf = aBoard->GetProject()->GetProjectFile();

    if( pf.m_BoardSettings )
        pf.m_BoardSettings->SaveToFile();

    if( pf.NetSettings() )
        pf.NetSettings()->SaveToFile();

    // (Board Setup's Tuning Profiles and Component Classes are nested settings of their own)
    if( pf.TuningProfileParameters() )
        pf.TuningProfileParameters()->SaveToFile();

    if( pf.ComponentClassSettings() )
        pf.ComponentClassSettings()->SaveToFile();

    return pf.FormatAsString();
}


/// After the board's project file was loaded live (a "project-file" op): what pcbnew does once a
/// project's settings are loaded (PCB_EDIT_FRAME::onBoardLoaded, DIALOG_BOARD_SETUP). The DRC engine
/// compiles each net class into an implicit rule when it starts, and the router takes its widths,
/// via sizes and clearances from those rules (PNS_KICAD_IFACE_BASE::ImportSizes): without a restart
/// it keeps the old net classes. Net settings changing marks the router's world stale (its
/// BOARD_WATCH), so its next call syncs a new rule resolver.
void projectFileLoaded( BOARD* aBoard )
{
    BOARD_DESIGN_SETTINGS& bds = aBoard->GetDesignSettings();

    aBoard->SynchronizeNetsAndNetClasses( false );

    // (as a load: the tuning profiles' delays, the component classes the assignments give)
    aBoard->SynchronizeTuningProfileProperties();
    aBoard->SynchronizeComponentClasses( std::unordered_set<wxString>() );

    // The preset lists were replaced: keep the chosen presets where they still exist
    if( bds.GetTrackWidthIndex() >= (int) bds.m_TrackWidthList.size() )
        bds.SetTrackWidthIndex( 0 );

    if( bds.GetViaSizeIndex() >= (int) bds.m_ViasDimensionsList.size() )
        bds.SetViaSizeIndex( 0 );

    if( bds.GetDiffPairIndex() >= (int) bds.m_DiffPairDimensionsList.size() )
        bds.SetDiffPairIndex( 0 );

    if( bds.m_DRCEngine )
    {
        try
        {
            bds.m_DRCEngine->InitEngine( aBoard->GetDesignRulesPath() );
        }
        catch( const PARSE_ERROR& )
        {
            // As pcbnew: a bad rules file is reported when DRC runs
        }
    }

    aBoard->InitializeClearanceCache();
}


/// A top-level item, or a footprint's field or text: what pcbnew's selection tool selects inside a
/// footprint in the board editor (PCB_SELECTION_TOOL::Selectable()), and so what an edit acts on.
BOARD_ITEM* resolveEditable( BOARD* aBoard, const std::string& aKiid )
{
    BOARD_ITEM* item = aBoard->ResolveItem( kiidFrom( aKiid ), true );

    // (The footprint of a holder is what is being edited, not an item to move)
    if( aBoard->IsFootprintHolder() )
        return SHAREDCOPPER::InFootprintEditor( item ) ? item : nullptr;

    if( item && item->GetParentFootprint() )
        return item->Type() == PCB_FIELD_T || item->Type() == PCB_TEXT_T ? item : nullptr;

    return isSyncable( item ) ? item : nullptr;
}


/// Create a detached item (parent: the board, not added) from a serialized state, as the API's
/// CreateItems handler does. A group or generator names its members, looked up on the board here (not
/// added to it: KiCad's two-pass group deserialization); setGroupState() makes them its members.
std::unique_ptr<BOARD_ITEM> createFromState( BOARD* aBoard, const std::string& aState, std::string* aError )
{
    google::protobuf::Any any;

    if( !any.ParseFromString( SHAREDCOPPER::Base64Decode( aState ) ) )
    {
        *aError = "state is not a serialized protobuf Any";
        return nullptr;
    }

    std::optional<KICAD_T> type = kiapi::common::TypeNameFromAny( any );

    if( !type )
    {
        *aError = "unknown item type " + any.type_url();
        return nullptr;
    }

    if( *type == PCB_DIMENSION_T )
    {
        kiapi::board::types::Dimension dimension;

        if( !any.UnpackTo( &dimension ) )
        {
            *aError = "failed to unpack dimension";
            return nullptr;
        }

        switch( dimension.dimension_style_case() )
        {
        case kiapi::board::types::Dimension::kAligned: type = PCB_DIM_ALIGNED_T; break;
        case kiapi::board::types::Dimension::kOrthogonal: type = PCB_DIM_ORTHOGONAL_T; break;
        case kiapi::board::types::Dimension::kRadial: type = PCB_DIM_RADIAL_T; break;
        case kiapi::board::types::Dimension::kLeader: type = PCB_DIM_LEADER_T; break;
        case kiapi::board::types::Dimension::kCenter: type = PCB_DIM_CENTER_T; break;
        default: break;
        }
    }

    std::unique_ptr<BOARD_ITEM> item;

    if( *type == PCB_GENERATOR_T )
    {
        // (as the API: the generator's own type from its message)
        std::optional<wxString> generatorType = kiapi::common::GeneratorTypeFromAny( any );

        if( !generatorType )
        {
            *aError = "could not decode a generator from " + any.type_url();
            return nullptr;
        }

        item = CreateGeneratorForType( *generatorType, aBoard );

        if( !item )
        {
            *aError = "generator type " + utf8( *generatorType ) + " is not registered";
            return nullptr;
        }
    }
    else
    {
        item = CreateItemForType( *type, aBoard );
    }

    if( !item )
    {
        *aError = "cannot create an item of type " + any.type_url();
        return nullptr;
    }

    if( !item->Deserialize( any ) )
    {
        *aError = "could not deserialize " + utf8( item->GetClass() );
        return nullptr;
    }

    return item;
}


bool isGrouping( KICAD_T aType )
{
    return aType == PCB_GROUP_T || aType == PCB_GENERATOR_T;
}


/// The members a group's or generator's state names (Group.items; each generator's members).
std::vector<KIID> memberIds( const google::protobuf::Any& aAny )
{
    using namespace kiapi::board::types;
    std::vector<KIID> ids;

    auto take = [&]( const auto& aList )
    {
        for( const kiapi::common::types::KIID& id : aList )
            ids.emplace_back( id.value() );
    };

    Group         group;
    TuningPattern tuning;
    ViaStitchArea stitch;
    ViaStack      stack;

    if( aAny.UnpackTo( &group ) )
        take( group.items() );
    else if( aAny.UnpackTo( &tuning ) )
        take( tuning.members() );
    else if( aAny.UnpackTo( &stitch ) )
        take( stitch.members() );
    else if( aAny.UnpackTo( &stack ) )
        take( stack.members() );

    return ids;
}


/// Set a group's or generator's state, its members included, as the API's UpdateItems does
/// (Deserialize, then FinalizeGroupDeserialization()), except that members still staged in @a aCommit
/// (added by the same op group: @a aMade) are found too, one it replaces (@a aGone) is not, and the
/// generator is not regenerated: what it made arrives as the group's own ops. Its old members leave it
/// first.
bool setGroupState( BOARD* aBoard, PCB_GROUP* aGroup, const std::string& aState,
                    const std::map<KIID, BOARD_ITEM*>& aMade, const std::set<const EDA_ITEM*>& aGone,
                    std::string* aError )
{
    google::protobuf::Any any;

    if( !any.ParseFromString( SHAREDCOPPER::Base64Decode( aState ) ) )
    {
        *aError = "state is not a serialized protobuf Any";
        return false;
    }

    aGroup->RemoveAll();

    if( !aGroup->Deserialize( any ) )
    {
        *aError = "could not deserialize " + utf8( aGroup->GetClass() );
        return false;
    }

    aGroup->FinalizeGroupDeserialization();

    // (it found the footprint that is about to go, not the one that takes its place)
    std::vector<EDA_ITEM*> leaving;

    for( EDA_ITEM* member : aGroup->GetItems() )
    {
        if( aGone.count( member ) )
            leaving.push_back( member );
    }

    for( EDA_ITEM* member : leaving )
        aGroup->RemoveItem( member );

    for( const KIID& id : memberIds( any ) )
    {
        auto      it = aMade.find( id );
        EDA_ITEM* member = it != aMade.end() ? it->second : aBoard->ResolveItem( id, true );

        if( member && !aGone.count( member ) && member != aGroup && member->GetParentGroup() != aGroup )
            aGroup->AddItem( member );
    }

    return true;
}


std::vector<wxString> propNames( const json& aProps )
{
    std::vector<wxString> names;

    if( aProps.is_array() )
    {
        for( const json& n : aProps )
        {
            if( n.is_string() )
                names.push_back( wxString::FromUTF8( n.get<std::string>() ) );
        }
    }

    return names;
}


/// Shows the default variant while a list of properties is made or applied. KiCad's field properties read and write the
/// variant that is shown, and each copy of the board shows its own: a list says what changed in the default. What
/// changed in the variants is in properties of their own (item_changes.h).
class DEFAULT_VARIANT_SCOPE
{
public:
    explicit DEFAULT_VARIANT_SCOPE( BOARD* aBoard ) :
            m_board( aBoard ),
            m_shown( aBoard ? aBoard->GetCurrentVariant() : wxString() )
    {
        if( !m_shown.IsEmpty() )
            m_board->SetCurrentVariant( wxEmptyString );
    }

    ~DEFAULT_VARIANT_SCOPE()
    {
        if( !m_shown.IsEmpty() )
            m_board->SetCurrentVariant( m_shown );
    }

    DEFAULT_VARIANT_SCOPE( const DEFAULT_VARIANT_SCOPE& ) = delete;
    DEFAULT_VARIANT_SCOPE& operator=( const DEFAULT_VARIANT_SCOPE& ) = delete;

private:
    BOARD*   m_board;
    wxString m_shown;
};


/// Whether @a aName is a field of its own that only one of the two footprints has. KiCad's property for it would only give
/// the text of a new one (which it makes upright on the board, whatever the footprint's angle), and empty one that went.
bool isFieldOfOne( const FOOTPRINT& aOne, const FOOTPRINT& aOther, const wxString& aName )
{
    auto own = [&]( const FOOTPRINT& aFootprint )
    {
        const PCB_FIELD* field = aFootprint.GetField( aName );
        return field && !field->IsMandatory();
    };

    return own( aOne ) != own( aOther );
}


/// The field @a aName of @a aTarget as @a aSource has it: a copy, in the same place on the footprint, or none.
/// @a aTools: those of the board that shows the footprint, if one does.
void takeField( FOOTPRINT& aTarget, const FOOTPRINT& aSource, const wxString& aName, TOOL_MANAGER* aTools )
{
    KIGFX::VIEW* view = aTools ? aTools->GetView() : nullptr;

    if( PCB_FIELD* gone = aTarget.GetField( aName ) )
    {
        if( PCB_SELECTION_TOOL* selection = aTools ? aTools->GetTool<PCB_SELECTION_TOOL>() : nullptr )
        {
            if( gone->IsSelected() )
                selection->RemoveItemFromSel( gone, true );
        }

        if( view )
            view->Remove( gone );

        aTarget.Remove( gone );
        delete gone;
        return;
    }

    // Someone may have moved, turned or flipped the footprint meanwhile
    FOOTPRINT placed( aSource );
    placed.SetLayerAndFlip( aTarget.GetLayer() );
    placed.SetOrientation( aTarget.GetOrientation() );
    placed.SetPosition( aTarget.GetPosition() );

    PCB_FIELD* field = static_cast<PCB_FIELD*>( placed.GetField( aName )->Clone() );
    aTarget.Add( field, ADD_MODE::APPEND );

    if( view )
        view->Add( field );
}


/// Set @a aNames on @a aTarget to their values in @a aSource (KiCad's merge applier, "theirs"). @a aTools: as takeField().
size_t applyProps( BOARD_ITEM* aTarget, const BOARD_ITEM* aSource, const std::vector<wxString>& aNames,
                   TOOL_MANAGER* aTools = nullptr )
{
    std::vector<KICAD_DIFF::PROPERTY_RESOLUTION> resolutions;
    std::vector<wxString>                        fields;
    wxString                                     variant;

    for( const wxString& name : aNames )
    {
        if( aTarget->Type() == PCB_FOOTPRINT_T && aSource->Type() == PCB_FOOTPRINT_T
            && isFieldOfOne( *static_cast<FOOTPRINT*>( aTarget ), *static_cast<const FOOTPRINT*>( aSource ), name ) )
        {
            fields.push_back( name );
            continue;
        }

        if( aTarget->Type() == PCB_FOOTPRINT_T && aSource->Type() == PCB_FOOTPRINT_T
            && SHAREDCOPPER::IsVariantProperty( name, variant ) )
        {
            SHAREDCOPPER::TakeVariant( *static_cast<FOOTPRINT*>( aTarget ), *static_cast<const FOOTPRINT*>( aSource ),
                                       variant );
            continue;
        }

        KICAD_DIFF::PROPERTY_RESOLUTION r;
        r.name = name;
        r.kind = KICAD_DIFF::PROP_RES::THEIRS;
        resolutions.push_back( r );
    }

    KICAD_DIFF::PROPERTY_APPLY_COUNTS counts =
            KICAD_DIFF::ApplyPropertyResolutions( aTarget, resolutions, nullptr, aSource, nullptr );

    // (after the footprint's own place)
    for( const wxString& name : fields )
    {
        takeField( *static_cast<FOOTPRINT*>( aTarget ), *static_cast<const FOOTPRINT*>( aSource ), name, aTools );
    }

    return counts.failed;
}


/// The properties that @a aBefore and @a aAfter have differently (in a DEFAULT_VARIANT_SCOPE).
json changedProps( const BOARD_ITEM* aBefore, const BOARD_ITEM* aAfter )
{
    json names = json::array();

    for( const KICAD_DIFF::PROPERTY_DELTA& d : KICAD_DIFF::DiffItemProperties( aBefore, aAfter ) )
        names.push_back( utf8( d.name ) );

    if( aBefore->Type() == PCB_FOOTPRINT_T && aAfter->Type() == PCB_FOOTPRINT_T )
    {
        for( const wxString& variant : SHAREDCOPPER::ChangedVariants( *static_cast<const FOOTPRINT*>( aBefore ),
                                                                      *static_cast<const FOOTPRINT*>( aAfter ) ) )
        {
            names.push_back( utf8( SHAREDCOPPER::VariantProperty( variant ) ) );
        }
    }

    return names;
}


/// Looks up the ids of an edit with many items without scanning the board for each that isn't there. (For a few, the
/// scans cost less than indexing the board.)
class MANY_LOOKUPS
{
public:
    MANY_LOOKUPS( const BOARD* aBoard, size_t aCount )
    {
        if( aCount > 16 )
            m_scope.emplace( *aBoard );
    }

private:
    std::optional<BOARD::ITEM_LOOKUP_SCOPE> m_scope;
};


// ---------------------------------------------------------------------------------------------
// Capture

/**
 * A BOARD_COMMIT that records what it pushed, as ops on top-level items: before-states taken
 * from the commit's own copies (made at Stage time, freed during Push), after-states read once
 * Push is done. Entries staged during Push (teardrop updates) are recorded too.
 */
class CAPTURE_COMMIT : public BOARD_COMMIT
{
public:
    CAPTURE_COMMIT( TOOL_MANAGER* aMgr ) :
            CAPTURE_COMMIT( aMgr, SHAREDCOPPER::ForFootprintEditor( aMgr ) )
    {
    }

    struct REC
    {
        int                         type;   ///< CHT_ADD / CHT_REMOVE / CHT_MODIFY
        BOARD_ITEM*                 item;
        KIID                        id;
        std::string                 beforeState;
        std::unique_ptr<BOARD_ITEM> before; ///< our own clone of the pre-edit item (modify)
    };

    /// Push and return the ops (JSON array).
    json PushAndCapture( const wxString& aMessage, int aFlags )
    {
        m_recs.clear();

        for( const COMMIT_LINE& entry : m_entries )
            record( entry.m_item, entry.m_type, entry.m_copy );

        m_inPush = true;
        BOARD_COMMIT::Push( aMessage, aFlags | SKIP_UNDO );
        m_inPush = false;

        const MANY_LOOKUPS lookups( GetBoard(), m_recs.size() );
        collectOrphans();

        // The footprint's library knows what it was before the edit
        if( GetBoard()->IsFootprintHolder() )
        {
            m_recs.clear();
            return SHAREDCOPPER::FpLibCaptured( GetBoard() );
        }

        return collect();
    }

    /// A Push() from KiCad code that owns this commit (the router's interface) captures too: the
    /// ops go to the group sink as one group, the removed items to the orphan sink.
    void Push( const wxString& aMessage = wxEmptyString, int aFlags = 0 ) override
    {
        json ops = PushAndCapture( aMessage, aFlags );

        if( m_groupSink && !ops.empty() )
            m_groupSink->push_back( std::move( ops ) );

        if( m_orphanSink )
        {
            m_orphanSink->insert( m_orphanSink->end(), m_orphans.begin(), m_orphans.end() );
            m_orphans.clear();
        }
    }

    /// What is discarded leaves the board's drill symbols alone, though KiCad brings its tables up to date with them
    /// (board_tables.h)
    void Revert() override
    {
        const DRILL_SYMBOL_PROFILE symbols = GetBoard()->GetDesignSettings().GetDrillSymbolProfile();
        BOARD_COMMIT::Revert();
        GetBoard()->GetDesignSettings().GetDrillSymbolProfile() = symbols;
    }

    void SetSinks( std::vector<json>* aGroups, std::vector<BOARD_ITEM*>* aOrphans )
    {
        m_groupSink = aGroups;
        m_orphanSink = aOrphans;
    }

    /// Removed items nobody owns once a frameless commit is pushed: free them after capture.
    std::vector<BOARD_ITEM*> m_orphans;

protected:
    void makeEntry( EDA_ITEM* aItem, CHANGE_TYPE aType, EDA_ITEM* aCopy, BASE_SCREEN* aScreen ) override
    {
        // An edit that takes a group apart empties it once it has staged its removal
        if( ( aType & CHT_TYPE ) == CHT_REMOVE && ( aItem->Type() == PCB_GROUP_T || aItem->Type() == PCB_GENERATOR_T ) )
            m_groupsBefore.try_emplace( aItem->m_Uuid, serializeState( static_cast<BOARD_ITEM*>( aItem ) ) );

        BOARD_COMMIT::makeEntry( aItem, aType, aCopy, aScreen );

        if( m_inPush )
            record( aItem, aType, aCopy );
    }

private:
    CAPTURE_COMMIT( TOOL_MANAGER* aMgr, bool aFootprintEditor ) :
            BOARD_COMMIT( aMgr, !aFootprintEditor, aFootprintEditor ),
            m_tools( aMgr )
    {
    }

    void record( EDA_ITEM* aItem, int aType, EDA_ITEM* aCopy )
    {
        if( !aItem || !aItem->IsBOARD_ITEM() )
            return;

        BOARD_ITEM* item = static_cast<BOARD_ITEM*>( aItem );
        int         type = aType & CHT_TYPE;

        if( item->Type() == PCB_MARKER_T || item->Type() == PCB_NETINFO_T )
            return;

        REC rec;

        if( GetBoard()->IsFootprintHolder() )
        {
            // (only for what the push leaves unowned)
            rec.type = type;
            rec.item = item;
            rec.id = item->m_Uuid;
            m_recs.push_back( std::move( rec ) );
            return;
        }

        if( FOOTPRINT* parent = item->GetParentFootprint() )
        {
            // A child edit is an edit of its footprint (its pre-edit state is not available here)
            rec.type = CHT_MODIFY;
            rec.item = parent;
            rec.id = parent->m_Uuid;
            m_recs.push_back( std::move( rec ) );
            return;
        }

        rec.type = type;
        rec.item = item;
        rec.id = item->m_Uuid;

        if( type == CHT_MODIFY && aCopy && aCopy->IsBOARD_ITEM() )
        {
            rec.before.reset( static_cast<BOARD_ITEM*>( aCopy->Clone() ) );
            rec.beforeState = serializeState( rec.before.get() );
        }
        else if( type == CHT_REMOVE )
        {
            auto group = m_groupsBefore.find( item->m_Uuid );
            rec.beforeState = group == m_groupsBefore.end() ? serializeState( item ) : group->second;
        }

        m_recs.push_back( std::move( rec ) );
    }

    /// Removed items are unowned after a frameless push (no undo list): free them once captured,
    /// unless the same object is back on the board
    void collectOrphans()
    {
        BOARD*                board = GetBoard();
        std::set<BOARD_ITEM*> removed;

        for( REC& rec : m_recs )
        {
            if( rec.type == CHT_REMOVE )
                removed.insert( rec.item );
        }

        for( BOARD_ITEM* item : removed )
        {
            if( board->ResolveItem( item->m_Uuid, true ) != item )
            {
                // (someone may have been in the group)
                if( PCB_SELECTION_TOOL* tool = m_tools->GetTool<PCB_SELECTION_TOOL>();
                    tool && tool->GetEnteredGroup() == item && m_tools->GetView() )
                {
                    tool->ExitGroup();
                }

                // A group's members that stay must not point at it once it is freed (pcbnew keeps the
                // group alive in its undo list; the members' ops never name their group)
                if( EDA_GROUP* group = dynamic_cast<EDA_GROUP*>( item ) )
                    group->RemoveAll();

                m_orphans.push_back( item );
            }
        }
    }

    json collect()
    {
        BOARD* board = GetBoard();

        // Coalesce per KIID, keeping first-seen order: remove+add of the same id is a replace
        // (a footprint updated as a whole), add+remove cancels, the first before-state wins.
        struct NET_CHANGE
        {
            int                         type = 0;
            BOARD_ITEM*                 item = nullptr;
            std::string                 beforeState;
            std::unique_ptr<BOARD_ITEM> before;
        };

        std::vector<KIID>          order;
        std::map<KIID, NET_CHANGE> changes;

        for( REC& rec : m_recs )
        {
            auto [it, inserted] = changes.try_emplace( rec.id );
            NET_CHANGE& c = it->second;

            if( inserted )
            {
                order.push_back( rec.id );
                c.type = rec.type;
                c.item = rec.item;
                c.beforeState = std::move( rec.beforeState );
                c.before = std::move( rec.before );
                continue;
            }

            if( c.type == CHT_ADD && rec.type == CHT_REMOVE )
                c.type = 0;                                     // added and removed: nothing
            else if( c.type == CHT_REMOVE && rec.type == CHT_ADD )
                c.type = CHT_MODIFY;                            // replaced
            else if( c.type == CHT_MODIFY && rec.type == CHT_REMOVE )
                c.type = CHT_REMOVE;

            if( c.beforeState.empty() && !rec.beforeState.empty() )
            {
                c.beforeState = std::move( rec.beforeState );
                c.before = std::move( rec.before );
            }

            if( rec.type != CHT_REMOVE )
                c.item = rec.item;
        }

        json ops = json::array();

        DEFAULT_VARIANT_SCOPE inDefault( board );

        for( const KIID& id : order )
        {
            NET_CHANGE& c = changes[id];

            if( c.type == 0 )
                continue;

            // What is on the board now decides add/modify vs remove
            BOARD_ITEM* live = board->ResolveItem( id, true );

            if( c.type != CHT_REMOVE && live != c.item )
                live = isSyncable( live ) ? live : nullptr;

            json op;
            op["kiid"] = kiidStr( id );

            if( c.type == CHT_REMOVE || !live )
            {
                if( c.type == CHT_ADD )
                    continue;

                op["kind"] = "remove";
                op["type"] = c.item ? utf8( c.item->GetClass() ) : "";
                op["before"] = c.beforeState;
            }
            else
            {
                op["type"] = utf8( live->GetClass() );
                op["after"] = serializeState( live );

                if( c.type == CHT_ADD )
                {
                    op["kind"] = "add";
                }
                else
                {
                    // Staged but left as it was (e.g. the target of an align, which KiCad stages
                    // and moves by zero): not an op. Sent anyway, it would carry no property list
                    // and so replace the whole item over a collaborator's concurrent edit of it.
                    if( !c.beforeState.empty() && op["after"] == c.beforeState )
                        continue;

                    op["kind"] = "modify";

                    if( !c.beforeState.empty() )
                        op["before"] = c.beforeState;

                    if( !c.before && !c.beforeState.empty() )
                    {
                        std::string err;
                        c.before = createFromState( board, c.beforeState, &err );
                    }

                    // (An item replaced by one of another type has no property list: the whole
                    // state is the change. Nor has a group or generator: its copy shares the live
                    // members, which its setters change, a generator's Net and Width on every one)
                    if( c.before && c.before->Type() == live->Type() && !isGrouping( live->Type() ) )
                    {
                        // Which properties changed, and whether they say everything that changed:
                        // setting them on the old item must reproduce the new one exactly.
                        const json                  names = changedProps( c.before.get(), live );
                        std::unique_ptr<BOARD_ITEM> probe( static_cast<BOARD_ITEM*>( c.before->Clone() ) );
                        size_t failed = applyProps( probe.get(), live, propNames( names ) );

                        op["props"] = names;
                        op["complete"] = failed == 0 && !names.empty()
                                         && formatItem( probe.get() ) == formatItem( live );
                    }
                }
            }

            ops.push_back( op );
        }

        m_recs.clear();
        return ops;
    }

    std::vector<REC>          m_recs;
    std::map<KIID, std::string> m_groupsBefore; ///< groups and generators to remove, as they were
    bool                      m_inPush = false;
    std::vector<json>*        m_groupSink = nullptr;
    std::vector<BOARD_ITEM*>* m_orphanSink = nullptr;
    TOOL_MANAGER*             m_tools;
};


/// Push a capturing commit, free what it removed, refresh the viewers; returns the ops.
json pieceOp( const std::string& aKiid, const json& aBefore, const json& aAfter );


/// "Keep existing symbol assignments when holes change" (KiCad's default): the edit that brings the first holes of a
/// kind to a board with a drill chart or map gives them their symbol for good, in the same change.
void keepDrillSymbols( int aBoard, json& aOps )
{
    const json symbols = aOps.empty() ? json() : SHAREDCOPPER::DrillSymbolsToKeep( aBoard );

    if( symbols.empty() )
        return;

    const std::string kiid = "board-drill-chart";
    BOARD*            board = SHAREDCOPPER::GetBoard( aBoard );
    const json        before = SHAREDCOPPER::BoardPieceJson( *board, kiid );
    json              want = before;

    want["assignments"].update( symbols );
    SHAREDCOPPER::BoardPieceSet( *board, kiid, want );
    aOps.push_back( pieceOp( kiid, before, SHAREDCOPPER::BoardPieceJson( *board, kiid ) ) );
}


json pushCaptured( int aBoard, CAPTURE_COMMIT& aCommit, const wxString& aMessage, int aFlags = 0 )
{
    json ops = aCommit.PushAndCapture( aMessage, aFlags );
    keepDrillSymbols( aBoard, ops );

    for( BOARD_ITEM* orphan : aCommit.m_orphans )
        delete orphan;

    aCommit.m_orphans.clear();
    SHAREDCOPPER::ViewerAfterCommit( aBoard );
    return ops;
}


std::string errorJson( const std::string& aError, int aIndex = -1 )
{
    json j;
    j["ok"] = false;
    j["error"] = aError;

    if( aIndex >= 0 )
        j["index"] = aIndex;

    return j.dump();
}


std::string opsJson( const json& aOps, const std::string& aNotice = "" )
{
    json j;
    j["ok"] = true;
    j["ops"] = aOps;

    if( !aNotice.empty() )
        j["notice"] = aNotice;

    return j.dump();
}


struct DRAG
{
    std::unique_ptr<CAPTURE_COMMIT> commit;
    std::vector<BOARD_ITEM*>        items;
    VECTOR2I                        applied;

    /// Turned or flipped during the drag (R / F in pcbnew's move): a change even with no offset
    bool transformed = false;

    /// The moving part of the ratsnest (BOARD_INSPECTION_TOOL::calculateSelectionRatsnest): the
    /// connected items that move and their own connectivity, moved along with them
    std::vector<BOARD_ITEM*>           ratsnestItems;
    std::unique_ptr<CONNECTIVITY_DATA> dynamic;

    /// The geometric constraints of what moves (null without any)
    std::unique_ptr<SHAREDCOPPER::CONSTRAINT_MOVE> constraints;

    /// The offset last asked for, when the constraints held the items short of it
    VECTOR2I asked;

    /// Where the pointer takes them (EditDragAim); without it, the offsets are the caller's
    std::unique_ptr<SHAREDCOPPER::MOVE_AIM> aim;

    /// Footprints turn with the sub-grid the move takes them onto (EDIT_TOOL::doMoveSelection()): where it was picked up,
    /// and the angle of the sub-grid's points where it is now
    VECTOR2I  pickedUp;
    EDA_ANGLE gridAngle = ANGLE_0;

    /// The courtyards that the moving footprints overlap (null without a view)
    std::unique_ptr<SHAREDCOPPER::COURTYARD_CONFLICTS> courtyards;

    /// A paste that follows the pointer (EditPasteDrag): the paste's ops, held until the drop
    /// merges the move into them; a cancel takes the pasted items away again
    json pasted;
};


/// The one footprint among @a aItems (EDIT_TOOL's findSingleFp()): it turns about itself. Several turn about the pick-up
/// point.
FOOTPRINT* onlyFootprint( const std::vector<BOARD_ITEM*>& aItems )
{
    FOOTPRINT* only = nullptr;

    for( BOARD_ITEM* item : aItems )
    {
        if( item->Type() != PCB_FOOTPRINT_T )
            continue;

        if( only )
            return nullptr;

        only = static_cast<FOOTPRINT*>( item );
    }

    return only;
}


/// The angle of the sub-grid under a drag's footprints; none for a drag without any.
EDA_ANGLE dragGridAngle( const BOARD& aBoard, const DRAG& aDrag )
{
    if( !std::ranges::any_of( aDrag.items, []( BOARD_ITEM* aItem ) { return aItem->Type() == PCB_FOOTPRINT_T; } ) )
        return ANGLE_0;

    const FOOTPRINT* only = onlyFootprint( aDrag.items );

    return GridFrameAngleAt( aBoard, only ? only->GetPosition() : aDrag.pickedUp + aDrag.applied, PCB_GRID_ROLE::PLACEMENT );
}


/// Take back ops only this copy has: a held paste (Esc before the drop, as pcbnew's paste reverts its commit), or an edit
/// whose next part is refused. The board must be as it was: what a paste changed besides (the teardrops where it landed)
/// is put back as well, which a removal of the items as an edit would only make anew.
void takeBack( int aBoard, const json& aOps )
{
    if( !aOps.is_array() )
        return;

    json inverse = json::array();

    for( auto op = aOps.rbegin(); op != aOps.rend(); ++op )
    {
        const std::string kind = op->value( "kind", "" );

        if( kind == "add" )
            inverse.push_back( { { "kind", "remove" }, { "kiid", op->at( "kiid" ) } } );
        else
            inverse.push_back( { { "kind", kind == "remove" ? "add" : "modify" }, { "kiid", op->at( "kiid" ) }, { "state", op->at( "before" ) } } );
    }

    const json done = json::parse( SHAREDCOPPER::CollabApply( aBoard, inverse.dump(), false ), nullptr, false );

    if( !done.is_object() || !done.value( "ok", false ) )
        wxLogError( wxS( "Take back an edit: %s" ), wxString::FromUTF8( done.is_object() ? done.value( "error", "" ) : "" ) );
}


/// The connected items of a moving selection whose ratsnest follows them, as
/// BOARD_INSPECTION_TOOL::calculateSelectionRatsnest picks them.
std::vector<BOARD_ITEM*> localRatsnestItems( const std::vector<BOARD_ITEM*>& aSelection )
{
    PCBNEW_SETTINGS*         cfg = GetAppSettings<PCBNEW_SETTINGS>( "pcbnew" );
    const bool               showAll = cfg && cfg->m_Display.m_ShowModuleRatsnest;
    std::vector<BOARD_ITEM*> items;
    std::deque<BOARD_ITEM*>  queued( aSelection.begin(), aSelection.end() );

    for( size_t i = 0; i < queued.size(); ++i )
    {
        BOARD_ITEM* item = queued[i];

        if( item->Type() == PCB_FOOTPRINT_T )
        {
            for( PAD* pad : static_cast<FOOTPRINT*>( item )->Pads() )
            {
                if( pad->GetLocalRatsnestVisible() || showAll )
                    items.push_back( pad );
            }
        }
        else if( item->Type() == PCB_GROUP_T || item->Type() == PCB_GENERATOR_T )
        {
            item->RunOnChildren(
                    [&]( BOARD_ITEM* aChild )
                    {
                        queued.push_back( aChild );
                    },
                    RECURSE_MODE::RECURSE );
        }
        else if( BOARD_CONNECTED_ITEM* connected = dynamic_cast<BOARD_CONNECTED_ITEM*>( item ) )
        {
            if( connected->GetLocalRatsnestVisible() || showAll )
                items.push_back( connected );
        }
    }

    return items;
}


/// The nets a drag highlights: those of the moving connected items
std::set<int> dragNets( const std::vector<BOARD_ITEM*>& aRatsnestItems )
{
    std::set<int> nets;

    for( BOARD_ITEM* item : aRatsnestItems )
    {
        if( BOARD_CONNECTED_ITEM* connected = dynamic_cast<BOARD_CONNECTED_ITEM*>( item ) )
        {
            if( connected->GetNetCode() > 0 )
                nets.insert( connected->GetNetCode() );
        }
    }

    return nets;
}


/// The drag is over: the board's ratsnest is whole again (the commit's push clears it too) and the
/// highlight is what it was before the drag.
void endDragFeedback( int aBoard, DRAG& aDrag )
{
    aDrag.aim.reset();
    aDrag.courtyards.reset();

    if( aDrag.dynamic )
    {
        if( BOARD* board = SHAREDCOPPER::GetBoard( aBoard ) )
            board->GetConnectivity()->ClearLocalRatsnest();

        aDrag.dynamic.reset();
    }

    SHAREDCOPPER::ViewerMoveHighlight( aBoard, nullptr );
}

std::map<int, DRAG> g_drags;


/// The move's reference point, as EDIT_TOOL::Rotate and Flip have it during a move: where the aim's origin is now, or
/// without an aim the caller's cursor (@a aX, @a aY), less what the constraints hold the items short of it.
VECTOR2I dragPivot( int aBoard, double aX, double aY )
{
    const VECTOR2I at( KiROUND( aX ), KiROUND( aY ) );
    auto           it = g_drags.find( aBoard );

    if( it == g_drags.end() )
        return at;

    const DRAG& drag = it->second;
    return drag.aim ? drag.aim->Origin() + drag.applied : at + drag.applied - drag.asked;
}


/// R or F during a drag, as EDIT_TOOL::Rotate / Flip while EDIT_TOOL::doMoveSelection runs: the
/// dragged items change within the drag's commit (no commit of their own), then
/// BOARD_INSPECTION_TOOL::UpdateLocalRatsnest( VECTOR2I() ) builds the moving ratsnest again from
/// where the pads are now (Move() alone only translates it). Returns {"ok", "bbox"}: the items'
/// box less the drag's offset, as the drag's start box is.
std::string dragTransform( int aBoard, const std::function<void( BOARD_ITEM& )>& aEdit )
{
    auto it = g_drags.find( aBoard );

    if( it == g_drags.end() )
        return errorJson( "no drag in progress" );

    DRAG&         drag = it->second;
    BOARD*        board = SHAREDCOPPER::GetBoard( aBoard );
    TOOL_MANAGER* tools = SHAREDCOPPER::GetToolManager( aBoard );
    BOX2I         bbox;

    for( BOARD_ITEM* item : drag.items )
    {
        aEdit( *item );
        item->Normalize();

        if( item->Type() == PCB_FOOTPRINT_T )
            static_cast<FOOTPRINT*>( item )->InvalidateComponentClassCache();
    }

    // The constraints follow as after a turn outside a move. (pcbnew's move keeps solving from where it
    // began, which takes the turn back at the next step.)
    std::vector<BOARD_ITEM*> shown = drag.items;

    if( drag.constraints )
        drag.constraints->Transformed( drag.applied, shown );

    for( BOARD_ITEM* item : shown )
    {
        if( tools && tools->GetView() )
            tools->GetView()->Update( item );
    }

    for( BOARD_ITEM* item : drag.items )
        bbox.Merge( item->GetBoundingBox() );

    drag.transformed = true;

    if( drag.courtyards )
        drag.courtyards->Update();

    SHAREDCOPPER::ViewerItemsMoved( aBoard );

    if( drag.dynamic && board )
    {
        std::shared_ptr<CONNECTIVITY_DATA> connectivity = board->GetConnectivity();
        drag.dynamic = std::make_unique<CONNECTIVITY_DATA>( connectivity, drag.ratsnestItems, true );
        connectivity->BlockRatsnestItems( drag.ratsnestItems );
        connectivity->ComputeLocalRatsnest( drag.ratsnestItems, drag.dynamic.get() );
        SHAREDCOPPER::ViewerLocalRatsnestChanged( aBoard );
    }

    json j;
    j["ok"] = true;
    j["bbox"] = { bbox.GetX() - drag.applied.x, bbox.GetY() - drag.applied.y, bbox.GetWidth(), bbox.GetHeight() };
    return j.dump();
}

} // namespace


void SHAREDCOPPER::TriangulateFills( BOARD_ITEM& aItem )
{
    if( aItem.Type() == PCB_ZONE_T )
    {
        static_cast<ZONE&>( aItem ).CacheTriangulation();
    }
    else if( aItem.Type() == PCB_FOOTPRINT_T )
    {
        for( ZONE* zone : static_cast<FOOTPRINT&>( aItem ).Zones() )
            zone->CacheTriangulation();
    }
}


bool SHAREDCOPPER::InFootprintEditor( const BOARD_ITEM* aItem )
{
    const FOOTPRINT* parent = aItem ? aItem->GetParentFootprint() : nullptr;
    const BOARD*     board = parent ? parent->GetBoard() : nullptr;
    return board && board->IsFootprintHolder();
}


BOARD_ITEM* SHAREDCOPPER::EditedItem( BOARD_ITEM* aItem )
{
    return aItem->GetParentFootprint() && !InFootprintEditor( aItem ) ? aItem->GetParentFootprint() : aItem;
}


bool SHAREDCOPPER::ForFootprintEditor( TOOL_MANAGER* aMgr )
{
    const BOARD* board = static_cast<BOARD*>( aMgr->GetModel() );
    return board && board->IsFootprintHolder();
}


std::unique_ptr<BOARD_COMMIT> SHAREDCOPPER::MakeCaptureCommit( TOOL_MANAGER* aMgr, std::vector<json>* aGroups,
                                                               std::vector<BOARD_ITEM*>* aOrphans )
{
    auto commit = std::make_unique<CAPTURE_COMMIT>( aMgr );
    commit->SetSinks( aGroups, aOrphans );
    return commit;
}


json SHAREDCOPPER::PushEdit( int aBoard, const std::function<void( BOARD_COMMIT& )>& aEdit, const wxString& aMessage,
                             const std::function<void( BOARD_COMMIT& )>& aThen )
{
    std::vector<json>        groups;
    std::vector<BOARD_ITEM*> orphans;

    {
        std::unique_ptr<BOARD_COMMIT> commit = MakeCaptureCommit( GetToolManager( aBoard ), &groups, &orphans );
        aEdit( *commit );

        if( !commit->Empty() )
            commit->Push( aMessage );
    }

    if( aThen && !groups.empty() )
    {
        std::unique_ptr<BOARD_COMMIT> commit = MakeCaptureCommit( GetToolManager( aBoard ), &groups, &orphans );
        aThen( *commit );

        if( !commit->Empty() )
            commit->Push( aMessage );
    }

    json ops = MergeOpGroups( aBoard, groups );
    keepDrillSymbols( aBoard, ops );

    for( BOARD_ITEM* item : orphans )
        delete item;

    ViewerAfterCommit( aBoard );
    return { { "ok", true }, { "ops", ops } };
}


json SHAREDCOPPER::MergeOpGroups( int aBoard, const std::vector<json>& aGroups )
{
    if( aGroups.empty() )
        return json::array();

    if( aGroups.size() == 1 )
        return aGroups.front();

    BOARD*                      board = GetBoard( aBoard );
    std::vector<std::string>    order;
    std::map<std::string, json> merged;

    for( const json& group : aGroups )
    {
        for( const json& op : group )
        {
            const std::string kiid = op.value( "kiid", "" );
            auto              it = merged.find( kiid );

            if( it == merged.end() )
            {
                order.push_back( kiid );
                merged[kiid] = op;
                continue;
            }

            json&             m = it->second;
            const std::string was = m.is_object() ? m.value( "kind", "" ) : "";
            const std::string now = op.value( "kind", "" );

            if( was == "add" && now == "remove" )
            {
                m = json();                                     // never existed outside
            }
            else if( was == "remove" && now == "add" )
            {
                m["kind"] = "modify";                           // replaced
                m["after"] = op["after"];
            }
            else if( was.empty() )
            {
                m = op;
            }
            else if( now == "remove" )
            {
                json before = m.contains( "before" ) ? m["before"] : op.value( "before", json() );
                m = op;

                if( was == "add" )
                    m = json();
                else if( !before.is_null() )
                    m["before"] = before;
            }
            else
            {
                m["after"] = op["after"];                       // add or modify, newer state
            }
        }
    }

    json                  ops = json::array();
    DEFAULT_VARIANT_SCOPE inDefault( board );

    for( const std::string& kiid : order )
    {
        json& m = merged[kiid];

        if( !m.is_object() || !m.contains( "kind" ) )
            continue;

        // Put back by a later commit (a solver step): not an op, as in collect()
        if( m["kind"] == "modify" && m.contains( "before" ) && m["before"] == m["after"] )
            continue;

        if( m["kind"] == "modify" && board && board->IsFootprintHolder() )
        {
            FpLibChange( board, m );
        }
        else if( m["kind"] == "modify" && board && m.contains( "before" ) )
        {
            // The property list of the whole interaction, checked like a single commit's
            std::string                 err;
            std::unique_ptr<BOARD_ITEM> before;
            BOARD_ITEM*                 live = resolveTop( board, kiid );

            m.erase( "props" );
            m.erase( "complete" );

            // (a generator that was made anew counts as a whole: it has other members now, and looking for the ones that
            // are gone goes through the whole board for each)
            if( live && live->Type() != PCB_GENERATOR_T )
                before = createFromState( board, m["before"].get<std::string>(), &err );

            if( before && live && before->Type() == live->Type() )
            {
                const json                  names = changedProps( before.get(), live );
                std::unique_ptr<BOARD_ITEM> probe( static_cast<BOARD_ITEM*>( before->Clone() ) );
                size_t failed = applyProps( probe.get(), live, propNames( names ) );

                m["props"] = names;
                m["complete"] = failed == 0 && !names.empty() && formatItem( probe.get() ) == formatItem( live );
            }
        }

        ops.push_back( std::move( m ) );
    }

    return ops;
}


namespace
{
/// The zones an edit of @a aItem leaves stale, as BOARD_COMMIT::propagateDamage decides for pcbnew's
/// "Automatically refill zones": a changed zone itself, and every zone (rule areas excepted) sharing a
/// copper layer with the item, or any layer for board outlines, whose bounding box meets the item's.
/// Children (a footprint's pads) count on their own layers.
void propagateDamage( BOARD* aBoard, BOARD_ITEM* aItem, std::set<ZONE*>& aStale )
{
    if( aItem->Type() == PCB_ZONE_T )
    {
        // (a before-state is a detached copy: the zone on the board is the one to refill)
        if( ZONE* live = dynamic_cast<ZONE*>( aBoard->ResolveItem( aItem->m_Uuid, true ) ) )
        {
            if( !live->GetIsRuleArea() )
                aStale.insert( live );
        }
    }

    aItem->RunOnChildren(
            [&]( BOARD_ITEM* aChild )
            {
                propagateDamage( aBoard, aChild, aStale );
            },
            RECURSE_MODE::NO_RECURSE );

    BOX2I bbox = aItem->GetBoundingBox();
    LSET  layers = aItem->GetLayerSet();

    if( layers.test( Edge_Cuts ) || layers.test( Margin ) )
        layers = LSET::PhysicalLayersMask();
    else
        layers &= LSET::AllCuMask();

    if( layers.none() )
        return;

    for( ZONE* zone : aBoard->Zones() )
    {
        if( !zone->GetIsRuleArea() && ( zone->GetLayerSet() & layers ).any()
            && zone->GetBoundingBox().Intersects( bbox ) )
        {
            aStale.insert( zone );
        }
    }
}
} // namespace


std::vector<ZONE*> SHAREDCOPPER::StaleZones( int aBoard, const json& aOps )
{
    BOARD*          board = GetBoard( aBoard );
    std::set<ZONE*> stale;

    if( !board || !aOps.is_array() )
        return {};

    for( const json& op : aOps )
    {
        if( !op.is_object() )
            continue;

        const std::string kind = op.value( "kind", "" );

        // Where the item was (its before-state) and where it is now
        if( kind != "add" && op.contains( "before" ) && op["before"].is_string() )
        {
            std::string                 err;
            std::unique_ptr<BOARD_ITEM> before = createFromState( board, op["before"].get<std::string>(), &err );

            if( before )
                propagateDamage( board, before.get(), stale );
        }

        if( kind != "remove" )
        {
            if( BOARD_ITEM* live = resolveTop( board, op.value( "kiid", "" ) ) )
                propagateDamage( board, live, stale );
        }
    }

    // In the board's order, so every copy fills them alike
    std::vector<ZONE*> zones;

    for( ZONE* zone : board->Zones() )
    {
        if( stale.count( zone ) )
            zones.push_back( zone );
    }

    return zones;
}


namespace
{
std::string collabApply( int aBoard, const std::string& aOpsJson, bool aCapture, int aFlags = SKIP_TEARDROPS );
std::string collabRedo( int aBoard, const std::string& aOpsJson );
}


std::string SHAREDCOPPER::CollabRedo( int aBoard, const std::string& aOpsJson )
{
    try
    {
        return collabRedo( aBoard, aOpsJson );
    }
    catch( const IO_ERROR& e )
    {
        return errorJson( "the core failed making the edit again: " + utf8( e.What() ) );
    }
    catch( const std::exception& e )
    {
        return errorJson( std::string( "the core failed making the edit again: " ) + e.what() );
    }
}


std::string SHAREDCOPPER::CollabApply( int aBoard, const std::string& aOpsJson, bool aCapture )
{
    // KiCad code that throws must not unwind into the caller (the server's or a page's session):
    // the group is refused with what went wrong
    try
    {
        return collabApply( aBoard, aOpsJson, aCapture );
    }
    catch( const IO_ERROR& e )
    {
        return errorJson( "the core failed applying the group: " + utf8( e.What() ) );
    }
    catch( const std::exception& e )
    {
        return errorJson( std::string( "the core failed applying the group: " ) + e.what() );
    }
}


namespace
{
/// Is @a aZone, a state, @a aOther but for its fill?
bool onlyFillDiffers( ZONE& aZone, ZONE& aOther )
{
    for( ZONE* zone : { &aZone, &aOther } )
    {
        zone->UnFill();
        zone->SetNeedRefill( false );
    }

    return serializeState( &aZone ) == serializeState( &aOther );
}


std::string collabRedo( int aBoard, const std::string& aOpsJson )
{
    using namespace SHAREDCOPPER;
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errorJson( "bad board handle" );

    const json ops = json::parse( aOpsJson, nullptr, false );

    if( !ops.is_array() )
        return errorJson( "ops must be a JSON array" );

    json                  plan = json::array();
    std::set<std::string> fills;
    int                   gone = 0;

    for( const json& op : ops )
    {
        const std::string kind = op.value( "kind", "" );
        const std::string kiid = op.value( "kiid", "" );
        const std::string state = op.value( kind == "remove" ? "before" : "after", "" );
        const bool        complete = op.value( "complete", false ) && op.contains( "props" ) && !op["props"].empty();
        const json        changed = complete ? json{ { "kind", "props" }, { "kiid", kiid }, { "state", state }, { "props", op["props"] } }
                                             : json{ { "kind", "modify" }, { "kiid", kiid }, { "state", state } };

        // (the project file and its pieces are always there)
        if( kiid == PROJECT_FILE_KIID || BoardPieceIs( kiid ) )
        {
            plan.push_back( changed );
            continue;
        }

        const bool there = board->ResolveItem( kiidFrom( kiid ), true ) != nullptr;

        if( op.value( "type", "" ) == "ZONE" )
        {
            std::string                 err;
            std::unique_ptr<BOARD_ITEM> item = createFromState( board, state, &err );
            ZONE*                       zone = dynamic_cast<ZONE*>( item.get() );

            // Teardrops are made for the board as it is now
            if( zone && zone->IsTeardropArea() )
                continue;

            if( zone && zone->IsFilled() && kind != "remove" )
                fills.insert( kiid );

            if( zone && kind == "modify" )
            {
                std::unique_ptr<BOARD_ITEM> was = createFromState( board, op.value( "before", "" ), &err );
                ZONE*                       before = dynamic_cast<ZONE*>( was.get() );

                if( before && onlyFillDiffers( *zone, *before ) )
                    continue;
            }
        }

        if( kind == "remove" )
        {
            if( there )
                plan.push_back( { { "kind", "remove" }, { "kiid", kiid } } );
        }
        else if( kind == "add" )
        {
            plan.push_back( { { "kind", there ? "modify" : "add" }, { "kiid", kiid }, { "state", state } } );
        }
        else if( there )
        {
            plan.push_back( changed );
        }
        else
        {
            gone++;
        }
    }

    json made = json::array();

    if( !plan.empty() )
    {
        json r = json::parse( collabApply( aBoard, plan.dump(), true, 0 ) );

        if( !r.value( "ok", false ) )
            return r.dump();

        made = r["ops"];
    }

    std::erase_if( fills,
                   [&]( const std::string& kiid )
                   {
                       return !board->ResolveItem( kiidFrom( kiid ), true );
                   } );

    // (an edit whose every item is gone leaves no fills behind)
    if( !fills.empty() && ( !made.empty() || !gone ) )
    {
        // With those the edit leaves stale, at once: a fill keeps clear of the others (its teardrops' too)
        for( ZONE* zone : StaleZones( aBoard, made ) )
            fills.insert( kiidStr( zone->m_Uuid ) );

        const json filled = fills;
        json r = json::parse( ZoneFill( aBoard, filled.dump(), false ) );

        if( !r.value( "ok", false ) )
            return r.dump();

        made = MergeOpGroups( aBoard, { made, r["ops"] } );
    }

    return json{ { "ok", true }, { "ops", made }, { "gone", gone }, { "filled", !fills.empty() } }.dump();
}


/// @param aFlags SKIP_TEARDROPS, or 0 to make the teardrops anew where the ops leave them stale, as a local edit does.
std::string collabApply( int aBoard, const std::string& aOpsJson, bool aCapture, int aFlags )
{
    using namespace SHAREDCOPPER;
    BOARD*        board = GetBoard( aBoard );
    TOOL_MANAGER* tools = GetToolManager( aBoard );

    if( !board || !tools )
        return errorJson( "bad board handle" );

    json ops = json::parse( aOpsJson, nullptr, false );

    if( !ops.is_array() )
        return errorJson( "ops must be a JSON array" );

    const MANY_LOOKUPS lookups( board, ops.size() );

    // (a net an op names that the board lacks is made by BOARD_CONNECTED_ITEM::UnpackNet())
    const unsigned netsBefore = board->GetNetCount();

    // Validate everything and build the new items before touching the board
    struct PREPARED
    {
        std::string                 kind;
        BOARD_ITEM*                 target = nullptr;
        std::unique_ptr<BOARD_ITEM> item;
        std::vector<wxString>       props;
        bool                        replace = false;   ///< a modify that changes the item's type
        std::string                 state;             ///< a group's or generator's (set after the rest)
    };

    std::vector<PREPARED>      prepared;
    std::set<std::string>      seenAdds;
    std::optional<std::string> projectFile;   ///< the project file's new text (project_file.h)

    struct PIECE_STATE
    {
        std::string              kiid;
        json                     state;
        std::vector<std::string> props;   ///< a props op's values (empty: the whole state)
    };

    std::vector<PIECE_STATE> pieceStates;   ///< in op order

    for( size_t i = 0; i < ops.size(); ++i )
    {
        const json& op = ops[i];
        PREPARED    p;
        p.kind = op.value( "kind", "" );
        std::string kiid = op.value( "kiid", "" );
        std::string err;

        if( kiid.empty() )
            return errorJson( "op without kiid", i );

        // The board's project file: one item, always there, set as a whole
        if( kiid == SHAREDCOPPER::PROJECT_FILE_KIID )
        {
            if( p.kind != "modify" && p.kind != "props" )
                return errorJson( "project-file can only be modified", i );

            if( !board->GetProject() )
                return errorJson( "project-file: the board has no project", i );

            std::string text = SHAREDCOPPER::Base64Decode( op.value( "state", "" ) );

            if( !json::parse( text, nullptr, false, true ).is_object() )
                return errorJson( "project-file: the state is not a KiCad project file (a JSON object)", i );

            projectFile = text;
            continue;
        }

        // Board Setup's pieces of the project file (board_setup.h): set after the whole file, a props op
        // (the server's per-property merge, undo) only on the values it names
        if( SHAREDCOPPER::BoardPieceIs( kiid ) )
        {
            if( p.kind != "modify" && p.kind != "props" )
                return errorJson( kiid + " can only be modified", i );

            if( !board->GetProject() )
                return errorJson( kiid + ": the board has no project", i );

            json state = json::parse( SHAREDCOPPER::Base64Decode( op.value( "state", "" ) ), nullptr, false );

            if( !state.is_object() )
                return errorJson( kiid + ": the state is not KiCad's settings JSON", i );

            std::vector<std::string> props;

            if( p.kind == "props" )
            {
                for( const json& name : op.value( "props", json::array() ) )
                {
                    if( name.is_string() )
                        props.push_back( name.get<std::string>() );
                }
            }

            pieceStates.push_back( { kiid, state, props } );
            continue;
        }

        BOARD_ITEM* existing = board->ResolveItem( kiidFrom( kiid ), true );

        if( p.kind == "add" )
        {
            if( existing || seenAdds.count( kiid ) )
                return errorJson( "add: an item with KIID " + kiid + " already exists", i );

            p.item = createFromState( board, op.value( "state", "" ), &err );

            if( !p.item )
                return errorJson( "add: " + err, i );

            if( kiidStr( p.item->m_Uuid ) != kiid )
                return errorJson( "add: state KIID does not match the op's", i );

            // A footprint's children must not collide with live items either
            bool clash = false;
            p.item->RunOnChildren(
                    [&]( BOARD_ITEM* c )
                    {
                        clash |= board->ResolveItem( c->m_Uuid, true ) != nullptr;
                    },
                    RECURSE_MODE::RECURSE );

            if( clash )
                return errorJson( "add: a child KIID of " + kiid + " is already in use", i );

            if( isGrouping( p.item->Type() ) )
                p.state = op.value( "state", "" );

            seenAdds.insert( kiid );
        }
        else if( p.kind == "modify" || p.kind == "props" || p.kind == "remove" )
        {
            if( !existing )
                return errorJson( p.kind + ": no item with KIID " + kiid + " (deleted?)", i );

            if( !isSyncable( existing ) )
                return errorJson( p.kind + ": " + kiid + " is not a top-level board item", i );

            // (their ops carry whole states: setting a generator's properties changes its members)
            if( p.kind == "props" && isGrouping( existing->Type() ) )
                return errorJson( "props: " + kiid + " is a group or generator, set as a whole", i );

            p.target = existing;

            if( p.kind != "remove" )
            {
                p.item = createFromState( board, op.value( "state", "" ), &err );

                if( !p.item )
                    return errorJson( p.kind + ": " + err, i );

                if( p.item->m_Uuid != existing->m_Uuid )
                    return errorJson( p.kind + ": state is of another item", i );

                // A modify may change the item's type (a file whose writer reuses a UUID for an item
                // of another kind): the item is replaced. A property merge needs the same type.
                if( p.item->Type() != existing->Type() )
                {
                    if( p.kind == "props" || isGrouping( p.item->Type() ) || isGrouping( existing->Type() ) )
                        return errorJson( p.kind + ": state is of another type", i );

                    p.replace = true;
                }

                if( p.kind == "modify" && isGrouping( existing->Type() ) )
                    p.state = op.value( "state", "" );
            }

            if( p.kind == "props" )
            {
                p.props = propNames( op.value( "props", json::array() ) );

                if( p.props.empty() )
                    return errorJson( "props: no property names", i );
            }
        }
        else
        {
            return errorJson( "unknown op kind '" + p.kind + "'", i );
        }

        if( p.item )
            SHAREDCOPPER::TriangulateFills( *p.item );

        prepared.push_back( std::move( p ) );
    }

    // The project file first, so the commit's items see its net classes: as opening the project,
    // then what pcbnew does once a board is loaded (PCB_EDIT_FRAME::onBoardLoaded)
    std::string projectBefore;

    if( projectFile )
    {
        std::string err;
        projectBefore = projectFileText( board );

        // A project file KiCad wrote (an import) has no custom rules of ours: the board keeps its own
        // (an import of the .kicad_dru sets them with the "design-rules" piece)
        if( !SHAREDCOPPER::ProjectFileRules( *projectFile ) )
        {
            if( std::optional<std::string> rules = SHAREDCOPPER::ProjectFileRules( projectBefore ) )
                projectFile = SHAREDCOPPER::ProjectFileWithRules( *projectFile, *rules );
        }

        if( !SHAREDCOPPER::ReloadProjectFile( *board->GetProject(), *projectFile, &err ) )
            return errorJson( err );

        if( std::optional<std::string> rules = SHAREDCOPPER::ProjectFileRules( *projectFile ) )
            SHAREDCOPPER::SetBoardRules( *board, *rules );

        projectFileLoaded( board );
    }

    // Then the pieces, as Board and Schematic Setup set them (and pcbnew after its dialog: the nets
    // take their classes again, every item is drawn again). The board file's go first: the stackup
    // (its copper count), the layers, then the stackup again for the values of layers they enable.
    auto order = []( const PIECE_STATE& aPiece )
    {
        return aPiece.kiid == "board-stackup" ? 0 : aPiece.kiid == "board-layers" ? 1 : 3;
    };

    std::stable_sort( pieceStates.begin(), pieceStates.end(),
                      [&]( const PIECE_STATE& a, const PIECE_STATE& b )
                      {
                          return order( a ) < order( b );
                      } );

    std::vector<std::string>    pieceKiids;  ///< the pieces to report, each once
    std::map<std::string, json> pieceBefore;
    bool                        boardFile = false;
    bool                        layersInGroup = false;

    for( const PIECE_STATE& ps : pieceStates )
    {
        if( !pieceBefore.count( ps.kiid ) )
        {
            pieceKiids.push_back( ps.kiid );
            pieceBefore[ps.kiid] = SHAREDCOPPER::BoardPieceJson( *board, ps.kiid );
        }

        boardFile |= SHAREDCOPPER::BoardFilePieceIs( ps.kiid );
        layersInGroup |= ps.kiid == "board-layers";
    }

    // (a board-file piece can change another: fewer layers, the stackup; a finish, its stackup)
    std::map<std::string, json> filesBefore;

    if( boardFile )
    {
        for( const std::string& kiid : SHAREDCOPPER::BoardFilePieceKiids() )
            filesBefore[kiid] = SHAREDCOPPER::BoardPieceJson( *board, kiid );
    }

    if( layersInGroup )
    {
        std::vector<PIECE_STATE> again;

        for( const PIECE_STATE& ps : pieceStates )
        {
            if( ps.kiid == "board-stackup" )
                again.push_back( ps );
        }

        auto after = std::find_if( pieceStates.begin(), pieceStates.end(),
                                   [&]( const PIECE_STATE& ps )
                                   {
                                       return order( ps ) > 1;
                                   } );
        pieceStates.insert( after, again.begin(), again.end() );
    }

    const LSET enabledBefore = board->GetEnabledLayers();

    for( const PIECE_STATE& ps : pieceStates )
    {
        json now = SHAREDCOPPER::BoardPieceJson( *board, ps.kiid );
        json state = ps.state;

        if( !ps.props.empty() )
        {
            std::optional<json> merged = SHAREDCOPPER::MergeJsonProps( now, ps.state, ps.props );

            if( !merged )
                return errorJson( ps.kiid + ": a props op needs JSON states and pointers" );

            state = *merged;
        }

        SHAREDCOPPER::BoardPieceSet( *board, ps.kiid, state );
    }

    const LSET enabledAfter = board->GetEnabledLayers();
    const LSET removedLayers = enabledBefore & ~enabledAfter;

    // An item put on a layer the board does not have (drawn while someone removed the layer): refused,
    // the pieces put back
    if( enabledAfter != enabledBefore || !prepared.empty() )
    {
        for( size_t i = 0; i < prepared.size(); ++i )
        {
            const PREPARED& p = prepared[i];

            if( !p.item || p.kind == "props" || !SHAREDCOPPER::ItemOffBoardLayers( *board, *p.item ) )
                continue;

            if( p.target && SHAREDCOPPER::ItemOffBoardLayers( *board, *p.target ) )
                continue;

            std::string kiid = kiidStr( p.item->m_Uuid );

            for( const auto& [k, before] : filesBefore )
                SHAREDCOPPER::BoardPieceSet( *board, k, before );

            return errorJson( p.kind + ": " + kiid + " is on a layer this board does not have" );
        }
    }

    json pieceOps = json::array();

    auto report = [&]( const std::string& aKiid, const json& aBefore )
    {
        pieceOps.push_back( { { "kind", "modify" },
                              { "kiid", aKiid },
                              { "type", SHAREDCOPPER::BoardPieceType( aKiid ) },
                              { "before", SHAREDCOPPER::Base64Encode( aBefore.dump() ) },
                              { "after", SHAREDCOPPER::Base64Encode( SHAREDCOPPER::BoardPieceJson( *board, aKiid ).dump() ) } } );
    };

    for( const std::string& kiid : pieceKiids )
        report( kiid, pieceBefore[kiid] );

    for( const auto& [kiid, before] : filesBefore )
    {
        if( !pieceBefore.count( kiid ) && SHAREDCOPPER::BoardPieceJson( *board, kiid ) != before )
            report( kiid, before );
    }

    if( !pieceStates.empty() )
    {
        if( enabledAfter != enabledBefore )
            board->BuildConnectivity();

        projectFileLoaded( board );
        SHAREDCOPPER::ViewerProjectSettingsChanged( aBoard );
    }

    // Apply in one commit. Remote ops are not the local user's edits: no undo entry, and none of a
    // local edit's side effects (teardrops, but for CollabRedo(); zone refill needs a frame, so never runs here).
    CAPTURE_COMMIT commit( tools );

    std::map<KIID, BOARD_ITEM*> made;
    std::set<const EDA_ITEM*>   gone;

    auto addItem = [&]( BOARD_ITEM* aItem )
    {
        commit.Add( aItem );
        made[aItem->m_Uuid] = aItem;
    };

    std::optional<DEFAULT_VARIANT_SCOPE> inDefault;

    for( PREPARED& p : prepared )
    {
        // Groups and generators after everything else: their members may be among the items added
        if( !p.state.empty() )
            continue;

        if( p.kind == "add" )
        {
            addItem( p.item.release() );
        }
        else if( p.kind == "remove" )
        {
            if( EDA_GROUP* group = dynamic_cast<EDA_GROUP*>( p.target ) )
                SHAREDCOPPER::SelectionReleaseGroup( aBoard, group );

            commit.Remove( p.target );
            gone.insert( p.target );
        }
        else if( p.kind == "modify" && ( p.target->Type() == PCB_FOOTPRINT_T || p.replace ) )
        {
            // As the API: a footprint is replaced, the commit and view can't follow new children
            // (and so is an item whose type changes)
            EDA_GROUP* parentGroup = p.target->GetParentGroup();

            // (a state from before they were part of it doesn't change the component classes)
            if( p.target->Type() == PCB_FOOTPRINT_T && p.item->Type() == PCB_FOOTPRINT_T )
            {
                const FOOTPRINT* was = static_cast<const FOOTPRINT*>( p.target );
                FOOTPRINT*       now = static_cast<FOOTPRINT*>( p.item.get() );

                if( !now->GetStaticComponentClass() )
                    now->SetStaticComponentClass( was->GetStaticComponentClass() );
            }

            commit.Remove( p.target );
            gone.insert( p.target );
            BOARD_ITEM* added = p.item.release();
            addItem( added );

            if( PCB_GROUP* group = dynamic_cast<PCB_GROUP*>( parentGroup ) )
                group->AddItem( added );
        }
        else if( p.kind == "modify" )
        {
            EDA_GROUP*  parentGroup = p.target->GetParentGroup();
            BOARD_ITEM* parent = p.target->GetParent();

            commit.Modify( p.target );
            p.target->CopyFrom( p.item.get() );

            if( parentGroup )
                p.target->SetParentGroup( parentGroup );

            if( parent )
                p.target->SetParent( parent );
        }
        else // props
        {
            commit.Modify( p.target );

            if( !inDefault )
                inDefault.emplace( board );

            if( size_t failed = applyProps( p.target, p.item.get(), p.props, tools ) )
                wxLogTrace( wxS( "SHAREDCOPPER_COLLAB" ), wxS( "%zu properties failed to apply" ), failed );
        }
    }

    inDefault.reset();

    // (a group can be a member of another)
    for( PREPARED& p : prepared )
    {
        if( !p.state.empty() && p.kind == "add" )
            made[p.item->m_Uuid] = p.item.get();
    }

    for( PREPARED& p : prepared )
    {
        if( p.state.empty() )
            continue;

        PCB_GROUP*  group = static_cast<PCB_GROUP*>( p.kind == "add" ? p.item.get() : p.target );
        std::string err;

        if( p.kind == "modify" )
        {
            commit.Modify( p.target );
            SHAREDCOPPER::SelectionReleaseGroup( aBoard, group );
        }

        if( !setGroupState( board, group, p.state, made, gone, &err ) )
        {
            commit.Revert();
            return errorJson( p.kind + ": " + err );
        }

        if( p.kind == "add" )
            addItem( p.item.release() );
    }

    // What is left on layers the pieces disabled goes (items the group does not name: someone's
    // added there meanwhile)
    if( removedLayers.any() )
    {
        std::set<BOARD_ITEM*> named;

        for( const PREPARED& p : prepared )
            named.insert( p.target );

        SHAREDCOPPER::RemoveItemsOffLayers( *board, commit, removedLayers, named );
    }

    // (what others add doesn't join the group this client is in)
    json captured = pushCaptured( aBoard, commit, wxS( "Remote edit" ), aFlags | SKIP_ENTERED_GROUP );

    // Nets made by the group's items take their net classes from the project's patterns and assignments, as
    // a load of the board gives them (UnpackNet() leaves the default class)
    if( board->GetNetCount() > netsBefore )
        board->SynchronizeNetsAndNetClasses( false );

    if( projectFile )
    {
        captured.push_back( { { "kind", "modify" },
                              { "kiid", SHAREDCOPPER::PROJECT_FILE_KIID },
                              { "type", "PROJECT_FILE" },
                              { "before", SHAREDCOPPER::Base64Encode( projectBefore ) },
                              { "after", SHAREDCOPPER::Base64Encode( projectFileText( board ) ) } } );
    }

    for( const json& op : pieceOps )
        captured.push_back( op );

    return opsJson( aCapture ? captured : json::array() );
}
} // namespace


std::string SHAREDCOPPER::BoardProjectFileText( int aBoard )
{
    BOARD* board = GetBoard( aBoard );
    return board && board->GetProject() ? projectFileText( board ) : std::string();
}


std::string SHAREDCOPPER::BoardProjectPieces( int aBoard )
{
    BOARD* board = GetBoard( aBoard );

    if( !board || !board->GetProject() )
        return R"({"ok":false,"error":"the board has no project"})";

    json pieces = json::object();
    json defaults = json::object();

    for( const std::string& kiid : BoardPieceKiids() )
    {
        pieces[kiid] = BoardPieceJson( *board, kiid );
        defaults[kiid] = BoardPieceDefault( *board, kiid );
    }

    // (the embedded files' page lists them with their sizes)
    pieces["board-embedded-files"] = EmbeddedView( *board->GetEmbeddedFiles(), pieces["board-embedded-files"] );
    defaults.erase( "board-embedded-files" );

    return json{ { "ok", true },
                 { "pieces", pieces },
                 { "defaults", defaults },
                 { "severities", BoardSeverityRows() },
                 { "choices", BoardFileChoices() } }
            .dump();
}


namespace
{

/// Board Setup's changes ({"<JSON pointer>": value}) on a piece's state; KiCad's message, or "".
std::string applyChanges( const std::string& aKiid, const json& aChanges, json& aWant, std::string* aInvalid )
{
    for( const auto& [pointer, value] : aChanges.items() )
    {
        json::json_pointer ptr;
        *aInvalid = pointer;

        try
        {
            ptr = json::json_pointer( pointer );
        }
        catch( const std::exception& )
        {
            return "not a JSON pointer: " + pointer;
        }

        bool ours = false, inside = false;

        for( const std::string& p : SHAREDCOPPER::BoardPiecePointers( aKiid ) )
        {
            ours |= pointer == p || pointer.rfind( p + "/", 0 ) == 0;
            inside |= pointer.rfind( p + "/", 0 ) == 0;
        }

        if( !ours )
            return pointer + " is not a setting of " + aKiid;

        if( value.is_null() && inside )
        {
            if( aWant.contains( ptr ) && aWant[ptr.parent_pointer()].is_object() )
                aWant[ptr.parent_pointer()].erase( ptr.back() );
        }
        else
        {
            aWant[ptr] = value;
        }
    }

    aInvalid->clear();
    return "";
}


/// The op of a piece changed by this copy, with the pointers that changed (complete: setting them on
/// "before" gives "after").
json pieceOp( const std::string& aKiid, const json& aBefore, const json& aAfter )
{
    std::vector<std::string> props;
    std::function<void( const json&, const json&, const json::json_pointer& )> diff =
            [&]( const json& a, const json& b, const json::json_pointer& at )
    {
        if( a.is_object() && b.is_object() )
        {
            std::set<std::string> keys;

            for( const auto& [k, v] : a.items() )
                keys.insert( k );

            for( const auto& [k, v] : b.items() )
                keys.insert( k );

            for( const std::string& k : keys )
            {
                if( !a.contains( k ) || !b.contains( k ) )
                    props.push_back( ( at / k ).to_string() );
                else
                    diff( a[k], b[k], at / k );
            }
        }
        else if( a != b )
        {
            props.push_back( at.to_string() );
        }
    };

    diff( aBefore, aAfter, json::json_pointer() );
    return { { "kind", "modify" },
             { "kiid", aKiid },
             { "type", SHAREDCOPPER::BoardPieceType( aKiid ) },
             { "before", SHAREDCOPPER::Base64Encode( aBefore.dump() ) },
             { "after", SHAREDCOPPER::Base64Encode( aAfter.dump() ) },
             { "props", props },
             { "complete", true } };
}


} // namespace


json SHAREDCOPPER::EditBoardFile( int aBoard, const std::function<void( BOARD& )>& aEdit )
{
    BOARD* board = SHAREDCOPPER::GetBoard( aBoard );

    std::map<std::string, json> before;

    for( const std::string& kiid : SHAREDCOPPER::BoardFilePieceKiids() )
        before[kiid] = SHAREDCOPPER::BoardPieceJson( *board, kiid );

    const LSET enabledBefore = board->GetEnabledLayers();
    aEdit( *board );
    const LSET enabledAfter = board->GetEnabledLayers();

    json ops = json::array();

    for( const std::string& kiid : SHAREDCOPPER::BoardFilePieceKiids() )
    {
        json after = SHAREDCOPPER::BoardPieceJson( *board, kiid );

        if( after != before[kiid] )
            ops.push_back( pieceOp( kiid, before[kiid], after ) );
    }

    if( enabledAfter != enabledBefore )
    {
        json items = SHAREDCOPPER::PushEdit(
                aBoard,
                [&]( BOARD_COMMIT& aCommit )
                {
                    SHAREDCOPPER::RemoveItemsOffLayers( *board, aCommit, enabledBefore & ~enabledAfter, {} );
                    SHAREDCOPPER::HolesOnInnerLayers( *board, aCommit );
                },
                wxS( "Board Setup" ) );

        for( const json& op : items["ops"] )
            ops.push_back( op );

        board->BuildConnectivity();
    }

    if( !ops.empty() )
    {
        projectFileLoaded( board );
        SHAREDCOPPER::ViewerProjectSettingsChanged( aBoard );
    }

    return ops;
}


namespace
{

/// One of the board file's pieces set by this copy
json setBoardFilePiece( int aBoard, const std::string& aKiid, json aWant )
{
    json ops = SHAREDCOPPER::EditBoardFile(
            aBoard,
            [&]( BOARD& aEdited )
            {
                // (Physical Stackup's OK makes the stackup the file's)
                if( aKiid == "board-stackup" && aWant != SHAREDCOPPER::BoardPieceJson( aEdited, aKiid ) )
                    aWant["has_stackup"] = true;

                SHAREDCOPPER::BoardPieceSet( aEdited, aKiid, aWant );
            } );

    return { { "ok", true },
             { "ops", ops },
             { "state", SHAREDCOPPER::BoardPieceJson( *SHAREDCOPPER::GetBoard( aBoard ), aKiid ) } };
}

} // namespace


json SHAREDCOPPER::BoardPieceOp( BOARD& aBoard, const std::string& aKiid, const json& aBefore )
{
    return pieceOp( aKiid, aBefore, BoardPieceJson( aBoard, aKiid ) );
}


std::string SHAREDCOPPER::BoardEmbeddedFileAdd( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   in = json::parse( aJson, nullptr, false );

    auto fail = []( const std::string& aError )
    {
        return json{ { "ok", false }, { "error", aError }, { "ops", json::array() } }.dump();
    };

    if( !board || !board->GetProject() || !in.is_object() )
        return fail( "the board has no project" );

    std::string name = in.value( "name", "" );
    std::string error;
    json        entry = EmbeddedEntry( name, SHAREDCOPPER::Base64Decode( in.value( "data", "" ) ), &error );

    if( entry.is_null() )
        return fail( error );

    json pointer = ( json::json_pointer( "/files" ) / name ).to_string();
    json set = { { "kiid", "board-embedded-files" }, { "changes", { { pointer.get<std::string>(), entry } } } };
    return BoardProjectPieceSet( aBoard, set.dump() );
}


std::string SHAREDCOPPER::BoardEmbeddedFileData( int aBoard, const std::string& aName )
{
    BOARD*      board = GetBoard( aBoard );
    std::string bytes;

    if( !board || !EmbeddedBytes( *board->GetEmbeddedFiles(), aName, &bytes ) )
        return json{ { "ok", false }, { "error", "Failed to open file '" + aName + "'." } }.dump();

    return json{ { "ok", true }, { "name", aName }, { "data", SHAREDCOPPER::Base64Encode( bytes ) } }.dump();
}


std::string SHAREDCOPPER::BoardSetupRemovals( int aBoard, const std::string& aJson )
{
    BOARD*      board = GetBoard( aBoard );
    json        in = json::parse( aJson, nullptr, false );
    std::string kiid = in.is_object() ? in.value( "kiid", "" ) : "";

    if( !board || !board->GetProject() || !BoardFilePieceIs( kiid ) || !in.contains( "changes" )
        || !in["changes"].is_object() )
    {
        return R"({"ok":false,"error":"no such Board Setup change"})";
    }

    json        want = BoardPieceJson( *board, kiid );
    std::string invalid;
    std::string problem = applyChanges( kiid, in["changes"], want, &invalid );

    if( problem.empty() )
        problem = BoardPieceCheck( kiid, want, &invalid );

    // (the Set reports it)
    if( !problem.empty() )
        return R"({"ok":true,"layers":[],"items":0,"footprintLayers":[]})";

    json out = BoardRemovals( *board, board->GetEnabledLayers() & ~BoardLayersAfter( *board, kiid, want ) );
    out["ok"] = true;
    return out.dump();
}


std::string SHAREDCOPPER::BoardSetupStackup( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   in = json::parse( aJson, nullptr, false );

    if( !board || !board->GetProject() || !in.is_object() )
        return R"({"ok":false,"error":"the board has no project"})";

    json state = in.value( "state", json::object() );
    int  count = in.value( "copper_layers", board->GetCopperLayerCount() );

    if( count < 2 || count > 32 || count % 2 )
        return R"({"ok":false,"error":"The number of copper layers must be an even number from 2 to 32."})";

    json out = BoardStackupPreview( *board, state, count );
    out["ok"] = true;
    out["report"] = BoardStackupText( *board );
    return out.dump();
}


std::string SHAREDCOPPER::BoardProjectPieceSet( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board || !board->GetProject() )
        return R"({"ok":false,"error":"the board has no project","ops":[]})";

    json        in = json::parse( aJson, nullptr, false );
    std::string kiid = in.is_object() ? in.value( "kiid", "" ) : "";

    auto fail = []( const std::string& aError, const std::string& aInvalid = "" )
    {
        json j = { { "ok", false }, { "error", aError }, { "ops", json::array() } };

        if( !aInvalid.empty() )
            j["invalid"] = aInvalid;

        return j.dump();
    };

    if( !BoardPieceIs( kiid ) )
        return fail( "no Board Setup page '" + kiid + "'" );

    if( !in.contains( "changes" ) || !in["changes"].is_object() )
        return fail( "changes: {\"<JSON pointer>\": value}" );

    // As the schematic's SchSetupSet() (sch_setup.h): the changes on the piece as it is here, the same
    // checks, one op with the pointers that changed
    json        before = BoardPieceJson( *board, kiid );
    json        want = before;
    std::string where;

    if( std::string problem = applyChanges( kiid, in["changes"], want, &where ); !problem.empty() )
        return fail( problem, where );

    if( std::string problem = BoardPieceCheckChanges( kiid, before, in["changes"], &where ); !problem.empty() )
        return fail( problem, where );

    BoardPieceNormalize( kiid, want );

    std::string invalid;
    std::string problem = BoardPieceCheck( kiid, want, &invalid, board );

    if( !problem.empty() )
        return fail( problem, invalid );

    if( BoardFilePieceIs( kiid ) )
        return setBoardFilePiece( aBoard, kiid, want ).dump();

    BoardPieceSet( *board, kiid, want );

    json after = BoardPieceJson( *board, kiid );

    // The parameters' own ranges (PARAM's min and max: a value outside loads as the default), for the
    // board's pages (the shared ones' checks are the panels' alone, as in SchSetupSet(); lists the loader
    // completes or renumbers, as tuning profiles, component classes and layer pairs, differ by design)
    if( !ProjectPieceIs( kiid ) && kiid != "board-tuning-profiles" && kiid != "board-component-classes"
        && kiid != "board-drc-exclusions" && kiid != "board-layer-pairs"
        && kiid != "board-embedded-files" && kiid != "board-layer-presets" && kiid != "board-bom-presets" )
    {
        for( const auto& [pointer, value] : in["changes"].items() )
        {
            json::json_pointer ptr( pointer );
            bool kept = want.contains( ptr ) ? after.contains( ptr ) && sameSettings( after[ptr], want[ptr] )
                                             : !after.contains( ptr );

            if( !kept )
            {
                BoardPieceSet( *board, kiid, before );
                return fail( pointer + ": out of range", pointer );
            }
        }
    }

    projectFileLoaded( board );
    ViewerProjectSettingsChanged( aBoard );

    json ops = json::array();

    if( after != before )
        ops.push_back( pieceOp( kiid, before, after ) );

    return json{ { "ok", true }, { "ops", ops }, { "state", after } }.dump();
}


std::string SHAREDCOPPER::BoardProjectPiecesSet( int aBoard, const std::string& aJson )
{
    const json        in = json::parse( aJson, nullptr, false );
    std::vector<json> groups;

    if( !in.is_array() )
        return errorJson( "changes: [{\"kiid\", \"changes\"}]" );

    for( const json& set : in )
    {
        json r = json::parse( BoardProjectPieceSet( aBoard, set.dump() ) );

        if( !r.value( "ok", false ) )
        {
            // All of them, or none
            for( auto it = groups.rbegin(); it != groups.rend(); ++it )
                takeBack( aBoard, *it );

            r["kiid"] = set.value( "kiid", "" );
            return r.dump();
        }

        groups.push_back( r["ops"] );
    }

    return json{ { "ok", true }, { "ops", MergeOpGroups( aBoard, groups ) } }.dump();
}


std::string SHAREDCOPPER::CollabStateOf( int aBoard, const std::string& aKiid )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return "null";

    if( aKiid == SHAREDCOPPER::PROJECT_FILE_KIID )
    {
        if( !board->GetProject() )
            return "null";

        std::string text = projectFileText( board );
        return json{ { "kiid", aKiid }, { "type", "PROJECT_FILE" }, { "state", SHAREDCOPPER::Base64Encode( text ) }, { "fp", fingerprint( text ) } }
                .dump();
    }

    if( SHAREDCOPPER::BoardPieceIs( aKiid ) )
    {
        if( !board->GetProject() )
            return "null";

        std::string text = SHAREDCOPPER::BoardPieceJson( *board, aKiid ).dump();
        return json{ { "kiid", aKiid }, { "type", SHAREDCOPPER::BoardPieceType( aKiid ) }, { "state", SHAREDCOPPER::Base64Encode( text ) },
                     { "fp", fingerprint( text ) } }
                .dump();
    }

    BOARD_ITEM* item = resolveTop( board, aKiid );

    if( !item )
        return "null";

    json j;
    j["kiid"] = aKiid;
    j["type"] = utf8( item->GetClass() );
    j["state"] = serializeState( item );
    j["fp"] = fingerprint( formatItem( item ) );

    // A state has a footprint's parts where they are on the board, and a footprint keeps them relative to itself: turned by
    // anything but a quarter, or scaled, it may have one a nanometer from where its own state puts it
    if( item->Type() == PCB_FOOTPRINT_T )
    {
        const FOOTPRINT* fp = static_cast<const FOOTPRINT*>( item );

        if( !fp->GetOrientation().IsCardinal() || fp->GetScaleX() != 1.0 || fp->GetScaleY() != 1.0 )
            j["rounded"] = true;
    }

    return j.dump();
}


std::string SHAREDCOPPER::CollabFingerprint( int aBoard, const std::string& aKiid )
{
    BOARD* board = GetBoard( aBoard );

    if( board && board->GetProject() && aKiid == SHAREDCOPPER::PROJECT_FILE_KIID )
        return fingerprint( projectFileText( board ) );

    if( board && board->GetProject() && SHAREDCOPPER::BoardPieceIs( aKiid ) )
        return fingerprint( SHAREDCOPPER::BoardPieceJson( *board, aKiid ).dump() );

    BOARD_ITEM* item = board ? resolveTop( board, aKiid ) : nullptr;
    return item ? fingerprint( formatItem( item ) ) : "";
}


std::string SHAREDCOPPER::EditDragBegin( int aBoard, const std::string& aKiidsJson )
{
    BOARD*        board = GetBoard( aBoard );
    TOOL_MANAGER* tools = GetToolManager( aBoard );

    if( !board || !tools )
        return errorJson( "bad board handle" );

    EditDragCancel( aBoard );

    json ids = json::parse( aKiidsJson, nullptr, false );
    DRAG drag;
    drag.commit = std::make_unique<CAPTURE_COMMIT>( tools );

    if( ids.is_array() )
    {
        for( const json& id : ids )
        {
            BOARD_ITEM* item = id.is_string() ? resolveEditable( board, id.get<std::string>() ) : nullptr;

            if( !item )
                return errorJson( "drag: no editable item " + id.dump() );

            if( item->IsLocked() )
                return errorJson( "drag: " + id.get<std::string>() + " is locked" );

            drag.items.push_back( item );
        }
    }

    if( drag.items.empty() )
        return errorJson( "drag: nothing to move" );

    // As the move tool: stage first (the copy is the before-state), then edit the live items. A
    // footprint's field moves within its footprint, which is what the ops carry.
    std::set<BOARD_ITEM*> staged;

    for( BOARD_ITEM* item : drag.items )
    {
        BOARD_ITEM* target = EditedItem( item );

        if( staged.insert( target ).second )
            StageMoving( *drag.commit, target );
    }

    drag.constraints = CONSTRAINT_MOVE::Create( board, drag.items, *drag.commit );

    // As pcbnew's move tool: the ratsnest of what moves is drawn from where it is now, its nets
    // highlighted (as the router highlights the net it routes)
    std::shared_ptr<CONNECTIVITY_DATA> connectivity = board->GetConnectivity();
    drag.ratsnestItems = localRatsnestItems( drag.items );

    if( !drag.ratsnestItems.empty() )
    {
        drag.dynamic = std::make_unique<CONNECTIVITY_DATA>( connectivity, drag.ratsnestItems, true );
        connectivity->BlockRatsnestItems( drag.ratsnestItems );
        connectivity->ComputeLocalRatsnest( drag.ratsnestItems, drag.dynamic.get() );
        ViewerLocalRatsnestChanged( aBoard );
    }

    std::set<int> nets = dragNets( drag.ratsnestItems );
    ViewerMoveHighlight( aBoard, &nets );

    if( tools->GetView() )
        drag.courtyards = std::make_unique<COURTYARD_CONFLICTS>( board, tools->GetView(), drag.items );

    g_drags[aBoard] = std::move( drag );
    return "{\"ok\":true}";
}


std::string SHAREDCOPPER::EditDragMove( int aBoard, double aDx, double aDy )
{
    auto it = g_drags.find( aBoard );

    if( it == g_drags.end() )
        return "";

    DRAG&    drag = it->second;
    VECTOR2I target( KiROUND( aDx ), KiROUND( aDy ) );
    drag.asked = target;

    auto at = [&]() -> std::string
    {
        return drag.constraints ? json( { drag.applied.x, drag.applied.y } ).dump() : "";
    };

    // As near as the items' geometric constraints let them come
    if( drag.constraints )
        target = drag.constraints->Reach( target );

    VECTOR2I delta = target - drag.applied;

    if( delta == VECTOR2I( 0, 0 ) )
        return at();

    TOOL_MANAGER* tools = GetToolManager( aBoard );

    for( BOARD_ITEM* item : drag.items )
        item->Move( delta );

    // What is constrained to them moves along within the drag's commit; without a solution the step is
    // not taken (EDIT_TOOL::doMoveSelection())
    std::vector<BOARD_ITEM*> shown = drag.items;

    if( drag.constraints && !drag.constraints->Solve( target, shown ) )
    {
        for( BOARD_ITEM* item : drag.items )
            item->Move( -delta );

        return at();
    }

    if( tools && tools->GetView() )
    {
        for( BOARD_ITEM* item : shown )
            tools->GetView()->Update( item );
    }

    drag.applied = target;

    if( drag.courtyards )
        drag.courtyards->Update();

    ViewerItemsMoved( aBoard );

    if( drag.dynamic )
    {
        BOARD* board = GetBoard( aBoard );
        drag.dynamic->Move( delta );
        board->GetConnectivity()->ComputeLocalRatsnest( drag.ratsnestItems, drag.dynamic.get() );
        ViewerLocalRatsnestChanged( aBoard );
    }

    return at();
}


std::string SHAREDCOPPER::EditDragAim( int aBoard, const std::string& aJson )
{
    auto          it = g_drags.find( aBoard );
    TOOL_MANAGER* tools = GetToolManager( aBoard );
    json          in = json::parse( aJson, nullptr, false );

    if( it == g_drags.end() || !in.is_object() )
        return errorJson( "no drag in progress" );

    if( !tools || !tools->GetView() )
        return errorJson( "no board is shown" );

    DRAG&                   drag = it->second;
    const VECTOR2I          from( KiROUND( in.value( "x", 0.0 ) ), KiROUND( in.value( "y", 0.0 ) ) );
    std::optional<VECTOR2I> origin;
    std::string             result = "{\"ok\":true}";

    if( in.value( "pack", false ) )
    {
        // EDIT_TOOL::PackAndMoveFootprints(), within the drag
        std::vector<FOOTPRINT*> footprints;
        BOX2I                   box;

        for( BOARD_ITEM* item : drag.items )
        {
            if( item->Type() == PCB_FOOTPRINT_T )
            {
                footprints.push_back( static_cast<FOOTPRINT*>( item ) );
                box.Merge( footprints.back()->GetBoundingBox( false ) );
            }
        }

        if( footprints.empty() )
            return errorJson( "no footprints to pack" );

        SpreadFootprints( &footprints, box.Normalize().GetOrigin(), false );
        result = dragTransform( aBoard, []( BOARD_ITEM& ) {} );
        box = BOX2I();

        for( FOOTPRINT* fp : footprints )
            box.Merge( fp->GetBoundingBox( false ) );

        // (picked up at the footprint nearest to the middle)
        const VECTOR2I middle = box.GetCenter();
        auto           off = [&]( FOOTPRINT* aFp ) { return aFp->GetPosition().SquaredDistance( middle ); };

        origin = ( *std::ranges::min_element( footprints, {}, off ) )->GetPosition();
    }
    else if( in.contains( "origin" ) && in["origin"].is_array() && in["origin"].size() == 2 )
    {
        origin = VECTOR2I( KiROUND( in["origin"][0].get<double>() ), KiROUND( in["origin"][1].get<double>() ) );
    }
    else if( in.contains( "origin" ) && in["origin"] == "item" )
    {
        origin = drag.items.front()->GetPosition();
    }

    drag.aim = std::make_unique<MOVE_AIM>( tools, drag.items, from, origin );

    // (one that is on a sub-grid already has its turn)
    drag.pickedUp = origin.value_or( from ) - drag.applied;
    drag.gridAngle = dragGridAngle( *GetBoard( aBoard ), drag );
    return result;
}


std::string SHAREDCOPPER::EditDragTo( int aBoard, double aX, double aY, int aMods )
{
    auto it = g_drags.find( aBoard );

    if( it == g_drags.end() || !it->second.aim )
        return "";

    const VECTOR2I to = it->second.aim->OffsetTo( { KiROUND( aX ), KiROUND( aY ) }, aMods );

    EditDragMove( aBoard, to.x, to.y );

    DRAG&           drag = it->second;
    json            at = { drag.applied.x, drag.applied.y };
    const EDA_ANGLE angle = dragGridAngle( *GetBoard( aBoard ), drag );
    const EDA_ANGLE turn = GridFrameRotationDelta( drag.gridAngle, angle, ANGLE_90 );

    drag.gridAngle = angle;

    if( !turn.IsZero() )
    {
        const FOOTPRINT* only = onlyFootprint( drag.items );
        const VECTOR2I   pivot = only ? only->GetPosition() : drag.pickedUp + drag.applied;
        const json       turned = json::parse( dragTransform( aBoard,
                                                              [&]( BOARD_ITEM& aItem )
                                                              {
                                                                  if( !only || &aItem == only )
                                                                      aItem.Rotate( pivot, turn );
                                                              } ) );

        for( const json& side : turned["bbox"] )
            at.push_back( side );
    }

    return at.dump();
}


void SHAREDCOPPER::DragViewChanged( int aBoard )
{
    if( auto it = g_drags.find( aBoard ); it != g_drags.end() )
    {
        it->second.aim.reset();
        it->second.courtyards.reset();
    }

    EditPickEnd( aBoard );
}


std::string SHAREDCOPPER::EditDragRotate( int aBoard, double aDegrees, double aX, double aY )
{
    // EDIT_TOOL::Rotate while dragging: about the move's reference point, the cursor (where the
    // constraints let it come)
    VECTOR2I  pivot = dragPivot( aBoard, aX, aY );
    EDA_ANGLE angle( aDegrees, DEGREES_T );

    return dragTransform( aBoard,
                          [&]( BOARD_ITEM& aItem )
                          {
                              aItem.Rotate( pivot, angle );
                          } );
}


std::string SHAREDCOPPER::EditDragFlip( int aBoard, double aX, double aY )
{
    auto it = g_drags.find( aBoard );

    if( it == g_drags.end() )
        return errorJson( "no drag in progress" );

    // EDIT_TOOL::Flip while dragging: a lone item flips about the move's reference point (the
    // cursor), several about the centre of their box
    VECTOR2I pivot = dragPivot( aBoard, aX, aY );

    if( it->second.items.size() > 1 )
    {
        BOX2I bbox;

        for( BOARD_ITEM* item : it->second.items )
            bbox.Merge( item->GetBoundingBox() );

        pivot = bbox.GetCenter();
    }

    FLIP_DIRECTION dir = FlipDirectionOf( aBoard );

    return dragTransform( aBoard,
                          [&]( BOARD_ITEM& aItem )
                          {
                              aItem.Flip( pivot, dir );
                          } );
}


std::string SHAREDCOPPER::EditDragEnd( int aBoard )
{
    auto it = g_drags.find( aBoard );

    if( it == g_drags.end() )
        return errorJson( "no drag in progress" );

    DRAG drag = std::move( it->second );
    g_drags.erase( it );
    endDragFeedback( aBoard, drag );
    json        moved = json::array();
    std::string notice;

    if( drag.applied == VECTOR2I( 0, 0 ) && !drag.transformed )
    {
        drag.commit->Revert();
        ViewerAfterCommit( aBoard );
    }
    else
    {
        moved = pushCaptured( aBoard, *drag.commit, wxS( "Move" ) );

        if( drag.constraints )
            notice = ConstraintNotice( GetBoard( aBoard ), drag.items );
    }

    // A paste that followed the pointer: one change, the items added where they were dropped
    if( drag.pasted.is_array() )
    {
        // EDIT_TOOL's and PCB_CONTROL's recordDuplicatedItems(), recordPastedItems(): new pads are like this one
        if( PAD_TOOL* tool = FpPadTool( aBoard ) )
        {
            for( BOARD_ITEM* item : drag.items )
            {
                if( item->Type() == PCB_PAD_T )
                    tool->RecordMasterPad( *static_cast<PAD*>( item ) );
            }
        }

        return opsJson( MergeOpGroups( aBoard, { drag.pasted, moved } ), notice );
    }

    return opsJson( moved, notice );
}


void SHAREDCOPPER::EditDragCancel( int aBoard )
{
    auto it = g_drags.find( aBoard );

    if( it == g_drags.end() )
        return;

    endDragFeedback( aBoard, it->second );
    it->second.commit->Revert();
    json pasted = std::move( it->second.pasted );
    g_drags.erase( it );
    takeBack( aBoard, pasted );
    ViewerAfterCommit( aBoard );
}


std::string SHAREDCOPPER::EditPasteDrag( int aBoard, const std::string& aText, double aX, double aY,
                                         const std::string& aMode )
{
    return EditPlaceDrag( aBoard,
                          [&]()
                          {
                              return EditPaste( aBoard, aText, aX, aY, aMode );
                          } );
}


std::string SHAREDCOPPER::EditPlaceDrag( int aBoard, const std::function<std::string()>& aPlace )
{
    EditDragCancel( aBoard );

    json pasted = json::parse( aPlace(), nullptr, false );

    if( !pasted.is_object() || !pasted.value( "ok", false ) )
        return pasted.is_object() ? pasted.dump() : errorJson( "paste: no answer" );

    json begin = json::parse( EditDragBegin( aBoard, pasted["kiids"].dump() ), nullptr, false );

    if( !begin.is_object() || !begin.value( "ok", false ) )
    {
        takeBack( aBoard, pasted["ops"] );
        return begin.is_object() ? begin.dump() : errorJson( "paste: the copy cannot move" );
    }

    g_drags[aBoard].pasted = pasted["ops"];

    json j;
    j["ok"] = true;
    j["kiids"] = pasted["kiids"];

    if( pasted.contains( "notice" ) )
        j["notice"] = pasted["notice"];

    return j.dump();
}


std::string SHAREDCOPPER::EditDelete( int aBoard, const std::string& aKiidsJson )
{
    BOARD*        board = GetBoard( aBoard );
    TOOL_MANAGER* tools = GetToolManager( aBoard );

    if( !board || !tools )
        return errorJson( "bad board handle" );

    json           ids = json::parse( aKiidsJson, nullptr, false );
    CAPTURE_COMMIT commit( tools );

    if( ids.is_array() )
    {
        for( const json& id : ids )
        {
            BOARD_ITEM* item = id.is_string() ? resolveEditable( board, id.get<std::string>() ) : nullptr;

            if( !item )
                return errorJson( "delete: no editable item " + id.dump() );

            // EDIT_TOOL::DeleteItems(): a footprint's field is hidden, its text removed, both as an
            // edit of the footprint
            if( FOOTPRINT* parent = item->GetParentFootprint() )
            {
                if( item->Type() == PCB_FIELD_T || !InFootprintEditor( item ) )
                    commit.Modify( parent );

                if( item->Type() == PCB_FIELD_T )
                {
                    static_cast<PCB_FIELD*>( item )->SetVisible( false );

                    if( tools->GetView() )
                        tools->GetView()->Update( parent );

                    continue;
                }
            }

            // EDIT_TOOL::DeleteItems(): a group goes with everything in it; a generator with its
            // members (pcbnew's path for a generator among other items)
            if( item->Type() == PCB_GROUP_T )
            {
                item->RunOnChildren(
                        [&]( BOARD_ITEM* aChild )
                        {
                            commit.Remove( aChild );
                        },
                        RECURSE_MODE::RECURSE );
            }
            else if( item->Type() == PCB_GENERATOR_T )
            {
                for( EDA_ITEM* member : static_cast<PCB_GENERATOR*>( item )->GetItems() )
                    commit.Remove( member );
            }

            commit.Remove( item );
        }
    }

    if( commit.Empty() )
        return opsJson( json::array() );

    return opsJson( pushCaptured( aBoard, commit, wxS( "Delete" ) ) );
}


std::string SHAREDCOPPER::EditSetProps( int aBoard, const std::string& aKiid, const std::string& aValuesJson )
{
    BOARD*        board = GetBoard( aBoard );
    TOOL_MANAGER* tools = GetToolManager( aBoard );

    if( !board || !tools )
        return errorJson( "bad board handle" );

    BOARD_ITEM* item = resolveTop( board, aKiid );

    if( !item )
        return errorJson( "set: no top-level item " + aKiid );

    json values = json::parse( aValuesJson, nullptr, false );

    if( !values.is_object() )
        return errorJson( "set: values must be an object" );

    PROPERTY_MANAGER& pm = PROPERTY_MANAGER::Instance();
    CAPTURE_COMMIT    commit( tools );
    commit.Modify( item );

    for( const auto& [name, value] : values.items() )
    {
        PROPERTY_BASE* prop = pm.GetProperty( item, wxString::FromUTF8( name ) );

        if( !prop || !prop->Writeable( item ) )
        {
            commit.Revert();
            return errorJson( "set: no writeable property '" + name + "'" );
        }

        wxAny any;

        if( value.is_string() )
            any = wxString::FromUTF8( value.get<std::string>() );
        else if( value.is_boolean() )
            any = value.get<bool>();
        else if( value.is_number_integer() )
            any = value.get<int>();
        else if( value.is_number() )
            any = value.get<double>();

        bool ok = !any.IsNull();

        // (a field's own property sets it in the variant that is shown)
        if( ok && !( value.is_boolean() && item->Type() == PCB_FOOTPRINT_T
                     && SetVariantAttribute( *static_cast<FOOTPRINT*>( item ), wxString::FromUTF8( name ),
                                             value.get<bool>() ) ) )
        {
            ok = item->Set( prop, any );
        }

        if( !ok )
        {
            commit.Revert();
            return errorJson( "set: property '" + name + "' rejected the value" );
        }
    }

    SolveAfterEdit( board, { item }, commit );
    json ops = pushCaptured( aBoard, commit, wxS( "Edit properties" ) );
    return opsJson( ops, ConstraintNotice( board, { item } ) );
}


std::string SHAREDCOPPER::EditLock( int aBoard, const std::string& aKiidsJson, const std::string& aMode )
{
    BOARD* board = GetBoard( aBoard );

    if( !board || !GetToolManager( aBoard ) )
        return errorJson( "bad board handle" );

    json                     ids = json::parse( aKiidsJson, nullptr, false );
    std::vector<BOARD_ITEM*> items;

    if( !ids.is_array() || ids.empty() )
        return errorJson( "lock: nothing selected" );

    for( const json& id : ids )
    {
        BOARD_ITEM* item = id.is_string() ? board->ResolveItem( kiidFrom( id.get<std::string>() ), true ) : nullptr;

        if( !item || item->Type() == PCB_MARKER_T || item->Type() == PCB_NETINFO_T || item->Type() == PCB_T )
            return errorJson( "lock: no item " + id.dump() );

        items.push_back( item );
    }

    if( aMode != "toggle" && aMode != "lock" && aMode != "unlock" )
        return errorJson( "lock: unknown mode " + aMode );

    // BOARD_EDITOR_CONTROL::modifyLockSelected()
    const bool lock = aMode == "lock"
                      || ( aMode == "toggle" && std::none_of( items.begin(), items.end(),
                                                              []( BOARD_ITEM* i ) { return i->IsLocked(); } ) );
    int count = 0;

    CAPTURE_COMMIT commit( GetToolManager( aBoard ) );

    for( BOARD_ITEM* item : items )
    {
        // Disallow locking free pads - it's confusing and not persisted through save/load anyway
        if( item->Type() == PCB_PAD_T )
            continue;

        EDA_GROUP* parent = item->GetParentGroup();

        if( parent && parent->AsEdaItem()->Type() == PCB_GENERATOR_T )
        {
            PCB_GENERATOR* generator = static_cast<PCB_GENERATOR*>( parent->AsEdaItem() );

            if( commit.GetStatus( generator ) != CHT_MODIFY )
            {
                commit.Modify( generator );
                generator->SetLocked( lock );
            }
        }

        commit.Modify( item );
        item->SetLocked( lock );
        count++;

        if( !lock && item->Type() == PCB_FOOTPRINT_T )
        {
            item->RunOnChildren(
                    []( BOARD_ITEM* aChild )
                    {
                        aChild->SetLocked( false );
                    },
                    RECURSE_MODE::RECURSE );
        }
    }

    json j;
    j["ok"] = true;
    j["locked"] = lock;
    j["count"] = count;
    j["ops"] = commit.Empty() ? json::array()
                              : pushCaptured( aBoard, commit, lock ? wxS( "Lock" ) : wxS( "Unlock" ), SKIP_TEARDROPS );
    return j.dump();
}


std::string SHAREDCOPPER::ItemChanges( int aBoard, const std::string& aBefore, const std::string& aAfter )
{
    BOARD*                      board = GetBoard( aBoard );
    std::string                 err;
    std::unique_ptr<BOARD_ITEM> before = board ? createFromState( board, aBefore, &err ) : nullptr;
    std::unique_ptr<BOARD_ITEM> after = board ? createFromState( board, aAfter, &err ) : nullptr;

    if( !before || !after || before->Type() != after->Type() || isGrouping( before->Type() ) )
        return "[]";

    auto fieldsOf = []( BOARD_ITEM* aItem )
    {
        std::map<wxString, wxString> fields;

        if( FOOTPRINT* fp = dynamic_cast<FOOTPRINT*>( aItem ) )
        {
            for( PCB_FIELD* field : fp->GetFields() )
                fields[field->GetName()] = field->GetText();
        }
        else if( BOARD_CONNECTED_ITEM* c = dynamic_cast<BOARD_CONNECTED_ITEM*>( aItem ) )
        {
            fields[wxS( "Net" )] = UnescapeString( c->GetNetname() );
        }

        return fields;
    };

    const std::map<wxString, wxString> was = fieldsOf( before.get() );
    const std::map<wxString, wxString> now = fieldsOf( after.get() );
    json changes = ItemChangesJson( before.get(), after.get(), pcbIUScale, was, now );

    if( before->Type() == PCB_FOOTPRINT_T )
    {
        const FOOTPRINT& a = *static_cast<FOOTPRINT*>( before.get() );
        const FOOTPRINT& b = *static_cast<FOOTPRINT*>( after.get() );

        for( const wxString& variant : ChangedVariants( a, b ) )
            changes.push_back( ChangeJson( VariantProperty( variant ), VariantSummary( a, variant ), VariantSummary( b, variant ) ) );
    }

    // (KiCad's property for a net is its number)
    if( dynamic_cast<BOARD_CONNECTED_ITEM*>( before.get() ) )
    {
        for( json& c : changes )
        {
            if( c["name"] == "Net" )
                c = ChangeJson( wxS( "Net" ), was.at( wxS( "Net" ) ), now.at( wxS( "Net" ) ) );
        }
    }

    return changes.dump( -1, ' ', false, json::error_handler_t::replace );
}


std::string SHAREDCOPPER::ItemInfo( int aBoard, const std::string& aKiid )
{
    BOARD*      board = GetBoard( aBoard );
    BOARD_ITEM* item = board ? board->ResolveItem( kiidFrom( aKiid ), true ) : nullptr;

    if( !item || item->Type() == PCB_MARKER_T || item->Type() == PCB_NETINFO_T || item->Type() == PCB_T )
        return "null";

    json j;
    j["kiid"] = aKiid;
    j["type"] = SHAREDCOPPER::ItemTypeName( *item );
    j["class"] = utf8( item->GetClass() );

    // A footprint's pad, field or text (selected on its own, as pcbnew selects them)
    if( FOOTPRINT* parent = item->GetParentFootprint() )
    {
        j["parent"] = kiidStr( parent->m_Uuid );
        j["parentRef"] = utf8( parent->GetReference() );
    }

    if( item->Type() == PCB_GROUP_T )
    {
        PCB_GROUP* group = static_cast<PCB_GROUP*>( item );
        j["name"] = utf8( group->GetName() );
        j["members"] = group->GetItems().size();

        if( group->HasDesignBlockLink() )
            j["block"] = utf8( group->GetDesignBlockLibId().GetUniStringLibId() );
    }

    if( PAD* pad = dynamic_cast<PAD*>( item ) )
        j["number"] = utf8( pad->GetNumber() );
    else if( PCB_TEXT* text = dynamic_cast<PCB_TEXT*>( item ) )
        j["text"] = utf8( text->GetShownText( FOR_GUI ) );
    j["x"] = item->GetPosition().x;
    j["y"] = item->GetPosition().y;
    // (a group has none of its own, a sub-grid none at all)
    j["layer"] = item->Type() == PCB_GROUP_T || item->Type() == PCB_GRID_ITEM_T ? "" : utf8( board->GetLayerName( item->GetLayer() ) );
    j["locked"] = item->IsLocked();

    // A zone may be on several layers (pcbnew's zone dialog's layer list)
    if( ZONE* zone = dynamic_cast<ZONE*>( item ) )
    {
        json names = json::array();

        for( PCB_LAYER_ID layer : zone->GetLayerSet().Seq() )
            names.push_back( utf8( board->GetLayerName( layer ) ) );

        j["layers"] = names;
    }

    BOX2I bb = item->GetBoundingBox();
    j["bbox"] = { bb.GetX(), bb.GetY(), bb.GetWidth(), bb.GetHeight() };

    if( FOOTPRINT* fp = dynamic_cast<FOOTPRINT*>( item ) )
    {
        j["reference"] = utf8( fp->GetReference() );
        j["value"] = utf8( fp->GetFieldValueForVariant( board->GetCurrentVariant(), fp->Value().GetName() ) );
        j["orientation"] = fp->GetOrientationDegrees();
    }

    if( BOARD_CONNECTED_ITEM* c = dynamic_cast<BOARD_CONNECTED_ITEM*>( item ) )
        j["net"] = utf8( c->GetNetname() );

    if( PCB_VIA* via = dynamic_cast<PCB_VIA*>( item ) )
    {
        j["diameter"] = via->GetWidth( PADSTACK::ALL_LAYERS );
        j["drill"] = via->GetDrillValue();
        j["microvia"] = via->GetViaType() == VIATYPE::MICROVIA;
    }
    else if( PCB_TRACK* track = dynamic_cast<PCB_TRACK*>( item ) )
    {
        j["width"] = track->GetWidth();
    }

    // A via stitch (pcbnew's generator), or one of its vias (M11 a4)
    EDA_GROUP*      group = item->GetParentGroup();
    PCB_VIA_STITCH* stitch = dynamic_cast<PCB_VIA_STITCH*>( item );

    if( !stitch && group )
        stitch = dynamic_cast<PCB_VIA_STITCH*>( group->AsEdaItem() );

    if( stitch )
    {
        j["stitch"] = { { "kiid", kiidStr( stitch->m_Uuid ) },
                        { "member", stitch != item },
                        { "hasExclusions", stitch->HasExclusions() } };
    }

    // A microvia stack, or one of its vias or tracks
    PCB_VIA_STACK* stack = dynamic_cast<PCB_VIA_STACK*>( item );

    if( !stack && group )
        stack = dynamic_cast<PCB_VIA_STACK*>( group->AsEdaItem() );

    if( stack )
        j["viaStack"] = { { "kiid", kiidStr( stack->m_Uuid ) }, { "member", stack != item } };

    return j.dump();
}


int SHAREDCOPPER::BoardReplaceDuplicateKiids( int aBoard )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return 0;

    std::set<KIID>              ids;
    std::set<const BOARD_ITEM*> done;
    int                         duplicates = 0;

    auto claim =
            [&]( BOARD_ITEM* aItem )
            {
                if( !aItem || !done.insert( aItem ).second )
                    return;

                if( !ids.contains( aItem->m_Uuid ) )
                {
                    ids.insert( aItem->m_Uuid );
                    return;
                }

                boost::uuids::name_generator_sha1 derive( boost::uuids::string_generator()( aItem->m_Uuid.AsStdString() ) );
                KIID                              id;

                for( int n = 2; id = KIID( boost::uuids::to_string( derive( std::to_string( n ) ) ) ), ids.contains( id ); ++n )
                    ;

                board->RebindItemUuid( *aItem, id );
                ids.insert( id );
                duplicates++;
            };

    // The first of each to come keeps its KIID, in KiCad's order: what other items and markers point at comes first
    for( FOOTPRINT* footprint : board->Footprints() )
        claim( footprint );

    for( FOOTPRINT* footprint : board->Footprints() )
    {
        for( PAD* pad : footprint->Pads() )
            claim( pad );
    }

    for( PCB_TRACK* track : board->Tracks() )
        claim( track );

    for( FOOTPRINT* footprint : board->Footprints() )
        footprint->RunOnChildren( claim, RECURSE_MODE::RECURSE );

    std::vector<BOARD_ITEM*> rest;

    for( BOARD_ITEM* item : board->Drawings() )
        rest.push_back( item );

    for( ZONE* zone : board->Zones() )
        rest.push_back( zone );

    for( PCB_POINT* point : board->Points() )
        rest.push_back( point );

    for( PCB_GROUP* group : board->Groups() )
        rest.push_back( group );

    for( PCB_GENERATOR* generator : board->Generators() )
        rest.push_back( generator );

    for( BOARD_ITEM* item : rest )
        claim( item );

    // (A table's cells)
    for( BOARD_ITEM* item : rest )
        item->RunOnChildren( claim, RECURSE_MODE::RECURSE );

    return duplicates;
}


std::string SHAREDCOPPER::ListItems( int aBoard, const std::string& aClass, int aLimit )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return "[]";

    std::vector<BOARD_ITEM*> items;

    // Every item an op can name (what a whole-board diff compares), in the board's own order
    if( aClass == "*" )
    {
        items.insert( items.end(), board->Footprints().begin(), board->Footprints().end() );
        items.insert( items.end(), board->Tracks().begin(), board->Tracks().end() );
        items.insert( items.end(), board->Zones().begin(), board->Zones().end() );
        items.insert( items.end(), board->Drawings().begin(), board->Drawings().end() );
        items.insert( items.end(), board->Points().begin(), board->Points().end() );
        items.insert( items.end(), board->Groups().begin(), board->Groups().end() );
        items.insert( items.end(), board->Generators().begin(), board->Generators().end() );
        items.insert( items.end(), board->Constraints().begin(), board->Constraints().end() );
        std::erase_if( items, []( BOARD_ITEM* i ) { return !isSyncable( i ); } );
    }

    if( aClass.empty() || aClass == "FOOTPRINT" )
        items.insert( items.end(), board->Footprints().begin(), board->Footprints().end() );

    if( aClass.empty() || aClass == "PCB_TRACK" || aClass == "PCB_VIA" || aClass == "PCB_ARC" )
    {
        for( PCB_TRACK* t : board->Tracks() )
        {
            if( aClass.empty() || utf8( t->GetClass() ) == aClass )
                items.push_back( t );
        }
    }

    if( aClass == "ZONE" )
        items.insert( items.end(), board->Zones().begin(), board->Zones().end() );

    if( aClass == "PCB_GROUP" )
        items.insert( items.end(), board->Groups().begin(), board->Groups().end() );

    if( aClass == "PAD" )
    {
        for( FOOTPRINT* fp : board->Footprints() )
            items.insert( items.end(), fp->Pads().begin(), fp->Pads().end() );
    }

    json out = json::array();

    for( BOARD_ITEM* item : items )
    {
        if( aLimit > 0 && (int) out.size() >= aLimit )
            break;

        BOX2I bb = item->GetBoundingBox();
        json  j;
        j["kiid"] = kiidStr( item->m_Uuid );
        j["class"] = utf8( item->GetClass() );
        j["x"] = item->GetPosition().x;
        j["y"] = item->GetPosition().y;
        j["bbox"] = { bb.GetX(), bb.GetY(), bb.GetWidth(), bb.GetHeight() };
        j["locked"] = item->IsLocked();

        if( FOOTPRINT* fp = dynamic_cast<FOOTPRINT*>( item ) )
            j["ref"] = utf8( fp->GetReference() );

        if( item->Type() == PCB_PAD_T && item->GetParentFootprint() )
            j["parent"] = kiidStr( item->GetParentFootprint()->m_Uuid );

        out.push_back( j );
    }

    return out.dump();
}


std::string SHAREDCOPPER::FidelityReport( int aBoard, int aMaxExamples )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errorJson( "bad board handle" );

    struct COUNT
    {
        int total = 0, same = 0, differ = 0, failed = 0;
    };

    std::map<std::string, COUNT> counts;
    std::map<std::string, int>   sigs;
    json                         examples = json::array();
    std::vector<BOARD_ITEM*>     items;

    for( FOOTPRINT* fp : board->Footprints() )
        items.push_back( fp );

    for( PCB_TRACK* t : board->Tracks() )
        items.push_back( t );

    for( BOARD_ITEM* d : board->Drawings() )
        items.push_back( d );

    for( ZONE* z : board->Zones() )
        items.push_back( z );

    for( PCB_GROUP* g : board->Groups() )
        items.push_back( g );

    for( BOARD_ITEM* item : items )
    {
        std::string cls = utf8( item->GetClass() );
        COUNT&      c = counts[cls];
        c.total++;

        std::string err;
        std::unique_ptr<BOARD_ITEM> copy = createFromState( board, serializeState( item ), &err );

        if( !copy )
        {
            c.failed++;

            if( (int) examples.size() < aMaxExamples )
                examples.push_back( { { "class", cls }, { "kiid", kiidStr( item->m_Uuid ) }, { "error", err } } );

            continue;
        }

        std::string a = formatItem( item );
        std::string b = formatItem( copy.get() );

        if( a == b )
        {
            c.same++;
            continue;
        }

        c.differ++;

        // Where the first difference is: the s-expression tokens enclosing it, e.g. "fp_text/at"
        size_t at = 0;

        while( at < a.size() && at < b.size() && a[at] == b[at] )
            at++;

        std::string sig;
        int         depth = 0;

        for( size_t i = std::min( at, a.size() ); i-- > 0 && sig.size() < 60; )
        {
            if( a[i] == ')' )
            {
                depth++;
            }
            else if( a[i] == '(' )
            {
                if( depth > 0 )
                {
                    depth--;
                    continue;
                }

                size_t e = a.find_first_of( " ()\"", i + 1 );
                std::string tok = a.substr( i + 1, e - i - 1 );
                sig = sig.empty() ? tok : tok + "/" + sig;

                if( tok == "footprint" || std::count( sig.begin(), sig.end(), '/' ) >= 2 )
                    break;
            }
        }

        sigs[cls + ":" + sig]++;

        if( (int) examples.size() < aMaxExamples )
        {

            size_t from = at > 60 ? at - 60 : 0;
            examples.push_back( { { "class", cls },
                                  { "kiid", kiidStr( item->m_Uuid ) },
                                  { "where", sig },
                                  { "at", at },
                                  { "original", a.substr( from, 160 ) },
                                  { "roundTrip", b.substr( from, 160 ) } } );
        }
    }

    json out;
    out["ok"] = true;
    int total = 0, same = 0;

    for( const auto& [cls, c] : counts )
    {
        out["byClass"][cls] = { { "total", c.total }, { "same", c.same }, { "differ", c.differ }, { "failed", c.failed } };
        total += c.total;
        same += c.same;
    }

    out["total"] = total;
    out["same"] = same;
    out["differences"] = sigs;
    out["examples"] = examples;
    return out.dump();
}


std::string SHAREDCOPPER::ListLocalRatsnest( int aBoard )
{
    BOARD* board = GetBoard( aBoard );
    json   lines = json::array();

    if( !board )
        return lines.dump();

    for( const RN_DYNAMIC_LINE& l : board->GetConnectivity()->GetLocalRatsnest() )
        lines.push_back( { { "net", l.netCode }, { "a", { l.a.x, l.a.y } }, { "b", { l.b.x, l.b.y } } } );

    return lines.dump();
}


std::string SHAREDCOPPER::ListRatsnest( int aBoard, int aLimit )
{
    BOARD* board = GetBoard( aBoard );
    json   edges = json::array();

    if( !board )
        return edges.dump();

    auto anchor = [&]( const std::shared_ptr<const CN_ANCHOR>& aNode, json& aOut, const char* aKey )
    {
        BOARD_CONNECTED_ITEM* item = aNode ? aNode->Parent() : nullptr;
        aOut[aKey] = { aNode->Pos().x, aNode->Pos().y };

        if( item )
        {
            BOARD_ITEM* top = item->GetParentFootprint() ? static_cast<BOARD_ITEM*>( item->GetParentFootprint() ) : item;
            aOut[std::string( aKey ) + "Item"] = kiidStr( item->m_Uuid );
            aOut[std::string( aKey ) + "Top"] = kiidStr( top->m_Uuid );
            aOut[std::string( aKey ) + "Type"] = utf8( item->GetClass() );
            aOut[std::string( aKey ) + "Layer"] = (int) item->GetLayer();
        }
    };

    board->GetConnectivity()->RunOnUnconnectedEdges(
            [&]( CN_EDGE& aEdge )
            {
                if( aLimit > 0 && (int) edges.size() >= aLimit )
                    return false;

                json e;
                BOARD_CONNECTED_ITEM* src = aEdge.GetSourceNode() ? aEdge.GetSourceNode()->Parent() : nullptr;
                e["net"] = src ? src->GetNetCode() : 0;
                e["netName"] = src ? utf8( src->GetNetname() ) : "";
                anchor( aEdge.GetSourceNode(), e, "a" );
                anchor( aEdge.GetTargetNode(), e, "b" );
                e["length"] = aEdge.GetLength();
                edges.push_back( std::move( e ) );
                return true;
            } );

    return edges.dump();
}
