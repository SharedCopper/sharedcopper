/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: symbols from KiCad's libraries (see sch_symbols.h). Loading is KiCad's s-expression
 * library plugin (SCH_IO_KICAD_SEXPR::LoadSymbol) and LIB_SYMBOL::Flatten(), as eeschema's
 * GetLibSymbol() does; the preview is eeschema's own SVG plot of a symbol (PlotSymbolToSVG(), the
 * symbol editor's Export SVG). Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "lib_tables.h"
#include "sch_symbols.h"

#include <default_values.h>
#include <eeschema_settings.h>
#include <ki_exception.h>
#include <lib_id.h>
#include <lib_symbol.h>
#include <libraries/library_manager.h>
#include <locale_io.h>
#include <pgm_base.h>
#include <sch_io/kicad_sexpr/sch_io_kicad_sexpr.h>
#include <sch_painter.h>
#include <sch_pin.h>
#include <sch_plotter.h>
#include <settings/color_settings.h>
#include <settings/settings_manager.h>

#include <wx/dir.h>
#include <wx/ffile.h>
#include <wx/filename.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <map>
#include <vector>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


/// Flattened symbols by "<library path>\n<name>"
std::map<std::string, std::unique_ptr<LIB_SYMBOL>>& cache()
{
    static std::map<std::string, std::unique_ptr<LIB_SYMBOL>> symbols;
    return symbols;
}


/// One plugin for every library: its cache holds the library last read
std::unique_ptr<SCH_IO_KICAD_SEXPR>& plugin()
{
    static std::unique_ptr<SCH_IO_KICAD_SEXPR> io;

    if( !io )
        io = std::make_unique<SCH_IO_KICAD_SEXPR>();

    return io;
}


/// Every symbol of a library: rows of [name, description, keywords, units, power], by name. null with
/// @a aError set if the library can't be read.
json symbolRows( const std::string& aLibPath, std::string* aError )
{
    json rows = json::array();

    try
    {
        // (a reader of its own: this one's cache is the library last drawn from)
        SCH_IO_KICAD_SEXPR       io;
        std::vector<LIB_SYMBOL*> symbols;
        io.EnumerateSymbolLib( symbols, wxString::FromUTF8( aLibPath ) );

        for( const LIB_SYMBOL* sym : symbols )
        {
            rows.push_back( { utf8( sym->GetName() ), utf8( sym->GetDescription() ), utf8( sym->GetKeyWords() ),
                              sym->GetUnitCount(), sym->IsPower() } );
        }
    }
    catch( const IO_ERROR& e )
    {
        *aError = utf8( e.What() );
        return nullptr;
    }

    std::sort( rows.begin(), rows.end(),
               []( const json& a, const json& b )
               {
                   return a[0] < b[0];
               } );
    return rows;
}


/// The library table dialog's status for a symbol library
std::string checkLibrary( const std::string& aPath )
{
    std::string err;
    return symbolRows( aPath, &err ).is_null() ? err : std::string();
}


[[maybe_unused]] const bool g_registered =
        SHAREDCOPPER::SetLibraryCheck( SHAREDCOPPER::LIB_KIND::SYMBOL, checkLibrary );

} // namespace


void SHAREDCOPPER::LibFilesChanged()
{
    cache().clear();
    plugin().reset();

    // (ERC and DRC read the active project's tables through KiCad's manager)
    Pgm().GetLibraryManager().ProjectChanged();
}


std::string SHAREDCOPPER::LibSymbolCatalog( int aSch, const std::string& aLibRoot )
{
    LIBRARIES tables( LIB_KIND::SYMBOL, LibProject( aSch ), aLibRoot );
    json      libs = json::array(), errors = json::array();

    for( const LIBRARY_ENTRY& entry : tables.Own() )
    {
        std::string err = utf8( entry.error );
        json        rows = err.empty() ? symbolRows( entry.path, &err ) : json();
        json        lib = { { "nickname", utf8( entry.nickname ) },
                            { "scope", ScopeName( entry.scope ) },
                            { "uri", utf8( entry.uri ) },
                            { "hidden", entry.hidden },
                            { "symbols", rows.is_null() ? json::array() : rows } };

        if( rows.is_null() )
            lib["error"] = LibMessage( entry, err );

        libs.push_back( lib );
    }

    for( const wxString& e : tables.TableErrors() )
        errors.push_back( utf8( e ) );

    return json( { { "ok", true }, { "libs", libs }, { "official", json::parse( tables.OfficialJson() ) },
                   { "pinned", json::parse( tables.PinnedJson() ) }, { "tableErrors", errors } } )
            .dump();
}


