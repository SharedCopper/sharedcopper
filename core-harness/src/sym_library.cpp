/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a symbol library as a collaborative document (see sym_library.h). Reading and writing are
 * KiCad's s-expression library code (SCH_IO_KICAD_SEXPR_PARSER, SCH_IO_KICAD_SEXPR_LIB_CACHE with patch 0143);
 * the edits of whole symbols follow the symbol editor's (SYMBOL_EDIT_FRAME, SYMBOL_EDITOR_CONTROL).
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 *
 * Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sch_collab.h"
#include "base64.h"
#include "sym_library.h"
#include "sym_pin_table.h"
#include "sym_viewer.h"

#include <diff_merge/property_diff.h>
#include <downgrade/sch_downgrade.h>
#include <downgrade_target.h>
#include <io/kicad/kicad_io_utils.h>
#include <ki_exception.h>
#include <lib_id.h>
#include <lib_symbol.h>
#include <richio.h>
#include <sch_field.h>
#include <sch_file_versions.h>
#include <sch_io/kicad_sexpr/sch_io_kicad_sexpr.h>
#include <sch_io/kicad_sexpr/sch_io_kicad_sexpr_lib_cache.h>
#include <sch_io/kicad_sexpr/sch_io_kicad_sexpr_parser.h>
#include <sch_pin.h>
#include <sch_shape.h>
#include <string_utils.h>
#include <symbol_editor/lib_symbol_library_manager.h>

#include <wx/ffile.h>
#include <wx/filename.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <vector>

using json = nlohmann::json;

namespace
{

struct SYMBOL_REC
{
    std::unique_ptr<LIB_SYMBOL> symbol;
    std::string                 file;     ///< in a folder, the file it is in; "" in a library of one file
};


struct LIBRARY_DOC
{
    std::map<KIID, SYMBOL_REC> symbols;
    std::map<KIID, KIID>       owner;     ///< item -> the symbol it is in
    std::string                file;      ///< a library of one file: its name
    bool                       folder = false;

