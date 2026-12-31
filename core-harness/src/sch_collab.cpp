/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper collaboration layer for schematics (see sch_collab.h and docs/design/collab-protocol.md).
 * The apply path follows KiCad's IPC API schematic handlers (eeschema/api/api_handler_sch.cpp:
 * handleCreateUpdateItemsInternal, deleteItemsInternal); the s-expression states use eeschema's own
 * clipboard code paths (SCH_IO_KICAD_SEXPR::Format of a selection, LoadContent into a scratch sheet
 * as SCH_EDITOR_CONTROL::Paste does).
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 *
 * Compiled against eeschema's headers only (as schematic.cpp).
 *
 * Op JSON
 *   in  (SchCollabApply):  {"kind":"add",    "kiid","parent","state"}
 *                          {"kind":"modify", "kiid","state"}           whole-item replace
 *                          {"kind":"props",  "kiid","state","props":[names]}
 *                          {"kind":"remove", "kiid"}
 *   out (captured):        {"kind":"add|modify|remove","kiid","type","parent",
 *                           "before"?, "after"?, "props"?, "complete"?}   (as the board's)
 */

#include "project_file.h"
#include "base64.h"
#include "sch_collab.h"
#include "item_changes.h"
#include "sch_properties.h"
#include "sch_erc.h"
#include "sch_page.h"
#include "sch_fields_table.h"
#include "sch_symbol_edits.h"
#include "sch_project_items.h"
#include "sch_drawing.h"
#include "sch_points.h"
#include "sch_selection.h"
#include "sch_setup.h"
#include "project_pieces.h"
#include "sch_viewer.h"
#include "schematic.h"

#include <api/api_sch_utils.h>
#include <downgrade/sch_downgrade_job.h>
#include <downgrade_target.h>
#include <project/project_file_downgrade.h>
#include <jobs/job_sch_downgrade.h>
#include <reporter.h>
#include <api/api_utils.h>
#include <api/schematic/schematic_types.pb.h>
#include <diff_merge/property_diff.h>
#include <lib_symbol.h>
#include <project.h>
#include <project/net_settings.h>
#include <project/project_file.h>
#include <erc/erc_settings.h>
#include <richio.h>
#include <sch_commit.h>
#include <sch_group.h>
#include <sch_io/kicad_sexpr/sch_io_kicad_sexpr.h>
#include <sch_io/kicad_sexpr/sch_io_kicad_sexpr_parser.h>
#include <sch_item.h>
#include <sch_label.h>
#include <sch_pin.h>
#include <sch_screen.h>
#include <sch_selection.h>
#include <sch_sheet.h>
#include <sch_sheet_path.h>
#include <sch_sheet_pin.h>
#include <sch_symbol.h>
#include <sch_text.h>
#include <sch_textbox.h>
#include <schematic.h>
#include <schematic_settings.h>
#include <tool/tool_manager.h>
#include <tools/sch_selection_tool.h>

#include <google/protobuf/any.pb.h>
#include <nlohmann/json.hpp>

#include <wx/dir.h>
#include <wx/ffile.h>
#include <wx/filename.h>

#include <algorithm>
#include <cstdint>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <tuple>

using json = nlohmann::json;

namespace
{

// ---------------------------------------------------------------------------------------------
// Encoding helpers (as collab.cpp)

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.ToUTF8() );
}


