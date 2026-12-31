/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a footprint library as a collaborative document (see fp_library.h). Reading and writing are
 * KiCad's s-expression library code (PCB_IO_KICAD_SEXPR with patch 0153, PCB_IO_KICAD_SEXPR_PARSER); the edits
 * of whole footprints follow the footprint editor's (FOOTPRINT_EDIT_FRAME, FOOTPRINT_EDITOR_CONTROL).
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "fp_library.h"
#include "base64.h"
#include "footprints.h"
#include "fp_pads.h"
#include "pcb_drawing.h"
#include "pcb_measure.h"
#include "point_edit.h"
#include "harness.h"
#include "sch_collab.h"
#include "viewer.h"

#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <compatibility_report.h>
#include <constraints/pcb_constraint.h>
#include <diff_merge/property_diff.h>
#include <downgrade/board_downgrade.h>
#include <downgrade_target.h>
#include <footprint.h>
#include <footprint_editor_settings.h>
#include <footprint_utils.h>
#include <io/kicad/kicad_io_utils.h>
#include <ki_exception.h>
#include <lib_id.h>
#include <pad.h>
#include <pcb_3d_body.h>
#include <pcb_field.h>
#include <pcb_group.h>
#include <pcb_io/kicad_sexpr/pcb_io_kicad_sexpr.h>
#include <pcb_io/kicad_sexpr/pcb_io_kicad_sexpr_parser.h>
#include <pcb_point.h>
#include <pcb_table.h>
#include <pcb_tablecell.h>
#include <pgm_base.h>
#include <project/net_settings.h>
#include <richio.h>
#include <settings/settings_manager.h>
#include <string_utils.h>
#include <tool/tool_manager.h>
#include <tools/pcb_selection_tool.h>
#include <view/view.h>
#include <zone.h>

#include <wx/ffile.h>
#include <wx/filename.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cmath>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <vector>

using json = nlohmann::json;

namespace
{

const std::string FILE_EXT = ".kicad_mod";


/// What a footprint holds, as states
struct FOOTPRINT_SNAP
{
    std::string                                         state;
    std::map<KIID, std::pair<std::string, std::string>> items;   ///< type, text
};


struct FOOTPRINT_REC
{
    std::unique_ptr<FOOTPRINT>    footprint;
    std::optional<FOOTPRINT_SNAP> snap;      ///< of the footprint as the last edit left it
    std::string                   text;      ///< its canonical text, likewise ("": not made yet)
};


struct LIBRARY_DOC
{
    std::map<KIID, FOOTPRINT_REC> footprints;
    std::map<KIID, KIID>          owner;     ///< item -> the footprint it is in

    /// Files known to hold a footprint as it is: the hash of the file -> of the footprint's canonical text
    std::map<std::string, std::string> same;

