/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: symbols from KiCad's libraries (see sch_symbols.h). Loading is KiCad's s-expression
 * library plugin (SCH_IO_KICAD_SEXPR::LoadSymbol) and LIB_SYMBOL::Flatten(), as eeschema's
 * GetLibSymbol() does; the preview is eeschema's own SVG plot of a symbol (PlotSymbolToSVG(), the
 * symbol editor's Export SVG). Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sch_symbols.h"

#include <default_values.h>
#include <eeschema_settings.h>
#include <ki_exception.h>
#include <lib_id.h>
#include <lib_symbol.h>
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

#include <map>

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
SCH_IO_KICAD_SEXPR& plugin()
{
    static SCH_IO_KICAD_SEXPR io;
    return io;
}

} // namespace


const LIB_SYMBOL* SHAREDCOPPER::SchLibSymbol( const std::string& aLibPath, const std::string& aLib,
                                              const std::string& aName, std::string* aError )
{
    std::string key = aLibPath + "\n" + aName;
    auto        it = cache().find( key );

    if( it != cache().end() )
        return it->second.get();

    try
    {
        LIB_SYMBOL* sym = plugin().LoadSymbol( wxString::FromUTF8( aLibPath ), wxString::FromUTF8( aName ) );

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

    // The symbol editor's Export SVG (SYMBOL_EDIT_FRAME::SVGPlotSymbol), in colour, into a scratch file
    LIB_SYMBOL          drawn( *sym );
    SCH_RENDER_SETTINGS renderSettings;
    renderSettings.LoadColors( ::GetColorSettings( DEFAULT_THEME ) );
    renderSettings.SetDefaultPenWidth( schIUScale.MilsToIU( DEFAULT_LINE_WIDTH_MILS ) );

    BOX2I    bbox = GetSymbolPlotBBox( drawn, unit, bodyStyle, false );
    wxString file = wxFileName::CreateTempFileName( wxS( "sharedcopper-symbol" ) );

    if( !PlotSymbolToSVG( drawn, drawn, unit, bodyStyle, bbox, renderSettings, false, file ) )
    {
        wxRemoveFile( file );
        j["svg"] = "";
        return j.dump();
    }

    wxFFile  in( file, wxS( "rb" ) );
    wxString svg;

    if( in.IsOpened() )
        in.ReadAll( &svg, wxConvUTF8 );

    in.Close();
    wxRemoveFile( file );
    j["svg"] = utf8( svg );
    return j.dump();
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
