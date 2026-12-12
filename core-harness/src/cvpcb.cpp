/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: Assign Footprints, CvPcb's model without its frame (cvpcb.h).
 */

#include "cvpcb.h"
#include "project_libs.h"
#include "sch_netlist.h"

#include <cvpcb_filter.h>
#include <footprint.h>
#include <footprint_filter.h>
#include <footprint_info.h>
#include <lib_id.h>
#include <netlist_reader/pcb_netlist.h>
#include <pad.h>
#include <pcb_io/kicad_sexpr/pcb_io_kicad_sexpr.h>
#include <project.h>
#include <project/project_file.h>
#include <richio.h>
#include <string_utils.h>

#include <wx/intl.h>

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

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


wxString wx( const std::string& aStr )
{
    return wxString::FromUTF8( aStr );
}


json errorReply( const std::string& aWhy )
{
    return { { "ok", false }, { "error", aWhy } };
}


/// A footprint as FOOTPRINT_INFO_IMPL::load() describes it, from cached fields (KiCad's
/// fp-info-cache did the same before KiCad 10 loaded every footprint through its adapter).
class CACHED_FOOTPRINT_INFO : public FOOTPRINT_INFO
{
public:
    CACHED_FOOTPRINT_INFO( FOOTPRINT_LIST* aOwner, const wxString& aNickname, const wxString& aName,
                           const wxString& aDoc, const wxString& aKeywords, unsigned aNumberedPadCount )
    {
        m_owner = aOwner;
        m_nickname = aNickname;
        m_fpname = aName;
        m_doc = aDoc;
        m_keywords = aKeywords;
        m_num = 0;
        m_numbered_pad_count = aNumberedPadCount;
        m_loaded = true;
    }
};


/// FOOTPRINT_LIST over cached footprint info (no adapter: nothing is loaded lazily).
class CACHED_FOOTPRINT_LIST : public FOOTPRINT_LIST
{
public:
    void Clear() override { m_list.clear(); }

    bool ReadFootprintFiles( FOOTPRINT_LIBRARY_ADAPTER*, const wxString*, PROGRESS_REPORTER* ) override
    {
        return false;
    }

    void Add( const wxString& aNickname, const wxString& aName, const wxString& aDoc, const wxString& aKeywords,
              unsigned aPads )
    {
        m_list.push_back( std::make_unique<CACHED_FOOTPRINT_INFO>( this, aNickname, aName, aDoc, aKeywords, aPads ) );
    }

    /// FOOTPRINT_LIST_IMPL::loadFootprints()'s order
    void Sort()
    {
        std::sort( m_list.begin(), m_list.end(),
                   []( const std::unique_ptr<FOOTPRINT_INFO>& a, const std::unique_ptr<FOOTPRINT_INFO>& b )
                   {
                       return *a < *b;
                   } );
    }
};


struct OFFICIAL_ROW
{
    wxString nickname, name, doc, keywords;
    unsigned pads;
};

/// The official libraries' footprint info (CvpcbSetFootprintInfo()).
std::vector<OFFICIAL_ROW> g_official;


/// CvPcb's state for one schematic: its netlist and footprint list, as the frame holds them.
struct CVPCB_STATE
{
    std::unique_ptr<NETLIST>               netlist;
    std::unique_ptr<CACHED_FOOTPRINT_LIST> footprints;
    json                                   libraries = json::array();
};

std::map<int, CVPCB_STATE> g_state;


/// CVPCB_MAINFRAME::readSchematicNetlist(): the netlist eeschema sends (sendNetlistToCvpcb()), the
/// dummy "$noname" footprints cleared, sorted by reference.
std::optional<json> readCvpcbNetlist( int aSch, bool aAllowDuplicateSheetNames, NETLIST& aNetlist )
{
    if( std::optional<json> err = SHAREDCOPPER::ReadSchematicNetlist(
                aSch, aAllowDuplicateSheetNames, aNetlist,
                _( "Assigning footprints requires a fully annotated schematic." ) ) )
    {
        return err;
    }

    for( unsigned ii = 0; ii < aNetlist.GetCount(); ii++ )
    {
        if( aNetlist.GetComponent( ii )->GetFPID().GetLibItemName() == std::string( "$noname" ) )
            aNetlist.GetComponent( ii )->SetFPID( LIB_ID() );
    }

    aNetlist.SortByReference();
    return std::nullopt;
}