std::string kiidStr( const KIID& aId )
{
    return utf8( aId.AsString() );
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


std::string errorJson( const std::string& aError, int aIndex = -1 )
{
    json j;
    j["ok"] = false;
    j["error"] = aError;

    if( aIndex >= 0 )
        j["index"] = aIndex;

    return j.dump();
}


std::string opsJson( const json& aOps )
{
    return json{ { "ok", true }, { "ops", aOps } }.dump();
}


// ---------------------------------------------------------------------------------------------
// The hierarchy: sheet files, their items, and where they are

/// The sheet files of the hierarchy, in KiCad's order (the virtual root's screen, which holds
/// only the top-level sheets and has no file, is not one).
std::vector<SCH_SCREEN*> sheetFiles( SCHEMATIC& aSch )
{
    std::vector<SCH_SCREEN*> out;
    SCH_SCREENS              screens( aSch.Root() );

    for( SCH_SCREEN* screen = screens.GetFirst(); screen; screen = screens.GetNext() )
    {
        if( !screen->GetFileName().IsEmpty() )
            out.push_back( screen );
    }

    return out;
}


wxString projectDir( SCHEMATIC& aSch )
{
    return wxFileName( aSch.RootScreen()->GetFileName() ).GetPath();
}


/// A sheet file's path relative to the project directory, with '/' separators.
std::string relPath( SCHEMATIC& aSch, SCH_SCREEN* aScreen )
{
    wxFileName fn( aScreen->GetFileName() );
    fn.MakeRelativeTo( projectDir( aSch ) );
    return utf8( fn.GetFullPath( wxPATH_UNIX ) );
}


SCH_SCREEN* screenByRel( SCHEMATIC& aSch, const std::string& aRel )
{
    for( SCH_SCREEN* screen : sheetFiles( aSch ) )
    {
        if( relPath( aSch, screen ) == aRel )
            return screen;
    }

    return nullptr;
}


/// The first sheet path that shows @a aScreen (what an item's s-expression is written for).
std::optional<SCH_SHEET_PATH> pathOf( SCHEMATIC& aSch, SCH_SCREEN* aScreen )
{
    for( const SCH_SHEET_PATH& path : aSch.Hierarchy() )
    {
        if( path.LastScreen() == aScreen )
            return path;
    }

    return std::nullopt;
}


/// Items an op can name: what a sheet file holds at its top level, not derived data (ERC markers).
bool isSyncable( const SCH_ITEM* aItem )
{
    if( !aItem || !dynamic_cast<SCH_SCREEN*>( aItem->GetParent() ) )
        return false;

    return aItem->Type() != SCH_MARKER_T;
}


/// The top-level item an edit of @a aItem changes: a symbol's field or pin is its symbol's, a
/// sheet pin or field its sheet's, a label's field its label's (as KiCad's undo, SCH_COMMIT).
SCH_ITEM* topOf( SCH_ITEM* aItem )
{
    while( aItem && aItem->GetParent() && !dynamic_cast<SCH_SCREEN*>( aItem->GetParent() ) )
    {
        SCH_ITEM* parent = dynamic_cast<SCH_ITEM*>( aItem->GetParent() );

        if( !parent )
            return nullptr;

        aItem = parent;
    }

    return aItem;
}


struct LOCATED
{
    SCH_ITEM*   item = nullptr;
    SCH_SCREEN* screen = nullptr;
};


LOCATED locate( SCHEMATIC& aSch, const KIID& aId )
{
    for( SCH_SCREEN* screen : sheetFiles( aSch ) )
    {
        for( SCH_ITEM* item : screen->Items() )
        {
            if( item->m_Uuid == aId && isSyncable( item ) )
                return { item, screen };
        }
    }

    return {};
}


/// A top-level item, or a child of one (a symbol's field, a sheet's pin) resolved to its top.
LOCATED locateEditable( SCHEMATIC& aSch, const std::string& aKiid )
{
    KIID id( wxString::FromUTF8( aKiid ) );

    if( LOCATED top = locate( aSch, id ); top.item )
        return top;

    SCH_SHEET_PATH path;
    SCH_ITEM*      child = aSch.Hierarchy().ResolveItem( id, &path, true );
    SCH_ITEM*      top = topOf( child );

    if( !top || !isSyncable( top ) )
        return {};

    return { top, static_cast<SCH_SCREEN*>( top->GetParent() ) };
}


// ---------------------------------------------------------------------------------------------
// Item states

/// Types whose state is KiCad's s-expression item format rather than the protobuf (sch_collab.h).
bool useSexpr( KICAD_T aType )
{
    switch( aType )
    {
    case SCH_SYMBOL_T:
    case SCH_SHEET_T:
        return true;

    default:
        return false;
    }
}


/// While it lives, a sheet file has a symbol's own library definition under the name the symbol uses, if what it had there
/// is another one or nothing.
class OWN_DEFINITION
{
public:
    OWN_DEFINITION( SCH_SCREEN* aScreen, SCH_SYMBOL* aSymbol )
    {
        if( !aScreen || !aSymbol || !aSymbol->GetLibSymbolRef() )
            return;

        // (KiCad has no way to replace one entry, and this one goes back)
        auto& all = const_cast<std::map<wxString, LIB_SYMBOL*>&>( aScreen->GetLibSymbols() );
        m_name = aSymbol->GetSchSymbolLibraryName();
        auto it = all.find( m_name );

        if( it != all.end() && it->second && *it->second == *aSymbol->GetLibSymbolRef() )
            return;

        m_all = &all;
        m_had = it != all.end() ? std::optional( it->second ) : std::nullopt;
        all[m_name] = aSymbol->GetLibSymbolRef().get();
    }

    ~OWN_DEFINITION()
    {
        if( m_all && m_had )
            ( *m_all )[m_name] = *m_had;
        else if( m_all )
            m_all->erase( m_name );
    }

    OWN_DEFINITION( const OWN_DEFINITION& ) = delete;
    OWN_DEFINITION& operator=( const OWN_DEFINITION& ) = delete;

private:
    std::map<wxString, LIB_SYMBOL*>* m_all = nullptr;
    wxString                         m_name;
    std::optional<LIB_SYMBOL*>       m_had;
};


/// KiCad's s-expression of one item as eeschema writes it to its clipboard and files (a symbol with
/// its library definition and every placement).
std::string formatSexpr( SCHEMATIC& aSch, SCH_SCREEN* aScreen, SCH_ITEM* aItem )
{
    std::optional<SCH_SHEET_PATH> path = pathOf( aSch, aScreen );

    if( !path )
        return "<no sheet path shows this file>";

    try
    {
        SCH_SELECTION selection( aScreen );
        selection.Add( aItem );

        // KiCad writes the definition that the sheet file has under the symbol's library name. A symbol from before an
        // edit (or one in a state) has its own, which that file may have dropped or replaced since
        OWN_DEFINITION     own( aScreen, dynamic_cast<SCH_SYMBOL*>( aItem ) );
        STRING_FORMATTER   formatter;
        SCH_IO_KICAD_SEXPR io;
        io.Format( &selection, &*path, aSch, &formatter, false );
        selection.Clear();
        return formatter.GetString();
    }
    catch( const IO_ERROR& e )
    {
        return "<format error: " + utf8( e.What() ) + ">";
    }
}


std::string serializeProto( const SCH_ITEM* aItem )
{
    google::protobuf::Any any;
    aItem->Serialize( any );
    std::string bytes;
    any.SerializeToString( &bytes );
    return bytes;
}


std::string encodeState( SCHEMATIC& aSch, SCH_SCREEN* aScreen, SCH_ITEM* aItem )
{
    return SHAREDCOPPER::Base64Encode( useSexpr( aItem->Type() ) ? formatSexpr( aSch, aScreen, aItem ) : serializeProto( aItem ) );
}


/// The definitions of the library symbols that design variants use in place of a symbol's own, by library identifier
using ALTERNATES = std::map<wxString, std::unique_ptr<LIB_SYMBOL>>;


/// An item parsed from its s-expression into a scratch sheet, as eeschema's paste reads its
/// clipboard; a symbol gets its library definition from the text, and @a aAlternates those of its variants.
std::unique_ptr<SCH_ITEM> parseSexpr( SCHEMATIC& aSch, const std::string& aText, std::string* aError, ALTERNATES* aAlternates )
{
    SCH_SHEET   tempSheet;
    SCH_SCREEN* tempScreen = new SCH_SCREEN( &aSch );
    tempSheet.SetScreen( tempScreen );

    try
    {
        STRING_LINE_READER reader( aText, wxS( "state" ) );
        SCH_IO_KICAD_SEXPR io;
        io.LoadContent( reader, &tempSheet );
    }
    catch( const IO_ERROR& e )
    {
        *aError = "could not parse the item: " + utf8( e.What() );
        return nullptr;
    }

    std::vector<SCH_ITEM*> items;

    for( SCH_ITEM* item : tempScreen->Items() )
        items.push_back( item );

    if( items.size() != 1 )
    {
        *aError = "a state must hold one item, it holds " + std::to_string( items.size() );
        return nullptr;
    }

    SCH_ITEM* item = items.front();

    if( item->Type() == SCH_SYMBOL_T )
    {
        SCH_SYMBOL* symbol = static_cast<SCH_SYMBOL*>( item );
        auto        it = tempScreen->GetLibSymbols().find( symbol->GetSchSymbolLibraryName() );

        if( it != tempScreen->GetLibSymbols().end() && it->second )
            symbol->SetLibSymbol( new LIB_SYMBOL( *it->second ) );

        for( const LIB_ID& id : aAlternates ? symbol->GetVariantSymbolOverrides() : std::vector<LIB_ID>() )
        {
            const wxString key = id.Format();
            auto           alternate = tempScreen->GetLibSymbols().find( key );

            if( alternate != tempScreen->GetLibSymbols().end() && alternate->second )
                ( *aAlternates )[key] = alternate->second->Flatten();
        }
    }

    // The scratch screen gives the item up instead of freeing it
    tempScreen->Clear( false );
    item->SetParent( nullptr );
    return std::unique_ptr<SCH_ITEM>( item );
}


std::unique_ptr<SCH_ITEM> parseProto( SCH_SCREEN* aContainer, const std::string& aBytes, std::string* aError )
{
    google::protobuf::Any any;

    if( !any.ParseFromString( aBytes ) )
    {
        *aError = "state is neither an s-expression nor a serialized protobuf Any";
        return nullptr;
    }

    std::optional<KICAD_T> type = kiapi::common::TypeNameFromAny( any );

    if( !type )
    {
        *aError = "unknown item type " + any.type_url();
        return nullptr;
    }

    std::unique_ptr<EDA_ITEM> created = CreateItemForType( *type, aContainer );
    SCH_ITEM*                 item = dynamic_cast<SCH_ITEM*>( created.get() );

    if( !item )
    {
        *aError = "cannot create an item of type " + any.type_url();
        return nullptr;
    }

    created.release();
    std::unique_ptr<SCH_ITEM> owned( item );

    // (a group finds the schematic its members are in through its parent, and refuses without one)
    if( owned->Type() == SCH_GROUP_T )
        owned->SetParent( aContainer );

    if( !owned->Deserialize( any ) )
    {
        *aError = "could not deserialize " + utf8( owned->GetClass() );
        return nullptr;
    }

    owned->SetParent( nullptr );
    return owned;
}


/// Do two library symbols have their pins at the same places? (Swapping pins moves them in the symbol's own copy.)
bool samePinPlaces( const LIB_SYMBOL& aFirst, const LIB_SYMBOL& aSecond )
{
    auto places = []( const LIB_SYMBOL& aSymbol )
    {
        std::multiset<std::tuple<int, int, wxString, int, int, int, int>> all;

        for( const SCH_PIN* pin : aSymbol.GetGraphicalPins() )
        {
            all.emplace( pin->GetUnit(), pin->GetBodyStyle(), pin->GetNumber(), pin->GetLocalPosition().x, pin->GetLocalPosition().y,
                         (int) pin->GetOrientation(), pin->GetLength() );
        }

        return all;
    };

    return places( aFirst ) == places( aSecond );
}


/// The library definitions at the start of a symbol's state (formatSexpr()), as text.
std::string definitionsOf( const std::string& aState )
{
    // (A quote in a text is escaped, so no text has either of these in it)
    return aState.substr( 0, std::min( aState.find( "(symbol(lib_id \"" ), aState.find( "(symbol(lib_name \"" ) ) );
}


/// A detached item from a state of either encoding: not in @a aContainer's items, but its parent.
/// @a aOther: gets the state's own library definition when the sheet file has another one that the symbol took instead.
std::unique_ptr<SCH_ITEM> decodeState( SCHEMATIC& aSch, SCH_SCREEN* aContainer, const std::string& aState,
                                       std::string* aError, std::unique_ptr<LIB_SYMBOL>* aOther = nullptr,
                                       ALTERNATES* aAlternates = nullptr )
{
    std::string bytes = SHAREDCOPPER::Base64Decode( aState );

    if( bytes.empty() )
    {
        *aError = "empty state";
        return nullptr;
    }

    std::unique_ptr<SCH_ITEM> item = bytes[0] == '(' ? parseSexpr( aSch, bytes, aError, aAlternates )
                                                     : parseProto( aContainer, bytes, aError );

    // A symbol takes its library definition from its sheet file's cache when the file has it, as
    // loading the file links it (SCH_SCREEN::UpdateSymbolLinks). The definition parsed from the
    // state can differ from the cached one in what KiCad does not compare as the same (an empty
    // field), which would make SCH_SCREEN::Append file it under a new name ("<name>_1"). Not if the
    // pins are elsewhere: their places are the edit (KiCad keeps the name if no other symbol uses it).
    if( SCH_SYMBOL* symbol = dynamic_cast<SCH_SYMBOL*>( item.get() ); symbol && aContainer )
    {
        symbol->SetParent( aContainer );
        auto it = aContainer->GetLibSymbols().find( symbol->GetSchSymbolLibraryName() );

        if( it != aContainer->GetLibSymbols().end() && it->second
            && ( !symbol->GetLibSymbolRef() || samePinPlaces( *it->second, *symbol->GetLibSymbolRef() ) ) )
        {
            std::unique_ptr<LIB_SYMBOL> own;

            if( aOther && symbol->GetLibSymbolRef() )
                own = std::make_unique<LIB_SYMBOL>( *symbol->GetLibSymbolRef() );

            symbol->SetLibSymbol( new LIB_SYMBOL( *it->second ) );

            // (By their texts: a definition read back from its text can differ from the one it was written from)
            if( own && definitionsOf( bytes ) != definitionsOf( formatSexpr( aSch, aContainer, symbol ) ) )
                *aOther = std::move( own );
        }
    }

    // Not in the sheet file, but reaching the schematic through it: KiCad's property getters
    // (the merge applier reads them) resolve the current sheet through the parent (a detached
    // symbol's Value getter dereferenced a null schematic natively; wasm read address 0 silently)
    if( item )
        item->SetParent( aContainer );

    return item;
}


/// The sheet file gets the definitions that @a aAlternates has and it doesn't (SCH_SCREEN::IncludeVariantSymbols()).
void addAlternates( SCH_SCREEN* aScreen, ALTERNATES& aAlternates )
{
    for( auto& [key, definition] : aAlternates )
    {
        if( aScreen->GetLibSymbols().contains( key ) )
            continue;

        definition->SetParent();
        aScreen->AddLibSymbol( key, std::move( definition ) );

        // (a symbol remembers that it found none)
        for( SCH_ITEM* item : aScreen->Items().OfType( SCH_SYMBOL_T ) )
            item->ClearCaches();
    }
}


/// Give @a aGroup the name, lock, library link and members of @a aState. The members are looked up among the items
/// this op group adds (@a aMade) and on the group's own sheet file, but not among those it removes (@a aGone); one
/// that is missing (someone else deleted it) is left out. The groups they leave are staged in @a aCommit.
void setGroupState( SCH_GROUP* aGroup, SCH_SCREEN* aScreen, const std::string& aState,
                    const std::map<KIID, SCH_ITEM*>& aMade, const std::set<SCH_ITEM*>& aGone, SCH_COMMIT& aCommit )
{
    google::protobuf::Any          any;
    kiapi::schematic::types::Group state;

    // (decodeState() read it before anything changed)
    if( !any.ParseFromString( SHAREDCOPPER::Base64Decode( aState ) ) || !any.UnpackTo( &state ) || !aGroup->Deserialize( any ) )
        return;

    std::map<KIID, SCH_ITEM*> there;

    for( SCH_ITEM* item : aScreen->Items() )
    {
        if( isSyncable( item ) && !aGone.count( item ) )
            there.emplace( item->m_Uuid, item );
    }

    for( const kiapi::common::types::KIID& memberId : state.items() )
    {
        const KIID id( memberId.value() );
        auto       made = aMade.find( id );
        SCH_ITEM*  member = made != aMade.end() ? made->second : nullptr;

        if( !member )
        {
            auto it = there.find( id );
            member = it != there.end() ? it->second : nullptr;
        }

        if( !member || member == aGroup || member->GetParent() != aScreen )
            continue;

        // (two people put two groups into each other: the first one stays)
        if( SCH_GROUP* inner = dynamic_cast<SCH_GROUP*>( member ); inner && inner->ContainsItem( aGroup ) )
            continue;

        if( EDA_GROUP* other = member->GetParentGroup(); other && other != aGroup )
            aCommit.Modify( other->AsEdaItem(), aScreen );

        aGroup->AddItem( member );
    }
}


// ---------------------------------------------------------------------------------------------
// Sheet files that come and go with a sheet (a new sheet's file, a removed sheet's)

/// A sheet file as KiCad saves it, through a sheet that shows it.
std::string formatScreen( SCHEMATIC& aSch, SCH_SHEET* aSheet )
{
    try
    {
        STRING_FORMATTER   formatter;
        SCH_IO_KICAD_SEXPR io;
        io.FormatSchematicToFormatter( &formatter, aSheet, &aSch );
        return formatter.GetString();
    }
    catch( const IO_ERROR& e )
    {
        return "<save error: " + utf8( e.What() ) + ">";
    }
}


/// The sheet files under @a aSheet (its own and its sub-sheets', recursively) that are not in
/// @a aElsewhere, as {"<path in the project>": base64 of the file}: what a copy without them needs to
/// make the sheet whole.
void subtreeFiles( SCHEMATIC& aSch, SCH_SHEET* aSheet, const std::set<SCH_SCREEN*>& aElsewhere, json& aFiles,
                   std::set<SCH_SCREEN*>& aSeen )
{
    SCH_SCREEN* screen = aSheet->GetScreen();

    if( !screen || aSeen.count( screen ) || aElsewhere.count( screen ) || screen->GetFileName().IsEmpty() )
        return;

    aSeen.insert( screen );
    aFiles[relPath( aSch, screen )] = SHAREDCOPPER::Base64Encode( formatScreen( aSch, aSheet ) );

    std::vector<SCH_SHEET*> subs;

    for( SCH_ITEM* item : screen->Items().OfType( SCH_SHEET_T ) )
        subs.push_back( static_cast<SCH_SHEET*>( item ) );

    std::sort( subs.begin(), subs.end(), []( SCH_SHEET* a, SCH_SHEET* b ) { return a->m_Uuid < b->m_Uuid; } );

    for( SCH_SHEET* sub : subs )
        subtreeFiles( aSch, sub, aElsewhere, aFiles, aSeen );
}


/**
 * Give a sheet being added its file: the one already in the hierarchy, else the one the op carries
 * in @a aFiles (parsed as KiCad reads a sheet file, its sub-sheets resolved the same way), else a
 * new empty one (as the API's create handler and eeschema's paste find or make it).
 */
void attachScreen( SCHEMATIC& aSch, SCH_SHEET* aSheet, SCH_SCREEN* aParentScreen, const json& aFiles )
{
    if( aSheet->GetScreen() )
        return;

    wxFileName fn( aSheet->GetFileName() );

    if( fn.IsRelative() )
        fn.MakeAbsolute( wxFileName( aParentScreen->GetFileName() ).GetPath() );

    wxString    path = fn.GetFullPath();
    SCH_SCREEN* existing = nullptr;

    if( aSch.Root().SearchHierarchy( path, &existing ) && existing )
    {
        aSheet->SetScreen( existing );
        return;
    }

    SCH_SCREEN* screen = new SCH_SCREEN( &aSch );
    screen->SetFileName( path );
    aSheet->SetScreen( screen );

    wxFileName rel( path );
    rel.MakeRelativeTo( projectDir( aSch ) );
    std::string key = utf8( rel.GetFullPath( wxPATH_UNIX ) );

    if( !aFiles.is_object() || !aFiles.contains( key ) || !aFiles[key].is_string() )
        return;

    std::string text = SHAREDCOPPER::Base64Decode( aFiles[key].get<std::string>() );

    try
    {
        STRING_LINE_READER        reader( text, path );
        SCH_IO_KICAD_SEXPR_PARSER parser( &reader, nullptr, 0, &aSch.Root() );
        parser.ParseSchematic( aSheet );
    }
    catch( const IO_ERROR& )
    {
        // As a sheet file KiCad cannot read: what was read is kept
    }

    screen->SetParent( &aSch );
    screen->UpdateLocalLibSymbolLinks();

    for( SCH_ITEM* item : screen->Items().OfType( SCH_SHEET_T ) )
        attachScreen( aSch, static_cast<SCH_SHEET*>( item ), screen, aFiles );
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


/// Shows the default variant while a list of properties is made or applied. A symbol's properties read and write the
/// variant that is shown, and each copy of the schematic shows its own: a list says what changed in the default. What
/// changed in the variants is in properties of their own (item_changes.h).
class DEFAULT_VARIANT_SCOPE
{
public:
    explicit DEFAULT_VARIANT_SCOPE( SCHEMATIC& aSch ) :
            m_sch( aSch ),
            m_shown( aSch.GetCurrentVariant() )
    {
        if( !m_shown.IsEmpty() )
            m_sch.SetCurrentVariant( wxEmptyString );
    }

    ~DEFAULT_VARIANT_SCOPE()
    {
        if( !m_shown.IsEmpty() )
            m_sch.SetCurrentVariant( m_shown );
    }

    DEFAULT_VARIANT_SCOPE( const DEFAULT_VARIANT_SCOPE& ) = delete;
    DEFAULT_VARIANT_SCOPE& operator=( const DEFAULT_VARIANT_SCOPE& ) = delete;

private:
    SCHEMATIC& m_sch;
    wxString   m_shown;
};


const SCH_SYMBOL_VARIANT* variantOf( const SCH_SYMBOL& aSymbol, const KIID_PATH& aPath, const wxString& aName )
{
    for( const SCH_SYMBOL_INSTANCE& instance : aSymbol.GetInstances() )
    {
        if( instance.m_Path == aPath )
        {
            auto it = instance.m_Variants.find( aName );
            return it == instance.m_Variants.end() ? nullptr : &it->second;
        }
    }

    return nullptr;
}


bool sameVariant( const SCH_SYMBOL_VARIANT* a, const SCH_SYMBOL_VARIANT* b )
{
    if( !a || !b )
        return a == b;

    return a->m_ExcludedFromSim == b->m_ExcludedFromSim && a->m_ExcludedFromBOM == b->m_ExcludedFromBOM
           && a->m_ExcludedFromBoard == b->m_ExcludedFromBoard
           && a->m_ExcludedFromPosFiles == b->m_ExcludedFromPosFiles && a->m_DNP == b->m_DNP
           && a->m_Fields == b->m_Fields && a->m_Description == b->m_Description
           && a->m_PinMapOverride == b->m_PinMapOverride && a->m_SymbolOverride == b->m_SymbolOverride;
}


/// The variants that @a aBefore and @a aAfter have differently on some sheet.
std::set<wxString> changedVariants( const SCH_SYMBOL& aBefore, const SCH_SYMBOL& aAfter )
{
    std::set<wxString> names;

    for( const SCH_SYMBOL* symbol : { &aBefore, &aAfter } )
    {
        for( const SCH_SYMBOL_INSTANCE& instance : symbol->GetInstances() )
        {
            for( const auto& [name, unused] : instance.m_Variants )
            {
                if( !sameVariant( variantOf( aBefore, instance.m_Path, name ), variantOf( aAfter, instance.m_Path, name ) ) )
                    names.insert( name );
            }
        }
    }

    return names;
}


/// @a aTarget has in the variant @a aName what @a aSource has, on every sheet it is on. False: one of them isn't in this
/// schematic, or the variant has another library symbol, whose drawing has to come along.
bool takeVariant( SCHEMATIC& aSch, SCH_SYMBOL& aTarget, const SCH_SYMBOL& aSource, const wxString& aName )
{
    const SCH_SHEET_LIST   sheets = aSch.Hierarchy();
    std::vector<KIID_PATH> paths;

    for( const SCH_SYMBOL_INSTANCE& instance : aTarget.GetInstances() )
        paths.push_back( instance.m_Path );

    for( const KIID_PATH& path : paths )
    {
        const SCH_SYMBOL_VARIANT* now = variantOf( aSource, path, aName );
        const SCH_SYMBOL_VARIANT* was = variantOf( aTarget, path, aName );

        if( sameVariant( was, now ) )
            continue;

        if( ( was ? was->m_SymbolOverride : std::nullopt ) != ( now ? now->m_SymbolOverride : std::nullopt ) )
            return false;

        auto sheet = std::find_if( sheets.begin(), sheets.end(),
                                   [&]( const SCH_SHEET_PATH& aSheet ) { return aSheet.Path() == path; } );

        if( sheet == sheets.end() )
            return false;

        aTarget.DeleteVariant( path, aName );

        if( now )
            aTarget.AddVariant( *sheet, *now );
    }

    return true;
}


/// What a symbol has in the variant @a aName, on the first of the sheets where @a aBefore and @a aAfter differ: for each.
std::pair<wxString, wxString> variantTexts( const SCH_SYMBOL& aBefore, const SCH_SYMBOL& aAfter, const wxString& aName )
{
    auto text = []( const SCH_SYMBOL_VARIANT* v )
    {
        if( !v )
            return wxString();

        wxString said = SHAREDCOPPER::VariantText(
                v->m_Fields, { { wxS( "Do not Populate" ), v->m_DNP },
                               { wxS( "Exclude From Bill of Materials" ), v->m_ExcludedFromBOM },
                               { wxS( "Exclude From Simulation" ), v->m_ExcludedFromSim },
                               { wxS( "Exclude From Board" ), v->m_ExcludedFromBoard },
                               { wxS( "Exclude From Position Files" ), v->m_ExcludedFromPosFiles } } );

        if( v->m_SymbolOverride )
            said += ( said.IsEmpty() ? wxS( "Symbol " ) : wxS( ", Symbol " ) ) + v->m_SymbolOverride->GetUniStringLibId();

        return said;
    };

    for( const SCH_SYMBOL* symbol : { &aAfter, &aBefore } )
    {
        for( const SCH_SYMBOL_INSTANCE& instance : symbol->GetInstances() )
        {
            const SCH_SYMBOL_VARIANT* was = variantOf( aBefore, instance.m_Path, aName );
            const SCH_SYMBOL_VARIANT* now = variantOf( aAfter, instance.m_Path, aName );

            if( !sameVariant( was, now ) )
                return { text( was ), text( now ) };
        }
    }

    return {};
}


/// A field of its own that @a aSymbol has by that name, or null.
const SCH_FIELD* ownField( const SCH_SYMBOL& aSymbol, const wxString& aName )
{
    const SCH_FIELD* field = aSymbol.GetField( aName );
    return field && !field->IsMandatory() ? field : nullptr;
}


/// The field @a aName, which only one of the two symbols has, on @a aTarget as on @a aSource: a copy in the same place on the
/// symbol (which someone may have moved or turned meanwhile), or none. KiCad's property for it would only give a new one's
/// text, and empty one that went.
void takeField( SCH_SYMBOL& aTarget, const SCH_SYMBOL& aSource, const wxString& aName )
{
    const SCH_FIELD* theirs = ownField( aSource, aName );

    if( !theirs )
    {
        aTarget.RemoveField( aName );
        return;
    }

    // (a field's own position is that on the symbol as it is in the library, from the symbol's place on the sheet)
    SCH_FIELD field( *theirs );
    field.SetParent( &aTarget );
    field.SetTextPos( theirs->GetTextPos() - aSource.GetPosition() + aTarget.GetPosition() );
    aTarget.AddField( field );
}


/// Set @a aNames on @a aTarget to their values in @a aSource (KiCad's merge applier, "theirs"): how many it couldn't.
size_t applyProps( SCHEMATIC& aSch, SCH_ITEM* aTarget, const SCH_ITEM* aSource, const std::vector<wxString>& aNames )
{
    std::vector<KICAD_DIFF::PROPERTY_RESOLUTION> resolutions;
    std::vector<wxString>                        fields;
    size_t                                       failed = 0;
    wxString                                     variant;

    for( const wxString& name : aNames )
    {
        if( aTarget->Type() == SCH_SYMBOL_T && aSource->Type() == SCH_SYMBOL_T
            && !ownField( *static_cast<SCH_SYMBOL*>( aTarget ), name )
                       != !ownField( *static_cast<const SCH_SYMBOL*>( aSource ), name ) )
        {
            fields.push_back( name );
            continue;
        }

        if( aTarget->Type() == SCH_SYMBOL_T && aSource->Type() == SCH_SYMBOL_T
            && SHAREDCOPPER::IsVariantProperty( name, variant ) )
        {
            if( !takeVariant( aSch, *static_cast<SCH_SYMBOL*>( aTarget ), *static_cast<const SCH_SYMBOL*>( aSource ),
                              variant ) )
            {
                failed++;
            }

            continue;
        }

        KICAD_DIFF::PROPERTY_RESOLUTION r;
        r.name = name;
        r.kind = KICAD_DIFF::PROP_RES::THEIRS;
        resolutions.push_back( r );
    }

    failed += KICAD_DIFF::ApplyPropertyResolutions( aTarget, resolutions, nullptr, aSource, nullptr ).failed;

    // (after the symbol's own place)
    for( const wxString& name : fields )
        takeField( *static_cast<SCH_SYMBOL*>( aTarget ), *static_cast<const SCH_SYMBOL*>( aSource ), name );

    return failed;
}


/// Which properties changed from @a aBefore to @a aAfter, and whether setting them on a copy of
/// @a aBefore gives @a aAfter exactly (KiCad's s-expression of both). In a DEFAULT_VARIANT_SCOPE.
void diffProps( SCHEMATIC& aSch, SCH_SCREEN* aScreen, const SCH_ITEM* aBefore, SCH_ITEM* aAfter, json& aOp )
{
    json names = json::array();

    for( const KICAD_DIFF::PROPERTY_DELTA& d : KICAD_DIFF::DiffItemProperties( aBefore, aAfter ) )
        names.push_back( utf8( d.name ) );

    if( aBefore->Type() == SCH_SYMBOL_T && aAfter->Type() == SCH_SYMBOL_T )
    {
        for( const wxString& variant : changedVariants( *static_cast<const SCH_SYMBOL*>( aBefore ),
                                                        *static_cast<const SCH_SYMBOL*>( aAfter ) ) )
        {
            names.push_back( utf8( SHAREDCOPPER::VariantProperty( variant ) ) );
        }
    }

    std::unique_ptr<SCH_ITEM> probe( static_cast<SCH_ITEM*>( aBefore->Clone() ) );
    size_t                    failed = applyProps( aSch, probe.get(), aAfter, propNames( names ) );

    // A symbol's unit by property is the one on the sheet its copy of the schematic shows (SetUnitProp()), and each
    // copy shows its own: a change of unit travels as the whole symbol
    const bool ofTheShownSheet = std::find( names.begin(), names.end(), "Unit" ) != names.end();

    aOp["props"] = names;
    aOp["complete"] = failed == 0 && !names.empty() && !ofTheShownSheet
                      && formatSexpr( aSch, aScreen, probe.get() ) == formatSexpr( aSch, aScreen, aAfter );
}


// ---------------------------------------------------------------------------------------------
// Capture

/**
 * An SCH_COMMIT that records what it pushed, as ops on top-level items. Before-states come from the
 * commit's own copies (made at Stage time, freed during Push), after-states are read once Push is
 * done. Entries staged during Push (eeschema's connection clean-up: merged or broken wires, added
 * or removed junctions) are recorded too.
 *
 * Ownership after a frameless push with SKIP_UNDO: items removed by the edit itself stay alive and
 * are ours to free (m_orphans); items the clean-up removes are freed by SCH_COMMIT. Removed items
 * leave the schematic's viewer when they are staged, before anything can free them.
 *
 * A group is an op of its own, its members in its state. One that an edit left empty goes with it: KiCad doesn't
 * save an empty group, so the sheet file would not have it.
 */
class SCH_CAPTURE_COMMIT : public SCH_COMMIT
{
public:
    SCH_CAPTURE_COMMIT( int aSch, TOOL_MANAGER* aMgr ) :
            SCH_COMMIT( aMgr ),
            m_sch( aSch )
    {
        // The sheet files before the edit: a sheet's add carries the files it brings, its remove
        // the files that go with it (sch_collab.h)
        if( SCHEMATIC* sch = SHAREDCOPPER::GetSchematic( aSch ) )
        {
            for( SCH_SCREEN* screen : sheetFiles( *sch ) )
                m_screensBefore.insert( screen );
        }
    }

    struct REC
    {
        int                       type;     ///< CHT_ADD / CHT_REMOVE / CHT_MODIFY
        SCH_ITEM*                 item;     ///< not to be dereferenced after the push for removes
        SCH_SCREEN*               screen;
        KIID                      id;
        std::string               cls;
        std::string               beforeState;
        std::unique_ptr<SCH_ITEM> before;   ///< our own clone of the pre-edit item (modify)
        bool                      duringPush = false;
    };

    /// Push and return the ops (JSON array). @a aRemote: ops from elsewhere (no clean-up: the
    /// sender's clean-up travels in its ops; connectivity is recalculated without it).
    json PushAndCapture( const wxString& aMessage, bool aRemote )
    {
        SCHEMATIC* sch = SHAREDCOPPER::GetSchematic( m_sch );
        m_recs.clear();

        for( const COMMIT_LINE& entry : m_entries )
            record( entry.m_item, entry.m_type, entry.m_copy, entry.m_screen, false );

        m_inPush = true;
        // (what others add doesn't join the group this client is in)
        SCH_COMMIT::Push( aMessage, SKIP_UNDO | ( aRemote ? SKIP_CONNECTIVITY | SKIP_ENTERED_GROUP : 0 ) );
        m_inPush = false;

        if( aRemote && sch )
            sch->RecalculateConnections( nullptr, NO_CLEANUP, SHAREDCOPPER::SchToolManager( m_sch ), nullptr, nullptr,
                                         nullptr, nullptr, true );

        if( sch )
            dropEmptyGroups( *sch );

        return collect();
    }

    /// Before the orphans are freed: whoever was in a group that goes leaves it, and members that stay no longer
    /// point at it.
    void ReleaseGroups()
    {
        SCH_SELECTION_TOOL* tool = SHAREDCOPPER::SchTools( m_sch ).sel;

        for( SCH_ITEM* orphan : m_orphans )
        {
            if( orphan->Type() != SCH_GROUP_T )
                continue;

            if( tool && tool->GetEnteredGroup() == orphan )
                tool->ExitGroup();

            static_cast<SCH_GROUP*>( orphan )->RemoveAll();
        }
    }

    /// Items removed by the edit (not by the clean-up), unowned after the push: free after capture.
    std::vector<SCH_ITEM*> m_orphans;

    /// Sheet files the commit touched (viewers showing them redraw).
    std::set<SCH_SCREEN*> m_touched;

protected:
    void makeEntry( EDA_ITEM* aItem, CHANGE_TYPE aType, EDA_ITEM* aCopy, BASE_SCREEN* aScreen ) override
    {
        // A group's state holds its members, which the edit changes after it has staged the group
        if( aItem->Type() == SCH_GROUP_T && ( aType & CHT_TYPE ) != CHT_ADD )
            m_groupsBefore.try_emplace( aItem->m_Uuid, SHAREDCOPPER::Base64Encode( serializeProto( static_cast<SCH_ITEM*>( aItem ) ) ) );

        SCH_COMMIT::makeEntry( aItem, aType, aCopy, aScreen );

        if( ( aType & CHT_TYPE ) == CHT_REMOVE )
        {
            if( SCH_ITEM* item = dynamic_cast<SCH_ITEM*>( aItem ) )
                SHAREDCOPPER::SchViewerForgetItem( m_sch, item );
        }

        if( m_inPush )
            record( aItem, aType, aCopy, aScreen, true );
    }

private:
    void record( EDA_ITEM* aItem, int aType, EDA_ITEM* aCopy, BASE_SCREEN* aScreen, bool aDuringPush )
    {
        SCHEMATIC* sch = SHAREDCOPPER::GetSchematic( m_sch );
        SCH_ITEM*  item = dynamic_cast<SCH_ITEM*>( aItem );
        SCH_SCREEN* screen = dynamic_cast<SCH_SCREEN*>( aScreen );

        if( !sch || !item || !screen || item->Type() == SCH_MARKER_T )
            return;

        int type = aType & CHT_TYPE;
        REC rec;
        rec.screen = screen;
        rec.duringPush = aDuringPush;
        m_touched.insert( screen );

        if( SCH_ITEM* top = topOf( item ); top && top != item )
        {
            // A child edit is an edit of its parent (its pre-edit state is not available here)
            rec.type = CHT_MODIFY;
            rec.item = top;
            rec.id = top->m_Uuid;
            rec.cls = utf8( top->GetClass() );
            m_recs.push_back( std::move( rec ) );
            return;
        }

        if( type == CHT_REMOVE )
            SHAREDCOPPER::SchViewerForgetItem( m_sch, item );

        rec.type = type;
        rec.item = item;
        rec.id = item->m_Uuid;
        rec.cls = utf8( item->GetClass() );

        if( item->Type() == SCH_GROUP_T )
        {
            if( auto it = m_groupsBefore.find( rec.id ); type != CHT_ADD && it != m_groupsBefore.end() )
                rec.beforeState = it->second;
        }
        else if( type == CHT_MODIFY && aCopy && dynamic_cast<SCH_ITEM*>( aCopy ) )
        {
            rec.before.reset( static_cast<SCH_ITEM*>( aCopy->Clone() ) );
            rec.beforeState = encodeState( *sch, screen, rec.before.get() );
        }
        else if( type == CHT_REMOVE )
        {
            rec.beforeState = encodeState( *sch, screen, item );
        }

        m_recs.push_back( std::move( rec ) );
    }

    void dropEmptyGroups( SCHEMATIC& aSch )
    {
        SCH_SELECTION_TOOL* tool = SHAREDCOPPER::SchTools( m_sch ).sel;

        for( SCH_SCREEN* screen : std::set<SCH_SCREEN*>( m_touched ) )
        {
            std::vector<SCH_GROUP*> empty;

            auto find = [&]()
            {
                empty.clear();

                for( SCH_ITEM* item : screen->Items().OfType( SCH_GROUP_T ) )
                {
                    if( static_cast<SCH_GROUP*>( item )->GetItems().empty() )
                        empty.push_back( static_cast<SCH_GROUP*>( item ) );
                }

                return !empty.empty();
            };

            // (a group can hold nothing but an empty one)
            while( find() )
            {
                std::vector<SCH_ITEM*> removed;

                for( SCH_GROUP* group : empty )
                {
                    m_groupsBefore.try_emplace( group->m_Uuid, SHAREDCOPPER::Base64Encode( serializeProto( group ) ) );

                    if( EDA_GROUP* outer = group->GetParentGroup() )
                    {
                        SCH_GROUP* outerGroup = static_cast<SCH_GROUP*>( outer->AsEdaItem() );
                        m_groupsBefore.try_emplace( outerGroup->m_Uuid, SHAREDCOPPER::Base64Encode( serializeProto( outerGroup ) ) );
                        record( outerGroup, CHT_MODIFY, nullptr, screen, false );
                        outer->RemoveItem( group );
                    }

                    if( tool && tool->GetEnteredGroup() == group )
                        tool->ExitGroup();

                    if( tool && group->IsSelected() )
                        tool->RemoveItemFromSel( group, true );

                    record( group, CHT_REMOVE, nullptr, screen, false );
                    screen->Remove( group );
                    removed.push_back( group );
                }

                aSch.OnItemsRemoved( removed );
            }
        }
    }

    json collect()
    {
        SCHEMATIC* sch = SHAREDCOPPER::GetSchematic( m_sch );

        struct NET_CHANGE
        {
            int                       type = 0;         ///< CHT_ADD: new; CHT_MODIFY: there before
            SCH_SCREEN*               screen = nullptr;
            std::string               cls;
            std::string               beforeState;
            std::unique_ptr<SCH_ITEM> before;
        };

        std::vector<KIID>          order;
        std::map<KIID, NET_CHANGE> changes;

        // Removed by the edit itself (before the push): ours to free once captured, unless the same
        // object is back in a sheet file. The clean-up's removals are freed by the push.
        std::set<SCH_ITEM*> orphans;

        for( REC& rec : m_recs )
        {
            if( rec.type == CHT_REMOVE && !rec.duringPush )
                orphans.insert( rec.item );
        }

        for( SCH_ITEM* item : orphans )
        {
            if( locate( *sch, item->m_Uuid ).item != item )
                m_orphans.push_back( item );
        }

        // The net change of a KIID is decided by whether an item with it was there before the edit
        // and whether one is there now, not by the order of the entries: a replacement can be
        // staged as the new object's add before the old one's remove, with the same KIID (wire
        // merges copy a line, KIID and all).
        std::set<SCH_ITEM*> added;

        for( REC& rec : m_recs )
        {
            if( rec.type == CHT_ADD )
                added.insert( rec.item );
        }

        for( REC& rec : m_recs )
        {
            auto [it, inserted] = changes.try_emplace( rec.id );
            NET_CHANGE& c = it->second;

            if( inserted )
            {
                order.push_back( rec.id );
                c.cls = rec.cls;
                c.type = CHT_ADD;   // until an item that was there before shows up
            }

            // An entry for an object this edit did not add: an item that was there before
            if( rec.type == CHT_ADD || added.count( rec.item ) )
                continue;

            if( c.type == CHT_ADD )
            {
                c.type = CHT_MODIFY;
                c.screen = rec.screen;
                c.cls = rec.cls;
            }

            if( c.beforeState.empty() && !rec.beforeState.empty() )
            {
                c.beforeState = std::move( rec.beforeState );
                c.before = std::move( rec.before );
            }
        }

        json                  ops = json::array();
        DEFAULT_VARIANT_SCOPE inDefault( *sch );

        for( const KIID& id : order )
        {
            NET_CHANGE& c = changes[id];

            // What is in the sheet files now decides add/modify vs remove
            LOCATED live = locate( *sch, id );

            json op;
            op["kiid"] = kiidStr( id );

            if( !live.item )
            {
                if( c.type == CHT_ADD || c.beforeState.empty() )
                    continue;

                op["kind"] = "remove";
                op["type"] = c.cls;
                op["parent"] = relPath( *sch, c.screen );
                op["before"] = c.beforeState;
            }
            else
            {
                op["type"] = utf8( live.item->GetClass() );
                op["parent"] = relPath( *sch, live.screen );
                op["after"] = encodeState( *sch, live.screen, live.item );

                if( c.type == CHT_ADD )
                {
                    op["kind"] = "add";
                }
                else
                {
                    // Staged but left as it was: not an op (it would replace the whole item over a
                    // collaborator's concurrent edit of it)
                    if( !c.beforeState.empty() && op["after"] == c.beforeState )
                        continue;

                    op["kind"] = "modify";

                    if( !c.beforeState.empty() )
                        op["before"] = c.beforeState;

                    // (a group's members are no property: it is set as a whole)
                    if( live.item->Type() != SCH_GROUP_T && !c.before && !c.beforeState.empty() )
                    {
                        std::string err;
                        c.before = decodeState( *sch, live.screen, c.beforeState, &err );
                    }

                    // (An item replaced by one of another type has no property list: the whole
                    // state is the change)
                    if( c.before && c.before->Type() == live.item->Type() )
                        diffProps( *sch, live.screen, c.before.get(), live.item, op );
                }
            }

            ops.push_back( op );
        }

        attachFiles( *sch, ops );

        // In KIID order: the order things were staged in follows R-tree walks (the clean-up's),
        // which differ between standard libraries and with the tree's history
        std::sort( ops.begin(), ops.end(),
                   []( const json& a, const json& b )
                   {
                       return a["kiid"].get<std::string>() < b["kiid"].get<std::string>();
                   } );

        m_recs.clear();
        return ops;
    }

    /**
     * Sheets added with files the hierarchy did not have before the edit carry those files
     * ("files": {"<path>": base64}), removed sheets the files that left with them; ops of items in
     * those files are dropped (the files hold them).
     */
    void attachFiles( SCHEMATIC& aSch, json& aOps )
    {
        std::set<SCH_SCREEN*> after;

        for( SCH_SCREEN* screen : sheetFiles( aSch ) )
            after.insert( screen );

        // The sheets this edit removed (unowned now, freed after the capture)
        std::map<std::string, SCH_SHEET*> removedSheets;

        for( REC& rec : m_recs )
        {
            if( rec.type == CHT_REMOVE && !rec.duringPush && rec.item && rec.item->Type() == SCH_SHEET_T )
                removedSheets[kiidStr( rec.id )] = static_cast<SCH_SHEET*>( rec.item );
        }

        std::set<std::string> carried;

        for( json& op : aOps )
        {
            if( op.value( "type", "" ) != "SCH_SHEET" )
                continue;

            std::string           kind = op.value( "kind", "" );
            SCH_SHEET*            sheet = nullptr;
            const std::set<SCH_SCREEN*>* elsewhere = nullptr;

            if( kind == "add" )
            {
                sheet = dynamic_cast<SCH_SHEET*>( locate( aSch, KIID( wxString::FromUTF8( op["kiid"].get<std::string>() ) ) ).item );
                elsewhere = &m_screensBefore;
            }
            else if( kind == "remove" )
            {
                auto it = removedSheets.find( op["kiid"].get<std::string>() );
                sheet = it == removedSheets.end() ? nullptr : it->second;
                elsewhere = &after;
            }

            if( !sheet )
                continue;

            json                  files = json::object();
            std::set<SCH_SCREEN*> seen;
            subtreeFiles( aSch, sheet, *elsewhere, files, seen );

            if( files.empty() )
                continue;

            for( const auto& [path, text] : files.items() )
                carried.insert( path );

            op["files"] = files;
        }

        if( carried.empty() )
            return;

        json kept = json::array();

        for( json& op : aOps )
        {
            if( !carried.count( op.value( "parent", "" ) ) )
                kept.push_back( std::move( op ) );
        }

        aOps = std::move( kept );
    }

    int                         m_sch;
    std::vector<REC>            m_recs;
    bool                        m_inPush = false;
    std::set<SCH_SCREEN*>       m_screensBefore;
    std::map<KIID, std::string> m_groupsBefore;   ///< the groups' states when the edit first staged them
};


/// Push a capturing commit, free what it removed, redraw the viewers; returns the ops.
json pushCaptured( int aSch, SCH_CAPTURE_COMMIT& aCommit, const wxString& aMessage, bool aRemote )
{
    SHAREDCOPPER::SchPointsSuspend( aSch );

    json ops = aCommit.PushAndCapture( aMessage, aRemote );
    aCommit.ReleaseGroups();
    SHAREDCOPPER::SchDrawCheck( aSch );

    std::set<const SCH_SHEET*> sheets;

    for( const SCH_ITEM* orphan : aCommit.m_orphans )
    {
        if( orphan->Type() == SCH_SHEET_T )
            sheets.insert( static_cast<const SCH_SHEET*>( orphan ) );
    }

    SHAREDCOPPER::SchErcForgetSheets( aSch, sheets );

    for( SCH_ITEM* orphan : aCommit.m_orphans )
        delete orphan;

    aCommit.m_orphans.clear();
    SHAREDCOPPER::SchViewerAfterEdit( aSch, aCommit.m_touched );
    SHAREDCOPPER::SchSelectionAfterCommit( aSch );
    aCommit.m_touched.clear();
    return ops;
}


/// What a tool pushes by itself (sch_collab.h's SchMakeToolCommit())
class SCH_TOOL_COMMIT : public SCH_CAPTURE_COMMIT
{
public:
    SCH_TOOL_COMMIT( int aSch, TOOL_MANAGER* aMgr, std::function<void( const json& )> aPushed ) :
            SCH_CAPTURE_COMMIT( aSch, aMgr ),
            m_handle( aSch ),
            m_pushed( std::move( aPushed ) )
    {
    }

    void Push( const wxString& aMessage, int aCommitFlags ) override
    {
        if( Empty() )
            return;

        // (The tool may have selected what it made already: it stays selected)
        SHAREDCOPPER::SchSelectionSync( m_handle );
        m_pushed( pushCaptured( m_handle, *this, aMessage, false ) );
    }

private:
    int                                m_handle;
    std::function<void( const json& )> m_pushed;
};


} // namespace


std::unique_ptr<SCH_COMMIT> SHAREDCOPPER::SchMakeCaptureCommit( int aSch )
{
    return std::make_unique<SCH_CAPTURE_COMMIT>( aSch, SchToolManager( aSch ) );
}


std::unique_ptr<SCH_COMMIT> SHAREDCOPPER::SchMakeToolCommit( int aSch, std::function<void( const json& )> aPushed )
{
    return std::make_unique<SCH_TOOL_COMMIT>( aSch, SchToolManager( aSch ), std::move( aPushed ) );
}


json SHAREDCOPPER::SchPushCaptured( int aSch, SCH_COMMIT& aCommit, const wxString& aMessage )
{
    return pushCaptured( aSch, static_cast<SCH_CAPTURE_COMMIT&>( aCommit ), aMessage, false );
}


namespace
{
std::string schCollabApply( int aSch, const std::string& aOpsJson, bool aCapture );
}


std::string SHAREDCOPPER::SchCollabApply( int aSch, const std::string& aOpsJson, bool aCapture )
{
    // KiCad code that throws must not unwind into the caller (the server's or a page's session):
    // the group is refused with what went wrong
    try
    {
        return schCollabApply( aSch, aOpsJson, aCapture );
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
std::string schCollabApply( int aSch, const std::string& aOpsJson, bool aCapture )
{
    using namespace SHAREDCOPPER;
    SCHEMATIC*    sch = GetSchematic( aSch );
    TOOL_MANAGER* tools = SchToolManager( aSch );

    if( !sch || !tools )
        return errorJson( "bad schematic handle" );

    json ops = json::parse( aOpsJson, nullptr, false );

    if( !ops.is_array() )
        return errorJson( "ops must be a JSON array" );

    struct PREPARED
    {
        std::string               kind;
        SCH_ITEM*                 target = nullptr;
        SCH_SCREEN*               screen = nullptr;
        std::unique_ptr<SCH_ITEM> item;
        /// The state's own library definition, when the sheet file has another (decodeState())
        std::unique_ptr<LIB_SYMBOL> definition;
        ALTERNATES                alternates;        ///< the definitions its variants use
        std::string               state;             ///< as the op has it
        std::vector<wxString>     props;
        json                      files;
        bool                      replace = false;   ///< a modify that changes the item's type
    };

    std::vector<PREPARED>      prepared;
    std::set<std::string>      seenAdds;
    std::optional<std::string> projectFile;  ///< the project file's new text (project_file.h)
    /// Project items' new states (sch_project_items.h: the ERC exclusions, the BOM presets, Setup's
    /// pages), in op order, with a props op's values (JSON pointers; empty: the whole state)
    struct PROJECT_STATE
    {
        const SCH_PROJECT_ITEM*  item;
        std::string              state;
        std::vector<std::string> props;
    };

    std::vector<PROJECT_STATE> projectStates;

    // The ids an item brings into its sheet file: its KIID and its pins'
    auto idsOf = []( SCH_ITEM* aItem )
    {
        std::vector<KIID> ids = { aItem->m_Uuid };

        if( SCH_SYMBOL* symbol = dynamic_cast<SCH_SYMBOL*>( aItem ) )
        {
            for( const std::unique_ptr<SCH_PIN>& pin : symbol->GetRawPins() )
                ids.push_back( pin->m_Uuid );
        }
        else if( SCH_SHEET* sheet = dynamic_cast<SCH_SHEET*>( aItem ) )
        {
            for( SCH_SHEET_PIN* pin : sheet->GetPins() )
                ids.push_back( pin->m_Uuid );
        }

        return ids;
    };

    for( size_t i = 0; i < ops.size(); ++i )
    {
        const json& op = ops[i];
        PREPARED    p;
        p.kind = op.value( "kind", "" );
        std::string kiid = op.value( "kiid", "" );
        std::string err;

        if( kiid.empty() )
            return errorJson( "op without kiid", i );

        // The whole project file: one item, always there, set as a whole (before the exclusions,
        // which it holds too: an exclusions op in the same group wins)
        if( kiid == PROJECT_FILE_KIID )
        {
            if( p.kind != "modify" && p.kind != "props" )
                return errorJson( "project-file can only be modified", i );

            std::string text = SHAREDCOPPER::Base64Decode( op.value( "state", "" ) );

            if( !json::parse( text, nullptr, false, true ).is_object() )
                return errorJson( "project-file: the state is not a KiCad project file (a JSON object)", i );

            projectFile = text;
            continue;
        }

        // A piece of the project file (sch_project_items.h): one item, always there, set as a whole
        if( const SCH_PROJECT_ITEM* item = SchProjectItem( kiid ) )
        {
            if( p.kind != "modify" && p.kind != "props" )
                return errorJson( kiid + " can only be modified", i );

            std::string state = op.value( "state", "" );
            json        parsed = json::parse( SHAREDCOPPER::Base64Decode( state ), nullptr, false );

            if( !parsed.is_structured() )
                return errorJson( kiid + ": the state is not KiCad's settings JSON", i );

            // A props op (the server's per-property merge, undo) of an item whose values merge: only
            // the named values, the rest as the item is when it is applied
            std::vector<std::string> props;

            if( p.kind == "props" && item->mergeable )
            {
                for( const json& name : op.value( "props", json::array() ) )
                {
                    if( name.is_string() )
                        props.push_back( name.get<std::string>() );
                }
            }

            projectStates.push_back( { item, state, props } );
            continue;
        }

        LOCATED existing = locate( *sch, KIID( wxString::FromUTF8( kiid ) ) );

        if( p.kind == "add" )
        {
            if( existing.item || seenAdds.count( kiid ) )
                return errorJson( "add: an item with KIID " + kiid + " already exists", i );

            p.screen = screenByRel( *sch, op.value( "parent", "" ) );

            if( !p.screen )
                return errorJson( "add: no sheet file '" + op.value( "parent", "" ) + "'", i );

            p.state = op.value( "state", "" );
            p.item = decodeState( *sch, p.screen, p.state, &err, nullptr, &p.alternates );

            if( !p.item )
                return errorJson( "add: " + err, i );

            if( kiidStr( p.item->m_Uuid ) != kiid )
                return errorJson( "add: state KIID does not match the op's", i );

            p.files = op.value( "files", json::object() );
            seenAdds.insert( kiid );
        }
        else if( p.kind == "modify" || p.kind == "props" || p.kind == "remove" )
        {
            if( !existing.item )
                return errorJson( p.kind + ": no item with KIID " + kiid + " (deleted?)", i );

            p.target = existing.item;
            p.screen = existing.screen;

            if( p.kind != "remove" )
            {
                p.state = op.value( "state", "" );
                p.item = decodeState( *sch, p.screen, p.state, &err, p.kind == "modify" ? &p.definition : nullptr,
                                      &p.alternates );

                if( !p.item )
                    return errorJson( p.kind + ": " + err, i );

                if( p.item->m_Uuid != existing.item->m_Uuid )
                    return errorJson( p.kind + ": state is of another item", i );

                // A modify may change the item's type (a file whose writer reuses a UUID for an item
                // of another kind): the item is replaced. A property merge needs the same type.
                if( p.item->Type() != existing.item->Type() )
                {
                    if( p.kind == "props" || dynamic_cast<SCH_SHEET*>( existing.item ) || dynamic_cast<SCH_SHEET*>( p.item.get() ) )
                        return errorJson( p.kind + ": state is of another type", i );

                    p.replace = true;
                    p.definition.reset();
                }
            }

            if( p.kind == "props" )
            {
                p.props = propNames( op.value( "props", json::array() ) );

                if( p.props.empty() )
                    return errorJson( "props: no property names", i );

                if( existing.item->Type() == SCH_GROUP_T )
                    return errorJson( "props: a group is set as a whole", i );
            }
        }
        else
        {
            return errorJson( "unknown op kind '" + p.kind + "'", i );
        }

        prepared.push_back( std::move( p ) );
    }

    // No two items of a sheet file may share an id once the group is in (an item's KIID or a pin's):
    // eeschema's connectivity refuses such a screen ("Duplicate connectivity source identity"), and
    // only after the commit, with the items already in. Checked on the end state, so an item that
    // takes an id another one gives up in the same group (a symbol whose pins get new ids) is fine.
    {
        std::set<SCH_ITEM*>                              changing;
        std::map<SCH_SCREEN*, std::map<KIID, SCH_ITEM*>> taken;

        for( const PREPARED& p : prepared )
        {
            if( p.target )
                changing.insert( p.target );
        }

        auto screenIds = [&]( SCH_SCREEN* aScreen ) -> std::map<KIID, SCH_ITEM*>&
        {
            auto [it, fresh] = taken.try_emplace( aScreen );

            if( fresh )
            {
                for( SCH_ITEM* item : aScreen->Items() )
                {
                    if( changing.count( item ) )
                        continue;

                    for( const KIID& id : idsOf( item ) )
                        it->second.emplace( id, item );
                }
            }

            return it->second;
        };

        for( size_t i = 0; i < prepared.size(); ++i )
        {
            const PREPARED& p = prepared[i];

            if( !p.item || !p.screen )
                continue;

            std::map<KIID, SCH_ITEM*>& ids = screenIds( p.screen );

            for( const KIID& id : idsOf( p.item.get() ) )
            {
                auto [owner, inserted] = ids.emplace( id, p.item.get() );

                if( !inserted )
                {
                    return errorJson( p.kind + ": KIID " + kiidStr( id ) + " would be used twice in "
                                      + relPath( *sch, p.screen ) + ", by " + kiidStr( p.item->m_Uuid ) + " and by "
                                      + utf8( owner->second->GetClass() ) + " " + kiidStr( owner->second->m_Uuid ) );
                }
            }
        }
    }

    // A library definition is the sheet file's, for all symbols that use it. The group brings another one (Update Symbols
    // from Library, or its undo) when it has every one of those symbols; for some of them alone, the file's stays: their
    // state may be from before it changed.
    std::map<std::pair<SCH_SCREEN*, wxString>, std::vector<SCH_ITEM*>> redefined;
    {
        std::set<SCH_ITEM*> changing;

        for( const PREPARED& p : prepared )
        {
            if( p.target && p.kind != "props" )
                changing.insert( p.target );
        }

        auto definitionOf = []( const PREPARED& aPrepared )
        {
            return std::pair( aPrepared.screen,
                              static_cast<SCH_SYMBOL*>( aPrepared.item.get() )->GetSchSymbolLibraryName() );
        };

        for( const PREPARED& p : prepared )
        {
            if( p.definition )
                redefined[definitionOf( p )].push_back( p.target );
        }

        std::erase_if( redefined,
                       [&]( const auto& aEntry )
                       {
                           for( SCH_ITEM* item : aEntry.first.first->Items().OfType( SCH_SYMBOL_T ) )
                           {
                               if( !changing.count( item )
                                   && static_cast<SCH_SYMBOL*>( item )->GetSchSymbolLibraryName() == aEntry.first.second )
                               {
                                   return true;
                               }
                           }

                           return false;
                       } );

        for( PREPARED& p : prepared )
        {
            if( p.definition && redefined.count( definitionOf( p ) ) )
                static_cast<SCH_SYMBOL*>( p.item.get() )->SetLibSymbol( p.definition.release() );
        }
    }

    // The project file first, as opening the project: the commit's connectivity (recalculated after
    // it) sees its net classes
    std::string projectBefore;

    if( projectFile )
    {
        std::string err;
        projectBefore = SchProjectFileText( *sch );

        if( !ReloadProjectFile( sch->Project(), *projectFile, &err ) )
            return errorJson( err );
    }

    SCH_CAPTURE_COMMIT commit( aSch, tools );

    // A group's members can be anywhere in the op group: the groups are set once every item is there
    struct GROUP_STATE
    {
        SCH_GROUP*  group;
        SCH_SCREEN* screen;
        std::string state;
    };

    std::vector<GROUP_STATE>  groups;
    std::map<KIID, SCH_ITEM*> made;
    std::set<SCH_ITEM*>       gone;

    // The definitions that symbols' variants no longer use, if nothing else does
    std::set<std::pair<SCH_SCREEN*, wxString>> dropped;

    auto dropAlternates = [&]( const SCH_ITEM* aItem, SCH_SCREEN* aScreen )
    {
        if( const SCH_SYMBOL* symbol = dynamic_cast<const SCH_SYMBOL*>( aItem ) )
        {
            for( const LIB_ID& id : symbol->GetVariantSymbolOverrides() )
                dropped.emplace( aScreen, id.Format() );
        }
    };

    auto addItem = [&]( SCH_ITEM* aItem, const PREPARED& aPrepared )
    {
        commit.Add( aItem, aPrepared.screen );
        made[aItem->m_Uuid] = aItem;

        if( aItem->Type() == SCH_GROUP_T )
            groups.push_back( { static_cast<SCH_GROUP*>( aItem ), aPrepared.screen, aPrepared.state } );
    };

    auto removeItem = [&]( const PREPARED& aPrepared )
    {
        dropAlternates( aPrepared.target, aPrepared.screen );
        commit.Remove( aPrepared.target, aPrepared.screen );
        gone.insert( aPrepared.target );

        // (its members that stay are in no group then)
        if( SCH_GROUP* group = dynamic_cast<SCH_GROUP*>( aPrepared.target ) )
        {
            SHAREDCOPPER::SchSelectionReleaseGroup( aSch, group );
            group->RemoveAll();
        }
    };

    std::optional<DEFAULT_VARIANT_SCOPE> inDefault;

    for( PREPARED& p : prepared )
    {
        addAlternates( p.screen, p.alternates );

        if( p.kind == "add" )
        {
            SCH_ITEM* item = p.item.release();
            item->SetParent( p.screen );

            // A sheet symbol shows its file: the one already in the hierarchy, else the one the op
            // brings, else a new empty one
            if( SCH_SHEET* sheet = dynamic_cast<SCH_SHEET*>( item ) )
                attachScreen( *sch, sheet, p.screen, p.files );

            addItem( item, p );
        }
        else if( p.kind == "remove" )
        {
            removeItem( p );
        }
        else if( p.kind == "modify" && p.replace )
        {
            // Another type under the same KIID: the old item goes, the new one takes its place, in its group too
            EDA_GROUP* group = p.target->GetParentGroup();

            if( group )
                commit.Modify( group->AsEdaItem(), p.screen );

            removeItem( p );
            SCH_ITEM* item = p.item.release();
            item->SetParent( p.screen );
            addItem( item, p );

            if( group )
            {
                group->RemoveItem( p.target );
                group->AddItem( item );
            }
        }
        else if( p.kind == "modify" && p.target->Type() == SCH_GROUP_T )
        {
            commit.Modify( p.target, p.screen );
            groups.push_back( { static_cast<SCH_GROUP*>( p.target ), p.screen, p.state } );
        }
        else if( p.kind == "modify" )
        {
            // As the API's update handler: the live item takes the new data (the temporary leaves
            // with the old). A sheet keeps its own sheet file.
            commit.Modify( p.target, p.screen );
            dropAlternates( p.target, p.screen );
            p.target->SwapItemData( p.item.get() );

            // Its file's own page number (a file that is also a schematic by itself, as a design block is) is not
            // in the state, but is in what the file saves
            if( SCH_SHEET* sheet = dynamic_cast<SCH_SHEET*>( p.target ) )
            {
                const SCH_SHEET* before = static_cast<const SCH_SHEET*>( p.item.get() );

                if( before->HasRootInstance() && !sheet->HasRootInstance() )
                    sheet->AddInstance( before->GetRootInstance() );
            }

            if( p.target->IsConnectable() )
                p.target->SetConnectivityDirty();
        }
        else // props
        {
            commit.Modify( p.target, p.screen );

            if( !inDefault )
                inDefault.emplace( *sch );

            applyProps( *sch, p.target, p.item.get(), p.props );

            if( p.target->IsConnectable() )
                p.target->SetConnectivityDirty();
        }
    }

    inDefault.reset();

    // As KiCad's Change Symbols: with all of a definition's symbols out, the file drops it, and takes the new one with them
    for( const auto& [definition, symbols] : redefined )
    {
        for( SCH_ITEM* symbol : symbols )
            definition.first->Remove( symbol );

        for( SCH_ITEM* symbol : symbols )
            definition.first->Append( symbol );
    }

    // (all of them empty first: an item can go from one into another)
    for( const GROUP_STATE& g : groups )
    {
        SHAREDCOPPER::SchSelectionReleaseGroup( aSch, g.group );
        g.group->RemoveAll();
    }

    for( const GROUP_STATE& g : groups )
        setGroupState( g.group, g.screen, g.state, made, gone, commit );

    json captured = pushCaptured( aSch, commit, wxS( "Remote edit" ), true );

    // (after the states before the edit were written, which can need them)
    for( const auto& [screen, key] : dropped )
        screen->PruneUnusedLibSymbol( key );

    if( projectFile )
    {
        // Net classes and their colours: the push recalculated connectivity (as for any remote
        // group); every sheet is drawn again
        std::set<SCH_SCREEN*> all;

        for( SCH_SCREEN* screen : sheetFiles( *sch ) )
            all.insert( screen );

        // (and the drawing settings, as SCH_EDIT_FRAME::ReloadProjectFileSettings() applies them)
        SchViewerSettingsChanged( aSch );
        SchViewerAfterEdit( aSch, all );
        captured.push_back( { { "kind", "modify" },
                              { "kiid", PROJECT_FILE_KIID },
                              { "type", "PROJECT_FILE" },
                              { "parent", SchProjectFileRel( *sch ) },
                              { "before", SHAREDCOPPER::Base64Encode( projectBefore ) },
                              { "after", SHAREDCOPPER::Base64Encode( SchProjectFileText( *sch ) ) } } );
    }

    for( const PROJECT_STATE& ps : projectStates )
    {
        const SCH_PROJECT_ITEM* item = ps.item;
        std::string             err;
        std::string             before = item->state( *sch );
        std::string             state = ps.state;

        if( !ps.props.empty() )
        {
            std::optional<std::string> merged = SchProjectItemMergeState( before, ps.state, ps.props );

            if( !merged )
                return errorJson( std::string( item->kiid ) + ": a props op needs JSON states and pointers" );

            state = *merged;
        }

        if( !item->setState( *sch, state, &err ) )
            return errorJson( err );

        SchViewerSettingsChanged( aSch );
        SchViewerAfterEdit( aSch, {} );
        captured.push_back( { { "kind", "modify" },
                              { "kiid", item->kiid },
                              { "type", item->type },
                              { "parent", SchProjectFileRel( *sch ) },
                              { "before", before },
                              { "after", item->state( *sch ) } } );
    }

    return opsJson( aCapture ? captured : json::array() );
}
} // namespace


std::string SHAREDCOPPER::SchCollabStateOf( int aSch, const std::string& aKiid )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return "null";

    if( aKiid == PROJECT_FILE_KIID )
    {
        std::string text = SchProjectFileText( *sch );
        return json{ { "kiid", aKiid },
                     { "type", "PROJECT_FILE" },
                     { "parent", SchProjectFileRel( *sch ) },
                     { "state", SHAREDCOPPER::Base64Encode( text ) },
                     { "fp", fingerprint( text ) } }
                .dump();
    }

    if( const SCH_PROJECT_ITEM* item = SchProjectItem( aKiid ) )
    {
        return json{ { "kiid", aKiid },
                     { "type", item->type },
                     { "parent", SchProjectFileRel( *sch ) },
                     { "state", item->state( *sch ) } }
                .dump();
    }

    LOCATED l = locate( *sch, KIID( wxString::FromUTF8( aKiid ) ) );

    if( !l.item )
        return "null";

    json j;
    j["kiid"] = aKiid;
    j["type"] = utf8( l.item->GetClass() );
    j["parent"] = relPath( *sch, l.screen );
    j["state"] = encodeState( *sch, l.screen, l.item );
    j["fp"] = fingerprint( formatSexpr( *sch, l.screen, l.item ) );

    // A sheet with its files, for a copy that has neither (a late joiner's catch-up adds it)
    if( SCH_SHEET* sheet = dynamic_cast<SCH_SHEET*>( l.item ) )
    {
        json                  files = json::object();
        std::set<SCH_SCREEN*> seen;
        subtreeFiles( *sch, sheet, {}, files, seen );

        if( !files.empty() )
            j["files"] = files;
    }

    return j.dump();
}


namespace
{
/// Every sheet file as KiCad saves it (SCH_API_SAVE's saveScreens, into the core's file system
/// copy of the project): {relative path: text}.
json saveAll( SCHEMATIC& aSch )
{
    json        out = json::object();
    SCH_SCREENS screens( aSch.Root() );
    screens.BuildClientSheetPathList();

    for( size_t i = 0; i < screens.GetCount(); i++ )
    {
        SCH_SCREEN* screen = screens.GetScreen( i );

        if( !screen || screen->GetFileName().IsEmpty() )
            continue;

        screen->SetVirtualPageNumber( screen->GetClientSheetPaths().size() == 1 ? 1 : 0 );

        try
        {
            STRING_FORMATTER   formatter;
            SCH_IO_KICAD_SEXPR io;
            io.FormatSchematicToFormatter( &formatter, screens.GetSheet( i ), &aSch );
            out[relPath( aSch, screen )] = formatter.GetString();
        }
        catch( const IO_ERROR& e )
        {
            out[relPath( aSch, screen )] = "<save error: " + utf8( e.What() ) + ">";
        }
    }

    // The project file as KiCad saves it: it holds the ERC exclusions, which are the document's
    // (sch_erc.h), and is the document's "project-file" item (project_file.h)
    out[SHAREDCOPPER::SchProjectFileRel( aSch )] = SHAREDCOPPER::SchProjectFileText( aSch );
    return out;
}
} // namespace


std::string SHAREDCOPPER::SchProjectFileText( SCHEMATIC& aSch )
{
    // The ERC settings are nested in the project file: they write themselves into it first, as
    // saving the project does (FormatAsString() stores only the file's own parameters)
    aSch.ErcSettings().SaveToFile();

    // (and Schematic Setup's Net Classes, project_pieces.h: only its parameters, not the whole net settings,
    // whose label assignments the connectivity derives, with names that can differ between cores while the
    // schematic is not annotated)
    ProjectPiecesStoreToProjectFile( aSch.Project() );

    // The project's BOM presets are the document's too (sch_fields_table.h), the variants
    // (sch_symbol_edits.h) and Schematic Setup's pages (sch_setup.h): only they, not the whole schematic
    // settings, which hold local state that is no op (the reference designator tracker's list)
    PROJECT_FILE& pro = aSch.Project().GetProjectFile();
    const SCHEMATIC_SETTINGS& s = aSch.Settings();

    if( !s.m_BomPresets.empty() || pro.Get<nlohmann::json>( "schematic.bom_presets" ) )
        pro.Set( "schematic.bom_presets", nlohmann::json( s.m_BomPresets ) );

    if( !s.m_BomFmtPresets.empty() || pro.Get<nlohmann::json>( "schematic.bom_fmt_presets" ) )
        pro.Set( "schematic.bom_fmt_presets", nlohmann::json( s.m_BomFmtPresets ) );

    // The design variants (sch_symbol_edits.h), as KiCad writes them
    nlohmann::json variants = nlohmann::json::parse( SHAREDCOPPER::Base64Decode( SchVariantsState( aSch ) ) );

    if( !variants.empty() || pro.Get<nlohmann::json>( "schematic.variants" ) )
        pro.Set( "schematic.variants", variants );

    // Schematic Setup's pages kept in the schematic settings (sch_setup.h: formatting, annotation, symbol
    // comparison; the ERC settings were saved above, the project file's own ones save with it)
    SchSetupStoreToProjectFile( aSch );
    return pro.FormatAsString();
}


std::vector<SCH_SCREEN*> SHAREDCOPPER::SchSheetFiles( SCHEMATIC& aSch )
{
    return sheetFiles( aSch );
}


std::string SHAREDCOPPER::SchSheetFileRel( SCHEMATIC& aSch, SCH_SCREEN* aScreen )
{
    return relPath( aSch, aScreen );
}


std::string SHAREDCOPPER::SchCollabSave( int aSch )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    return sch ? saveAll( *sch ).dump() : "{}";
}