    int  id = 0;                             ///< the handle
    int  board = 0;                          ///< FpLibBoard()'s handle, or 0
    KIID shown = niluuid;                    ///< the footprint on it
};


std::map<int, std::unique_ptr<LIBRARY_DOC>> g_libs;
int                                         g_nextLib = 1;
std::string                                 g_error;


std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


wxString wx( const std::string& aStr )
{
    return wxString::FromUTF8( aStr );
}


std::string kiidStr( const KIID& aId )
{
    return utf8( aId.AsString() );
}


KIID kiidOf( const std::string& aStr )
{
    return KIID( wx( aStr ) );
}


/// A KIID as an op may name it: KIID's constructor takes other texts too, and gives them a random one.
bool isKiid( const std::string& aStr )
{
    return KIID::SniffTest( wx( aStr ) );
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


std::string encode( const std::string& aText )
{
    return SHAREDCOPPER::Base64Encode( aText );
}


std::string errorJson( const std::string& aError, int aIndex = -1 )
{
    json j = { { "ok", false }, { "error", aError } };

    if( aIndex >= 0 )
        j["index"] = aIndex;

    return j.dump();
}


LIBRARY_DOC* library( int aLib )
{
    auto it = g_libs.find( aLib );
    return it == g_libs.end() ? nullptr : it->second.get();
}


wxString nameOf( const FOOTPRINT& aFootprint )
{
    return aFootprint.GetFPID().GetLibItemName();
}


void setName( FOOTPRINT& aFootprint, const wxString& aName )
{
    aFootprint.SetFPID( LIB_ID( wxEmptyString, aName ) );
}


std::string fileOf( const FOOTPRINT& aFootprint )
{
    return utf8( nameOf( aFootprint ) ) + FILE_EXT;
}


/// The item is one of the document's: an extruded body is a property of its footprint
bool isItem( const BOARD_ITEM& aItem )
{
    return aItem.Type() != PCB_3D_BODY_T;
}


/// The footprint's items, not the cells of its tables
std::vector<BOARD_ITEM*> itemsOf( const FOOTPRINT& aFootprint )
{
    std::vector<BOARD_ITEM*> items;

    aFootprint.RunOnChildren(
            [&]( BOARD_ITEM* aItem )
            {
                if( isItem( *aItem ) )
                    items.push_back( aItem );
            },
            RECURSE_MODE::NO_RECURSE );
    return items;
}


BOARD_ITEM* itemIn( const FOOTPRINT& aFootprint, const KIID& aId )
{
    for( BOARD_ITEM* item : itemsOf( aFootprint ) )
    {
        if( item->m_Uuid == aId )
            return item;
    }

    return nullptr;
}


/// While it lives, the footprint is on no board: KiCad's writers clip the pads and zones of one that is to the
/// layers of its board, as a library save never does.
struct DETACHED
{
    FOOTPRINT& footprint;
    EDA_ITEM*  parent;

    explicit DETACHED( const FOOTPRINT& aFootprint ) :
            footprint( const_cast<FOOTPRINT&>( aFootprint ) ),
            parent( footprint.GetParent() )
    {
        footprint.SetParent( nullptr );
    }

    ~DETACHED() { footprint.SetParent( parent ); }
};


// ---------------------------------------------------------------------------------------------
// States

/// The footprint of a file or a state. Throws IO_ERROR.
std::unique_ptr<FOOTPRINT> parseFootprint( const std::string& aText, const std::string& aSource )
{
    STRING_LINE_READER                       reader( aText, wx( aSource ) );
    PCB_IO_KICAD_SEXPR_PARSER                parser( &reader, nullptr, nullptr );
    boost::ptr_map<wxString, FP_CACHE_ENTRY> map;

    parser.ParseFootprintLib( map );

    if( map.empty() )
        THROW_IO_ERROR( wx( aSource + " holds no footprint" ) );

    if( !parser.GetParseWarnings().empty() )
        THROW_IO_ERROR( parser.GetParseWarnings().front() );

    return std::move( map.begin()->second->GetFootprint() );
}


/// A group without the items that stay behind (its Clone() names them, but isn't theirs)
std::unique_ptr<PCB_GROUP> emptyCopy( const PCB_GROUP& aGroup )
{
    std::unique_ptr<PCB_GROUP> copy( static_cast<PCB_GROUP*>( aGroup.Clone() ) );
    copy->GetItems().clear();
    copy->SetParentGroup( nullptr );
    return copy;
}


/// @a aItem must be in a DETACHED footprint. "": KiCad writes nothing for it (a group or constraint of nothing).
std::string itemText( const FOOTPRINT& aFootprint, const BOARD_ITEM& aItem )
{
    PCB_IO_KICAD_SEXPR io( CTL_FOR_LIBRARY );
    std::string        name = "S";
    std::string        members;

    if( const PCB_FIELD* field = dynamic_cast<const PCB_FIELD*>( &aItem ) )
    {
        name = "F" + std::to_string( field->GetOrdinal() );
        io.FormatField( field );
    }
    else if( const PCB_GROUP* group = dynamic_cast<const PCB_GROUP*>( &aItem ) )
    {
        std::vector<KIID> ids = group->GetGroupMemberIds();
        std::sort( ids.begin(), ids.end() );

        PCB_POINT stand( nullptr, VECTOR2I( 0, 0 ), pcbIUScale.mmToIU( 1 ) );
        stand.SetLayer( F_Fab );

        for( const KIID& id : ids )
        {
            stand.SetUuidDirect( id );
            io.Format( &stand );
        }

        members = io.GetStringOutput( true );
        io.Format( group );
    }
    else
    {
        io.Format( &aItem );
    }

    std::string text = io.GetStringOutput( true );

    if( text.empty() )
        return "";

    return "(footprint \"" + name + "\" (version " + std::to_string( SEXPR_FOOTPRINT_LIB_FILE_VERSION ) + ") (layer \""
           + utf8( LSET::Name( aFootprint.GetLayer() ) ) + "\") " + members + text + ")";
}


/// The item of a state, in no footprint
struct ITEM_STATE
{
    std::unique_ptr<BOARD_ITEM> item;
    std::vector<KIID>           members;     ///< a group's
};


/// Throws IO_ERROR.
ITEM_STATE parseItem( const std::string& aText )
{
    std::unique_ptr<FOOTPRINT> footprint = parseFootprint( aText, "state" );
    ITEM_STATE                 out;
    long                       ordinal = 0;

    if( nameOf( *footprint ).StartsWith( wxS( "F" ) ) && nameOf( *footprint ).Mid( 1 ).ToLong( &ordinal ) )
    {
        for( PCB_FIELD* field : footprint->GetFields() )
        {
            // A field of the user's, or the mandatory one whose id the name is
            if( !field->IsMandatory() || ( !out.item && field->GetOrdinal() == ordinal ) )
            {
                out.item.reset( static_cast<BOARD_ITEM*>( field->Clone() ) );

                if( !field->IsMandatory() )
                    static_cast<PCB_FIELD*>( out.item.get() )->SetOrdinal( (int) ordinal, FIELD_T::USER );
            }
        }
    }
    else if( !footprint->Groups().empty() )
    {
        PCB_GROUP* group = footprint->Groups().front();
        out.item = emptyCopy( *group );
        out.members = group->GetGroupMemberIds();
        std::sort( out.members.begin(), out.members.end() );
    }
    else
    {
        for( BOARD_ITEM* item : itemsOf( *footprint ) )
        {
            if( item->Type() == PCB_FIELD_T )
                continue;

            if( out.item )
                THROW_IO_ERROR( wxS( "the state holds more than one item" ) );

            out.item.reset( static_cast<BOARD_ITEM*>( item->Clone() ) );
        }
    }

    if( !out.item )
        THROW_IO_ERROR( wxS( "the state holds no item" ) );

    out.item->SetParent( nullptr );
    return out;
}


/// The state's item written again
std::string againText( const FOOTPRINT& aFootprint, const std::string& aText )
{
    ITEM_STATE state = parseItem( aText );

    // (KiCad writes the texts of no footprint as a board's)
    state.item->SetParent( const_cast<FOOTPRINT*>( &aFootprint ) );

    if( state.item->Type() != PCB_GROUP_T )
        return itemText( aFootprint, *state.item );

    std::vector<std::unique_ptr<PCB_POINT>> stands;
    PCB_GROUP&                              group = static_cast<PCB_GROUP&>( *state.item );

    for( const KIID& id : state.members )
    {
        stands.push_back( std::make_unique<PCB_POINT>( nullptr ) );
        stands.back()->SetUuidDirect( id );
        group.AddItem( stands.back().get() );
    }

    std::string text = itemText( aFootprint, group );
    group.RemoveAll();
    return text;
}


// ---------------------------------------------------------------------------------------------
// A footprint's properties: what an op's "props" can name

struct FOOTPRINT_PROP
{
    const char* name;
    void ( *copy )( FOOTPRINT& aTo, const FOOTPRINT& aFrom );
};


template <int BITS>
void copyAttributes( FOOTPRINT& aTo, const FOOTPRINT& aFrom )
{
    aTo.SetAttributes( ( aTo.GetAttributes() & ~BITS ) | ( aFrom.GetAttributes() & BITS ) );
}


const std::vector<FOOTPRINT_PROP>& footprintProps()
{
    using FP = FOOTPRINT;

    static const std::vector<FOOTPRINT_PROP> props = {
        { "name", []( FP& t, const FP& f ) { setName( t, nameOf( f ) ); } },
        { "comments",
          []( FP& t, const FP& f )
          {
              const wxArrayString* comments = f.GetInitialComments();
              t.SetInitialComments( comments ? new wxArrayString( *comments ) : nullptr );
          } },
        { "layer",
          []( FP& t, const FP& f )
          {
              if( t.GetLayer() != f.GetLayer() )
                  t.SetLayer( f.GetLayer() );
          } },
        { "placed", []( FP& t, const FP& f ) { t.SetIsPlaced( f.IsPlaced() ); } },
        { "description", []( FP& t, const FP& f ) { t.SetLibDescription( f.GetLibDescription() ); } },
        { "keywords", []( FP& t, const FP& f ) { t.SetKeywords( f.GetKeywords() ); } },
        { "height", []( FP& t, const FP& f ) { t.SetHeight( f.GetHeight() ); } },
        { "filters", []( FP& t, const FP& f ) { t.SetFilters( f.GetFilters() ); } },
        { "sheetName", []( FP& t, const FP& f ) { t.SetSheetname( f.GetSheetname() ); } },
        { "sheetFile", []( FP& t, const FP& f ) { t.SetSheetfile( f.GetSheetfile() ); } },
        { "units", []( FP& t, const FP& f ) { t.SetUnitInfo( f.GetUnitInfo() ); } },
        { "type", copyAttributes<FP_SMD | FP_THROUGH_HOLE> },
        { "boardOnly", copyAttributes<FP_BOARD_ONLY> },
        { "excludeFromPosFiles", copyAttributes<FP_EXCLUDE_FROM_POS_FILES> },
        { "excludeFromBOM", copyAttributes<FP_EXCLUDE_FROM_BOM> },
        { "excludeFromSim", copyAttributes<FP_EXCLUDE_FROM_SIM> },
        { "dnp", copyAttributes<FP_DNP> },
        { "allowMissingCourtyard",
          []( FP& t, const FP& f ) { t.SetAllowMissingCourtyard( f.AllowMissingCourtyard() ); } },
        { "allowSolderMaskBridges",
          []( FP& t, const FP& f ) { t.SetAllowSolderMaskBridges( f.AllowSolderMaskBridges() ); } },
        { "clearance", []( FP& t, const FP& f ) { t.SetLocalClearance( f.GetLocalClearance() ); } },
        { "solderMaskMargin", []( FP& t, const FP& f ) { t.SetLocalSolderMaskMargin( f.GetLocalSolderMaskMargin() ); } },
        { "solderPasteMargin",
          []( FP& t, const FP& f ) { t.SetLocalSolderPasteMargin( f.GetLocalSolderPasteMargin() ); } },
        { "solderPasteMarginRatio",
          []( FP& t, const FP& f ) { t.SetLocalSolderPasteMarginRatio( f.GetLocalSolderPasteMarginRatio() ); } },
        { "zoneConnection", []( FP& t, const FP& f ) { t.SetLocalZoneConnection( f.GetLocalZoneConnection() ); } },
        { "stackup",
          []( FP& t, const FP& f )
          {
              t.SetStackupMode( f.GetStackupMode() );

              if( f.GetStackupMode() == FOOTPRINT_STACKUP::CUSTOM_LAYERS )
                  t.SetStackupLayers( f.GetStackupLayers() );
          } },
        { "privateLayers", []( FP& t, const FP& f ) { t.SetPrivateLayers( f.GetPrivateLayers() ); } },
        { "netTiePadGroups",
          []( FP& t, const FP& f )
          {
              const std::vector<wxString> groups = f.GetNetTiePadGroups();
              t.ClearNetTiePadGroups();

              for( const wxString& group : groups )
                  t.AddNetTiePadGroup( group );
          } },
        { "duplicatePadsAreJumpers",
          []( FP& t, const FP& f ) { t.SetDuplicatePadNumbersAreJumpers( f.GetDuplicatePadNumbersAreJumpers() ); } },
        { "jumperGroups", []( FP& t, const FP& f ) { t.JumperPadGroups() = f.JumperPadGroups(); } },
        { "variants", []( FP& t, const FP& f ) { t.SetVariants( f.GetVariants() ); } },
        { "embeddedFiles",
          []( FP& t, const FP& f )
          { static_cast<EMBEDDED_FILES&>( t ) = static_cast<const EMBEDDED_FILES&>( f ); } },
        { "body",
          []( FP& t, const FP& f )
          {
              while( !t.Bodies().empty() )
              {
                  PCB_3D_BODY* old = t.Bodies().back();
                  t.Remove( old );
                  delete old;
              }

              for( const PCB_3D_BODY* body : f.Bodies() )
                  t.Add( static_cast<PCB_3D_BODY*>( body->Clone() ), ADD_MODE::APPEND );
          } },
        { "models", []( FP& t, const FP& f ) { t.Models() = f.Models(); } },
        { "customProperties", []( FP& t, const FP& f ) { t.SetCustomProperties( f.GetCustomProperties() ); } },
    };

    return props;
}


/// A footprint of nothing: its mandatory fields are blank, and the same ones every time.
std::unique_ptr<FOOTPRINT> blankFootprint()
{
    auto blank = std::make_unique<FOOTPRINT>( nullptr );
    char id[37];

    for( PCB_FIELD* field : blank->GetFields() )
    {
        std::snprintf( id, sizeof( id ), "00000000-0000-0000-0000-%012d", field->GetOrdinal() + 1 );
        field->SetUuidDirect( kiidOf( id ) );
    }

    return blank;
}


std::string footprintText( const FOOTPRINT& aFootprint )
{
    DETACHED           detached( aFootprint );
    PCB_IO_KICAD_SEXPR io( CTL_FOR_LIBRARY );
    io.Format( &aFootprint );
    return io.GetStringOutput( true );
}


/// The footprint's state: itself without what is in it
std::string shellText( const FOOTPRINT& aFootprint )
{
    std::unique_ptr<FOOTPRINT> shell = blankFootprint();

    for( const FOOTPRINT_PROP& prop : footprintProps() )
        prop.copy( *shell, aFootprint );

    return footprintText( *shell );
}


/// As shellText(), by taking away what is in it: FpLibFidelity() has the two compared, so that nothing KiCad adds to
/// a footprint is left out of footprintProps()
std::string strippedText( const FOOTPRINT& aFootprint )
{
    std::unique_ptr<FOOTPRINT> shell( static_cast<FOOTPRINT*>( aFootprint.Clone() ) );
    std::unique_ptr<FOOTPRINT> blank = blankFootprint();
    shell->SetParent( nullptr );

    for( PCB_GROUP* group : shell->Groups() )
        group->RemoveAll();

    for( BOARD_ITEM* item : itemsOf( *shell ) )
    {
        PCB_FIELD* field = dynamic_cast<PCB_FIELD*>( item );

        if( field && field->IsMandatory() )
        {
            const PCB_FIELD* from = blank->GetField( field->GetId() );
            field->CopyFrom( from );
            field->SetParent( shell.get() );
            field->SetUuidDirect( from->m_Uuid );
        }
        else
        {
            // (Remove() takes a field's values out of the variants)
            auto variants = shell->GetVariants();
            shell->Remove( item );
            shell->SetVariants( variants );
            delete item;
        }
    }

    return footprintText( *shell );
}


std::vector<wxString> propNames( const json& aProps )
{
    std::vector<wxString> names;

    if( aProps.is_array() )
    {
        for( const json& n : aProps )
        {
            if( n.is_string() )
                names.push_back( wx( n.get<std::string>() ) );
        }
    }

    return names;
}


/// KiCad's merge applier, "theirs" (as collab.cpp)
size_t applyProps( BOARD_ITEM* aTarget, const BOARD_ITEM* aSource, const std::vector<wxString>& aNames )
{
    std::vector<KICAD_DIFF::PROPERTY_RESOLUTION> resolutions;

    for( const wxString& name : aNames )
    {
        KICAD_DIFF::PROPERTY_RESOLUTION r;
        r.name = name;
        r.kind = KICAD_DIFF::PROP_RES::THEIRS;
        resolutions.push_back( r );
    }

    return KICAD_DIFF::ApplyPropertyResolutions( aTarget, resolutions, nullptr, aSource, nullptr ).failed;
}


// ---------------------------------------------------------------------------------------------
// The document

const FOOTPRINT_SNAP& snapOf( FOOTPRINT_REC& aRec )
{
    if( !aRec.snap )
    {
        FOOTPRINT_SNAP snap;
        snap.state = shellText( *aRec.footprint );

        DETACHED detached( *aRec.footprint );

        for( BOARD_ITEM* item : itemsOf( *aRec.footprint ) )
            snap.items[item->m_Uuid] = { utf8( item->GetClass() ), itemText( *aRec.footprint, *item ) };

        aRec.snap = std::move( snap );
    }

    return *aRec.snap;
}


const std::string& canonicalText( FOOTPRINT_REC& aRec )
{
    if( aRec.text.empty() )
        aRec.text = footprintText( *aRec.footprint );

    return aRec.text;
}


void indexFootprint( LIBRARY_DOC& aLib, const KIID& aFootprint )
{
    std::erase_if( aLib.owner, [&]( const auto& kv ) { return kv.second == aFootprint; } );

    auto it = aLib.footprints.find( aFootprint );

    if( it == aLib.footprints.end() )
        return;

    for( BOARD_ITEM* item : itemsOf( *it->second.footprint ) )
        aLib.owner[item->m_Uuid] = aFootprint;
}


BOARD_ITEM* locate( LIBRARY_DOC& aLib, const KIID& aId, KIID* aFootprint )
{
    auto it = aLib.owner.find( aId );

    if( it == aLib.owner.end() )
        return nullptr;

    if( aFootprint )
        *aFootprint = it->second;

    return itemIn( *aLib.footprints.at( it->second ).footprint, aId );
}


const KIID* byName( const LIBRARY_DOC& aLib, const wxString& aName, bool aIgnoreCase = false )
{
    for( const auto& [id, rec] : aLib.footprints )
    {
        if( nameOf( *rec.footprint ).IsSameAs( aName, !aIgnoreCase ) )
            return &id;
    }

    return nullptr;
}


/// The mandatory fields, then the user's by their numbers: two people can give a field the same one at a moment
void sortFields( FOOTPRINT& aFootprint )
{
    std::sort( aFootprint.GetFields().begin(), aFootprint.GetFields().end(),
               []( const PCB_FIELD* a, const PCB_FIELD* b )
               {
                   if( a->GetOrdinal() != b->GetOrdinal() )
                       return a->GetOrdinal() < b->GetOrdinal();

                   return a->m_Uuid < b->m_Uuid;
               } );
}


/// KiCad writes no group without members and no constraint without: the document holds none
bool isNothing( const BOARD_ITEM& aItem )
{
    if( const PCB_GROUP* group = dynamic_cast<const PCB_GROUP*>( &aItem ) )
        return group->GetItems().empty();

    if( const PCB_CONSTRAINT* constraint = dynamic_cast<const PCB_CONSTRAINT*>( &aItem ) )
        return constraint->GetMembers().empty();

    return false;
}


/// Changes to one footprint's items: on the footprint shown through KiCad's commit, which keeps the view, the
/// selection and the board's caches right; on any other by hand.
class ITEM_EDITOR
{
public:
    ITEM_EDITOR( LIBRARY_DOC& aLib, FOOTPRINT& aFootprint ) :
            m_footprint( aFootprint ),
            m_tools( aLib.board && aLib.shown == aFootprint.m_Uuid ? SHAREDCOPPER::GetToolManager( aLib.board ) : nullptr )
    {
        reset();
    }

    ~ITEM_EDITOR() { Push(); }

    void Add( std::unique_ptr<BOARD_ITEM> aItem )
    {
        BOARD_ITEM* item = aItem.release();
        item->SetParent( &m_footprint );

        if( m_commit )
            m_commit->Add( item );
        else
            m_footprint.Add( item, ADD_MODE::APPEND );
    }

    void Remove( BOARD_ITEM* aItem )
    {
        if( PCB_GROUP* group = dynamic_cast<PCB_GROUP*>( aItem ) )
            group->RemoveAll();

        // (the commit only hides a field)
        if( m_commit && aItem->Type() != PCB_FIELD_T )
        {
            m_commit->Remove( aItem );
            m_removed.push_back( aItem );
            return;
        }

        if( m_tools )
        {
            if( PCB_SELECTION_TOOL* selection = m_tools->GetTool<PCB_SELECTION_TOOL>(); selection && aItem->IsSelected() )
                selection->RemoveItemFromSel( aItem, true );

            if( m_tools->GetView() )
                m_tools->GetView()->Remove( aItem );
        }

        if( EDA_GROUP* parent = aItem->GetParentGroup() )
            parent->RemoveItem( aItem );

        m_footprint.Remove( aItem );
        delete aItem;
    }

    /// The item is about to change.
    void Modify( BOARD_ITEM* aItem )
    {
        if( m_commit )
            m_commit->Modify( aItem );
    }

    void Replace( BOARD_ITEM* aItem, const BOARD_ITEM& aNew )
    {
        EDA_GROUP* group = aItem->GetParentGroup();
        Modify( aItem );
        aItem->CopyFrom( &aNew );
        aItem->SetParentGroup( group );
        aItem->SetParent( &m_footprint );
    }

    void SetGroup( PCB_GROUP& aGroup, const PCB_GROUP& aFrom, const std::vector<KIID>& aMembers )
    {
        Modify( &aGroup );
        aGroup.RemoveAll();
        aGroup.SetName( aFrom.GetName() );
        aGroup.SetLocked( aFrom.IsLocked() );
        aGroup.SetDesignBlockLibId( aFrom.GetDesignBlockLibId() );
        aGroup.SetCustomProperties( aFrom.GetCustomProperties() );

        for( const KIID& id : aMembers )
        {
            BOARD_ITEM* member = itemIn( m_footprint, id );

            // Someone may have deleted it, or put this group in it, meanwhile
            if( !member || member == &aGroup )
                continue;

            if( PCB_GROUP* inner = dynamic_cast<PCB_GROUP*>( member ); inner && inner->ContainsItem( &aGroup ) )
                continue;

            aGroup.AddItem( member );
        }
    }

    /// What was added is in the footprint once this returns.
    void Push()
    {
        if( m_commit && !m_commit->Empty() )
            m_commit->Push( wxEmptyString, SKIP_UNDO | SKIP_TEARDROPS | SKIP_ENTERED_GROUP | SKIP_SET_DIRTY );

        for( BOARD_ITEM* item : m_removed )
            delete item;

        m_removed.clear();
        reset();
    }

private:
    void reset()
    {
        if( m_tools )
            m_commit = std::make_unique<BOARD_COMMIT>( m_tools, false, true );
    }

    FOOTPRINT&                    m_footprint;
    TOOL_MANAGER*                 m_tools;
    std::unique_ptr<BOARD_COMMIT> m_commit;
    std::vector<BOARD_ITEM*>      m_removed;
};


/// After an edit: no empty groups, the fields in order, and each item that changed as its text gives it back (an
/// arc's middle point is worked out again), so that every copy has the same ones.
void settle( LIBRARY_DOC& aLib, FOOTPRINT& aFootprint, const FOOTPRINT_SNAP* aBefore )
{
    ITEM_EDITOR edit( aLib, aFootprint );

    // (a group can be the only thing in a group)
    for( bool more = true; more; )
    {
        more = false;

        for( BOARD_ITEM* item : itemsOf( aFootprint ) )
        {
            if( isNothing( *item ) )
            {
                edit.Remove( item );
                edit.Push();
                more = true;
                break;
            }
        }
    }

    sortFields( aFootprint );

    std::vector<std::pair<BOARD_ITEM*, std::string>> drifted;

    {
        DETACHED detached( aFootprint );

        for( BOARD_ITEM* item : itemsOf( aFootprint ) )
        {
            if( item->Type() == PCB_GROUP_T )
                continue;

            const std::string text = itemText( aFootprint, *item );

            if( aBefore )
            {
                auto was = aBefore->items.find( item->m_Uuid );

                if( was != aBefore->items.end() && was->second.second == text )
                    continue;
            }

            std::string settled = text;

            for( int i = 0; i < 4; ++i )
            {
                std::string again = againText( aFootprint, settled );

                if( again == settled )
                    break;

                settled = again;
            }

            if( settled != text )
                drifted.emplace_back( item, settled );
        }
    }

    for( const auto& [item, text] : drifted )
        edit.Replace( item, *parseItem( text ).item );

    edit.Push();
}


// ---------------------------------------------------------------------------------------------
// Capture: footprints before and after an edit

using SNAPSHOT = std::map<KIID, FOOTPRINT_SNAP>;


json filesOf( const FOOTPRINT_SNAP& aSnap )
{
    json files = json::object();

    for( const auto& [id, item] : aSnap.items )
        files[kiidStr( id )] = encode( item.second );

    return files;
}


void footprintChange( const std::string& aBefore, const std::string& aAfter, json& aOp )
{
    std::unique_ptr<FOOTPRINT> before = parseFootprint( aBefore, "state" );
    std::unique_ptr<FOOTPRINT> after = parseFootprint( aAfter, "state" );
    json                       names = json::array();
    std::string                text = shellText( *before );

    for( const FOOTPRINT_PROP& prop : footprintProps() )
    {
        prop.copy( *before, *after );
        std::string now = shellText( *before );

        if( now != text )
            names.push_back( prop.name );

        text = now;
    }

    aOp["props"] = names;
    aOp["complete"] = !names.empty() && text == shellText( *after );
}


void itemChange( const std::string& aBefore, const FOOTPRINT& aFootprint, BOARD_ITEM& aAfter, json& aOp )
{
    json names = json::array();
    bool complete = false;

    // (a group's members are none of KiCad's properties: it changes as a whole)
    if( aAfter.Type() != PCB_GROUP_T )
    {
        std::unique_ptr<BOARD_ITEM> before = std::move( parseItem( aBefore ).item );
        before->SetParent( aAfter.GetParent() );

        // (An arc's angle is worked out from its points: turned or mirrored, only its last digit changes, and not
        // the same way in every build)
        auto noise = []( const KICAD_DIFF::PROPERTY_DELTA& d )
        {
            return d.before.GetType() == KICAD_DIFF::DIFF_VALUE::T::DOUBLE
                   && d.after.GetType() == KICAD_DIFF::DIFF_VALUE::T::DOUBLE
                   && std::abs( d.before.AsDouble() - d.after.AsDouble() ) < 1e-9;
        };

        for( const KICAD_DIFF::PROPERTY_DELTA& d : KICAD_DIFF::DiffItemProperties( before.get(), &aAfter ) )
        {
            if( !noise( d ) )
                names.push_back( utf8( d.name ) );
        }

        auto textOf = [&]( const BOARD_ITEM& aItem )
        {
            DETACHED detached( aFootprint );
            return itemText( aFootprint, aItem );
        };

        const std::string after = textOf( aAfter );

        // Whether they make @a aFrom (a state) @a aTo
        auto say = [&]( const std::string& aFrom, const BOARD_ITEM& aTo, const std::string& aToText )
        {
            std::unique_ptr<BOARD_ITEM> probe = std::move( parseItem( aFrom ).item );
            probe->SetParent( aAfter.GetParent() );
            return applyProps( probe.get(), &aTo, propNames( names ) ) == 0 && textOf( *probe ) == aToText;
        };

        // (An undo sets them the other way: a pad that isn't of a custom shape anymore has lost the shapes it was
        // made of, which are no property)
        complete = !names.empty() && say( aBefore, aAfter, after ) && say( after, *before, textOf( *before ) );
    }

    aOp["props"] = names;
    aOp["complete"] = complete;
}


/// What changed since @a aBefore in the footprints it holds, and the footprints in @a aAdded: ops, by KIID.
json changesSince( LIBRARY_DOC& aLib, const SNAPSHOT& aBefore, const std::set<KIID>& aAdded )
{
    json ops = json::array();

    for( const KIID& id : aAdded )
    {
        auto it = aLib.footprints.find( id );

        if( it == aLib.footprints.end() || aBefore.count( id ) )
            continue;

        const FOOTPRINT_SNAP& snap = snapOf( it->second );
        ops.push_back( { { "kind", "add" },
                         { "kiid", kiidStr( id ) },
                         { "type", "FOOTPRINT" },
                         { "parent", "" },
                         { "after", encode( snap.state ) },
                         { "files", filesOf( snap ) } } );
    }

    for( const auto& [id, before] : aBefore )
    {
        auto it = aLib.footprints.find( id );

        if( it == aLib.footprints.end() )
        {
            ops.push_back( { { "kind", "remove" },
                             { "kiid", kiidStr( id ) },
                             { "type", "FOOTPRINT" },
                             { "parent", "" },
                             { "before", encode( before.state ) },
                             { "files", filesOf( before ) } } );
            continue;
        }

        const FOOTPRINT_SNAP& after = snapOf( it->second );
        const FOOTPRINT&      footprint = *it->second.footprint;

        if( after.state != before.state )
        {
            json op = { { "kind", "modify" },
                        { "kiid", kiidStr( id ) },
                        { "type", "FOOTPRINT" },
                        { "parent", "" },
                        { "before", encode( before.state ) },
                        { "after", encode( after.state ) } };
            footprintChange( before.state, after.state, op );
            ops.push_back( op );
        }

        for( const auto& [itemId, item] : before.items )
        {
            auto now = after.items.find( itemId );
            json op = { { "kiid", kiidStr( itemId ) }, { "parent", kiidStr( id ) }, { "before", encode( item.second ) } };

            if( now == after.items.end() )
            {
                op["kind"] = "remove";
                op["type"] = item.first;
            }
            else if( now->second != item )
            {
                op["kind"] = "modify";
                op["type"] = now->second.first;
                op["after"] = encode( now->second.second );

                if( now->second.first == item.first )
                    itemChange( item.second, footprint, *itemIn( footprint, itemId ), op );
            }
            else
            {
                continue;
            }

            ops.push_back( op );
        }

        for( const auto& [itemId, item] : after.items )
        {
            if( !before.items.count( itemId ) )
            {
                ops.push_back( { { "kind", "add" },
                                 { "kiid", kiidStr( itemId ) },
                                 { "type", item.first },
                                 { "parent", kiidStr( id ) },
                                 { "after", encode( item.second ) } } );
            }
        }
    }

    std::sort( ops.begin(), ops.end(),
               []( const json& a, const json& b )
               {
                   return a["kiid"].get<std::string>() < b["kiid"].get<std::string>();
               } );
    return ops;
}


void enableLayers( BOARD& aBoard, const FOOTPRINT* aFootprint );


/// The footprint shown changed, or another one is. What it is now is kept: an edit on its board is told from it.
void refreshShown( LIBRARY_DOC& aLib )
{
    if( auto it = aLib.footprints.find( aLib.shown ); it != aLib.footprints.end() )
        snapOf( it->second );

    if( !aLib.board )
        return;

    BOARD*     board = SHAREDCOPPER::GetBoard( aLib.board );
    const LSET layers = board->GetEnabledLayers();
    enableLayers( *board, board->GetFirstFootprint() );

    if( board->GetEnabledLayers() != layers )
        SHAREDCOPPER::ViewerProjectSettingsChanged( aLib.board );

    SHAREDCOPPER::FpEditPadSync( aLib.id );
    SHAREDCOPPER::ViewerAfterCommit( aLib.board );
}


/// Take the footprint shown off its board: it is the document's, not the board's.
void hideShown( LIBRARY_DOC& aLib )
{
    auto it = aLib.footprints.find( aLib.shown );

    if( aLib.board && it != aLib.footprints.end() )
    {
        FOOTPRINT*    footprint = it->second.footprint.get();
        TOOL_MANAGER* tools = SHAREDCOPPER::GetToolManager( aLib.board );

        // What is being drawn or edited in it goes with it
        SHAREDCOPPER::PcbDrawViewChanged( aLib.board );
        SHAREDCOPPER::PcbMeasureViewChanged( aLib.board );
        SHAREDCOPPER::PointEditViewChanged( aLib.board );

        if( PCB_SELECTION_TOOL* selection = tools->GetTool<PCB_SELECTION_TOOL>() )
            selection->ClearSelection( true );

        if( tools->GetView() )
            tools->GetView()->Remove( footprint );

        for( PAD* pad : footprint->Pads() )
            pad->ClearFlags( ENTERED );

        SHAREDCOPPER::GetBoard( aLib.board )->Remove( footprint );
        footprint->SetParent( nullptr );
        footprint->ClearFlags( STRUCT_DELETED );
    }

    aLib.shown = niluuid;
}


/// Run @a aEdit, which may change @a aFootprints and add footprints of its own; the ops.
json capture( LIBRARY_DOC& aDoc, const std::set<KIID>& aFootprints, const std::function<void()>& aEdit )
{
    std::set<KIID> had;
    SNAPSHOT       before;

    for( auto& [id, rec] : aDoc.footprints )
    {
        had.insert( id );

        if( aFootprints.count( id ) )
            before[id] = snapOf( rec );
    }

    aEdit();

    std::set<KIID> added;

    for( const auto& [id, rec] : aDoc.footprints )
    {
        if( !had.count( id ) )
            added.insert( id );
    }

    for( const std::set<KIID>* set : { &aFootprints, static_cast<const std::set<KIID>*>( &added ) } )
    {
        for( const KIID& id : *set )
        {
            if( auto it = aDoc.footprints.find( id ); it != aDoc.footprints.end() )
            {
                auto was = before.find( id );
                settle( aDoc, *it->second.footprint, was == before.end() ? nullptr : &was->second );
                it->second.snap.reset();
                it->second.text.clear();
            }

            indexFootprint( aDoc, id );
        }
    }

    if( aFootprints.count( aDoc.shown ) )
        refreshShown( aDoc );

    return changesSince( aDoc, before, added );
}


// ---------------------------------------------------------------------------------------------
// The board of the footprint shown

/// FOOTPRINT_EDIT_FRAME::updateEnabledLayers()
void enableLayers( BOARD& aBoard, const FOOTPRINT* aFootprint )
{
    LSET enabled = LSET::AllTechMask() | LSET::UserMask();

    const FOOTPRINT_STACKUP mode = aFootprint ? aFootprint->GetStackupMode() : FOOTPRINT_STACKUP::EXPAND_INNER_LAYERS;
    const LSET              stackup = aFootprint ? aFootprint->GetStackupLayers() : LSET{};

    aBoard.SetCopperLayerCount( (int) ( stackup & LSET::AllCuMask() ).count() );

    if( mode == FOOTPRINT_STACKUP::EXPAND_INNER_LAYERS )
    {
        enabled |= LSET{ F_Cu, In1_Cu, B_Cu };
        aBoard.SetLayerName( In1_Cu, _( "Inner layers" ) );
    }
    else
    {
        aBoard.SetLayerName( In1_Cu, wxEmptyString );
    }

    enabled |= stackup;

    if( aFootprint )
    {
        aFootprint->RunOnChildren( [&]( BOARD_ITEM* aItem )
                                   { enabled |= aItem->GetLayerSet() & LSET::UserDefinedLayersMask(); },
                                   RECURSE_MODE::RECURSE );
    }

    if( FOOTPRINT_EDITOR_SETTINGS* cfg = GetAppSettings<FOOTPRINT_EDITOR_SETTINGS>( "fpedit" ) )
        enabled |= LSET::UserDefinedLayersMask( cfg->m_DesignSettings.GetUserDefinedLayerCount() );

    aBoard.SetEnabledLayers( enabled );
}


/// footprint_edit_frame.cpp's makeFpHolderBoard()
std::unique_ptr<BOARD> makeHolder()
{
    auto board = std::make_unique<BOARD>();
    board->SetBoardUse( BOARD_USE::FPHOLDER );

    board->GetDesignSettings().m_NetSettings->GetDefaultNetclass()->SetClearance( 0 );
    board->GetDesignSettings().m_SolderMaskExpansion = 0;

    if( FOOTPRINT_EDITOR_SETTINGS* cfg = GetAppSettings<FOOTPRINT_EDITOR_SETTINGS>( "fpedit" ) )
    {
        board->GetDesignSettings() = cfg->m_DesignSettings;

        for( const auto& [name, shown] : cfg->m_DesignSettings.m_UserLayerNames )
        {
            wxString           canonical = wx( name );
            const PCB_LAYER_ID layer = static_cast<PCB_LAYER_ID>( LSET::NameToLayer( canonical ) );

            if( IsUserLayer( layer ) )
                board->SetLayerName( layer, shown );
        }
    }

    // The project of a page that has none, for what reads one off the board
    SETTINGS_MANAGER& settings = Pgm().GetSettingsManager();

    if( !settings.IsProjectOpen() )
        settings.LoadProject( wxEmptyString );

    board->SetProject( &settings.Prj(), true );
    board->SetVisibleAlls();
    board->BuildListOfNets();
    enableLayers( *board, nullptr );
    return board;
}


// ---------------------------------------------------------------------------------------------
// Files

/// A footprint as KiCad's Save writes its file
std::string ownFile( const FOOTPRINT& aFootprint )
{
    std::unique_ptr<FOOTPRINT> copy( static_cast<FOOTPRINT*>( aFootprint.Clone() ) );
    copy->SetParent( nullptr );

    PCB_IO_KICAD_SEXPR io( CTL_FOR_LIBRARY );
    io.FormatFootprintLibFile( copy.get() );
    std::string text = io.GetStringOutput( true );
    KICAD_FORMAT::Prettify( text );
    return text;
}


/// board_downgrade.cpp's DowngradeFootprintFileToTemp(): the file an older KiCad reads. "": it would lose something.
/// Throws IO_ERROR.
std::string downgradedFile( const FOOTPRINT& aFootprint, const DOWNGRADE_TARGET& aTarget, COMPATIBILITY_REPORT& aReport )
{
    std::unique_ptr<FOOTPRINT> copy( static_cast<FOOTPRINT*>( aFootprint.Clone() ) );
    FOOTPRINT*                 footprint = copy.get();
    BOARD                      scratch;
    copy->SetParent( nullptr );
    scratch.Add( copy.release() );
    aReport = ClassifyBoardForDowngrade( &scratch, aTarget );
    scratch.Remove( footprint );
    copy.reset( footprint );
    footprint->SetParent( nullptr );

    if( aReport.IsBlocked() || aReport.IsLossy() )
        return "";

    DowngradeFootprintInPlace( footprint, aTarget );

    std::string text;
    wxString    path = wxFileName::CreateTempFileName( wxS( "sharedcopper-library" ) );
    SaveFootprintForTarget( footprint, path, aTarget );

    if( wxFFile written( path, wxS( "rb" ) ); written.IsOpened() )
    {
        text.resize( (size_t) written.Length() );
        text.resize( written.Read( text.data(), text.size() ) );
    }

    wxRemoveFile( path );

    if( text.empty() )
        THROW_IO_ERROR( wxS( "KiCad wrote no file" ) );

    return text;
}


/// A footprint read from a library's file, as a load of its own text gives it back
std::unique_ptr<FOOTPRINT> readFile( const std::string& aFile, const std::string& aText )
{
    if( !aFile.ends_with( FILE_EXT ) || aFile.size() == FILE_EXT.size() )
        THROW_IO_ERROR( wx( aFile + " isn't a footprint's file" ) );

    const wxString             name = wx( aFile.substr( 0, aFile.size() - FILE_EXT.size() ) );
    std::unique_ptr<FOOTPRINT> footprint = parseFootprint( aText, aFile );

    auto place = [&]()
    {
        // FP_CACHE::Load() names it by the file; PCB_BASE_FRAME::AddFootprintToBoard() puts it at the origin
        setName( *footprint, name );
        footprint->SetOrientation( ANGLE_0 );
        footprint->SetPosition( VECTOR2I( 0, 0 ) );

        for( BOARD_ITEM* item : itemsOf( *footprint ) )
        {
            if( isNothing( *item ) )
            {
                if( EDA_GROUP* parent = item->GetParentGroup() )
                    parent->RemoveItem( item );

                footprint->Remove( item );
                delete item;
            }
        }
    };

    place();
    std::string text = footprintText( *footprint );

    for( int i = 0; i < 4; ++i )
    {
        footprint = parseFootprint( text, aFile );
        place();
        std::string again = footprintText( *footprint );

        if( again == text )
            break;

        text = again;
    }

    return footprint;
}


/// The item's text without its own KIIDs: two items alike but for those have the same one
std::string anonymousText( const FOOTPRINT& aFootprint, const BOARD_ITEM& aItem )
{
    std::string           text = itemText( aFootprint, aItem );
    std::set<std::string> own = { kiidStr( aItem.m_Uuid ) };

    if( const PCB_TABLE* table = dynamic_cast<const PCB_TABLE*>( &aItem ) )
        table->RunOnChildren( [&]( BOARD_ITEM* aCell ) { own.insert( kiidStr( aCell->m_Uuid ) ); }, RECURSE_MODE::NO_RECURSE );

    for( const std::string& id : own )
    {
        for( size_t at = text.find( id ); at != std::string::npos; at = text.find( id, at ) )
            text.erase( at, id.size() );
    }

    // (a field's ordinal isn't in the file)
    if( aItem.Type() == PCB_FIELD_T )
        text.erase( 0, text.find( "(property" ) );

    return text;
}


/// Give the items of @a aFootprint, read from a file, the KIIDs of the ones they are in @a aLive, the document's
/// footprint of that name. An item that is new keeps the file's, unless the document has it elsewhere.
void takeIds( const LIBRARY_DOC& aLib, FOOTPRINT& aFootprint, const FOOTPRINT& aLive )
{
    using KEY = std::function<std::string( const FOOTPRINT&, const BOARD_ITEM& )>;

    const KEY byId = []( const FOOTPRINT&, const BOARD_ITEM& aItem )
    { return utf8( aItem.GetClass() ) + " " + kiidStr( aItem.m_Uuid ); };

    // What an item that changed is still known by, or ""
    const KEY byPlace = []( const FOOTPRINT&, const BOARD_ITEM& aItem ) -> std::string
    {
        if( const PCB_FIELD* field = dynamic_cast<const PCB_FIELD*>( &aItem ) )
            return "field " + utf8( field->GetUntranslatedName() );

        if( const PAD* pad = dynamic_cast<const PAD*>( &aItem ); pad && !pad->GetNumber().IsEmpty() )
            return "pad " + utf8( pad->GetNumber() );

        return "";
    };

    DETACHED              detached( aFootprint ), detachedLive( aLive );
    std::set<BOARD_ITEM*> left;
    std::set<KIID>        taken;
    std::map<KIID, KIID>  moved;

    for( BOARD_ITEM* item : itemsOf( aFootprint ) )
        left.insert( item );

    auto refers = []( const BOARD_ITEM& aItem )
    { return aItem.Type() == PCB_GROUP_T || aItem.Type() == PCB_CONSTRAINT_T; };

    auto match = [&]( bool aReferring, const std::vector<KEY>& aKeys )
    {
        for( const KEY& key : aKeys )
        {
            std::map<std::string, std::vector<KIID>> ids;

            for( BOARD_ITEM* item : itemsOf( aLive ) )
            {
                if( refers( *item ) != aReferring || taken.count( item->m_Uuid ) )
                    continue;

                if( std::string k = key( aLive, *item ); !k.empty() )
                    ids[k].push_back( item->m_Uuid );
            }

            // (in the file's order: which of two equal items is which doesn't matter)
            for( BOARD_ITEM* item : itemsOf( aFootprint ) )
            {
                if( refers( *item ) != aReferring || !left.count( item ) )
                    continue;

                auto it = ids.find( key( aFootprint, *item ) );

                if( it == ids.end() || it->second.empty() )
                    continue;

                const KIID id = it->second.front();
                it->second.erase( it->second.begin() );
                moved[item->m_Uuid] = id;
                item->SetUuidDirect( id );
                taken.insert( id );
                left.erase( item );
            }
        }

        for( BOARD_ITEM* item : itemsOf( aFootprint ) )
        {
            if( refers( *item ) != aReferring || !left.count( item ) )
                continue;

            if( aLib.owner.count( item->m_Uuid ) || aLib.footprints.count( item->m_Uuid ) )
            {
                const KIID was = item->m_Uuid;
                item->SetUuidDirect( KIID() );
                moved[was] = item->m_Uuid;
            }
        }
    };

    match( false, { byId, anonymousText, byPlace } );

    // A group holds its members; a constraint names them
    for( PCB_CONSTRAINT* constraint : aFootprint.Constraints() )
        constraint->RemapKIIDs( moved );

    match( true, { byId, anonymousText } );

    // A table that is the same one has the same cells
    for( BOARD_ITEM* item : itemsOf( aFootprint ) )
    {
        PCB_TABLE*       table = dynamic_cast<PCB_TABLE*>( item );
        const PCB_TABLE* old = table ? dynamic_cast<const PCB_TABLE*>( itemIn( aLive, table->m_Uuid ) ) : nullptr;

        if( !old )
            continue;

        std::vector<PCB_TABLECELL*> cells = table->GetCells(), oldCells = old->GetCells();

        for( size_t i = 0; i < std::min( cells.size(), oldCells.size() ); ++i )
            cells[i]->SetUuidDirect( oldCells[i]->m_Uuid );
    }

    // The 3D bodies are the footprint's own, in order: a file can leave out their ids
    for( size_t i = 0; i < std::min( aFootprint.Bodies().size(), aLive.Bodies().size() ); ++i )
        aFootprint.Bodies()[i]->SetUuidDirect( aLive.Bodies()[i]->m_Uuid );

    // A file has only the order of the user's fields: the document's numbers, where they give that order
    std::vector<PCB_FIELD*> fields;
    std::vector<int>        ordinals;

    for( PCB_FIELD* field : aFootprint.GetFields() )
    {
        if( field->IsMandatory() )
            continue;

        const PCB_FIELD* old = dynamic_cast<const PCB_FIELD*>( itemIn( aLive, field->m_Uuid ) );
        const int        last = ordinals.empty() ? 41 : ordinals.back();
        ordinals.push_back( old ? old->GetOrdinal() : last + 1 );
        fields.push_back( field );
    }

    if( std::adjacent_find( ordinals.begin(), ordinals.end(), std::greater_equal<int>() ) == ordinals.end() )
    {
        for( size_t i = 0; i < fields.size(); ++i )
            fields[i]->SetOrdinal( ordinals[i], FIELD_T::USER );
    }

    aFootprint.SetUuidDirect( aLive.m_Uuid );
}


/// The document's owner map from its footprints. False: two items have one KIID.
bool indexAll( LIBRARY_DOC& aLib )
{
    size_t count = 0;
    aLib.owner.clear();

    for( const auto& [id, rec] : aLib.footprints )
    {
        for( BOARD_ITEM* item : itemsOf( *rec.footprint ) )
        {
            aLib.owner[item->m_Uuid] = id;
            ++count;
        }
    }

    return aLib.owner.size() == count;
}

} // namespace


int SHAREDCOPPER::FpLibLoad( const std::string& aJson )
{
    g_error.clear();
    json in = json::parse( aJson, nullptr, false );

    if( !in.is_object() || !in.contains( "files" ) || !in["files"].is_object() )
    {
        g_error = "a library is {\"files\": {\"<name>\": text}}";
        return 0;
    }

    auto       doc = std::make_unique<LIBRARY_DOC>();
    json       files = in["files"];   // items() refers into it: it must outlive the loop
    const bool saved = in.contains( "ids" );

    try
    {
        std::set<KIID> seen;

        for( const auto& [file, value] : files.items() )
        {
            const std::string          text = value.get<std::string>();
            std::unique_ptr<FOOTPRINT> footprint;

            if( saved )
            {
                const std::string name = file.substr( 0, file.size() - std::min( file.size(), FILE_EXT.size() ) );
                const json&       mine = in["ids"].at( name );
                footprint = parseFootprint( text, file );
                setName( *footprint, wx( name ) );
                footprint->SetUuidDirect( kiidOf( mine.at( "id" ).get<std::string>() ) );

                for( PCB_FIELD* field : footprint->GetFields() )
                {
                    if( !field->IsMandatory() )
                        field->SetOrdinal( mine.at( "ordinals" ).at( kiidStr( field->m_Uuid ) ).get<int>(), FIELD_T::USER );
                }
            }
            else
            {
                footprint = readFile( file, text );

                // A file copied by hand, or an item copied in a text editor
                std::set<KIID> own = { footprint->m_Uuid };
                bool           clash = seen.count( footprint->m_Uuid ) > 0;

                footprint->RunOnChildren(
                        [&]( BOARD_ITEM* aItem )
                        {
                            clash = clash || seen.count( aItem->m_Uuid ) || !own.insert( aItem->m_Uuid ).second;
                        },
                        RECURSE_MODE::RECURSE );

                if( clash )
                {
                    footprint.reset( static_cast<FOOTPRINT*>( footprint->Duplicate( false ) ) );
                    footprint->SetParent( nullptr );
                    own = { footprint->m_Uuid };
                    footprint->RunOnChildren( [&]( BOARD_ITEM* aItem ) { own.insert( aItem->m_Uuid ); },
                                              RECURSE_MODE::RECURSE );
                }

                seen.insert( own.begin(), own.end() );
            }

            const KIID     id = footprint->m_Uuid;
            FOOTPRINT_REC& rec = doc->footprints[id];

            if( rec.footprint )
                THROW_IO_ERROR( wxS( "two footprints of the save have the same id" ) );

            rec.footprint = std::move( footprint );

            if( !saved )
                doc->same[fingerprint( text )] = fingerprint( canonicalText( rec ) );
        }

        if( doc->footprints.empty() )
            THROW_IO_ERROR( wxS( "the library has no footprints" ) );

        if( !indexAll( *doc ) )
            THROW_IO_ERROR( wxS( "two items of the save have the same id" ) );
    }
    catch( const IO_ERROR& e )
    {
        g_error = utf8( e.What() );
        return 0;
    }
    catch( const json::exception& e )
    {
        g_error = std::string( "not a library's save: " ) + e.what();
        return 0;
    }

    int handle = g_nextLib++;
    doc->id = handle;
    g_libs[handle] = std::move( doc );
    return handle;
}


int SHAREDCOPPER::FpLibLoadLike( int aLive, const std::string& aJson )
{
    LIBRARY_DOC* live = library( aLive );
    const int    handle = live ? FpLibLoad( aJson ) : 0;

    if( !handle )
        return 0;

    LIBRARY_DOC&                  doc = *library( handle );
    std::map<KIID, FOOTPRINT_REC> footprints;

    for( auto& [id, rec] : doc.footprints )
    {
        FOOTPRINT& footprint = *rec.footprint;

        if( const KIID* same = byName( *live, nameOf( footprint ) ) )
        {
            takeIds( *live, footprint, *live->footprints.at( *same ).footprint );
        }
        else
        {
            // A file renamed elsewhere has the items of one that goes
            bool clash = live->footprints.count( footprint.m_Uuid ) > 0;

            for( BOARD_ITEM* item : itemsOf( footprint ) )
                clash = clash || live->owner.count( item->m_Uuid ) || live->footprints.count( item->m_Uuid );

            if( clash )
            {
                rec.footprint.reset( static_cast<FOOTPRINT*>( footprint.Duplicate( false ) ) );
                rec.footprint->SetParent( nullptr );
            }
        }

        rec.text.clear();
        rec.snap.reset();
        footprints[rec.footprint->m_Uuid] = std::move( rec );
    }

    doc.footprints = std::move( footprints );
    doc.same.clear();
    indexAll( doc );
    return handle;
}


std::string SHAREDCOPPER::FpLibError()
{
    return g_error;
}


bool SHAREDCOPPER::FpLibOpen( int aLib )
{
    return library( aLib ) != nullptr;
}


void SHAREDCOPPER::FpLibFree( int aLib )
{
    LIBRARY_DOC* doc = library( aLib );

    if( !doc )
        return;

    if( doc->board )
    {
        FpPadsForget( aLib );
        hideShown( *doc );
        ViewerFreeAllOf( doc->board );
        FreeBoard( doc->board );
    }

    g_libs.erase( aLib );
}


std::string SHAREDCOPPER::FpLibSave( int aLib )
{
    LIBRARY_DOC* doc = library( aLib );

    if( !doc )
        return "{}";

    json files = json::object(), ids = json::object();

    for( auto& [id, rec] : doc->footprints )
    {
        json ordinals = json::object();

        for( const PCB_FIELD* field : rec.footprint->GetFields() )
        {
            if( !field->IsMandatory() )
                ordinals[kiidStr( field->m_Uuid )] = field->GetOrdinal();
        }

        files[fileOf( *rec.footprint )] = canonicalText( rec );
        ids[utf8( nameOf( *rec.footprint ) )] = { { "id", kiidStr( id ) }, { "ordinals", ordinals } };
    }

    return json{ { "files", files }, { "ids", ids } }.dump();
}


std::string SHAREDCOPPER::FpLibExport( int aLib, const std::string& aTarget, const std::string& aCurrent )
{
    LIBRARY_DOC* doc = library( aLib );

    if( !doc )
        return errorJson( "no such library" );

    const DOWNGRADE_TARGET* target = aTarget.empty() ? nullptr : FindDowngradeTarget( wx( aTarget ) );

    if( !aTarget.empty() && !target )
        return errorJson( "unknown target '" + aTarget + "'; valid: " + utf8( DowngradeTargetNames() ) );

    json                               current = json::parse( aCurrent, nullptr, false );
    json                               files = json::object(), newer = json::array(), entries = json::array();
    COMPATIBILITY_REPORT               all;
    std::map<std::string, std::string> same;

    // Is the footprint in the file as it is?
    auto holds = [&]( const std::string& aFile, const std::string& aText, FOOTPRINT_REC& aRec )
    {
        const std::string hash = fingerprint( aText ), now = fingerprint( canonicalText( aRec ) );
        auto              it = doc->same.find( hash );
        bool              is = it != doc->same.end() && it->second == now;

        if( !is )
        {
            try
            {
                std::unique_ptr<FOOTPRINT> footprint = readFile( aFile, aText );
                takeIds( *doc, *footprint, *aRec.footprint );
                is = footprintText( *footprint ) == canonicalText( aRec );
            }
            catch( const IO_ERROR& )
            {
                // Not a file KiCad reads: it is written anew
            }
        }

        if( is )
            same[hash] = now;

        return is;
    };

    try
    {
        for( auto& [id, rec] : doc->footprints )
        {
            const std::string file = fileOf( *rec.footprint );

            if( current.is_object() && current.contains( file ) && current[file].is_string()
                && holds( file, current[file].get<std::string>(), rec ) )
            {
                files[file] = current[file];
                continue;
            }

            std::string text;

            if( target )
            {
                COMPATIBILITY_REPORT report;
                text = downgradedFile( *rec.footprint, *target, report );
                all.Merge( report );

                if( text.empty() )
                    newer.push_back( utf8( nameOf( *rec.footprint ) ) );
            }

            if( text.empty() )
                text = ownFile( *rec.footprint );

            same[fingerprint( text )] = fingerprint( canonicalText( rec ) );
            files[file] = text;
        }
    }
    catch( const IO_ERROR& e )
    {
        return errorJson( utf8( e.What() ) );
    }

    doc->same = std::move( same );

    for( const COMPAT_ENTRY& e : all.Entries() )
    {
        const char* bucket = e.m_bucket == DOWNGRADE_BUCKET::KEEP    ? "keep"
                             : e.m_bucket == DOWNGRADE_BUCKET::LOWER ? "lower"
                             : e.m_bucket == DOWNGRADE_BUCKET::DROP  ? "drop"
                                                                     : "block";
        entries.push_back( { { "bucket", bucket },
                             { "feature", utf8( e.m_feature ) },
                             { "detail", utf8( e.m_detail ) },
                             { "count", e.m_count } } );
    }

    return json{ { "ok", true }, { "files", files }, { "newer", newer }, { "entries", entries } }.dump();
}


std::string SHAREDCOPPER::FpLibStateOf( int aLib, const std::string& aKiid )
{
    LIBRARY_DOC* doc = library( aLib );

    if( !doc || !isKiid( aKiid ) )
        return "null";

    const KIID id = kiidOf( aKiid );

    if( auto it = doc->footprints.find( id ); it != doc->footprints.end() )
    {
        const FOOTPRINT_SNAP& snap = snapOf( it->second );
        return json{ { "kiid", aKiid },
                     { "type", "FOOTPRINT" },
                     { "parent", "" },
                     { "state", encode( snap.state ) },
                     { "fp", fingerprint( snap.state ) },
                     { "files", filesOf( snap ) } }
                .dump();
    }

    auto owner = doc->owner.find( id );

    if( owner == doc->owner.end() )
        return "null";

    const FOOTPRINT_SNAP& snap = snapOf( doc->footprints.at( owner->second ) );
    auto                  item = snap.items.find( id );

    if( item == snap.items.end() )
        return "null";

    return json{ { "kiid", aKiid },
                 { "type", item->second.first },
                 { "parent", kiidStr( owner->second ) },
                 { "state", encode( item->second.second ) },
                 { "fp", fingerprint( item->second.second ) } }
            .dump();
}


std::string SHAREDCOPPER::FpLibFingerprints( int aLib )
{
    LIBRARY_DOC* doc = library( aLib );
    json         out = json::object();

    if( !doc )
        return "{}";

    for( auto& [id, rec] : doc->footprints )
    {
        // (what the document holds, not what the last edit is thought to have left)
        rec.snap.reset();
        const FOOTPRINT_SNAP& snap = snapOf( rec );
        std::string           text = snap.state;

        for( const auto& [itemId, item] : snap.items )
            text += "\n" + kiidStr( itemId ) + " " + item.second;

        out[kiidStr( id )] = fingerprint( text );
    }

    return out.dump();
}


std::string SHAREDCOPPER::FpLibFidelity( int aLib )
{
    LIBRARY_DOC* doc = library( aLib );

    if( !doc )
        return errorJson( "no such library" );

    int  items = 0;
    json differ = json::array();

    auto check = [&]( const KIID& aId, const std::string& aClass, const std::string& aText,
                      const std::function<std::string()>& aAgain )
    {
        std::string again;
        ++items;

        try
        {
            again = aAgain();
        }
        catch( const IO_ERROR& e )
        {
            again = "error: " + utf8( e.What() );
        }

        if( again != aText )
            differ.push_back( { { "kiid", kiidStr( aId ) }, { "class", aClass }, { "state", aText }, { "again", again } } );
    };

    for( auto& [id, rec] : doc->footprints )
    {
        const FOOTPRINT_SNAP& snap = snapOf( rec );

        check( id, "FOOTPRINT", snap.state, [&]() { return shellText( *parseFootprint( snap.state, "state" ) ); } );
        check( id, "FOOTPRINT", snap.state, [&]() { return strippedText( *rec.footprint ); } );

        DETACHED detached( *rec.footprint );

        for( const auto& [itemId, item] : snap.items )
            check( itemId, item.first, item.second, [&]() { return againText( *rec.footprint, item.second ); } );
    }

    return json{ { "ok", differ.empty() }, { "items", items }, { "differ", differ } }.dump();
}


std::string SHAREDCOPPER::FpLibItems( int aLib )
{
    LIBRARY_DOC* doc = library( aLib );
    json         out = json::array();

    if( !doc )
        return "[]";

    for( const auto& [id, rec] : doc->footprints )
    {
        out.push_back( { { "kiid", kiidStr( id ) },
                         { "class", "FOOTPRINT" },
                         { "parent", "" },
                         { "ref", utf8( nameOf( *rec.footprint ) ) } } );
    }

    for( const auto& [id, rec] : doc->footprints )
    {
        std::map<KIID, BOARD_ITEM*> items;

        for( BOARD_ITEM* item : itemsOf( *rec.footprint ) )
            items[item->m_Uuid] = item;

        for( const auto& [itemId, item] : items )
        {
            json row = { { "kiid", kiidStr( itemId ) },
                         { "class", utf8( item->GetClass() ) },
                         { "parent", kiidStr( id ) } };

            if( const PAD* pad = dynamic_cast<const PAD*>( item ) )
                row["ref"] = utf8( pad->GetNumber() );
            else if( const PCB_FIELD* field = dynamic_cast<const PCB_FIELD*>( item ) )
                row["ref"] = utf8( field->GetUntranslatedName() );
            else if( const ZONE* zone = dynamic_cast<const ZONE*>( item ) )
                row["ref"] = utf8( zone->GetZoneName() );

            out.push_back( row );
        }
    }

    return out.dump();
}


std::string SHAREDCOPPER::FpLibFootprints( int aLib )
{
    LIBRARY_DOC* doc = library( aLib );
    json         out = json::array();

    if( !doc )
        return "[]";

    for( const auto& [id, rec] : doc->footprints )
    {
        const FOOTPRINT& f = *rec.footprint;
        out.push_back( { { "kiid", kiidStr( id ) },
                         { "name", utf8( nameOf( f ) ) },
                         { "description", utf8( f.GetLibDescription() ) },
                         { "keywords", utf8( f.GetKeywords() ) },
                         { "pads", (int) f.GetNumberedPadCount() },
                         { "type", f.GetAttributes() & FP_SMD ? "smd" : f.GetAttributes() & FP_THROUGH_HOLE ? "tht" : "" } } );
    }

    std::sort( out.begin(), out.end(),
               []( const json& a, const json& b )
               {
                   int c = StrNumCmp( wx( a["name"].get<std::string>() ), wx( b["name"].get<std::string>() ),
                                      CMP_T::IGNORE_CASE );
                   return c != 0 ? c < 0 : a["kiid"].get<std::string>() < b["kiid"].get<std::string>();
               } );
    return out.dump();
}


FOOTPRINT* SHAREDCOPPER::FpLibFootprint( int aLib, const KIID& aKiid )
{
    LIBRARY_DOC* doc = library( aLib );

    if( !doc )
        return nullptr;

    auto it = doc->footprints.find( aKiid );
    return it == doc->footprints.end() ? nullptr : it->second.footprint.get();
}


std::vector<FOOTPRINT*> SHAREDCOPPER::FpLibAll( int aLib )
{
    std::vector<FOOTPRINT*> out;

    if( LIBRARY_DOC* doc = library( aLib ) )
    {
        for( const auto& [id, rec] : doc->footprints )
            out.push_back( rec.footprint.get() );
    }

    std::sort( out.begin(), out.end(),
               []( const FOOTPRINT* a, const FOOTPRINT* b ) { return nameOf( *a ) < nameOf( *b ); } );
    return out;
}


json SHAREDCOPPER::FpLibCaptureFields( int aLib, const std::set<KIID>& aFootprints,
                                       const std::function<void( FOOTPRINT& )>& aEdit )
{
    LIBRARY_DOC* doc = library( aLib );

    if( !doc )
        return json::array();

    return capture( *doc, aFootprints,
                    [&]()
                    {
                        for( const KIID& id : aFootprints )
                        {
                            FOOTPRINT&    footprint = *doc->footprints.at( id ).footprint;
                            TOOL_MANAGER* tools = doc->board && doc->shown == id ? GetToolManager( doc->board ) : nullptr;

                            // The canvas knows each of its fields, and one may go
                            if( PCB_SELECTION_TOOL* selection = tools ? tools->GetTool<PCB_SELECTION_TOOL>() : nullptr )
                            {
                                for( PCB_FIELD* field : footprint.GetFields() )
                                {
                                    if( field->IsSelected() )
                                        selection->RemoveItemFromSel( field, true );
                                }
                            }

                            if( tools && tools->GetView() )
                                tools->GetView()->Remove( &footprint );

                            aEdit( footprint );

                            if( tools )
                                ViewerAddFootprint( doc->board, &footprint );
                        }
                    } );
}


int SHAREDCOPPER::FpLibBoard( int aLib )
{
    LIBRARY_DOC* doc = library( aLib );

    if( doc && !doc->board )
        doc->board = AdoptBoard( makeHolder() );

    return doc ? doc->board : 0;
}


bool SHAREDCOPPER::FpLibShow( int aLib, const std::string& aKiid )
{
    LIBRARY_DOC* doc = library( aLib );
    const KIID   id = isKiid( aKiid ) ? kiidOf( aKiid ) : niluuid;
    FOOTPRINT*   footprint = FpLibFootprint( aLib, id );

    if( !doc || ( !aKiid.empty() && !footprint ) || !FpLibBoard( aLib ) )
        return false;

    if( footprint && doc->shown == id )
        return true;

    hideShown( *doc );

    if( footprint )
    {
        BOARD* board = GetBoard( doc->board );
        enableLayers( *board, footprint );
        board->Add( footprint );
        doc->shown = id;
        snapOf( doc->footprints.at( id ) );     // (as refreshShown())

        ViewerAddFootprint( doc->board, footprint );
    }

    ViewerProjectSettingsChanged( doc->board );
    ViewerAfterCommit( doc->board );
    return true;
}


std::string SHAREDCOPPER::FpLibShown( int aLib )
{
    LIBRARY_DOC* doc = library( aLib );
    return doc && doc->shown != niluuid ? kiidStr( doc->shown ) : std::string();
}


namespace
{
/// The library whose footprint @a aBoard shows
LIBRARY_DOC* libraryOf( const BOARD* aBoard )
{
    for( const auto& [handle, doc] : g_libs )
    {
        if( doc->board && doc->shown != niluuid && SHAREDCOPPER::GetBoard( doc->board ) == aBoard )
            return doc.get();
    }

    return nullptr;
}
} // namespace


json SHAREDCOPPER::FpLibCaptured( BOARD* aBoard )
{
    LIBRARY_DOC* doc = libraryOf( aBoard );

    if( !doc )
        return json::array();

    FOOTPRINT_REC& rec = doc->footprints.at( doc->shown );
    SNAPSHOT       before;
    before[doc->shown] = snapOf( rec );     // (as refreshShown() left it, before the edit)

    settle( *doc, *rec.footprint, &before[doc->shown] );
    rec.snap.reset();
    rec.text.clear();
    indexFootprint( *doc, doc->shown );
    refreshShown( *doc );
    return changesSince( *doc, before, {} );
}


void SHAREDCOPPER::FpLibChange( BOARD* aBoard, json& aOp )
{
    aOp.erase( "props" );
    aOp.erase( "complete" );

    LIBRARY_DOC* doc = libraryOf( aBoard );

    if( !doc || !aOp.contains( "before" ) || !aOp.contains( "after" ) )
        return;

    const std::string before = SHAREDCOPPER::Base64Decode( aOp["before"].get<std::string>() );

    if( aOp["type"] == "FOOTPRINT" )
    {
        footprintChange( before, SHAREDCOPPER::Base64Decode( aOp["after"].get<std::string>() ), aOp );
        return;
    }

    const FOOTPRINT& footprint = *doc->footprints.at( doc->shown ).footprint;
    BOARD_ITEM*      item = itemIn( footprint, kiidOf( aOp["kiid"].get<std::string>() ) );

    if( item && utf8( item->GetClass() ) == utf8( parseItem( before ).item->GetClass() ) )
        itemChange( before, footprint, *item, aOp );
}


std::string SHAREDCOPPER::FpLibNameError( int aLib, const std::string& aName, const KIID& aSelf )
{
    LIBRARY_DOC* doc = library( aLib );

    if( !doc )
        return "no such library";

    if( aName.empty() )
        return "A footprint needs a name";

    if( !FOOTPRINT::IsLibNameValid( wx( aName ) ) )
        return "These characters can't be in a footprint's name: % $ < > \\ / \" : (a period can)";

    // Windows and macOS can't hold two files whose names differ only in case
    for( const auto& [id, rec] : doc->footprints )
    {
        if( id != aSelf && nameOf( *rec.footprint ).IsSameAs( wx( aName ), false ) )
            return "This library already has a footprint named " + utf8( nameOf( *rec.footprint ) );
    }

    return "";
}


std::string SHAREDCOPPER::FpLibApply( int aLib, const std::string& aOpsJson, bool aCapture )
{
    LIBRARY_DOC* doc = library( aLib );

    if( !doc )
        return errorJson( "no such library" );

    json ops = json::parse( aOpsJson, nullptr, false );

    if( !ops.is_array() )
        return errorJson( "ops must be a JSON array" );

    struct PREPARED
    {
        std::string                kind;
        KIID                       id;
        bool                       isFootprint = false;
        KIID                       owner;       ///< an item's footprint
        std::unique_ptr<FOOTPRINT> shell;       ///< a footprint's state
        std::map<KIID, ITEM_STATE> items;       ///< an added footprint's
        ITEM_STATE                 item;
        std::set<std::string>      footprintProps;
        std::vector<wxString>      props;
    };

    std::vector<PREPARED> prepared;

    // The footprints as the group leaves them, for the checks
    std::map<KIID, wxString> after;
    std::set<KIID>           touched, newItems, goneItems;

    for( const auto& [id, rec] : doc->footprints )
        after[id] = nameOf( *rec.footprint );

    for( size_t i = 0; i < ops.size(); ++i )
    {
        const json& op = ops[i];
        PREPARED    p;
        std::string kiid = op.value( "kiid", "" );
        p.kind = op.value( "kind", "" );

        if( !isKiid( kiid ) )
            return errorJson( "op without a KIID", i );

        if( p.kind != "add" && p.kind != "modify" && p.kind != "props" && p.kind != "remove" )
            return errorJson( "unknown op kind '" + p.kind + "'", i );

        p.id = kiidOf( kiid );

        const bool        haveFootprint = doc->footprints.count( p.id );
        BOARD_ITEM*       existing = locate( *doc, p.id, &p.owner );
        const std::string text = SHAREDCOPPER::Base64Decode( op.value( "state", "" ) );

        if( p.kind == "add" && ( haveFootprint || existing || newItems.count( p.id ) ) )
            return errorJson( "add: an item with KIID " + kiid + " already exists", i );

        if( p.kind != "add" && !haveFootprint && !existing )
            return errorJson( p.kind + ": no item with KIID " + kiid + " (deleted?)", i );

        p.isFootprint = p.kind == "add" ? op.value( "parent", "" ).empty() : haveFootprint;

        for( const json& name : op.value( "props", json::array() ) )
        {
            if( name.is_string() )
                p.footprintProps.insert( name.get<std::string>() );
        }

        p.props = propNames( op.value( "props", json::array() ) );

        if( p.kind == "props" && p.props.empty() )
            return errorJson( "props: no property names", i );

        try
        {
            if( p.isFootprint && p.kind != "remove" )
            {
                p.shell = parseFootprint( text, "state" );

                if( p.kind == "add" )
                {
                    json files = op.value( "files", json::object() );
                    newItems.insert( p.id );

                    for( const auto& [id, state] : files.items() )
                    {
                        if( !isKiid( id ) || !state.is_string() )
                            return errorJson( "add: a footprint's items are {\"<KIID>\": state}", i );

                        const KIID itemId = kiidOf( id );

                        if( doc->owner.count( itemId ) || doc->footprints.count( itemId ) || !newItems.insert( itemId ).second )
                            return errorJson( "add: an item with KIID " + id + " already exists", i );

                        ITEM_STATE item = parseItem( SHAREDCOPPER::Base64Decode( state.get<std::string>() ) );
                        item.item->SetUuidDirect( itemId );
                        p.items[itemId] = std::move( item );
                    }

                    // Each of KiCad's own fields once: one left out would get a KIID of its own in every copy
                    std::multiset<int> own, given;

                    for( const PCB_FIELD* field : p.shell->GetFields() )
                        own.insert( (int) field->GetId() );

                    for( const auto& [id, item] : p.items )
                    {
                        const PCB_FIELD* field = dynamic_cast<const PCB_FIELD*>( item.item.get() );

                        if( field && field->IsMandatory() )
                            given.insert( (int) field->GetId() );
                    }

                    if( own != given )
                        return errorJson( "add: a footprint comes with exactly one of each of KiCad's own fields", i );
                }

                if( p.kind != "props" || p.footprintProps.count( "name" ) )
                    after[p.id] = nameOf( *p.shell );
            }
            else if( !p.isFootprint && p.kind != "remove" )
            {
                p.item = parseItem( text );
                p.item.item->SetUuidDirect( p.id );

                if( p.kind == "add" )
                {
                    const std::string parent = op.value( "parent", "" );

                    if( !isKiid( parent ) )
                        return errorJson( "add: an item's parent is its footprint's KIID", i );

                    p.owner = kiidOf( parent );
                    newItems.insert( p.id );
                }
                else if( p.kind == "props" && p.item.item->Type() != existing->Type() )
                {
                    return errorJson( "props: state is of another type", i );
                }

                // A mandatory field is always there: it is changed, never added or replaced by something else
                const PCB_FIELD* field = dynamic_cast<const PCB_FIELD*>( p.item.item.get() );
                const PCB_FIELD* old = dynamic_cast<const PCB_FIELD*>( existing );
                const bool       mandatory = field && field->IsMandatory();

                if( ( mandatory && ( !old || old->GetId() != field->GetId() ) ) || ( old && old->IsMandatory() && !mandatory ) )
                    return errorJson( p.kind + ": every footprint has exactly one of each of KiCad's own fields", i );
            }
            else if( !p.isFootprint )
            {
                const PCB_FIELD* field = dynamic_cast<const PCB_FIELD*>( existing );

                if( field && field->IsMandatory() )
                    return errorJson( "remove: every footprint has a " + utf8( field->GetUntranslatedName() ) + " field", i );

                goneItems.insert( p.id );
            }
        }
        catch( const IO_ERROR& e )
        {
            return errorJson( p.kind + ": " + utf8( e.What() ), i );
        }

        touched.insert( p.isFootprint ? p.id : p.owner );
        prepared.push_back( std::move( p ) );
    }

    // ---- The library the group would leave

    for( const PREPARED& p : prepared )
    {
        if( p.isFootprint && p.kind == "remove" )
            after.erase( p.id );
    }

    if( after.empty() )
        return errorJson( "a footprint library needs at least one footprint" );

    std::set<wxString> names;

    for( const auto& [id, name] : after )
    {
        if( name.IsEmpty() || !FOOTPRINT::IsLibNameValid( name ) )
            return errorJson( "a footprint must have a name that a file can have" );

        // (a library from Linux can have two that differ in case)
        if( !names.insert( name ).second )
            return errorJson( "the library already has a footprint named " + utf8( name ) );
    }

    // Field names, which the file tells fields apart by
    std::map<KIID, std::map<KIID, wxString>> fields;

    for( const auto& [id, rec] : doc->footprints )
    {
        if( !touched.count( id ) )
            continue;

        for( const PCB_FIELD* field : rec.footprint->GetFields() )
        {
            if( !goneItems.count( field->m_Uuid ) )
                fields[id][field->m_Uuid] = field->GetUntranslatedName();
        }
    }

    for( const PREPARED& p : prepared )
    {
        if( !p.isFootprint && p.kind != "remove" && !after.count( p.owner ) )
            return errorJson( p.kind + ": the item's footprint isn't in the library (deleted?)" );

        if( const PCB_FIELD* field = dynamic_cast<const PCB_FIELD*>( p.item.item.get() ) )
        {
            // (a field's name is not one of KiCad's properties: "props" never changes it)
            if( p.kind != "props" )
                fields[p.owner][p.id] = field->GetUntranslatedName();
        }

        for( const auto& [id, item] : p.items )
        {
            if( const PCB_FIELD* own = dynamic_cast<const PCB_FIELD*>( item.item.get() ) )
                fields[p.id][id] = own->GetUntranslatedName();
        }
    }

    for( const auto& [id, byId] : fields )
    {
        std::set<wxString> seen;

        for( const auto& [fieldId, name] : byId )
        {
            // Not fields to KiCad's parser
            if( name == wxS( "ki_fp_filters" ) || name == wxS( "Footprint" ) )
                return errorJson( utf8( name ) + " is a name KiCad keeps for itself" );

            if( name.IsEmpty() || !seen.insert( name ).second )
                return errorJson( name.IsEmpty() ? std::string( "a field must have a name" )
                                                 : "the footprint already has a field named " + utf8( name ) );
        }
    }

    // ---- Apply: footprints first (an item's may be new), then items, then groups (their members may be new),
    //      then what goes

    json captured = capture( *doc, touched,
            [&]()
            {
                for( PREPARED& p : prepared )
                {
                    if( !p.isFootprint || p.kind != "add" )
                        continue;

                    // The state's fields are blank ones: its own come with it
                    std::unique_ptr<FOOTPRINT> footprint = std::move( p.shell );
                    footprint->SetUuidDirect( p.id );

                    for( auto& [id, item] : p.items )
                    {
                        PCB_FIELD* field = dynamic_cast<PCB_FIELD*>( item.item.get() );

                        if( field && field->IsMandatory() )
                        {
                            PCB_FIELD* own = footprint->GetField( field->GetId() );
                            own->CopyFrom( field );
                            own->SetParent( footprint.get() );
                            own->SetUuidDirect( id );
                        }
                        else if( item.item->Type() == PCB_GROUP_T )
                        {
                            // (its members are put in it below)
                            footprint->Add( emptyCopy( static_cast<PCB_GROUP&>( *item.item ) ).release(), ADD_MODE::APPEND );
                        }
                        else
                        {
                            footprint->Add( item.item.release(), ADD_MODE::APPEND );
                        }
                    }

                    doc->footprints[p.id].footprint = std::move( footprint );
                }

                for( PREPARED& p : prepared )
                {
                    if( !p.isFootprint || p.kind == "remove" || p.kind == "add" )
                        continue;

                    FOOTPRINT& footprint = *doc->footprints.at( p.id ).footprint;

                    for( const FOOTPRINT_PROP& prop : footprintProps() )
                    {
                        if( p.kind == "modify" || p.footprintProps.count( prop.name ) )
                            prop.copy( footprint, *p.shell );
                    }

                    if( doc->shown == p.id )
                    {
                        if( KIGFX::VIEW* view = GetToolManager( doc->board )->GetView() )
                            view->Update( &footprint );
                    }
                }

                std::map<KIID, std::unique_ptr<ITEM_EDITOR>> editors;

                auto editorOf = [&]( const KIID& aFootprint ) -> ITEM_EDITOR&
                {
                    std::unique_ptr<ITEM_EDITOR>& editor = editors[aFootprint];

                    if( !editor )
                        editor = std::make_unique<ITEM_EDITOR>( *doc, *doc->footprints.at( aFootprint ).footprint );

                    return *editor;
                };

                struct GROUP_STEP
                {
                    KIID       footprint;
                    KIID       id;
                    ITEM_STATE state;
                };

                std::vector<GROUP_STEP> groups;

                for( PREPARED& p : prepared )
                {
                    if( p.isFootprint )
                    {
                        // (its groups are in it, without their members)
                        for( auto& [id, item] : p.items )
                        {
                            if( !item.members.empty() )
                                groups.push_back( { p.id, id, std::move( item ) } );
                        }

                        continue;
                    }

                    FOOTPRINT&   footprint = *doc->footprints.at( p.owner ).footprint;
                    BOARD_ITEM*  existing = p.kind == "add" ? nullptr : itemIn( footprint, p.id );
                    ITEM_EDITOR& edit = editorOf( p.owner );

                    if( p.kind == "remove" )
                    {
                        edit.Remove( existing );
                    }
                    else if( p.kind == "props" )
                    {
                        std::unique_ptr<BOARD_ITEM> merged( static_cast<BOARD_ITEM*>( existing->Clone() ) );
                        p.item.item->SetParent( &footprint );
                        applyProps( merged.get(), p.item.item.get(), p.props );
                        edit.Replace( existing, *merged );
                    }
                    else if( p.item.item->Type() == PCB_GROUP_T )
                    {
                        if( existing && existing->Type() != PCB_GROUP_T )
                        {
                            edit.Remove( existing );
                            existing = nullptr;
                        }

                        ITEM_STATE state = std::move( p.item );

                        if( !existing )
                            edit.Add( emptyCopy( static_cast<PCB_GROUP&>( *state.item ) ) );

                        groups.push_back( { p.owner, p.id, std::move( state ) } );
                    }
                    else if( existing && existing->Type() == p.item.item->Type() )
                    {
                        edit.Replace( existing, *p.item.item );
                    }
                    else
                    {
                        if( existing )
                            edit.Remove( existing );

                        edit.Add( std::move( p.item.item ) );
                    }
                }

                for( auto& [id, editor] : editors )
                    editor->Push();

                for( GROUP_STEP& g : groups )
                {
                    PCB_GROUP* group = dynamic_cast<PCB_GROUP*>( itemIn( *doc->footprints.at( g.footprint ).footprint, g.id ) );

                    if( group && g.state.item )
                        editorOf( g.footprint ).SetGroup( *group, static_cast<PCB_GROUP&>( *g.state.item ), g.state.members );
                }

                editors.clear();

                for( PREPARED& p : prepared )
                {
                    if( p.isFootprint && p.kind == "remove" )
                    {
                        if( doc->shown == p.id )
                            hideShown( *doc );

                        doc->footprints.erase( p.id );
                    }
                }
            } );

    return json{ { "ok", true }, { "ops", aCapture ? captured : json::array() } }.dump();
}


std::string SHAREDCOPPER::FpLibraryText( const FOOTPRINT& aFootprint )
{
    std::string text = footprintText( aFootprint );
    KICAD_FORMAT::Prettify( text, KICAD_FORMAT::FORMAT_MODE::COMPACT_TEXT_PROPERTIES );
    return text;
}


std::string SHAREDCOPPER::FpTextPreview( const std::string& aText )
{
    try
    {
        return FootprintShapes( *parseFootprint( aText, "new" ) );
    }
    catch( const IO_ERROR& e )
    {
        return errorJson( utf8( e.What() ) );
    }
}


std::string SHAREDCOPPER::FpLibEdit( int aLib, const std::string& aJson )
{
    LIBRARY_DOC* doc = library( aLib );

    if( !doc )
        return errorJson( "no such library" );

    json              in = json::parse( aJson, nullptr, false );
    const std::string op = in.is_object() ? in.value( "op", "" ) : "";

    auto done = [&]( const json& aOps, const KIID* aShow )
    {
        json out = { { "ok", true }, { "ops", aOps } };

        if( aShow )
            out["kiid"] = kiidStr( *aShow );

        return out.dump();
    };

    auto add = [&]( std::unique_ptr<FOOTPRINT> aFootprint )
    {
        const KIID id = aFootprint->m_Uuid;
        const json ops = capture( *doc, {}, [&]() { doc->footprints[id].footprint = std::move( aFootprint ); } );
        return done( ops, &id );
    };

    const wxString name = wx( in.is_object() ? in.value( "name", "" ) : "" ).Trim().Trim( false );

    if( op == "new" )
    {
        if( std::string err = FpLibNameError( aLib, utf8( name ), niluuid ); !err.empty() )
            return errorJson( err );

        // PCB_BASE_FRAME::CreateNewFootprint()
        int      attributes = FP_SMD;
        wxString last;

        for( const auto& [id, rec] : doc->footprints )
        {
            if( nameOf( *rec.footprint ) > last )
            {
                last = nameOf( *rec.footprint );
                attributes = rec.footprint->GetAttributes();
            }
        }

        FOOTPRINT_EDITOR_SETTINGS* cfg = GetAppSettings<FOOTPRINT_EDITOR_SETTINGS>( "fpedit" );
        std::unique_ptr<FOOTPRINT> footprint = NewDefaultFootprint( nullptr, cfg->m_DesignSettings, name );

        setName( *footprint, name );
        footprint->SetAttributes( attributes );
        return add( std::move( footprint ) );
    }

    // FOOTPRINT_EDITOR_CONTROL::PasteFootprint() (Duplicate numbers them, "_1": this library names both ways the same)
    auto uniqueName = [&]( wxString aName )
    {
        while( byName( *doc, aName, true ) )
            aName += wxS( "_copy" );

        return aName;
    };

    auto addCopy = [&]( const FOOTPRINT& aFootprint )
    {
        std::unique_ptr<FOOTPRINT> copy( static_cast<FOOTPRINT*>( aFootprint.Duplicate( false ) ) );
        copy->SetParent( nullptr );
        copy->ClearFlags();
        setName( *copy, uniqueName( nameOf( aFootprint ) ) );

        if( copy->GetValue() == nameOf( aFootprint ) )
            copy->SetValue( nameOf( *copy ) );

        return add( std::move( copy ) );
    };

    if( op == "add" )
    {
        try
        {
            std::unique_ptr<FOOTPRINT> footprint = parseFootprint( in.value( "text", "" ), "new" );

            if( std::string err = FpLibNameError( aLib, utf8( nameOf( *footprint ) ), niluuid ); !err.empty() )
                return errorJson( err );

            footprint->SetParent( nullptr );
            return add( std::move( footprint ) );
        }
        catch( const IO_ERROR& e )
        {
            return errorJson( utf8( e.What() ) );
        }
    }

    if( op == "paste" )
    {
        const std::string text = in.value( "text", "" );

        try
        {
            if( !text.starts_with( "(footprint " ) && !text.starts_with( "(kicad_footprint_lib" ) )
                THROW_IO_ERROR( wxS( "not a footprint" ) );

            std::unique_ptr<FOOTPRINT> footprint = parseFootprint( text, "clipboard" );
            const std::string          own = utf8( nameOf( *footprint ) );
            footprint = readFile( ( own.empty() ? "Untitled" : own ) + FILE_EXT, text );

            if( !FOOTPRINT::IsLibNameValid( nameOf( *footprint ) ) )
                return errorJson( "The copied footprint's name has characters that can't be in one: " + own );

            return addCopy( *footprint );
        }
        catch( const IO_ERROR& )
        {
            return errorJson( "There's no footprint on the clipboard" );
        }
    }

    const std::string kiid = in.is_object() ? in.value( "kiid", "" ) : "";

    if( !isKiid( kiid ) || !FpLibFootprint( aLib, kiidOf( kiid ) ) )
        return errorJson( "That footprint isn't in this library anymore" );

    const KIID id = kiidOf( kiid );
    FOOTPRINT& footprint = *FpLibFootprint( aLib, id );

    if( op == "duplicate" )
        return addCopy( footprint );

    if( op == "copy" )
    {
        // As KiCad's board editor copies one footprint, and pastes it: "(footprint", for KiCad 10 where nothing is lost
        std::string text;

        try
        {
            COMPATIBILITY_REPORT report;
            text = downgradedFile( footprint, *FindDowngradeTarget( wxS( "10.0" ) ), report );
        }
        catch( const IO_ERROR& e )
        {
            return errorJson( utf8( e.What() ) );
        }

        if( text.empty() )
        {
            text = FpLibraryText( footprint );
        }

        return json{ { "ok", true }, { "ops", json::array() }, { "text", text } }.dump();
    }

    if( op == "rename" )
    {
        if( std::string err = FpLibNameError( aLib, utf8( name ), id ); !err.empty() )
            return errorJson( err );

        return done( capture( *doc, { id },
                              [&]()
                              {
                                  const wxString old = nameOf( footprint );
                                  setName( footprint, name );

                                  if( footprint.GetValue() == old )
                                      footprint.SetValue( name );

                                  if( doc->shown == id )
                                  {
                                      if( KIGFX::VIEW* view = GetToolManager( doc->board )->GetView() )
                                          view->Update( &footprint );
                                  }
                              } ),
                     &id );
    }

    if( op == "delete" )
    {
        if( doc->footprints.size() == 1 )
            return errorJson( "You can't delete the last footprint. A library needs at least one footprint." );

        return done( capture( *doc, { id },
                              [&]()
                              {
                                  if( doc->shown == id )
                                      hideShown( *doc );

                                  doc->footprints.erase( id );
                              } ),
                     nullptr );
    }

    return errorJson( "op: new, add, duplicate, rename, delete, copy or paste" );
}