/// The pad kinds a footprint has, as the official libraries' index names them (scripts/fplib/bundle.mjs):
/// "smd", "tht", "mixed" or "".
const char* padKind( const FOOTPRINT& aFp )
{
    bool smd = false, tht = false;

    for( const PAD* pad : aFp.Pads() )
    {
        smd |= pad->GetAttribute() == PAD_ATTRIB::SMD;
        tht |= pad->GetAttribute() == PAD_ATTRIB::PTH;
    }

    return smd ? ( tht ? "mixed" : "smd" ) : tht ? "tht" : "";
}


/// FOOTPRINT_INFO_IMPL::load() on every footprint of a library folder, one reader for the folder
/// (@a aKind: each row also has the footprint's padKind()).
json footprintInfoRows( const std::string& aLibDir, std::string* aError, bool aKind = false )
{
    json rows = json::array();

    try
    {
        PCB_IO_KICAD_SEXPR io;
        wxArrayString      names;
        wxString           path = wx( aLibDir );

        io.FootprintEnumerate( names, path, false );

        // KiCad's footprint order within a library (FOOTPRINT_INFO's operator<)
        std::vector<wxString> sorted( names.begin(), names.end() );
        std::sort( sorted.begin(), sorted.end(),
                   []( const wxString& a, const wxString& b )
                   {
                       return StrNumCmp( a, b, CMP_T::CASE_SENSITIVE ) < 0;
                   } );

        for( const wxString& name : sorted )
        {
            const FOOTPRINT* fp = io.GetEnumeratedFootprint( path, name );

            if( !fp ) // FOOTPRINT_INFO_IMPL::load(): a malformed footprint has no pads
            {
                rows.push_back( { utf8( name ), "", "", 0 } );

                if( aKind )
                    rows.back().push_back( "" );

                continue;
            }

            rows.push_back( { utf8( name ), utf8( fp->GetLibDescription() ), utf8( fp->GetKeywords() ),
                              fp->GetNumberedPadCount() } );

            if( aKind )
                rows.back().push_back( padKind( *fp ) );
        }
    }
    catch( const IO_ERROR& e )
    {
        *aError = utf8( e.What() );
        return nullptr;
    }

    return rows;
}

} // namespace


std::string SHAREDCOPPER::FootprintInfoRows( const std::string& aLibDir )
{
    std::string err;
    json        rows = footprintInfoRows( aLibDir, &err );

    if( rows.is_null() )
        return errorReply( err ).dump();

    return json( { { "ok", true }, { "footprints", rows } } ).dump();
}


std::string SHAREDCOPPER::CvpcbSetFootprintInfo( const std::string& aJson )
{
    json in = json::parse( aJson, nullptr, false );

    if( !in.is_object() || !in.contains( "footprints" ) || !in["footprints"].is_array() )
        return errorReply( "footprint info: expected {\"footprints\": [...]}" ).dump();

    std::vector<OFFICIAL_ROW> rows;
    rows.reserve( in["footprints"].size() );

    for( const json& r : in["footprints"] )
    {
        if( !r.is_array() || r.size() < 5 )
            return errorReply( "footprint info: a row is not [library, name, description, keywords, pads]" ).dump();

        rows.push_back( { wx( r[0].get<std::string>() ), wx( r[1].get<std::string>() ),
                          wx( r[2].get<std::string>() ), wx( r[3].get<std::string>() ), r[4].get<unsigned>() } );
    }

    g_official = std::move( rows );
    return json( { { "ok", true }, { "count", g_official.size() } } ).dump();
}