std::string SHAREDCOPPER::SchCollabFingerprints( int aSch )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return "{}";

    // (items() of a temporary would iterate a destroyed object: keep the save)
    json saved = saveAll( *sch );
    json out = json::object();

    for( const auto& [path, text] : saved.items() )
        out[path] = fingerprint( text.get<std::string>() );

    return out.dump();
}


std::string SHAREDCOPPER::SchFidelityReport( int aSch, int aMaxExamples )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorJson( "bad schematic handle" );

    struct COUNT
    {
        int total = 0, same = 0, differ = 0, failed = 0;
    };

    std::map<std::string, std::map<std::string, COUNT>> counts;   // encoding -> class -> counts
    std::map<std::string, int>                          sigs;
    json                                                examples = json::array();

    auto where = []( const std::string& a, size_t at )
    {
        // The s-expression tokens enclosing the first difference, e.g. "symbol/property/effects"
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

                size_t      e = a.find_first_of( " ()\"\n\t", i + 1 );
                std::string tok = a.substr( i + 1, e - i - 1 );
                sig = sig.empty() ? tok : tok + "/" + sig;

                if( std::count( sig.begin(), sig.end(), '/' ) >= 2 )
                    break;
            }
        }

        return sig;
    };

    for( SCH_SCREEN* screen : sheetFiles( *sch ) )
    {
        for( SCH_ITEM* item : screen->Items() )
        {
            if( !isSyncable( item ) )
                continue;

            std::string cls = utf8( item->GetClass() );
            std::string original = formatSexpr( *sch, screen, item );

            for( const char* enc : { "protobuf", "sexpr" } )
            {
                COUNT&      c = counts[enc][cls];
                std::string err;
                c.total++;

                std::unique_ptr<SCH_ITEM> copy =
                        std::string( enc ) == "protobuf" ? parseProto( screen, serializeProto( item ), &err )
                                                         : parseSexpr( *sch, original, &err, nullptr );

                if( !copy )
                {
                    c.failed++;

                    if( (int) examples.size() < aMaxExamples )
                        examples.push_back( { { "encoding", enc }, { "class", cls }, { "kiid", kiidStr( item->m_Uuid ) },
                                              { "error", err } } );

                    continue;
                }

                copy->SetParent( screen );
                std::string again = formatSexpr( *sch, screen, copy.get() );
                copy->SetParent( nullptr );

                if( again == original )
                {
                    c.same++;
                    continue;
                }

                c.differ++;

                size_t at = 0;

                while( at < original.size() && at < again.size() && original[at] == again[at] )
                    at++;

                std::string sig = where( original, at );
                sigs[std::string( enc ) + ":" + cls + ":" + sig]++;

                if( (int) examples.size() < aMaxExamples )
                {
                    size_t from = at > 80 ? at - 80 : 0;
                    examples.push_back( { { "encoding", enc },
                                          { "class", cls },
                                          { "kiid", kiidStr( item->m_Uuid ) },
                                          { "file", relPath( *sch, screen ) },
                                          { "where", sig },
                                          { "original", original.substr( from, 200 ) },
                                          { "roundTrip", again.substr( from, 200 ) } } );
                }
            }
        }
    }

    json out;
    out["ok"] = true;

    for( const auto& [enc, byClass] : counts )
    {
        int total = 0, same = 0;

        for( const auto& [cls, c] : byClass )
        {
            out[enc]["byClass"][cls] = { { "total", c.total }, { "same", c.same }, { "differ", c.differ },
                                         { "failed", c.failed } };
            total += c.total;
            same += c.same;
        }

        out[enc]["total"] = total;
        out[enc]["same"] = same;
    }

    out["differences"] = sigs;
    out["examples"] = examples;
    return out.dump();
}