std::string SHAREDCOPPER::LibSymbolUses( int aSch, const std::string& aLibRoot )
{
    LIBRARIES tables( LIB_KIND::SYMBOL, LibProject( aSch ), aLibRoot );
    json      libs = json::array();

    for( const LIBRARY_ENTRY& entry : tables.Own() )
    {
        json rows = json::array();

        try
        {
            SCH_IO_KICAD_SEXPR       io;
            std::vector<LIB_SYMBOL*> symbols;

            if( entry.error.IsEmpty() )
                io.EnumerateSymbolLib( symbols, wxString::FromUTF8( entry.path ) );

            for( const LIB_SYMBOL* sym : symbols )
            {
                json filters = json::array(), maps = json::array();

                for( const wxString& filter : sym->GetFPFilters() )
                    filters.push_back( utf8( filter ) );

                for( const ASSOCIATED_FOOTPRINT& to : sym->GetEffectiveAssociatedFootprints() )
                    maps.push_back( { utf8( to.m_MapName ), to.m_FootprintLibId.Format().c_str() } );

                wxString footprint = sym->GetFootprintField().GetText();

                for( std::shared_ptr<LIB_SYMBOL> up = sym->GetParent().lock(); footprint.IsEmpty() && up;
                     up = up->GetParent().lock() )
                {
                    footprint = up->GetFootprintField().GetText();
                }

                rows.push_back( { utf8( sym->GetName() ), sym->GetPinCount(), filters, utf8( footprint ),
                                  sym->IsDerived(), maps } );
            }
        }
        catch( const IO_ERROR& )
        {
            // (The library lists say what's wrong with it)
        }

        libs.push_back( { { "nickname", utf8( entry.nickname ) }, { "hidden", entry.hidden }, { "symbols", rows } } );
    }

    return json( { { "ok", true }, { "libs", libs } } ).dump();
}


const LIB_SYMBOL* SHAREDCOPPER::SchLibSymbol( const std::string& aLibPath, const std::string& aLib,
                                              const std::string& aName, std::string* aError )
{
    std::string key = aLibPath + "\n" + aName;
    auto        it = cache().find( key );

    if( it != cache().end() )
        return it->second.get();

    try
    {
        LIB_SYMBOL* sym = plugin()->LoadSymbol( wxString::FromUTF8( aLibPath ), wxString::FromUTF8( aName ) );

        if( !sym )
        {
            if( aError )
                *aError = "no symbol " + aName + " in " + aLib;

            return nullptr;
        }

        // As SchGetLibSymbol(): a derived symbol drawn by its parent, named by its library's nickname
        std::unique_ptr<LIB_SYMBOL> flat = sym->Flatten();
        flat->SetLibId( LIB_ID( wxString::FromUTF8( aLib ), wxString::FromUTF8( aName ) ) );
        const LIB_SYMBOL* out = flat.get();
        cache()[key] = std::move( flat );
        return out;
    }
    catch( const IO_ERROR& e )
    {
        if( aError )
            *aError = utf8( e.What() );
    }

    return nullptr;
}