    ~LIBRARY_DOC()
    {
        // (LIB_SYMBOL's parent pointers are weak ones to objects this map owns)
        for( auto& [id, rec] : symbols )
            rec.symbol->SetParent();
    }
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


void setKiid( SCH_ITEM& aItem, const KIID& aId )
{
    const_cast<KIID&>( aItem.m_Uuid ) = aId;
}


LIB_SYMBOL* parentOf( const LIB_SYMBOL& aSymbol )
{
    return aSymbol.GetParent().lock().get();
}


// ---------------------------------------------------------------------------------------------
// States

std::unique_ptr<LIB_SYMBOL> parseSymbol( const std::string& aText )
{
    STRING_LINE_READER        reader( aText, wxS( "state" ) );
    SCH_IO_KICAD_SEXPR_PARSER parser( &reader );
    LIB_SYMBOL_MAP            map;

    std::unique_ptr<LIB_SYMBOL> symbol( parser.ParseSymbol( map, SEXPR_SYMBOL_LIB_FILE_VERSION ) );

    if( !symbol )
        THROW_IO_ERROR( wxS( "the state holds no symbol" ) );

    if( !parser.GetParseWarnings().empty() )
        THROW_IO_ERROR( parser.GetParseWarnings().front() );

    return symbol;
}


std::string itemText( const SCH_ITEM& aItem )
{
    STRING_FORMATTER out;

    if( aItem.Type() == SCH_FIELD_T )
    {
        out.Print( "(symbol \"F%d\" ", static_cast<const SCH_FIELD&>( aItem ).GetOrdinal() );
        SCH_IO_KICAD_SEXPR_LIB_CACHE::SaveSymbolItem( const_cast<SCH_ITEM*>( &aItem ), out );
        out.Print( ")" );
        return out.GetString();
    }

    out.Print( "(symbol \"S\" " );

    // The parser drops what is drawn in a body style the symbol doesn't have
    if( aItem.GetBodyStyle() > 1 )
    {
        out.Print( "(body_styles" );

        for( int i = 1; i <= aItem.GetBodyStyle(); ++i )
            out.Print( " \"%d\"", i );

        out.Print( ")" );
    }

    out.Print( "(symbol \"S_%d_%d\" ", aItem.GetUnit(), aItem.GetBodyStyle() );
    SCH_IO_KICAD_SEXPR_LIB_CACHE::SaveSymbolItem( const_cast<SCH_ITEM*>( &aItem ), out );
    out.Print( "))" );
    return out.GetString();
}


/// The item of a state, in no symbol. Throws IO_ERROR.
std::unique_ptr<SCH_ITEM> parseItem( const std::string& aText )
{
    std::unique_ptr<LIB_SYMBOL> symbol = parseSymbol( aText );
    std::unique_ptr<SCH_ITEM>   out;
    long                        ordinal = 0;

    if( symbol->GetName().StartsWith( wxS( "F" ) ) && symbol->GetName().Mid( 1 ).ToLong( &ordinal ) )
    {
        for( SCH_ITEM& item : symbol->GetDrawItems()[SCH_FIELD_T] )
        {
            SCH_FIELD& field = static_cast<SCH_FIELD&>( item );

            // A field of the user's, or the mandatory one whose id the name is
            if( !field.IsMandatory() || ( !out && field.GetOrdinal() == ordinal ) )
            {
                out.reset( static_cast<SCH_ITEM*>( field.Clone() ) );

                if( !field.IsMandatory() )
                    static_cast<SCH_FIELD*>( out.get() )->SetOrdinal( (int) ordinal, FIELD_T::USER );
            }
        }
    }
    else
    {
        for( SCH_ITEM& item : symbol->GetDrawItems() )
        {
            if( item.Type() == SCH_FIELD_T )
                continue;

            if( out )
                THROW_IO_ERROR( wxS( "the state holds more than one item" ) );

            out.reset( static_cast<SCH_ITEM*>( item.Clone() ) );
        }
    }

    if( !out )
        THROW_IO_ERROR( wxS( "the state holds no item" ) );

    out->SetParent( nullptr );
    return out;
}


/// Shapes whose text gives a slightly different shape back (an arc's middle point is worked out again).
bool textCanDrift( const SCH_ITEM& aItem )
{
    if( aItem.Type() != SCH_SHAPE_T )
        return false;

    switch( static_cast<const SCH_SHAPE&>( aItem ).GetShape() )
    {
    case SHAPE_T::ARC:
    case SHAPE_T::ELLIPSE:
    case SHAPE_T::ELLIPSE_ARC: return true;
    default:                   return false;
    }
}


/// The item's text as a load of it writes it again: what names the item in a save.
std::string settledText( const SCH_ITEM& aItem )
{
    std::string text = itemText( aItem );

    for( int i = 0; textCanDrift( aItem ) && i < 4; ++i )
    {
        std::string again = itemText( *parseItem( text ) );

        if( again == text )
            break;

        text = again;
    }

    return text;
}


/// The symbol without what is in it, its parent kept (KiCad writes a derived symbol differently).
std::unique_ptr<LIB_SYMBOL> shellOf( const LIB_SYMBOL& aSymbol )
{
    auto shell = std::make_unique<LIB_SYMBOL>( aSymbol );
    auto blank = std::make_unique<LIB_SYMBOL>( wxEmptyString );

    for( int type = LIB_ITEMS_CONTAINER::FIRST_TYPE; type <= LIB_ITEMS_CONTAINER::LAST_TYPE; ++type )
    {
        LIB_ITEMS& items = shell->GetDrawItems()[type];

        for( auto it = items.begin(); it != items.end(); )
        {
            if( it->Type() == SCH_FIELD_T && static_cast<SCH_FIELD&>( *it ).IsMandatory() )
            {
                SCH_FIELD& field = static_cast<SCH_FIELD&>( *it );
                field = *blank->GetField( field.GetId() );
                field.SetParent( shell.get() );
                ++it;
            }
            else
            {
                it = items.erase( it );
            }
        }
    }

    return shell;
}


std::string shellText( LIB_SYMBOL& aShell )
{
    // The state names the parent by its KIID: its name here would change with a rename of the parent
    if( aShell.IsDerived() )
        aShell.SetParentName( wxS( "parent" ) );

    STRING_FORMATTER out;
    SCH_IO_KICAD_SEXPR_LIB_CACHE::SaveSymbol( &aShell, out );
    return out.GetString();
}


struct SYMBOL_STATE
{
    std::string                 file;
    std::string                 parent;   ///< a KIID, or ""
    std::unique_ptr<LIB_SYMBOL> stand;    ///< stands for the parent (KiCad's writer looks for a live one)
    std::unique_ptr<LIB_SYMBOL> shell;
};


const std::string SYMBOL_STATE_HEAD = "(library_symbol ";


std::string symbolText( const SYMBOL_REC& aRec )
{
    LIB_SYMBOL* parent = parentOf( *aRec.symbol );

    return SYMBOL_STATE_HEAD
           + json( { { "file", aRec.file },
                     { "parent", parent ? kiidStr( parent->m_Uuid ) : std::string() },
                     { "symbol", shellText( *shellOf( *aRec.symbol ) ) } } )
                     .dump()
           + ")";
}


SYMBOL_STATE parseSymbolState( const std::string& aText )
{
    SYMBOL_STATE out;
    json         j;

    if( aText.starts_with( SYMBOL_STATE_HEAD ) && aText.ends_with( ")" ) )
        j = json::parse( aText.substr( SYMBOL_STATE_HEAD.size(), aText.size() - SYMBOL_STATE_HEAD.size() - 1 ), nullptr,
                         false );

    if( !j.is_object() || !j.contains( "symbol" ) || !j["symbol"].is_string() )
        THROW_IO_ERROR( wxS( "not the state of a library's symbol" ) );

    out.file = j.value( "file", "" );
    out.parent = j.value( "parent", "" );
    out.shell = parseSymbol( j["symbol"].get<std::string>() );

    if( !out.parent.empty() )
    {
        if( !isKiid( out.parent ) )
            THROW_IO_ERROR( wxS( "a symbol's parent is named by its KIID" ) );

        out.stand = std::make_unique<LIB_SYMBOL>( wxS( "parent" ) );
        out.shell->SetParent( out.stand.get() );
    }

    return out;
}


std::string encode( const std::string& aText )
{
    return SHAREDCOPPER::Base64Encode( aText );
}


// ---------------------------------------------------------------------------------------------
// A symbol's properties: what an op's "props" can name

struct SYMBOL_PROP
{
    const char* name;
    bool        derived;    ///< a derived symbol has its own (the others are its parent's)
    void ( *copy )( LIB_SYMBOL& aTo, const LIB_SYMBOL& aFrom );
};


const std::vector<SYMBOL_PROP>& symbolProps()
{
    static const std::vector<SYMBOL_PROP> props = {
        { "name", true, []( LIB_SYMBOL& t, const LIB_SYMBOL& f ) { t.SetName( f.GetName() ); } },
        { "power", false,
          []( LIB_SYMBOL& t, const LIB_SYMBOL& f )
          {
              if( f.IsGlobalPower() )
                  t.SetGlobalPower();
              else if( f.IsLocalPower() )
                  t.SetLocalPower();
              else
                  t.SetNormal();
          } },
        { "units", false, []( LIB_SYMBOL& t, const LIB_SYMBOL& f ) { t.SetUnitCount( f.GetUnitCount(), false ); } },
        { "unitNames", false,
          []( LIB_SYMBOL& t, const LIB_SYMBOL& f ) { t.GetUnitDisplayNames() = f.GetUnitDisplayNames(); } },
        { "unitsLocked", false, []( LIB_SYMBOL& t, const LIB_SYMBOL& f ) { t.LockUnits( f.UnitsLocked() ); } },
        { "bodyStyles", false,
          []( LIB_SYMBOL& t, const LIB_SYMBOL& f )
          {
              t.SetHasDeMorganBodyStyles( f.HasDeMorganBodyStyles() );
              t.SetBodyStyleNames( f.GetBodyStyleNames() );
          } },
        { "showPinNumbers", false,
          []( LIB_SYMBOL& t, const LIB_SYMBOL& f ) { t.SetShowPinNumbers( f.GetShowPinNumbers() ); } },
        { "showPinNames", false,
          []( LIB_SYMBOL& t, const LIB_SYMBOL& f ) { t.SetShowPinNames( f.GetShowPinNames() ); } },
        { "pinNameOffset", false,
          []( LIB_SYMBOL& t, const LIB_SYMBOL& f ) { t.SetPinNameOffset( f.GetPinNameOffset() ); } },
        { "excludeFromSim", false,
          []( LIB_SYMBOL& t, const LIB_SYMBOL& f ) { t.SetExcludedFromSim( f.GetExcludedFromSim() ); } },
        { "excludeFromBOM", false,
          []( LIB_SYMBOL& t, const LIB_SYMBOL& f ) { t.SetExcludedFromBOM( f.GetExcludedFromBOM() ); } },
        { "excludeFromBoard", false,
          []( LIB_SYMBOL& t, const LIB_SYMBOL& f ) { t.SetExcludedFromBoard( f.GetExcludedFromBoard() ); } },
        { "excludeFromPosFiles", false,
          []( LIB_SYMBOL& t, const LIB_SYMBOL& f ) { t.SetExcludedFromPosFiles( f.GetExcludedFromPosFiles() ); } },
        { "duplicatePinsAreJumpers", false,
          []( LIB_SYMBOL& t, const LIB_SYMBOL& f )
          { t.SetDuplicatePinNumbersAreJumpers( f.GetDuplicatePinNumbersAreJumpers() ); } },
        { "jumperGroups", false,
          []( LIB_SYMBOL& t, const LIB_SYMBOL& f ) { t.JumperPinGroups() = f.JumperPinGroups(); } },
        { "keywords", true, []( LIB_SYMBOL& t, const LIB_SYMBOL& f ) { t.SetKeyWords( f.GetRawKeyWords() ); } },
        { "footprintFilters", true,
          []( LIB_SYMBOL& t, const LIB_SYMBOL& f ) { t.SetFPFilters( f.GetRawFPFilters() ); } },
        { "pinMaps", true,
          []( LIB_SYMBOL& t, const LIB_SYMBOL& f )
          {
              t.SetPinMaps( f.GetPinMaps() );
              t.SetAssociatedFootprints( f.GetAssociatedFootprints() );
          } },
        { "embeddedFiles", true,
          []( LIB_SYMBOL& t, const LIB_SYMBOL& f )
          { static_cast<EMBEDDED_FILES&>( t ) = static_cast<const EMBEDDED_FILES&>( f ); } },
    };

    return props;
}


/// The properties the state files beside the symbol's own ("file", "parent")
const std::string PROP_FILE = "file";
const std::string PROP_PARENT = "parent";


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


/// KiCad's merge applier, "theirs" (as sch_collab.cpp)
size_t applyProps( SCH_ITEM* aTarget, const SCH_ITEM* aSource, const std::vector<wxString>& aNames )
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

void indexSymbol( LIBRARY_DOC& aLib, const KIID& aSymbol )
{
    std::erase_if( aLib.owner, [&]( const auto& kv ) { return kv.second == aSymbol; } );

    auto it = aLib.symbols.find( aSymbol );

    if( it == aLib.symbols.end() )
        return;

    for( SCH_ITEM& item : it->second.symbol->GetDrawItems() )
        aLib.owner[item.m_Uuid] = aSymbol;
}


SCH_ITEM* itemIn( LIB_SYMBOL& aSymbol, const KIID& aId )
{
    for( SCH_ITEM& item : aSymbol.GetDrawItems() )
    {
        if( item.m_Uuid == aId )
            return &item;
    }

    return nullptr;
}


SCH_ITEM* locate( LIBRARY_DOC& aLib, const KIID& aId, KIID* aSymbol )
{
    auto it = aLib.owner.find( aId );

    if( it == aLib.owner.end() )
        return nullptr;

    if( aSymbol )
        *aSymbol = it->second;

    return itemIn( *aLib.symbols.at( it->second ).symbol, aId );
}


/// The symbols derived from @a aSymbol, however far, nearest first
std::vector<KIID> derivedFrom( const LIBRARY_DOC& aLib, const KIID& aSymbol )
{
    std::vector<KIID> out;
    std::set<KIID>    parents = { aSymbol };

    for( bool more = true; more; )
    {
        more = false;

        for( const auto& [id, rec] : aLib.symbols )
        {
            LIB_SYMBOL* parent = parentOf( *rec.symbol );

            if( parent && parents.count( parent->m_Uuid ) && !parents.count( id ) )
            {
                parents.insert( id );
                out.push_back( id );
                more = true;
            }
        }
    }

    return out;
}


const KIID* byName( const LIBRARY_DOC& aLib, const wxString& aName )
{
    for( const auto& [id, rec] : aLib.symbols )
    {
        if( rec.symbol->GetName() == aName )
            return &id;
    }

    return nullptr;
}


/// The file a symbol of its own gets in a .kicad_symdir (SCH_IO_KICAD_SEXPR_LIB_CACHE::Save())
std::string ownFile( const wxString& aName )
{
    return utf8( EscapeString( aName, CTX_FILENAME ) ) + ".kicad_sym";
}


/// Symbols removed with everything in them, a derived one before its parent
void removeSymbol( LIBRARY_DOC& aLib, const KIID& aId )
{
    std::vector<KIID> derived = derivedFrom( aLib, aId );

    for( auto it = derived.rbegin(); it != derived.rend(); ++it )
    {
        aLib.symbols.erase( *it );
        indexSymbol( aLib, *it );
    }

    aLib.symbols.erase( aId );
    indexSymbol( aLib, aId );
}


/// A derived symbol draws its parent's items and has only fields of its own; a unit or body style that went
/// takes what is drawn in it along
void pruneItems( LIB_SYMBOL& aSymbol )
{
    const int units = aSymbol.GetUnitCount();
    const int styles = aSymbol.GetBodyStyleCount();

    for( int type = LIB_ITEMS_CONTAINER::FIRST_TYPE; type <= LIB_ITEMS_CONTAINER::LAST_TYPE; ++type )
    {
        LIB_ITEMS& items = aSymbol.GetDrawItems()[type];

        for( auto it = items.begin(); it != items.end(); )
        {
            bool gone = it->Type() != SCH_FIELD_T
                        && ( aSymbol.IsDerived() || it->GetUnit() > units || it->GetBodyStyle() > styles );

            it = gone ? items.erase( it ) : std::next( it );
        }
    }
}


/// Put @a aItem in the symbol under @a aId, in the place of the item of that KIID if there is one.
void placeItem( LIB_SYMBOL& aSymbol, std::unique_ptr<SCH_ITEM> aItem, const KIID& aId )
{
    SCH_ITEM* old = itemIn( aSymbol, aId );

    if( aItem->Type() == SCH_FIELD_T )
    {
        SCH_FIELD* field = static_cast<SCH_FIELD*>( aItem.get() );
        SCH_FIELD* target = field->IsMandatory() ? aSymbol.GetField( field->GetId() ) : dynamic_cast<SCH_FIELD*>( old );

        if( target )
        {
            const int ordinal = field->GetOrdinal();
            *target = *field;

            if( !target->IsMandatory() )
                target->SetOrdinal( ordinal, FIELD_T::USER );

            target->SetParent( &aSymbol );
            setKiid( *target, aId );
            aSymbol.RefreshLibraryTreeCaches();
            return;
        }
    }

    if( old )
        aSymbol.RemoveDrawItem( old );

    setKiid( *aItem, aId );
    aSymbol.AddDrawItem( aItem.release() );
}


// ---------------------------------------------------------------------------------------------
// Capture: a symbol before and after an edit

struct SYMBOL_SNAP
{
    std::string                                            state;
    std::map<KIID, std::pair<std::string, std::string>>    items;   ///< type, text
};


using SNAPSHOT = std::map<KIID, SYMBOL_SNAP>;


SYMBOL_SNAP snapOf( const SYMBOL_REC& aRec )
{
    SYMBOL_SNAP snap;
    snap.state = symbolText( aRec );

    for( SCH_ITEM& item : aRec.symbol->GetDrawItems() )
        snap.items[item.m_Uuid] = { utf8( item.GetClass() ), itemText( item ) };

    return snap;
}


SNAPSHOT snapshot( LIBRARY_DOC& aLib, const std::set<KIID>& aSymbols )
{
    SNAPSHOT out;

    for( const KIID& id : aSymbols )
    {
        if( auto it = aLib.symbols.find( id ); it != aLib.symbols.end() )
            out[id] = snapOf( it->second );
    }

    return out;
}


json filesOf( const SYMBOL_SNAP& aSnap )
{
    json files = json::object();

    for( const auto& [id, item] : aSnap.items )
        files[kiidStr( id )] = encode( item.second );

    return files;
}


void symbolChange( const std::string& aBefore, const std::string& aAfter, json& aOp )
{
    SYMBOL_STATE before = parseSymbolState( aBefore );
    SYMBOL_STATE after = parseSymbolState( aAfter );
    json         names = json::array();
    const bool   derived = !after.parent.empty();

    if( before.file != after.file )
        names.push_back( PROP_FILE );

    if( before.parent != after.parent )
        names.push_back( PROP_PARENT );

    std::string text = shellText( *before.shell );

    for( const SYMBOL_PROP& prop : symbolProps() )
    {
        if( derived && !prop.derived )
            continue;

        prop.copy( *before.shell, *after.shell );
        std::string now = shellText( *before.shell );

        if( now != text )
            names.push_back( prop.name );

        text = now;
    }

    aOp["props"] = names;

    // A base symbol made a derived one, or back, changes what it is made of: the state as a whole
    aOp["complete"] = !names.empty() && text == shellText( *after.shell ) && before.parent.empty() == after.parent.empty();
}


void itemChange( const std::string& aBefore, SCH_ITEM& aAfter, json& aOp )
{
    std::unique_ptr<SCH_ITEM> probe = parseItem( aBefore );
    probe->SetParent( aAfter.GetParent() );
    json names = json::array();

    for( const KICAD_DIFF::PROPERTY_DELTA& d : KICAD_DIFF::DiffItemProperties( probe.get(), &aAfter ) )
        names.push_back( utf8( d.name ) );

    size_t failed = applyProps( probe.get(), &aAfter, propNames( names ) );
    aOp["props"] = names;
    aOp["complete"] = failed == 0 && !names.empty() && itemText( *probe ) == itemText( aAfter );
}


/// What changed since @a aBefore in the symbols it holds, and the symbols in @a aAdded: ops, by KIID.
json changesSince( LIBRARY_DOC& aLib, const SNAPSHOT& aBefore, const std::set<KIID>& aAdded )
{
    json ops = json::array();

    for( const KIID& id : aAdded )
    {
        auto it = aLib.symbols.find( id );

        if( it == aLib.symbols.end() || aBefore.count( id ) )
            continue;

        SYMBOL_SNAP snap = snapOf( it->second );
        ops.push_back( { { "kind", "add" },
                         { "kiid", kiidStr( id ) },
                         { "type", "LIB_SYMBOL" },
                         { "parent", "" },
                         { "after", encode( snap.state ) },
                         { "files", filesOf( snap ) } } );
    }

    for( const auto& [id, before] : aBefore )
    {
        auto it = aLib.symbols.find( id );

        if( it == aLib.symbols.end() )
        {
            ops.push_back( { { "kind", "remove" },
                             { "kiid", kiidStr( id ) },
                             { "type", "LIB_SYMBOL" },
                             { "parent", "" },
                             { "before", encode( before.state ) },
                             { "files", filesOf( before ) } } );
            continue;
        }

        SYMBOL_SNAP after = snapOf( it->second );

        if( after.state != before.state )
        {
            json op = { { "kind", "modify" },
                        { "kiid", kiidStr( id ) },
                        { "type", "LIB_SYMBOL" },
                        { "parent", "" },
                        { "before", encode( before.state ) },
                        { "after", encode( after.state ) } };
            symbolChange( before.state, after.state, op );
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
                    itemChange( item.second, *itemIn( *it->second.symbol, itemId ), op );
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


/// A local edit's arcs as their text gives them back, so that every copy has the same ones
void settleItems( LIB_SYMBOL& aSymbol )
{
    std::vector<std::pair<KIID, std::string>> drifted;

    for( SCH_ITEM& item : aSymbol.GetDrawItems() )
    {
        if( !textCanDrift( item ) )
            continue;

        std::string settled = settledText( item );

        if( settled != itemText( item ) || itemText( *parseItem( settled ) ) != settled )
            drifted.emplace_back( item.m_Uuid, settled );
    }

    for( const auto& [id, text] : drifted )
        placeItem( aSymbol, parseItem( text ), id );
}


/// The view holds the items an edit may free
struct SUSPENDED
{
    int lib;
    explicit SUSPENDED( int aHandle ) : lib( aHandle ) { SHAREDCOPPER::SymViewerSuspend( lib ); }
    ~SUSPENDED() { SHAREDCOPPER::SymViewerResume( lib ); }
};


/// Run @a aEdit, which may change @a aSymbols and add symbols of its own; the ops.
json capture( int aLib, LIBRARY_DOC& aDoc, const std::set<KIID>& aSymbols, const std::function<void()>& aEdit )
{
    std::set<KIID> before;

    for( const auto& [id, rec] : aDoc.symbols )
        before.insert( id );

    SNAPSHOT snap = snapshot( aDoc, aSymbols );

    SUSPENDED suspended( aLib );

    aEdit();

    std::set<KIID> added;

    for( const auto& [id, rec] : aDoc.symbols )
    {
        if( !before.count( id ) )
            added.insert( id );
    }

    for( const std::set<KIID>* set : { &aSymbols, static_cast<const std::set<KIID>*>( &added ) } )
    {
        for( const KIID& id : *set )
        {
            if( auto it = aDoc.symbols.find( id ); it != aDoc.symbols.end() )
                settleItems( *it->second.symbol );

            indexSymbol( aDoc, id );
        }
    }

    return changesSince( aDoc, snap, added );
}


// ---------------------------------------------------------------------------------------------
// Files

std::map<std::string, std::string> filesText( const LIBRARY_DOC& aLib )
{
    std::map<std::string, std::vector<LIB_SYMBOL*>> byFile;

    if( !aLib.folder )
        byFile[aLib.file];

    for( const auto& [id, rec] : aLib.symbols )
        byFile[aLib.folder ? rec.file : aLib.file].push_back( rec.symbol.get() );

    std::map<std::string, std::string> out;

    for( auto& [file, symbols] : byFile )
    {
        // Fields two people added at the same moment can share an ordinal, whose order KiCad's writer leaves open
        std::vector<std::unique_ptr<LIB_SYMBOL>> renumbered;

        for( LIB_SYMBOL*& symbol : symbols )
        {
            std::set<int>           seen;
            bool                    shared = false;
            std::vector<SCH_FIELD*> fields;
            symbol->GetFields( fields );

            for( SCH_FIELD* field : fields )
                shared = !seen.insert( field->GetOrdinal() ).second || shared;

            if( !shared )
                continue;

            auto copy = std::make_unique<LIB_SYMBOL>( *symbol );
            fields.clear();
            copy->GetFields( fields );
            std::erase_if( fields, []( SCH_FIELD* f ) { return f->IsMandatory(); } );
            std::sort( fields.begin(), fields.end(),
                       []( SCH_FIELD* a, SCH_FIELD* b )
                       {
                           if( a->GetOrdinal() != b->GetOrdinal() )
                               return a->GetOrdinal() < b->GetOrdinal();

                           return a->m_Uuid < b->m_Uuid;
                       } );

            int next = 42;

            for( SCH_FIELD* field : fields )
                field->SetOrdinal( next++, FIELD_T::USER );

            symbol = copy.get();
            renumbered.push_back( std::move( copy ) );
        }

        STRING_FORMATTER formatter;
        SCH_IO_KICAD_SEXPR_LIB_CACHE::FormatLibrary( symbols, formatter );
        std::string text = formatter.GetString();
        KICAD_FORMAT::Prettify( text );
        out[file] = text;
    }

    return out;
}


/// What a save names an item by: a field's ordinal is not in the file (a load numbers them in order)
std::string itemKey( const SCH_ITEM& aItem )
{
    std::string text = settledText( aItem );

    if( aItem.Type() == SCH_FIELD_T )
        text = text.substr( text.find( "(property" ) );

    return fingerprint( text );
}

} // namespace


/// The document's maps after its symbols' and items' KIIDs were set. False: two symbols have one KIID.
static bool rekey( LIBRARY_DOC& aLib )
{
    std::map<KIID, SYMBOL_REC> symbols;
    const size_t               count = aLib.symbols.size();

    for( auto& [id, rec] : aLib.symbols )
    {
        const KIID own = rec.symbol->m_Uuid;
        symbols[own] = std::move( rec );
    }

    aLib.symbols = std::move( symbols );
    aLib.owner.clear();

    for( auto& [id, rec] : aLib.symbols )
    {
        for( SCH_ITEM& item : rec.symbol->GetDrawItems() )
            aLib.owner[item.m_Uuid] = id;
    }

    return aLib.symbols.size() == count;
}


int SHAREDCOPPER::SymLibLoad( const std::string& aJson )
{
    g_error.clear();
    json in = json::parse( aJson, nullptr, false );

    if( !in.is_object() || !in.contains( "files" ) || !in["files"].is_object() )
    {
        g_error = "a library is {\"files\": {\"<name>\": text}}";
        return 0;
    }

    auto doc = std::make_unique<LIBRARY_DOC>();
    doc->folder = in.value( "folder", false );

    json files = in["files"];   // items() refers into it: it must outlive the loop

    if( !doc->folder && files.size() != 1 )
    {
        g_error = "a .kicad_sym library is one file";
        return 0;
    }

    std::map<wxString, KIID> names;

    try
    {
        for( const auto& [file, text] : files.items() )
        {
            if( !doc->folder )
                doc->file = file;

            STRING_LINE_READER        reader( text.get<std::string>(), wx( file ) );
            SCH_IO_KICAD_SEXPR_PARSER parser( &reader );
            LIB_SYMBOL_MAP            map;

            try
            {
                parser.ParseLib( map );
            }
            catch( const IO_ERROR& )
            {
                for( const auto& [name, symbol] : map )
                    delete symbol;

                throw;
            }

            std::string duplicate;

            for( const auto& [name, symbol] : map )
            {
                if( !names.emplace( name, symbol->m_Uuid ).second )
                    duplicate = utf8( name );

                doc->symbols[symbol->m_Uuid] = { std::unique_ptr<LIB_SYMBOL>( symbol ), doc->folder ? file : std::string() };
            }

            if( !parser.GetParseWarnings().empty() )
                THROW_IO_ERROR( parser.GetParseWarnings().front() );

            if( !duplicate.empty() )
                THROW_IO_ERROR( wx( "two of the library's files have a symbol named " + duplicate ) );
        }

        for( auto& [id, rec] : doc->symbols )
        {
            const wxString parent = rec.symbol->GetParentName();

            if( parent.IsEmpty() )
                continue;

            auto it = names.find( parent );

            if( it == names.end() )
                THROW_IO_ERROR( wx( utf8( rec.symbol->GetName() ) + " is derived from " + utf8( parent )
                                    + ", which isn't in the library" ) );

            rec.symbol->SetParent( doc->symbols.at( it->second ).symbol.get() );

            if( !rec.symbol->IsDerived() )
                THROW_IO_ERROR( wx( utf8( rec.symbol->GetName() ) + " is derived from itself" ) );
        }

        // A save's KIIDs
        if( in.contains( "ids" ) )
        {
            json ids = in["ids"];

            for( auto& [id, rec] : doc->symbols )
            {
                const std::string name = utf8( rec.symbol->GetName() );

                if( !ids.contains( name ) )
                    THROW_IO_ERROR( wx( "the save has no id for the symbol " + name ) );

                json&                                  mine = ids[name];
                std::map<std::string, std::vector<SCH_ITEM*>> byKey;

                for( SCH_ITEM& item : rec.symbol->GetDrawItems() )
                    byKey[itemKey( item )].push_back( &item );

                for( auto& [key, items] : byKey )
                {
                    json given = mine.at( "items" ).value( key, json::array() );

                    if( given.size() != items.size() )
                    {
                        THROW_IO_ERROR( wx( "the save has " + std::to_string( given.size() ) + " ids for "
                                            + std::to_string( items.size() ) + " of " + name + "'s items (" + key + ": "
                                            + itemText( *items.front() ) + ")" ) );
                    }

                    for( size_t i = 0; i < items.size(); ++i )
                        setKiid( *items[i], kiidOf( given[i].get<std::string>() ) );
                }

                for( SCH_ITEM& item : rec.symbol->GetDrawItems()[SCH_FIELD_T] )
                {
                    SCH_FIELD& field = static_cast<SCH_FIELD&>( item );

                    if( !field.IsMandatory() )
                        field.SetOrdinal( mine.at( "ordinals" ).at( kiidStr( field.m_Uuid ) ).get<int>(), FIELD_T::USER );
                }

                setKiid( *rec.symbol, kiidOf( mine.at( "id" ).get<std::string>() ) );
            }

        }

        if( !rekey( *doc ) )
            THROW_IO_ERROR( wxS( "two symbols of the save have the same id" ) );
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
    g_libs[handle] = std::move( doc );
    return handle;
}


int SHAREDCOPPER::SymLibLoadLike( int aLive, const std::string& aJson )
{
    LIBRARY_DOC* live = library( aLive );
    const int    handle = live ? SymLibLoad( aJson ) : 0;

    if( !handle )
        return 0;

    LIBRARY_DOC& doc = *library( handle );

    // What an item that changed is still known by, or ""
    auto place = []( const SCH_ITEM& aItem ) -> std::string
    {
        if( const SCH_FIELD* field = dynamic_cast<const SCH_FIELD*>( &aItem ) )
            return "field " + utf8( field->GetName( false ) );

        if( const SCH_PIN* pin = dynamic_cast<const SCH_PIN*>( &aItem ) )
            return "pin " + std::to_string( pin->GetUnit() ) + " " + std::to_string( pin->GetBodyStyle() ) + " "
                   + utf8( pin->GetNumber() );

        return "";
    };

    for( auto& [id, rec] : doc.symbols )
    {
        const KIID* same = byName( *live, rec.symbol->GetName() );

        if( !same )
            continue;

        LIB_SYMBOL&         was = *live->symbols.at( *same ).symbol;
        std::set<SCH_ITEM*> left;
        std::set<KIID>      taken;

        for( SCH_ITEM& item : rec.symbol->GetDrawItems() )
            left.insert( &item );

        for( const auto& key : { std::function<std::string( const SCH_ITEM& )>( itemKey ),
                                 std::function<std::string( const SCH_ITEM& )>( place ) } )
        {
            std::map<std::string, std::vector<KIID>> ids;

            for( SCH_ITEM& item : was.GetDrawItems() )
            {
                if( std::string k = key( item ); !k.empty() && !taken.count( item.m_Uuid ) )
                    ids[k].push_back( item.m_Uuid );
            }

            // (in the file's order: which of two equal items is which doesn't matter)
            for( SCH_ITEM& item : rec.symbol->GetDrawItems() )
            {
                if( !left.count( &item ) )
                    continue;

                auto it = ids.find( key( item ) );

                if( it == ids.end() || it->second.empty() )
                    continue;

                setKiid( item, it->second.front() );
                taken.insert( it->second.front() );
                it->second.erase( it->second.begin() );
                left.erase( &item );
            }
        }

        // A file has only the order of the user's fields: the document's numbers, where they give that order
        std::vector<SCH_FIELD*> fields;
        std::vector<int>        ordinals;
        rec.symbol->GetFields( fields );
        std::erase_if( fields, []( SCH_FIELD* f ) { return f->IsMandatory(); } );

        for( SCH_FIELD* field : fields )
        {
            const SCH_FIELD* old = dynamic_cast<const SCH_FIELD*>( itemIn( was, field->m_Uuid ) );
            const int        last = ordinals.empty() ? 41 : ordinals.back();
            ordinals.push_back( old ? old->GetOrdinal() : last + 1 );
        }

        if( std::adjacent_find( ordinals.begin(), ordinals.end(), std::greater_equal<int>() ) == ordinals.end() )
        {
            for( size_t i = 0; i < fields.size(); ++i )
                fields[i]->SetOrdinal( ordinals[i], FIELD_T::USER );
        }

        setKiid( *rec.symbol, *same );
    }

    rekey( doc );
    return handle;
}


std::string SHAREDCOPPER::SymLibError()
{
    return g_error;
}


bool SHAREDCOPPER::SymLibOpen( int aLib )
{
    return library( aLib ) != nullptr;
}


void SHAREDCOPPER::SymLibFree( int aLib )
{
    SymPinTableForget( aLib );
    SymViewerFreeAllOf( aLib );
    g_libs.erase( aLib );
}


std::string SHAREDCOPPER::SymLibSave( int aLib )
{
    LIBRARY_DOC* doc = library( aLib );

    if( !doc )
        return "{}";

    json ids = json::object();

    for( const auto& [id, rec] : doc->symbols )
    {
        std::map<std::string, std::vector<std::string>> items;
        json                                            ordinals = json::object();

        for( SCH_ITEM& item : rec.symbol->GetDrawItems() )
        {
            items[itemKey( item )].push_back( kiidStr( item.m_Uuid ) );

            if( item.Type() == SCH_FIELD_T && !static_cast<SCH_FIELD&>( item ).IsMandatory() )
                ordinals[kiidStr( item.m_Uuid )] = static_cast<SCH_FIELD&>( item ).GetOrdinal();
        }

        for( auto& [key, list] : items )
            std::sort( list.begin(), list.end() );

        ids[utf8( rec.symbol->GetName() )] = { { "id", kiidStr( id ) }, { "items", items }, { "ordinals", ordinals } };
    }

    json out = { { "files", filesText( *doc ) }, { "ids", ids } };

    if( doc->folder )
        out["folder"] = true;

    return out.dump();
}


std::string SHAREDCOPPER::SymLibExport( int aLib, const std::string& aTarget, bool aForce )
{
    LIBRARY_DOC* doc = library( aLib );

    if( !doc )
        return errorJson( "no such library" );

    json out = { { "ok", true }, { "lossy", false }, { "entries", json::array() } };

    if( aTarget.empty() )
    {
        out["files"] = filesText( *doc );
        return out.dump();
    }

    const DOWNGRADE_TARGET* target = FindDowngradeTarget( wx( aTarget ) );

    if( !target )
        return errorJson( "unknown target '" + aTarget + "'; valid: " + utf8( DowngradeTargetNames() ) );

    // EESCHEMA_JOBS_HANDLER::JobSymDowngrade(), on a copy of its own
    int copy = SymLibLoad( SymLibSave( aLib ) );

    if( !copy )
        return errorJson( SymLibError() );

    LIBRARY_DOC*         lib = library( copy );
    COMPATIBILITY_REPORT report;

    for( const auto& [id, rec] : lib->symbols )
        report.Merge( ClassifyLibSymbolForDowngrade( rec.symbol.get(), *target ) );

    for( const COMPAT_ENTRY& e : report.Entries() )
    {
        const char* bucket = e.m_bucket == DOWNGRADE_BUCKET::KEEP    ? "keep"
                             : e.m_bucket == DOWNGRADE_BUCKET::LOWER ? "lower"
                             : e.m_bucket == DOWNGRADE_BUCKET::DROP  ? "drop"
                                                                     : "block";
        out["entries"].push_back( { { "bucket", bucket },
                                    { "feature", utf8( e.m_feature ) },
                                    { "detail", utf8( e.m_detail ) },
                                    { "count", e.m_count } } );
    }

    out["lossy"] = report.IsLossy();

    if( report.IsBlocked() || ( report.IsLossy() && !aForce ) )
    {
        out["ok"] = false;
        out["error"] = "the library uses features " + utf8( target->m_name ) + " doesn't have";
        SymLibFree( copy );
        return out.dump();
    }

    try
    {
        std::map<std::string, std::vector<LIB_SYMBOL*>> byFile;

        if( !lib->folder )
            byFile[lib->file];

        for( const auto& [id, rec] : lib->symbols )
        {
            DowngradeLibSymbolInPlace( rec.symbol.get(), *target );
            byFile[lib->folder ? rec.file : lib->file].push_back( rec.symbol.get() );
        }

        json files = json::object();

        for( auto& [file, symbols] : byFile )
        {
            std::sort( symbols.begin(), symbols.end(),
                       []( const LIB_SYMBOL* a, const LIB_SYMBOL* b )
                       {
                           if( a->GetInheritanceDepth() != b->GetInheritanceDepth() )
                               return a->GetInheritanceDepth() < b->GetInheritanceDepth();

                           return a->GetName() < b->GetName();
                       } );

            wxString path = wxFileName::CreateTempFileName( wxS( "sharedcopper-library" ) );
            SaveSymbolLibraryForTarget( symbols, path, *target );

            wxFFile     in( path, wxS( "rb" ) );
            std::string text;

            if( in.IsOpened() )
            {
                text.resize( (size_t) in.Length() );
                text.resize( in.Read( text.data(), text.size() ) );
                in.Close();
            }

            wxRemoveFile( path );

            if( text.empty() )
                THROW_IO_ERROR( wxS( "KiCad wrote no file" ) );

            files[file] = text;
        }

        out["files"] = files;
    }
    catch( const IO_ERROR& e )
    {
        out["ok"] = false;
        out["error"] = utf8( e.What() );
    }

    SymLibFree( copy );
    return out.dump();
}


std::string SHAREDCOPPER::SymLibStateOf( int aLib, const std::string& aKiid )
{
    LIBRARY_DOC* doc = library( aLib );

    if( !doc || !isKiid( aKiid ) )
        return "null";

    const KIID id = kiidOf( aKiid );

    if( auto it = doc->symbols.find( id ); it != doc->symbols.end() )
    {
        SYMBOL_SNAP snap = snapOf( it->second );
        return json{ { "kiid", aKiid },
                     { "type", "LIB_SYMBOL" },
                     { "parent", "" },
                     { "state", encode( snap.state ) },
                     { "fp", fingerprint( snap.state ) },
                     { "files", filesOf( snap ) } }
                .dump();
    }

    KIID      symbol;
    SCH_ITEM* item = locate( *doc, id, &symbol );

    if( !item )
        return "null";

    std::string text = itemText( *item );
    return json{ { "kiid", aKiid },
                 { "type", utf8( item->GetClass() ) },
                 { "parent", kiidStr( symbol ) },
                 { "state", encode( text ) },
                 { "fp", fingerprint( text ) } }
            .dump();
}


std::string SHAREDCOPPER::SymLibFingerprints( int aLib )
{
    LIBRARY_DOC* doc = library( aLib );
    json         out = json::object();

    if( !doc )
        return "{}";

    for( const auto& [id, rec] : doc->symbols )
    {
        SYMBOL_SNAP snap = snapOf( rec );
        std::string text = snap.state;

        for( const auto& [itemId, item] : snap.items )
            text += "\n" + kiidStr( itemId ) + " " + item.second;

        out[kiidStr( id )] = fingerprint( text );
    }

    return out.dump();
}


std::string SHAREDCOPPER::SymLibFidelity( int aLib )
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

    for( const auto& [id, rec] : doc->symbols )
    {
        const std::string text = symbolText( rec );

        check( id, "LIB_SYMBOL", text,
               [&]()
               {
                   SYMBOL_STATE state = parseSymbolState( text );
                   return SYMBOL_STATE_HEAD
                          + json( { { "file", state.file },
                                    { "parent", state.parent },
                                    { "symbol", shellText( *state.shell ) } } )
                                    .dump()
                          + ")";
               } );

        for( SCH_ITEM& item : rec.symbol->GetDrawItems() )
        {
            // (an arc's text settles after a round: settledText())
            const std::string own = settledText( item );
            check( item.m_Uuid, utf8( item.GetClass() ), own, [&]() { return itemText( *parseItem( own ) ); } );
        }
    }

    return json{ { "ok", differ.empty() }, { "items", items }, { "differ", differ } }.dump();
}


std::string SHAREDCOPPER::SymLibItems( int aLib )
{
    LIBRARY_DOC* doc = library( aLib );
    json         out = json::array();

    if( !doc )
        return "[]";

    for( const auto& [id, rec] : doc->symbols )
    {
        out.push_back( { { "kiid", kiidStr( id ) },
                         { "class", "LIB_SYMBOL" },
                         { "parent", "" },
                         { "ref", utf8( rec.symbol->GetName() ) } } );
    }

    for( const auto& [id, rec] : doc->symbols )
    {
        std::map<KIID, SCH_ITEM*> items;

        for( SCH_ITEM& item : rec.symbol->GetDrawItems() )
            items[item.m_Uuid] = &item;

        for( const auto& [itemId, item] : items )
        {
            json row = { { "kiid", kiidStr( itemId ) },
                         { "class", utf8( item->GetClass() ) },
                         { "parent", kiidStr( id ) } };

            if( const SCH_PIN* pin = dynamic_cast<const SCH_PIN*>( item ) )
                row["ref"] = utf8( pin->GetNumber() );
            else if( const SCH_FIELD* field = dynamic_cast<const SCH_FIELD*>( item ) )
                row["ref"] = utf8( field->GetName( false ) );

            out.push_back( row );
        }
    }

    return out.dump();
}


std::string SHAREDCOPPER::SymLibSymbols( int aLib )
{
    LIBRARY_DOC* doc = library( aLib );
    json         out = json::array();

    if( !doc )
        return "[]";

    for( const auto& [id, rec] : doc->symbols )
    {
        LIB_SYMBOL& s = *rec.symbol;
        LIB_SYMBOL* parent = parentOf( s );
        LIB_SYMBOL* root = s.GetRootSymbol().get();
        json        units = json::array(), styles = json::array();

        for( int u = 1; u <= s.GetUnitCount(); ++u )
            units.push_back( utf8( s.GetUnitDisplayName( u, true ) ) );

        for( int b = 1; b <= s.GetBodyStyleCount(); ++b )
            styles.push_back( utf8( s.GetBodyStyleDescription( b, true ) ) );

        out.push_back( { { "kiid", kiidStr( id ) },
                         { "name", utf8( UnescapeString( s.GetName() ) ) },
                         { "parent", parent ? kiidStr( parent->m_Uuid ) : std::string() },
                         { "description", utf8( s.GetDescription() ) },
                         { "keywords", utf8( s.GetKeyWords() ) },
                         { "units", s.GetUnitCount() },
                         { "unitNames", units },
                         { "bodyStyles", s.GetBodyStyleCount() },
                         { "bodyStyleNames", styles },
                         { "power", s.IsPower() },
                         { "pins", (int) ( root ? root : &s )->GetGraphicalPins( 0, 0 ).size() } } );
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


LIB_SYMBOL* SHAREDCOPPER::SymLibSymbol( int aLib, const KIID& aKiid )
{
    LIBRARY_DOC* doc = library( aLib );

    if( !doc )
        return nullptr;

    auto it = doc->symbols.find( aKiid );
    return it == doc->symbols.end() ? nullptr : it->second.symbol.get();
}


std::vector<LIB_SYMBOL*> SHAREDCOPPER::SymLibAll( int aLib )
{
    std::vector<LIB_SYMBOL*> out;

    if( LIBRARY_DOC* doc = library( aLib ) )
    {
        for( const auto& [id, rec] : doc->symbols )
            out.push_back( rec.symbol.get() );
    }

    std::sort( out.begin(), out.end(),
               []( const LIB_SYMBOL* a, const LIB_SYMBOL* b ) { return a->GetName() < b->GetName(); } );
    return out;
}


json SHAREDCOPPER::SymLibCapture( int aLib, const std::set<KIID>& aSymbols, const std::function<void()>& aEdit )
{
    LIBRARY_DOC* doc = library( aLib );
    return doc ? capture( aLib, *doc, aSymbols, aEdit ) : json::array();
}


std::string SHAREDCOPPER::SymLibNameError( int aLib, const wxString& aName, const KIID& aSelf )
{
    LIBRARY_DOC* doc = library( aLib );

    if( !doc )
        return "no such library";

    if( aName.IsEmpty() )
        return "A symbol needs a name";

    const KIID* other = byName( *doc, aName );

    if( other && *other != aSelf )
        return "This library already has a symbol named " + utf8( UnescapeString( aName ) );

    return "";
}


void SHAREDCOPPER::SymLibRename( int aLib, const KIID& aKiid, const wxString& aName )
{
    LIBRARY_DOC*   doc = library( aLib );
    SYMBOL_REC&    rec = doc->symbols.at( aKiid );
    const wxString old = rec.symbol->GetName();
    rec.symbol->SetName( aName );

    if( rec.symbol->GetValueField().GetText() == old )
        rec.symbol->GetValueField().SetText( aName );

    // In a folder, KiCad gives a renamed symbol a file of its own
    if( doc->folder && aName != old )
        rec.file = ownFile( aName );

    for( auto& [other, otherRec] : doc->symbols )
    {
        if( LIB_SYMBOL* parent = parentOf( *otherRec.symbol ) )
            otherRec.symbol->SetParentName( parent->GetName() );
    }
}


std::vector<std::pair<KIID, wxString>> SHAREDCOPPER::SymLibParentsFor( int aLib, const KIID& aKiid )
{
    std::vector<std::pair<KIID, wxString>> out;
    LIBRARY_DOC*                           doc = library( aLib );

    if( !doc )
        return out;

    std::set<KIID> taken = { aKiid };

    for( const KIID& id : derivedFrom( *doc, aKiid ) )
        taken.insert( id );

    for( const auto& [id, rec] : doc->symbols )
    {
        if( !taken.count( id ) )
            out.emplace_back( id, rec.symbol->GetName() );
    }

    std::sort( out.begin(), out.end(),
               []( const auto& a, const auto& b ) { return StrNumCmp( a.second, b.second, CMP_T::IGNORE_CASE ) < 0; } );
    return out;
}


struct SHAREDCOPPER::SYM_LIB_EDIT::BEFORE
{
    SNAPSHOT snap;
};


SHAREDCOPPER::SYM_LIB_EDIT::SYM_LIB_EDIT( int aLib, const KIID& aSymbol, bool aDerived ) :
        m_before( std::make_unique<BEFORE>() ),
        m_lib( aLib )
{
    if( LIBRARY_DOC* doc = library( aLib ) )
    {
        std::set<KIID> symbols = { aSymbol };

        if( aDerived )
        {
            for( const KIID& id : derivedFrom( *doc, aSymbol ) )
                symbols.insert( id );
        }

        m_before->snap = snapshot( *doc, symbols );
    }
}


SHAREDCOPPER::SYM_LIB_EDIT::~SYM_LIB_EDIT()
{
}


json SHAREDCOPPER::SYM_LIB_EDIT::Finish()
{
    LIBRARY_DOC* doc = library( m_lib );

    if( !doc )
        return json::array();

    SUSPENDED suspended( m_lib );

    for( const auto& [id, snap] : m_before->snap )
    {
        if( auto it = doc->symbols.find( id ); it != doc->symbols.end() )
            settleItems( *it->second.symbol );

        indexSymbol( *doc, id );
    }

    return changesSince( *doc, m_before->snap, {} );
}


std::string SHAREDCOPPER::SymLibApply( int aLib, const std::string& aOpsJson, bool aCapture )
{
    LIBRARY_DOC* doc = library( aLib );

    if( !doc )
        return errorJson( "no such library" );

    json ops = json::parse( aOpsJson, nullptr, false );

    if( !ops.is_array() )
        return errorJson( "ops must be a JSON array" );

    struct PREPARED
    {
        std::string                                     kind;
        KIID                                            id;
        bool                                            isSymbol = false;
        KIID                                            owner;    ///< an item's symbol
        SYMBOL_STATE                                    state;    ///< a symbol's
        std::map<KIID, std::unique_ptr<SCH_ITEM>>       items;    ///< an added symbol's
        std::unique_ptr<SCH_ITEM>                       item;
        std::set<std::string>                           symbolProps;
        std::vector<wxString>                           props;
    };

    std::vector<PREPARED> prepared;

    // The symbols as the group leaves them, for the checks: name and parent
    std::map<KIID, std::pair<wxString, KIID>> after;
    std::set<KIID>                            derived;    // those with a parent
    std::set<KIID>                            touched, newItems, goneItems;

    for( const auto& [id, rec] : doc->symbols )
    {
        LIB_SYMBOL* parent = parentOf( *rec.symbol );
        after[id] = { rec.symbol->GetName(), parent ? parent->m_Uuid : id };

        if( parent )
            derived.insert( id );
    }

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

        const bool        haveSymbol = doc->symbols.count( p.id );
        SCH_ITEM*         existing = locate( *doc, p.id, &p.owner );
        const std::string text = SHAREDCOPPER::Base64Decode( op.value( "state", "" ) );

        if( p.kind == "add" && ( haveSymbol || existing || newItems.count( p.id ) ) )
            return errorJson( "add: an item with KIID " + kiid + " already exists", i );

        if( p.kind != "add" && !haveSymbol && !existing )
            return errorJson( p.kind + ": no item with KIID " + kiid + " (deleted?)", i );

        p.isSymbol = p.kind == "add" ? text.starts_with( SYMBOL_STATE_HEAD ) : haveSymbol;

        for( const json& name : op.value( "props", json::array() ) )
        {
            if( name.is_string() )
                p.symbolProps.insert( name.get<std::string>() );
        }

        p.props = propNames( op.value( "props", json::array() ) );

        if( p.kind == "props" && p.props.empty() )
            return errorJson( "props: no property names", i );

        try
        {
            if( p.isSymbol && p.kind != "remove" )
            {
                p.state = parseSymbolState( text );

                if( p.kind == "add" )
                {
                    json files = op.value( "files", json::object() );
                    newItems.insert( p.id );

                    for( const auto& [id, state] : files.items() )
                    {
                        if( !isKiid( id ) || !state.is_string() )
                            return errorJson( "add: a symbol's items are {\"<KIID>\": state}", i );

                        const KIID itemId = kiidOf( id );

                        if( locate( *doc, itemId, nullptr ) || doc->symbols.count( itemId ) || !newItems.insert( itemId ).second )
                            return errorJson( "add: an item with KIID " + id + " already exists", i );

                        p.items[itemId] = parseItem( SHAREDCOPPER::Base64Decode( state.get<std::string>() ) );
                    }

                    // Each of KiCad's own fields once: one left out would get a KIID of its own in every copy
                    std::multiset<int> own, given;

                    for( const SCH_ITEM& item : p.state.shell->GetDrawItems()[SCH_FIELD_T] )
                        own.insert( (int) static_cast<const SCH_FIELD&>( item ).GetId() );

                    for( const auto& [id, item] : p.items )
                    {
                        const SCH_FIELD* field = dynamic_cast<const SCH_FIELD*>( item.get() );

                        if( field && field->IsMandatory() )
                            given.insert( (int) field->GetId() );
                    }

                    if( own != given )
                        return errorJson( "add: a symbol comes with exactly one of each of KiCad's own fields", i );
                }

                auto& [name, parent] = after[p.id];

                if( p.kind != "props" || p.symbolProps.count( "name" ) )
                    name = p.state.shell->GetName();

                if( p.kind != "props" || p.symbolProps.count( PROP_PARENT ) )
                {
                    parent = p.state.parent.empty() ? p.id : kiidOf( p.state.parent );

                    if( p.state.parent.empty() )
                        derived.erase( p.id );
                    else
                        derived.insert( p.id );
                }
            }
            else if( !p.isSymbol && p.kind != "remove" )
            {
                p.item = parseItem( text );

                if( p.kind == "add" )
                {
                    const std::string parent = op.value( "parent", "" );

                    if( !isKiid( parent ) )
                        return errorJson( "add: an item's parent is its symbol's KIID", i );

                    p.owner = kiidOf( parent );
                    newItems.insert( p.id );
                }
                else if( p.kind == "props" && p.item->Type() != existing->Type() )
                {
                    return errorJson( "props: state is of another type", i );
                }

                // A mandatory field is always there: it is changed, never added or replaced by something else
                const SCH_FIELD* field = dynamic_cast<const SCH_FIELD*>( p.item.get() );
                const SCH_FIELD* old = dynamic_cast<const SCH_FIELD*>( existing );
                const bool       mandatory = field && field->IsMandatory();

                if( ( mandatory && ( !old || old->GetId() != field->GetId() ) ) || ( old && old->IsMandatory() && !mandatory ) )
                    return errorJson( p.kind + ": every symbol has exactly one of each of KiCad's own fields", i );
            }
            else if( !p.isSymbol )
            {
                const SCH_FIELD* field = dynamic_cast<const SCH_FIELD*>( existing );

                if( field && field->IsMandatory() )
                    return errorJson( "remove: every symbol has a " + utf8( field->GetName( false ) ) + " field", i );

                goneItems.insert( p.id );
            }
        }
        catch( const IO_ERROR& e )
        {
            return errorJson( p.kind + ": " + utf8( e.What() ), i );
        }

        touched.insert( p.isSymbol ? p.id : p.owner );

        if( p.isSymbol )
        {
            // Its derived symbols go with it, or change what they have with its units
            for( const KIID& id : derivedFrom( *doc, p.id ) )
                touched.insert( id );
        }

        prepared.push_back( std::move( p ) );
    }

    // ---- The library the group would leave

    for( const PREPARED& p : prepared )
    {
        if( p.isSymbol && p.kind == "remove" )
        {
            after.erase( p.id );

            for( const KIID& id : derivedFrom( *doc, p.id ) )
                after.erase( id );
        }
    }

    std::map<wxString, KIID> names;

    for( const auto& [id, symbol] : after )
    {
        const auto& [name, parent] = symbol;

        if( name.IsEmpty() )
            return errorJson( "a symbol must have a name" );

        if( !names.emplace( name, id ).second )
            return errorJson( "the library already has a symbol named " + utf8( UnescapeString( name ) ) );

        std::set<KIID> seen = { id };

        for( KIID at = id; derived.count( at ); )
        {
            KIID up = after.at( at ).second;

            if( !after.count( up ) )
                return errorJson( utf8( UnescapeString( name ) ) + "'s parent symbol isn't in the library (deleted?)" );

            if( !seen.insert( up ).second )
                return errorJson( utf8( UnescapeString( name ) ) + " would be derived from itself" );

            at = up;
        }
    }

    // Field names, which the file tells fields apart by
    std::map<KIID, std::map<KIID, wxString>> fields;

    for( const auto& [id, rec] : doc->symbols )
    {
        if( !touched.count( id ) )
            continue;

        for( SCH_ITEM& item : rec.symbol->GetDrawItems()[SCH_FIELD_T] )
        {
            if( !goneItems.count( item.m_Uuid ) )
                fields[id][item.m_Uuid] = static_cast<SCH_FIELD&>( item ).GetName( false );
        }
    }

    for( const PREPARED& p : prepared )
    {
        if( !p.isSymbol && p.kind != "remove" && !after.count( p.owner ) )
            return errorJson( p.kind + ": the item's symbol isn't in the library (deleted?)" );

        if( const SCH_FIELD* field = dynamic_cast<const SCH_FIELD*>( p.item.get() ) )
        {
            // (a field's name is not one of KiCad's properties: "props" never changes it)
            if( p.kind != "props" )
                fields[p.owner][p.id] = field->GetName( false );
        }

        for( const auto& [id, item] : p.items )
        {
            if( const SCH_FIELD* own = dynamic_cast<const SCH_FIELD*>( item.get() ) )
                fields[p.id][id] = own->GetName( false );
        }
    }

    for( const auto& [id, byId] : fields )
    {
        std::set<wxString> seen;

        for( const auto& [fieldId, name] : byId )
        {
            // Properties of the symbol itself, which its file keeps as fields
            if( name == wxS( "ki_keywords" ) || name == wxS( "ki_description" ) || name == wxS( "ki_fp_filters" )
                || name == wxS( "ki_locked" ) )
            {
                return errorJson( utf8( name ) + " is a name KiCad keeps for itself" );
            }

            if( name.IsEmpty() || !seen.insert( name ).second )
                return errorJson( name.IsEmpty() ? std::string( "a field must have a name" )
                                                 : "the symbol already has a field named " + utf8( name ) );
        }
    }

    // ---- Apply: symbols first (an item's may be new), then items, then what goes

    json captured = capture( aLib, *doc, touched,
            [&]()
            {
                for( PREPARED& p : prepared )
                {
                    if( !p.isSymbol || p.kind != "add" )
                        continue;

                    SYMBOL_REC& rec = doc->symbols[p.id];
                    rec.symbol = std::move( p.state.shell );
                    rec.file = p.state.file;
                    setKiid( *rec.symbol, p.id );
                }

                for( PREPARED& p : prepared )
                {
                    if( !p.isSymbol || p.kind == "remove" )
                        continue;

                    SYMBOL_REC& rec = doc->symbols.at( p.id );
                    const bool  all = p.kind != "props";

                    if( p.kind != "add" )
                    {
                        // (the flags of a derived symbol are its parent's: its state has none)
                        for( const SYMBOL_PROP& prop : symbolProps() )
                        {
                            if( all ? prop.derived || p.state.parent.empty() : p.symbolProps.count( prop.name ) > 0 )
                                prop.copy( *rec.symbol, *p.state.shell );
                        }

                        if( all || p.symbolProps.count( PROP_FILE ) )
                            rec.file = p.state.file;
                    }

                    if( all || p.symbolProps.count( PROP_PARENT ) )
                    {
                        rec.symbol->SetParent();
                        rec.symbol->SetParentName( wxEmptyString );

                        if( !p.state.parent.empty() )
                            rec.symbol->SetParent( doc->symbols.at( kiidOf( p.state.parent ) ).symbol.get() );
                    }

                    for( auto& [id, item] : p.items )
                        placeItem( *rec.symbol, std::move( item ), id );
                }

                for( PREPARED& p : prepared )
                {
                    if( p.isSymbol )
                        continue;

                    // (its symbol may have gone with a parent that this group removes: checked above)
                    LIB_SYMBOL& symbol = *doc->symbols.at( p.owner ).symbol;
                    SCH_ITEM*   existing = itemIn( symbol, p.id );

                    if( p.kind == "remove" )
                    {
                        if( existing )
                            symbol.RemoveDrawItem( existing );
                    }
                    else if( p.kind == "props" && existing )
                    {
                        std::unique_ptr<SCH_ITEM> merged( static_cast<SCH_ITEM*>( existing->Clone() ) );
                        merged->SetParent( &symbol );
                        p.item->SetParent( &symbol );
                        applyProps( merged.get(), p.item.get(), p.props );
                        placeItem( symbol, std::move( merged ), p.id );
                    }
                    else
                    {
                        placeItem( symbol, std::move( p.item ), p.id );
                    }
                }

                for( PREPARED& p : prepared )
                {
                    if( p.isSymbol && p.kind == "remove" )
                        removeSymbol( *doc, p.id );
                }

                // A parent's new name in what is derived from it, and what a unit, a body style or a new parent
                // leaves nowhere to be
                for( auto& [id, rec] : doc->symbols )
                {
                    if( LIB_SYMBOL* parent = parentOf( *rec.symbol ) )
                        rec.symbol->SetParentName( parent->GetName() );

                    if( touched.count( id ) )
                        pruneItems( *rec.symbol );
                }
            } );

    return json{ { "ok", true }, { "ops", aCapture ? captured : json::array() } }.dump();
}


std::string SHAREDCOPPER::SymLibEdit( int aLib, const std::string& aJson )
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

    wxString name = EscapeString( wx( in.is_object() ? in.value( "name", "" ) : "" ).Trim().Trim( false ), CTX_LIBID );

    if( op == "new" )
    {
        const std::string parentId = in.value( "parent", "" );
        LIB_SYMBOL*       parent = isKiid( parentId ) ? SymLibSymbol( aLib, kiidOf( parentId ) ) : nullptr;

        if( std::string err = SymLibNameError( aLib, name, niluuid ); !err.empty() )
            return errorJson( err );

        if( !parentId.empty() && !parent )
            return errorJson( "The symbol to derive from isn't in this library" );

        // DIALOG_LIB_NEW_SYMBOL's defaults
        NEW_SYMBOL_PROPERTIES props;
        props.name = name;
        props.reference = wx( in.value( "reference", "U" ) );
        props.unitCount = 1;
        props.pinNameInside = true;
        props.pinTextPosition = schIUScale.MilsToIU( DEFAULT_PIN_NAME_OFFSET );
        props.powerSymbol = false;
        props.showPinNumber = true;
        props.showPinName = true;
        props.unitsInterchangeable = true;
        props.includeInBom = true;
        props.includeOnBoard = true;
        props.alternateBodyStyle = false;
        props.keepFootprint = false;
        props.keepDatasheet = false;
        props.transferUserFields = false;
        props.keepContentUserFields = false;

        std::unique_ptr<LIB_SYMBOL> symbol = LIB_SYMBOL_LIBRARY_MANAGER::CreateSymbol( props, parent );
        const KIID                  id;
        setKiid( *symbol, id );

        // (a derived symbol's fields are copies of its parent's, KIIDs and all)
        for( SCH_ITEM& item : symbol->GetDrawItems() )
            setKiid( item, KIID() );

        return done( capture( aLib, *doc, {},
                              [&]()
                              {
                                  doc->symbols[id] = { std::move( symbol ), doc->folder ? ownFile( name ) : std::string() };
                              } ),
                     &id );
    }

    // SYMBOL_EDIT_FRAME::ensureUniqueName()
    auto uniqueName = [&]( const wxString& aName )
    {
        wxString unique = aName;

        for( int i = 1; byName( *doc, unique ); ++i )
            unique.Printf( "%s_%d", aName, i );

        return unique;
    };

    if( op == "paste" )
    {
        // SYMBOL_EDIT_FRAME::DuplicateSymbol( true )
        std::vector<std::unique_ptr<LIB_SYMBOL>> pasted;
        std::string                              text = in.value( "text", "" );

        try
        {
            for( LIB_SYMBOL* symbol : SCH_IO_KICAD_SEXPR::ParseLibSymbols( text, "Clipboard" ) )
                pasted.emplace_back( symbol );
        }
        catch( const IO_ERROR& )
        {
            pasted.clear();
        }

        // (A derived symbol is copied with its parent's pins and graphics, not without)
        std::erase_if( pasted, []( const auto& aSymbol ) { return aSymbol->IsDerived() || !aSymbol->GetParentName().IsEmpty(); } );

        if( pasted.empty() )
            return errorJson( "There's no symbol on the clipboard" );

        const KIID first;
        const json ops = capture( aLib, *doc, {},
                                  [&]()
                                  {
                                      for( std::unique_ptr<LIB_SYMBOL>& symbol : pasted )
                                      {
                                          const wxString own = uniqueName( symbol->GetName() );
                                          const KIID     id = symbol == pasted.front() ? first : KIID();

                                          symbol->SetName( own );
                                          setKiid( *symbol, id );

                                          for( SCH_ITEM& item : symbol->GetDrawItems() )
                                              setKiid( item, KIID() );

                                          doc->symbols[id] = { std::move( symbol ),
                                                               doc->folder ? ownFile( own ) : std::string() };
                                      }
                                  } );
        return done( ops, &first );
    }

    const std::string kiid = in.is_object() ? in.value( "kiid", "" ) : "";

    if( !isKiid( kiid ) || !SymLibSymbol( aLib, kiidOf( kiid ) ) )
        return errorJson( "That symbol isn't in this library anymore" );

    const KIID  id = kiidOf( kiid );
    SYMBOL_REC& rec = doc->symbols.at( id );

    if( op == "duplicate" )
    {
        const wxString              unique = uniqueName( rec.symbol->GetName() );
        std::unique_ptr<LIB_SYMBOL> copy( rec.symbol->Duplicate() );
        copy->SetName( unique );
        const KIID newId = copy->m_Uuid;

        return done( capture( aLib, *doc, {},
                              [&]()
                              {
                                  doc->symbols[newId] = { std::move( copy ), doc->folder ? ownFile( unique ) : std::string() };
                              } ),
                     &newId );
    }

    if( op == "copy" )
    {
        // SYMBOL_EDIT_FRAME::CopySymbolToClipboard()
        STRING_FORMATTER formatter;
        SCH_IO_KICAD_SEXPR::FormatLibSymbol( rec.symbol->Flatten().get(), formatter );
        std::string text = formatter.GetString();
        KICAD_FORMAT::Prettify( text, KICAD_FORMAT::FORMAT_MODE::COMPACT_TEXT_PROPERTIES );
        return json{ { "ok", true }, { "ops", json::array() }, { "text", text } }.dump();
    }

    if( op == "rename" )
    {
        if( std::string err = SymLibNameError( aLib, name, id ); !err.empty() )
            return errorJson( err );

        std::set<KIID> symbols = { id };

        for( const KIID& other : derivedFrom( *doc, id ) )
            symbols.insert( other );

        return done( capture( aLib, *doc, symbols, [&]() { SymLibRename( aLib, id, name ); } ), &id );
    }

    if( op == "delete" )
    {
        std::set<KIID> symbols = { id };

        for( const KIID& other : derivedFrom( *doc, id ) )
            symbols.insert( other );

        return done( capture( aLib, *doc, symbols, [&]() { removeSymbol( *doc, id ); } ), nullptr );
    }

    return errorJson( "op: new, duplicate, rename, delete, copy or paste" );
}