namespace
{
bool writeFile( const wxString& aPath, const std::string& aData )
{
    wxFileName::Mkdir( wxFileName( aPath ).GetPath(), wxS_DIR_DEFAULT, wxPATH_MKDIR_FULL );
    wxFFile f( aPath, wxS( "wb" ) );
    return f.IsOpened() && f.Write( aData.data(), aData.size() ) == aData.size();
}


std::optional<std::string> readFile( const wxString& aPath )
{
    wxFFile f( aPath, wxS( "rb" ) );

    if( !f.IsOpened() )
        return std::nullopt;

    std::string data( f.Length(), '\0' );

    if( f.Read( data.data(), data.size() ) != data.size() )
        return std::nullopt;

    return data;
}

int g_exportRun = 0;
} // namespace


std::string SHAREDCOPPER::SchExportOlder( int aSch, const std::string& aTarget, bool aDryRun, bool aForce,
                                          const std::string& aBoardProject )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorJson( "bad schematic handle" );

    const DOWNGRADE_TARGET* target = aTarget.empty() ? &GetDowngradeTargets().front()
                                                     : FindDowngradeTarget( wxString::FromUTF8( aTarget ) );

    if( !target )
        return errorJson( "unknown target '" + aTarget + "'; valid: " + utf8( DowngradeTargetNames() ) );

    // kicad-cli `sch downgrade` on the project as it is now: its files with the sheets as this copy
    // saves them, in a scratch folder (the export loads its own private copy from there)
    wxString   dir = projectDir( *sch );
    wxString   base = dir + wxS( "-export-" ) + wxString::Format( wxS( "%d" ), ++g_exportRun );
    wxString   src = base + wxS( "/src" );
    wxString   out = base + wxS( "/out" );
    wxArrayString files;
    wxDir::GetAllFiles( dir, &files );

    for( const wxString& file : files )
    {
        wxFileName rel( file );
        rel.MakeRelativeTo( dir );

        if( std::optional<std::string> data = readFile( file ) )
            writeFile( src + wxS( "/" ) + rel.GetFullPath( wxPATH_UNIX ), *data );
    }

    json sheets = saveAll( *sch );

    for( const auto& [path, text] : sheets.items() )
        writeFile( src + wxS( "/" ) + wxString::FromUTF8( path ), text.get<std::string>() );

    // The project has a board: its settings are the board's (project_file.h), downgraded with the rest
    if( !aBoardProject.empty() )
    {
        std::string rel = SchProjectFileRel( *sch );
        std::string merged = ProjectFileWithBoard( sheets.value( rel, "" ), aBoardProject );

        if( merged.empty() )
            return errorJson( "the board's project file is not a KiCad project file (a JSON object)" );

        writeFile( src + wxS( "/" ) + wxString::FromUTF8( rel ), merged );
    }

    wxFileName root( sch->RootScreen()->GetFileName() );
    root.MakeRelativeTo( dir );

    JOB_SCH_DOWNGRADE job;
    job.m_filename = src + wxS( "/" ) + root.GetFullPath( wxPATH_UNIX );
    job.m_outputDir = aDryRun ? wxString() : out;
    job.m_target = target->m_id;
    job.m_dryRun = aDryRun;
    job.m_force = aForce;

    WX_STRING_REPORTER reporter;
    int                rc = RunSchDowngradeJob( &job, &reporter );

    // The schematic job writes the project file with its bus aliases and top-level sheets set but its
    // settings as they are; the project's own settings (the ERC exclusions, which are the document's)
    // go down as `kicad-cli project downgrade` takes them (DowngradeProjectFileJson())
    if( rc == 0 && !aDryRun )
    {
        wxFileName pro( out + wxS( "/" ) + wxString::FromUTF8( SchProjectFileRel( *sch ) ) );

        if( std::optional<std::string> text = readFile( pro.GetFullPath() ) )
        {
            json doc = json::parse( *text, nullptr, false );

            if( doc.is_object() )
            {
                DowngradeProjectFileJson( doc, *target, job.m_report );
                writeFile( pro.GetFullPath(), doc.dump( 2 ) + "\n" );
            }
        }
    }

    auto bucketName = []( DOWNGRADE_BUCKET aBucket )
    {
        switch( aBucket )
        {
        case DOWNGRADE_BUCKET::KEEP:  return "keep";
        case DOWNGRADE_BUCKET::LOWER: return "lower";
        case DOWNGRADE_BUCKET::DROP:  return "drop";
        case DOWNGRADE_BUCKET::BLOCK: return "block";
        }

        return "unknown";
    };

    json result;
    result["ok"] = rc == 0;
    result["target"] = utf8( target->m_id );
    result["targetName"] = utf8( target->m_name );
    result["schVersion"] = target->m_schVersion;
    result["lossy"] = job.m_report.IsLossy();
    result["blocked"] = job.m_report.IsBlocked();
    result["entries"] = json::array();

    for( const COMPAT_ENTRY& e : job.m_report.Entries() )
    {
        result["entries"].push_back( { { "bucket", bucketName( e.m_bucket ) },
                                       { "feature", utf8( e.m_feature ) },
                                       { "detail", utf8( e.m_detail ) },
                                       { "count", e.m_count } } );
    }

    if( rc != 0 )
        result["error"] = utf8( reporter.GetMessages() );

    // The exported sheet files and project file, by their paths in the project
    result["files"] = json::object();

    if( rc == 0 && !aDryRun )
    {
        wxArrayString written;
        wxDir::GetAllFiles( out, &written );

        for( const wxString& file : written )
        {
            wxFileName rel( file );
            rel.MakeRelativeTo( out );

            if( std::optional<std::string> data = readFile( file ) )
                result["files"][utf8( rel.GetFullPath( wxPATH_UNIX ) )] = *data;
        }
    }

    wxFileName::Rmdir( base, wxPATH_RMDIR_RECURSIVE );
    return result.dump();
}