std::string SHAREDCOPPER::CvpcbSymbols( int aSch, const std::string& aLibRoot, bool aAllowDuplicateSheetNames )
{
    if( !SchProject( aSch ) )
        return errorReply( "bad schematic handle" ).dump();

    auto netlist = std::make_unique<NETLIST>();

    if( std::optional<json> err = readCvpcbNetlist( aSch, aAllowDuplicateSheetNames, *netlist ) )
        return err->dump();

    // The footprint list (CVPCB_MAINFRAME::LoadFootprintFiles()): the project's own libraries, then
    // the official ones the project table does not hide
    PROJECT*        project = SchProject( aSch );
    LIBRARY_SOURCE  source( project, aLibRoot );
    auto            list = std::make_unique<CACHED_FOOTPRINT_LIST>();
    json            errors = json::array();

    for( const auto& [nickname, dir] : source.ProjectRows() )
    {
        // (KiCad's own message, with the URI as the table writes it: the folder it expands to
        // depends on where the core runs)
        if( !source.Available( nickname ) )
        {
            errors.push_back( { { "library", utf8( nickname ) },
                                { "error", utf8( wxString::Format( _( "Footprint library '%s' not found." ),
                                                                   wx( source.ProjectUri( nickname ) ) ) ) } } );
            continue;
        }

        std::string err;
        json        rows = footprintInfoRows( dir, &err );

        if( rows.is_null() )
        {
            errors.push_back( { { "library", utf8( nickname ) }, { "error", err } } );
            continue;
        }

        for( const json& r : rows )
        {
            list->Add( nickname, wx( r[0].get<std::string>() ), wx( r[1].get<std::string>() ),
                       wx( r[2].get<std::string>() ), r[3].get<unsigned>() );
        }
    }

    std::set<wxString> official;

    for( const OFFICIAL_ROW& r : g_official )
    {
        official.insert( r.nickname );

        if( !source.InProject( r.nickname ) )
            list->Add( r.nickname, r.name, r.doc, r.keywords, r.pads );
    }

    list->Sort();

    // CVPCB_MAINFRAME::BuildLibrariesList(): pinned libraries first, each set in StrNumCmp order
    struct LIBRARY_SORT
    {
        bool operator()( const wxString& lhs, const wxString& rhs ) const
        {
            return StrNumCmp( lhs, rhs, CMP_T::IGNORE_CASE ) < 0;
        }
    };

    std::set<wxString, LIBRARY_SORT> pinned, others;
    std::vector<wxString>             pinnedNames;

    if( project )
        pinnedNames = project->GetProjectFile().m_PinnedFootprintLibs;

    auto process = [&]( const wxString& aNickname )
    {
        if( std::find( pinnedNames.begin(), pinnedNames.end(), aNickname ) != pinnedNames.end() )
            pinned.insert( aNickname );
        else
            others.insert( aNickname );
    };

    for( const auto& [nickname, dir] : source.ProjectRows() )
        process( nickname );

    for( const wxString& nickname : official )
        process( nickname );

    json libraries = json::array();

    for( const std::set<wxString, LIBRARY_SORT>* set : { &pinned, &others } )
    {
        for( const wxString& nickname : *set )
        {
            libraries.push_back( { { "nickname", utf8( nickname ) }, { "project", source.InProject( nickname ) },
                                   { "pinned", set == &pinned } } );
        }
    }

    // The symbol list (readNetListAndFpFiles()): each symbol with its footprint, and a warning
    // when the footprint list does not have it
    json symbols = json::array();

    for( unsigned i = 0; i < netlist->GetCount(); i++ )
    {
        COMPONENT* c = netlist->GetComponent( i );
        json       filters = json::array();

        for( const wxString& f : c->GetFootprintFilters() )
            filters.push_back( utf8( f ) );

        wxString fpid = c->GetFPID().Format().wx_str();

        symbols.push_back( { { "ref", utf8( c->GetReference() ) },
                             { "value", utf8( c->GetValue() ) },
                             { "fpid", utf8( fpid ) },
                             { "filters", filters },
                             { "pinCount", c->GetPinCount() },
                             { "known", fpid.IsEmpty() || list->GetFootprintInfo( fpid ) != nullptr } } );
    }

    CVPCB_STATE& state = g_state[aSch];
    state.netlist = std::move( netlist );
    state.footprints = std::move( list );
    state.libraries = libraries;

    json j;
    j["ok"] = true;
    j["symbols"] = symbols;
    j["libraries"] = libraries;
    j["footprints"] = state.footprints->GetCount();

    if( !errors.empty() )
        j["libraryErrors"] = errors;

    return j.dump();
}