std::string SHAREDCOPPER::SchLibSymbolPreview( const std::string& aLibPath, const std::string& aLib,
                                               const std::string& aName, int aUnit, int aBodyStyle )
{
    std::string       err;
    const LIB_SYMBOL* sym = SchLibSymbol( aLibPath, aLib, aName, &err );

    if( !sym )
        return json{ { "ok", false }, { "error", err } }.dump();

    json j;
    j["ok"] = true;
    j["lib"] = aLib;
    j["name"] = aName;
    j["description"] = utf8( sym->GetDescription() );
    j["keywords"] = utf8( sym->GetKeyWords() );
    j["value"] = utf8( sym->GetValueField().GetText() );
    j["footprint"] = utf8( sym->GetFootprintField().GetText() );
    j["datasheet"] = utf8( sym->GetDatasheetField().GetText() );
    j["units"] = sym->GetUnitCount();
    j["bodyStyles"] = sym->GetBodyStyleCount();
    j["power"] = sym->IsPower();
    j["pins"] = (int) sym->GetGraphicalPins( 0, 0 ).size();
    j["unitNames"] = json::array();

    for( int u = 1; u <= sym->GetUnitCount(); ++u )
        j["unitNames"].push_back( utf8( sym->GetUnitDisplayName( u, true ) ) );

    // De Morgan's "Standard" / "Alternate", or the symbol's own body style names
    j["bodyStyleNames"] = json::array();

    for( int b = 1; b <= sym->GetBodyStyleCount(); ++b )
        j["bodyStyleNames"].push_back( utf8( sym->GetBodyStyleDescription( b, true ) ) );

    int unit = std::max( 1, std::min( aUnit, sym->GetUnitCount() ) );
    int bodyStyle = std::max( 1, std::min( aBodyStyle, std::max( 1, sym->GetBodyStyleCount() ) ) );

    j["svg"] = SchSymbolSvg( *sym, unit, bodyStyle, SchSymbolBox( *sym, unit, bodyStyle ) );
    return j.dump();
}


BOX2I SHAREDCOPPER::SchSymbolBox( const LIB_SYMBOL& aSymbol, int aUnit, int aBodyStyle )
{
    return GetSymbolPlotBBox( aSymbol, aUnit, aBodyStyle, false );
}


std::string SHAREDCOPPER::SchSymbolSvg( const LIB_SYMBOL& aSymbol, int aUnit, int aBodyStyle, const BOX2I& aBox )
{
    // The symbol editor's Export SVG (SYMBOL_EDIT_FRAME::SVGPlotSymbol), in colour, into a scratch file
    LIB_SYMBOL          drawn( aSymbol );
    SCH_RENDER_SETTINGS renderSettings;
    renderSettings.LoadColors( ::GetColorSettings( DEFAULT_THEME ) );
    renderSettings.SetDefaultPenWidth( schIUScale.MilsToIU( DEFAULT_LINE_WIDTH_MILS ) );

    wxString file = wxFileName::CreateTempFileName( wxS( "sharedcopper-symbol" ) );

    if( !PlotSymbolToSVG( drawn, drawn, aUnit, aBodyStyle, aBox, renderSettings, false, file ) )
    {
        wxRemoveFile( file );
        return "";
    }

    wxFFile  in( file, wxS( "rb" ) );
    wxString svg;

    if( in.IsOpened() )
        in.ReadAll( &svg, wxConvUTF8 );

    in.Close();
    wxRemoveFile( file );
    return utf8( svg );
}


std::string SHAREDCOPPER::SchWriteSymbolLibrary( const std::string& aRoot, const std::string& aLib,
                                                 const std::string& aBundleJson )
{
    json bundle = json::parse( aBundleJson, nullptr, false );

    if( !bundle.is_object() || !bundle.contains( "symbols" ) || !bundle["symbols"].is_object() )
        return "";

    wxFileName dir( wxString::FromUTF8( aRoot ), wxEmptyString );
    dir.AppendDir( wxString::FromUTF8( aLib ) + wxS( ".kicad_symdir" ) );

    if( !dir.Mkdir( wxS_DIR_DEFAULT, wxPATH_MKDIR_FULL ) && !dir.DirExists() )
        return "";

    json symbols = bundle["symbols"];   // items() refers into it: it must outlive the loop

    for( const auto& [name, text] : symbols.items() )
    {
        wxFileName f( dir.GetPath(), wxString::FromUTF8( name ) + wxS( ".kicad_sym" ) );
        wxFFile    out( f.GetFullPath(), wxS( "wb" ) );

        if( !out.IsOpened() )
            return "";

        std::string body = text.get<std::string>();
        out.Write( body.data(), body.size() );
    }

    return utf8( dir.GetPath() );
}