std::string SHAREDCOPPER::SchApplyRoundTrip( int aSch )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorJson( "bad schematic handle" );

    auto compare = [&]( const json& aBefore, const json& aAfter )
    {
        json files = json::object();
        bool same = true;

        for( const auto& [path, text] : aBefore.items() )
        {
            std::string a = text.get<std::string>();
            std::string b = aAfter.value( path, std::string() );
            json        f = { { "same", a == b } };

            if( a != b )
            {
                same = false;
                size_t at = 0;

                while( at < a.size() && at < b.size() && a[at] == b[at] )
                    at++;

                size_t from = at > 120 ? at - 120 : 0;
                f["before"] = a.substr( from, 240 );
                f["after"] = b.substr( from, 240 );
            }

            files[path] = f;
        }

        return json{ { "same", same }, { "files", files } };
    };

    json original = saveAll( *sch );
    json out = { { "ok", true } };

    // 1. Every top-level item set to its own state (the modify path)
    json modify = json::array();
    json readd = json::array();
    json removeAll = json::array();

    for( SCH_SCREEN* screen : sheetFiles( *sch ) )
    {
        for( SCH_ITEM* item : screen->Items() )
        {
            if( !isSyncable( item ) )
                continue;

            std::string state = encodeState( *sch, screen, item );
            modify.push_back( { { "kind", "modify" }, { "kiid", kiidStr( item->m_Uuid ) }, { "state", state } } );

            // Sheets stay (removing one drops its whole sub-hierarchy from the schematic)
            if( item->Type() != SCH_SHEET_T )
            {
                removeAll.push_back( { { "kind", "remove" }, { "kiid", kiidStr( item->m_Uuid ) } } );
                readd.push_back( { { "kind", "add" }, { "kiid", kiidStr( item->m_Uuid ) },
                                   { "parent", relPath( *sch, screen ) }, { "state", state } } );
            }
        }
    }

    json r1 = json::parse( SchCollabApply( aSch, modify.dump(), false ) );
    out["modify"] = r1.value( "ok", false ) ? compare( original, saveAll( *sch ) )
                                             : json{ { "error", r1.value( "error", "" ) } };
    out["items"] = modify.size();

    // 2. Every item but the sheets removed, then added back from its state (the add path)
    json r2 = json::parse( SchCollabApply( aSch, removeAll.dump(), false ) );
    json r3 = r2.value( "ok", false ) ? json::parse( SchCollabApply( aSch, readd.dump(), false ) ) : r2;
    out["readd"] = r3.value( "ok", false ) ? compare( original, saveAll( *sch ) )
                                            : json{ { "error", r3.value( "error", "" ) } };
    return out.dump();
}