std::string SHAREDCOPPER::CvpcbFootprints( int aSch, const std::string& aRequestJson )
{
    auto it = g_state.find( aSch );

    if( it == g_state.end() || !it->second.footprints )
        return errorReply( "no symbol list: ask for the symbols first" ).dump();

    CVPCB_STATE& state = it->second;
    json         req = json::parse( aRequestJson, nullptr, false );

    if( !req.is_object() )
        req = json::object();

    COMPONENT* component = nullptr;

    if( req.contains( "ref" ) && req["ref"].is_string() )
    {
        component = state.netlist->GetComponentByReference( wx( req["ref"].get<std::string>() ) );

        if( !component )
            return errorReply( "no symbol " + req["ref"].get<std::string>() ).dump();
    }

    json f = req.value( "filters", json::object() );
    int  type = CVPCB_UNFILTERED_FP_LIST;

    if( f.value( "fpFilters", false ) )
        type |= CVPCB_FILTERING_BY_COMPONENT_FP_FILTERS;

    if( f.value( "pinCount", false ) )
        type |= CVPCB_FILTERING_BY_PIN_COUNT;

    if( f.value( "library", false ) )
        type |= CVPCB_FILTERING_BY_LIBRARY;

    FOOTPRINT_FILTER filter( *state.footprints );
    SetUpCvpcbFootprintFilter( filter, wx( req.value( "library", std::string() ) ), component,
                               wx( req.value( "pattern", std::string() ) ), type );

    size_t limit = req.value( "limit", (size_t) 1000 );
    size_t total = 0;
    json   out = json::array();

    for( FOOTPRINT_INFO& fp : filter )
    {
        if( total++ < limit )
        {
            out.push_back( { utf8( fp.GetLibNickname() ), utf8( fp.GetFootprintName() ), fp.GetNumberedPadCount(),
                             utf8( fp.GetDesc() ) } );
        }
    }

    return json( { { "ok", true }, { "total", total }, { "footprints", out } } ).dump();
}


std::string SHAREDCOPPER::CvpcbAssign( int aSch, const std::string& aRequestJson )
{
    if( !SchProject( aSch ) )
        return errorReply( "bad schematic handle" ).dump();

    json req = json::parse( aRequestJson, nullptr, false );

    if( !req.is_object() || !req.contains( "assignments" ) || !req["assignments"].is_array() )
        return errorReply( "expected {\"assignments\": [{\"ref\", \"fpid\"}]}" ).dump();

    // CvPcb's netlist as it stands, with the new assignments (all or nothing)
    NETLIST netlist;

    if( std::optional<json> err = readCvpcbNetlist( aSch, true, netlist ) )
        return err->dump();

    for( const json& a : req["assignments"] )
    {
        std::string ref = a.value( "ref", std::string() );
        std::string fpid = a.value( "fpid", std::string() );
        COMPONENT*  c = netlist.GetComponentByReference( wx( ref ) );

        if( !c )
            return errorReply( "no symbol " + ref ).dump();

        LIB_ID id;

        if( !fpid.empty() && id.Parse( wx( fpid ) ) >= 0 )
            return errorReply( "'" + fpid + "' is not a valid footprint id" ).dump();

        c->SetFPID( id );
    }

    // CVPCB_MAINFRAME::SaveFootprintAssociation(): the netlist as CvPcb sends it back
    STRING_FORMATTER sf;
    netlist.FormatCvpcbNetlist( &sf );

    return SchAssignFootprints( aSch, sf.GetString() );
}


std::string SHAREDCOPPER::CvpcbLibraryDir( int aSch, const std::string& aLibRoot, const std::string& aNickname )
{
    LIBRARY_SOURCE source( SchProject( aSch ), aLibRoot );
    return source.Dir( wx( aNickname ) );
}


std::string SHAREDCOPPER::ProjectFootprintCatalog( int aSch, const std::string& aLibRoot )
{
    PROJECT* project = SchProject( aSch );

    if( !project )
        return errorReply( "bad schematic handle" ).dump();

    // Read again on each call: the project's libraries are its files, which change under the page
    LIBRARY_SOURCE source( project, aLibRoot );
    json           libs = json::array();

    for( const auto& [nickname, dir] : source.ProjectRows() )
    {
        json lib = { { "nickname", utf8( nickname ) }, { "uri", source.ProjectUri( nickname ) } };

        if( !source.Available( nickname ) )
        {
            // (KiCad's own message, as Assign Footprints gives it)
            lib["error"] = utf8( wxString::Format( _( "Footprint library '%s' not found." ),
                                                   wx( source.ProjectUri( nickname ) ) ) );
            lib["footprints"] = json::array();
            libs.push_back( lib );
            continue;
        }

        std::string err;
        json        rows = footprintInfoRows( dir, &err, true );

        if( rows.is_null() )
        {
            lib["error"] = err;
            rows = json::array();
        }

        lib["footprints"] = rows;
        libs.push_back( lib );
    }

    return json( { { "ok", true }, { "libs", libs } } ).dump();
}