std::string SHAREDCOPPER::SchEditSetProps( int aSch, const std::string& aKiid, const std::string& aValuesJson )
{
    SCHEMATIC*    sch = GetSchematic( aSch );
    TOOL_MANAGER* tools = SchToolManager( aSch );

    if( !sch || !tools )
        return errorJson( "bad schematic handle" );

    LOCATED l = locate( *sch, KIID( wxString::FromUTF8( aKiid ) ) );

    if( !l.item )
        return errorJson( "set: no top-level item " + aKiid );

    json values = json::parse( aValuesJson, nullptr, false );

    if( !values.is_object() )
        return errorJson( "set: values must be an object" );

    SCH_CAPTURE_COMMIT commit( aSch, tools );
    commit.Modify( l.item, l.screen );

    if( std::string error = SchSetProperties( l.item, values ); !error.empty() )
    {
        commit.Revert();
        return errorJson( "set: " + error );
    }

    return opsJson( pushCaptured( aSch, commit, wxS( "Edit properties" ), false ) );
}


int SHAREDCOPPER::SchReplaceDuplicateKiids( int aSch )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return 0;

    SCH_SCREENS screens( sch->Root() );
    return screens.ReplaceDuplicateTimeStamps();
}


std::string SHAREDCOPPER::SchListItems( int aSch, const std::string& aFile, int aLimit )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    json       out = json::array();

    if( !sch )
        return out.dump();

    for( SCH_SCREEN* screen : sheetFiles( *sch ) )
    {
        std::string rel = relPath( *sch, screen );

        if( !aFile.empty() && rel != aFile )
            continue;

        // In KIID order, not the R-tree's (which depends on its history and the standard library)
        std::vector<SCH_ITEM*> items;

        for( SCH_ITEM* item : screen->Items() )
        {
            if( isSyncable( item ) )
                items.push_back( item );
        }

        std::sort( items.begin(), items.end(),
                   []( const SCH_ITEM* a, const SCH_ITEM* b ) { return a->m_Uuid < b->m_Uuid; } );

        std::optional<SCH_SHEET_PATH> path = pathOf( *sch, screen );

        for( SCH_ITEM* item : items )
        {
            if( aLimit > 0 && (int) out.size() >= aLimit )
                return out.dump();

            BOX2I bb = item->GetBoundingBox();
            json  j = { { "kiid", kiidStr( item->m_Uuid ) },
                        { "class", utf8( item->GetClass() ) },
                        { "parent", rel },
                        { "x", (double) item->GetPosition().x * 100 },
                        { "y", (double) item->GetPosition().y * 100 },
                        { "bbox", { (double) bb.GetX() * 100, (double) bb.GetY() * 100,
                                    (double) bb.GetWidth() * 100, (double) bb.GetHeight() * 100 } } };

            // A symbol's reference on the first sheet that shows it (with its unit, as eeschema lists it), its unit's
            // pins there, and whether it's a power symbol (the project thumbnail's "part with the most pins")
            if( SCH_SYMBOL* symbol = dynamic_cast<SCH_SYMBOL*>( item ); symbol && path )
            {
                j["ref"] = utf8( symbol->GetRef( &*path, false ) );
                j["pins"] = symbol->GetPins( &*path ).size();

                if( symbol->IsPower() )
                    j["power"] = true;
            }
            else if( SCH_SHEET* sheet = dynamic_cast<SCH_SHEET*>( item ) )
                j["ref"] = utf8( sheet->GetName() );

            out.push_back( std::move( j ) );
        }
    }

    return out.dump();
}


std::string SHAREDCOPPER::SchItemChanges( int aSch, const std::string& aBefore, const std::string& aAfter )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return "[]";

    std::string               err;
    SCH_SCREEN*               screen = sch->RootScreen();
    std::unique_ptr<SCH_ITEM> before = decodeState( *sch, screen, aBefore, &err );
    std::unique_ptr<SCH_ITEM> after = decodeState( *sch, screen, aAfter, &err );

    if( !before || !after || before->Type() != after->Type() || before->Type() == SCH_GROUP_T )
        return "[]";

    auto fieldsOf = []( SCH_ITEM* aItem )
    {
        std::map<wxString, wxString> fields;

        if( SCH_SYMBOL* symbol = dynamic_cast<SCH_SYMBOL*>( aItem ) )
        {
            for( const SCH_FIELD& field : symbol->GetFields() )
                fields[field.GetName()] = field.GetText();
        }
        else if( SCH_SHEET* sheet = dynamic_cast<SCH_SHEET*>( aItem ) )
        {
            for( const SCH_FIELD& field : sheet->GetFields() )
                fields[field.GetName()] = field.GetText();
        }

        return fields;
    };

    json changes = ItemChangesJson( before.get(), after.get(), schIUScale, fieldsOf( before.get() ), fieldsOf( after.get() ) );

    if( before->Type() == SCH_SYMBOL_T )
    {
        const SCH_SYMBOL& a = *static_cast<SCH_SYMBOL*>( before.get() );
        const SCH_SYMBOL& b = *static_cast<SCH_SYMBOL*>( after.get() );

        for( const wxString& variant : changedVariants( a, b ) )
        {
            const auto [was, now] = variantTexts( a, b, variant );
            changes.push_back( ChangeJson( VariantProperty( variant ), was, now ) );
        }
    }

    return changes.dump( -1, ' ', false, json::error_handler_t::replace );
}


std::string SHAREDCOPPER::SchItemInfo( int aSch, const std::string& aKiid )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return "null";

    if( aKiid == PROJECT_FILE_KIID )
        return json{ { "type", "PROJECT_FILE" }, { "label", "" }, { "parent", SchProjectFileRel( *sch ) } }.dump();

    if( const SCH_PROJECT_ITEM* piece = SchProjectItem( aKiid ) )
        return json{ { "type", piece->type }, { "label", "" }, { "parent", SchProjectFileRel( *sch ) } }.dump();

    LOCATED l = locateEditable( *sch, aKiid );

    if( !l.item )
        return "null";

    std::optional<SCH_SHEET_PATH> path = pathOf( *sch, l.screen );
    wxString                      label = l.item->GetFriendlyName();

    // What a text says, in one line of a list
    auto said = [&]( const wxString& aText )
    {
        wxString text = aText;
        text.Replace( wxS( "\n" ), wxS( " " ) );
        text.Trim().Trim( false );

        if( text.length() > 40 )
            text = text.Left( 39 ) + wxUniChar( 0x2026 );

        return text.IsEmpty() ? label : text;
    };

    if( SCH_SYMBOL* symbol = dynamic_cast<SCH_SYMBOL*>( l.item ) )
    {
        // (a power symbol's reference is a number nobody knows it by)
        if( symbol->IsPower() || !path )
            label = said( symbol->GetField( FIELD_T::VALUE )->GetText() );
        else
            label = symbol->GetRef( &*path, true );
    }
    else if( SCH_SHEET* sheet = dynamic_cast<SCH_SHEET*>( l.item ) )
        label = said( sheet->GetName() );
    else if( SCH_LABEL_BASE* named = dynamic_cast<SCH_LABEL_BASE*>( l.item ) )
        label = said( UnescapeString( named->GetText() ) );
    else if( SCH_TEXT* text = dynamic_cast<SCH_TEXT*>( l.item ) )
        label = said( text->GetText() );
    else if( SCH_TEXTBOX* box = dynamic_cast<SCH_TEXTBOX*>( l.item ) )
        label = said( box->GetText() );
    else if( SCH_GROUP* group = dynamic_cast<SCH_GROUP*>( l.item ); group && !group->GetName().IsEmpty() )
        label = said( group->GetName() );

    // (without its fields: a text may be far from its symbol)
    BOX2I bb = l.item->Type() == SCH_SYMBOL_T ? static_cast<SCH_SYMBOL*>( l.item )->GetBodyAndPinsBoundingBox()
                                              : l.item->GetBoundingBox();

    return json{ { "kiid", utf8( l.item->m_Uuid.AsString() ) },
                 { "type", utf8( l.item->GetClass() ) },
                 { "label", utf8( label ) },
                 { "bbox", { (double) bb.GetX() * 100, (double) bb.GetY() * 100, (double) bb.GetWidth() * 100,
                             (double) bb.GetHeight() * 100 } },
                 { "parent", relPath( *sch, l.screen ) } }
            .dump();
}


SCH_ITEM* SHAREDCOPPER::SchItemIn( SCHEMATIC& aSch, const std::string& aRel, const std::string& aKiid )
{
    SCH_SCREEN* screen = screenByRel( aSch, aRel );
    KIID        id( wxString::FromUTF8( aKiid ) );

    if( !screen )
        return nullptr;

    for( SCH_ITEM* item : screen->Items() )
    {
        if( item->m_Uuid == id && isSyncable( item ) )
            return item;
    }

    return nullptr;
}


std::string SHAREDCOPPER::SchSheetFileOf( SCHEMATIC& aSch, SCH_SCREEN* aScreen )
{
    return relPath( aSch, aScreen );
}


std::string SHAREDCOPPER::SchSheetFiles( int aSch, SCH_SHEET* aSheet )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    json       files = json::object();

    if( sch && aSheet )
    {
        std::set<SCH_SCREEN*> seen;
        subtreeFiles( *sch, aSheet, {}, files, seen );
    }

    return files.dump();
}


bool SHAREDCOPPER::SchAttachSheetFile( int aSch, SCH_SHEET* aSheet, SCH_SCREEN* aParentScreen,
                                       const std::string& aFilesJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    json       files = json::parse( aFilesJson, nullptr, false );

    if( !sch || !aSheet || aSheet->GetScreen() || !files.is_object() )
        return false;

    wxFileName fn( aSheet->GetFileName() );

    if( fn.IsRelative() )
        fn.MakeAbsolute( wxFileName( aParentScreen->GetFileName() ).GetPath() );

    fn.MakeRelativeTo( projectDir( *sch ) );

    if( !files.contains( utf8( fn.GetFullPath( wxPATH_UNIX ) ) ) )
        return false;

    attachScreen( *sch, aSheet, aParentScreen, files );
    return aSheet->GetScreen() != nullptr;
}


const std::vector<SHAREDCOPPER::SCH_PROJECT_ITEM>& SHAREDCOPPER::SchProjectItems()
{
    auto setup = []( const char* aKiid, const char* aType ) -> SCH_PROJECT_ITEM
    {
        return { aKiid, aType, [aKiid]( SCHEMATIC& aSch ) { return SchSetupPieceState( aSch, aKiid ); },
                 [aKiid]( SCHEMATIC& aSch, const std::string& aState, std::string* aError )
                 { return SchSetupPieceSetState( aSch, aKiid, aState, aError ); },
                 true };
    };

    static const std::vector<SCH_PROJECT_ITEM> items = {
        { ERC_EXCLUSIONS_KIID, "ERC_EXCLUSIONS", &SchErcExclusionsState, &SchErcSetExclusionsState },
        { BOM_PRESETS_KIID, "BOM_PRESETS", &SchBomPresetsState, &SchBomSetPresetsState },
        { VARIANTS_KIID, "VARIANTS", &SchVariantsState, &SchVariantsSetState },
        // Schematic Setup's pages (sch_setup.h)
        setup( ANNOTATION_KIID, "ANNOTATION" ),
        setup( FORMATTING_KIID, "SCHEMATIC_FORMATTING" ),
        setup( FIELD_TEMPLATES_KIID, "TEMPLATE_FIELDNAMES" ),
        setup( ERC_SEVERITIES_KIID, "ERC_SEVERITIES" ),
        setup( SYMBOL_PARITY_KIID, "SYMBOL_PARITY" ),
        setup( PIN_MAP_KIID, "ERC_PIN_MAP" ),
        // its Project and Schematic Data pages (M10 d2; the net settings and text variables are the
        // board's too, project_pieces.h)
        setup( NET_SETTINGS_KIID, "NET_SETTINGS" ),
        setup( BUS_ALIASES_KIID, "BUS_ALIASES" ),
        setup( NET_CHAINS_KIID, "NET_CHAINS" ),
        setup( TEXT_VARIABLES_KIID, "TEXT_VARIABLES" ),
        setup( EMBEDDED_FILES_KIID, "EMBEDDED_FILES" ),
        // Page Settings (sch_page.h)
        setup( SCH_PAGE_KIID, "PAGE_SETTINGS" ),
        // The simulator's
        setup( SIMULATION_KIID, "SIMULATION" ),
    };
    return items;
}


const SHAREDCOPPER::SCH_PROJECT_ITEM* SHAREDCOPPER::SchProjectItem( const std::string& aKiid )
{
    for( const SCH_PROJECT_ITEM& item : SchProjectItems() )
    {
        if( aKiid == item.kiid )
            return &item;
    }

    return nullptr;
}
