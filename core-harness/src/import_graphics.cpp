/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's Import Graphics, the file half (import_graphics.h). The code is
 * DIALOG_IMPORT_GRAPHICS' (pcbnew/import_gfx/dialog_import_graphics.cpp: loadSourceFile(),
 * TransferDataFromWindow()), with the dialog's controls as JSON and its message boxes as errors.
 */

#include "import_graphics.h"
#include "import_graphics_sch.h"

#include <board.h>
#include <drawing_sheet/ds_data_model.h>
#include <kicad_clipboard.h>
#include <locale_io.h>
#include <import_gfx/bitmap_import_plugin.h>
#include <import_gfx/dxf_import_plugin.h>
#include <import_gfx/graphics_import_mgr.h>
#include <import_gfx/graphics_importer_pcbnew.h>
#include <import_gfx/graphics_importer_pl_editor.h>
#include <import_gfx/svg_import_plugin.h>

#include <nlohmann/json.hpp>
#include <wx/filename.h>
#include <wx/log.h>

#include <cmath>
#include <fstream>
#include <sstream>
#include <limits>

using json = nlohmann::json;

namespace
{
constexpr double NM_PER_MM = 1e6;


std::string utf8( const wxString& aText )
{
    return std::string( aText.utf8_str() );
}


json errorJson( const wxString& aMessage )
{
    return { { "ok", false }, { "error", utf8( aMessage ) } };
}


/// The dialog's m_previewSource: the image that GraphicsInfo() read last, if it was one
wxImage g_previewSource;


/// The file's plugin (@a aKind "dxf", "svg" or "image"), or null
std::unique_ptr<GRAPHICS_IMPORT_PLUGIN> pluginFor( const std::string& aPath, std::string& aKind )
{
    GRAPHICS_IMPORT_MGR                     mgr;
    std::unique_ptr<GRAPHICS_IMPORT_PLUGIN> plugin =
            mgr.GetPluginByExt( wxFileName( wxString::FromUTF8( aPath ) ).GetExt() );

    if( dynamic_cast<DXF_IMPORT_PLUGIN*>( plugin.get() ) )
        aKind = "dxf";
    else if( dynamic_cast<SVG_IMPORT_PLUGIN*>( plugin.get() ) )
        aKind = "svg";
    else if( dynamic_cast<BITMAP_IMPORT_PLUGIN*>( plugin.get() ) )
        aKind = "image";
    else
        plugin.reset();

    return plugin;
}


/// DIALOG_IMPORT_GRAPHICS' getAutoMappedLayer(): the permitted layer a DXF layer's name names
PCB_LAYER_ID autoMappedLayer( const wxString& aSourceLayer, const LSET& aPermittedLayers )
{
    for( PCB_LAYER_ID layer : aPermittedLayers.UIOrder() )
    {
        if( aSourceLayer == LayerName( layer ) || aSourceLayer == LSET::Name( layer ) )
            return layer;
    }

    return PCB_LAYER_ID::UNDEFINED_LAYER;
}


json settingsOf( const std::string& aSettingsJson )
{
    json s = json::parse( aSettingsJson, nullptr, false );
    return s.is_object() ? s : json::object();
}
} // namespace


std::string SHAREDCOPPER::GraphicsInfo( const std::string& aPath, const std::string& aSettingsJson )
{
    json        s = settingsOf( aSettingsJson );
    std::string kind;

    std::unique_ptr<GRAPHICS_IMPORT_PLUGIN> plugin = pluginFor( aPath, kind );

    if( !plugin )
        return errorJson( _( "There is no plugin to handle this file type." ) ).dump();

    json j;
    j["ok"] = true;
    j["kind"] = kind;
    j["units"] = json::array();

    for( const wxString& unit : GetDxfImportUnitChoices() )
        j["units"].push_back( utf8( unit ) );

    DXF_IMPORT_PLUGIN*    dxfPlugin = dynamic_cast<DXF_IMPORT_PLUGIN*>( plugin.get() );
    BITMAP_IMPORT_PLUGIN* bitmapPlugin = dynamic_cast<BITMAP_IMPORT_PLUGIN*>( plugin.get() );

    if( dxfPlugin )
        dxfPlugin->SetUnit( DxfImportUnitFromChoice( s.value( "dxfUnits", 0 ) ) );

    // loadSourceFile()
    VECTOR2D  size( 0, 0 );
    wxLogNull doNotLog;
    LOCALE_IO dummy; // Ensure floats can be read.

    // (the source layers come with the importer's load, as TransferDataFromWindow() reads them)
    BOARD                    board;
    GRAPHICS_IMPORTER_PCBNEW importer( &board );
    importer.SetPlugin( std::move( plugin ) );
    g_previewSource.Destroy();

    if( importer.Load( wxString::FromUTF8( aPath ) ) )
    {
        // The image data is shared, so this keeps the pixels without reading the file again.
        if( bitmapPlugin )
            g_previewSource = bitmapPlugin->GetImage();

        const VECTOR2D read( importer.GetImageWidthMM(), importer.GetImageHeightMM() );

        // A file holding no geometry leaves its bounding box unset.
        if( std::isfinite( read.x ) && std::isfinite( read.y ) && read.x > 0 && read.y > 0 )
            size = read;
    }

    // (the dialog only leaves the preview empty; here the person learns why)
    if( bitmapPlugin && !g_previewSource.IsOk() )
        return errorJson( _( "This image can't be read." ) ).dump();

    j["width"] = size.x;
    j["height"] = size.y;
    j["sourceLayers"] = json::array();

    if( dxfPlugin )
    {
        // getPermittedImportLayers(): the board's enabled layers, as the host gives them
        LSET permitted = LSET::AllLayersMask();

        if( s.contains( "permitted" ) && s["permitted"].is_array() )
        {
            permitted = LSET();

            for( const json& id : s["permitted"] )
                permitted.set( ToLAYER_ID( id.get<int>() ) );
        }

        for( const wxString& layer : dxfPlugin->GetSourceLayers() )
            j["sourceLayers"].push_back( { { "name", utf8( layer ) }, { "auto", (int) autoMappedLayer( layer, permitted ) } } );
    }

    return j.dump();
}


SHAREDCOPPER::IMAGE_PREVIEW SHAREDCOPPER::GraphicsPreview( const std::string& aSettingsJson )
{
    return PreviewImage( g_previewSource, settingsOf( aSettingsJson ) );
}


std::string SHAREDCOPPER::ImportGraphics( const std::string& aPath, const std::string& aSettingsJson )
{
    json        s = settingsOf( aSettingsJson );
    std::string kind;

    std::unique_ptr<GRAPHICS_IMPORT_PLUGIN> plugin = pluginFor( aPath, kind );

    if( !plugin )
        return errorJson( _( "There is no plugin to handle this file type." ) ).dump();

    const std::string layerMode = s.value( "layerMode", std::string( "current" ) );
    const double      scale = s.value( "scale", 1.0 );

    BITMAP_IMPORT_PLUGIN* bitmapPlugin = dynamic_cast<BITMAP_IMPORT_PLUGIN*>( plugin.get() );

    // Only a traced image may be stretched (updateSizeControls())
    const double scaleY = bitmapPlugin ? s.value( "scaleY", scale ) : scale;

    if( !( scale > 0.0 ) || scale >= std::numeric_limits<double>::max() || !( scaleY > 0.0 )
        || scaleY >= std::numeric_limits<double>::max() )
        return errorJson( _( "Import scale must be a positive number." ) ).dump();

    // (the dialogs' inverted axes are not offered. They divide Place at by the scale here, but the importers add the
    // offset after they scale: at any scale but 1, the graphics land elsewhere than the dialog says)
    VECTOR2D origin( s.value( "x", 0.0 ), s.value( "y", 0.0 ) );

    if( s.contains( "origin" ) && s["origin"].is_array() && s["origin"].size() == 2 )
        origin += VECTOR2D( s["origin"][0].get<double>(), s["origin"][1].get<double>() );

    // KICAD_WEB_SEED: the items' UUIDs from this seed, in the importer's order, so the test compares every
    // build's output byte for byte (seeded after the import: what a process makes on first use takes UUIDs
    // too). Unset everywhere else; the document takes the items with new UUIDs anyway.
    const char* seed = std::getenv( "KICAD_WEB_SEED" );
    LOCALE_IO   dummy; // Ensure floats can be read.

    /// TransferDataFromWindow() up to what the importer made; false when its layer map is empty
    auto run = [&]( GRAPHICS_IMPORTER& aImporter )
    {
        DXF_IMPORT_PLUGIN* dxfPlugin = dynamic_cast<DXF_IMPORT_PLUGIN*>( plugin.get() );

        if( dxfPlugin )
        {
            dxfPlugin->SetUnit( DxfImportUnitFromChoice( s.value( "dxfUnits", 0 ) ) );
            aImporter.SetLineWidthMM( s.value( "lineWidth", 200000.0 ) / NM_PER_MM );
        }
        else
        {
            aImporter.SetLineWidthMM( 0.0 );
        }

        if( bitmapPlugin )
        {
            bitmapPlugin->SetThreshold( s.value( "threshold", BITMAP_IMPORT_PLUGIN::DEFAULT_THRESHOLD ) );
            bitmapPlugin->SetInvert( s.value( "invert", false ) );
        }

        aImporter.SetPlugin( std::move( plugin ) );
        aImporter.SetImportOffsetMM( origin / NM_PER_MM );

        if( aImporter.Load( wxString::FromUTF8( aPath ) ) )
        {
            auto* toBoard = dynamic_cast<GRAPHICS_IMPORTER_PCBNEW*>( &aImporter );

            if( toBoard && layerMode == "map" && dxfPlugin && s.contains( "layerMap" ) && s["layerMap"].is_object() )
            {
                std::map<wxString, PCB_LAYER_ID> layerMap;

                for( const auto& [name, layer] : s["layerMap"].items() )
                    layerMap[wxString::FromUTF8( name )] = ToLAYER_ID( layer.get<int>() );

                // DIALOG_MAP_LAYERS cancelled: nothing is imported
                if( layerMap.empty() )
                    return false;

                toBoard->SetLayerMap( layerMap );
            }

            aImporter.Import( VECTOR2D( scale, scaleY ) );
        }

        if( seed )
            KIID::SeedGenerator( static_cast<unsigned int>( std::strtoul( seed, nullptr, 10 ) ) );

        return true;
    };

    const std::string target = s.value( "target", std::string( "board" ) );
    size_t            count = 0;
    std::string       text;
    wxString          warnings;

    if( target == "drawing-sheet" )
    {
        GRAPHICS_IMPORTER_PL_EDITOR importer;

        run( importer );
        warnings = importer.GetMessages();
        count = importer.GetDataItems().size();

        if( count )
        {
            // As the drawing sheet editor's clipboard has them (PL_EDIT_TOOL::Copy())
            DS_DATA_MODEL              model;
            std::vector<DS_DATA_ITEM*> items;
            wxString                   saved;

            for( const std::unique_ptr<DS_DATA_ITEM>& item : importer.GetDataItems() )
                items.push_back( item.get() );

            model.SaveInString( items, &saved );
            text = utf8( saved );
        }
    }
    else if( target != "board" )
    {
        std::unique_ptr<SCH_GRAPHICS> graphics = MakeSchGraphics( target == "symbol" );

        run( graphics->Importer() );
        warnings = graphics->Importer().GetMessages();
        text = graphics->Text( s.value( "group", false ), count );
    }
    else
    {
        // A scratch board holding every layer, whose items go out as pcbnew's clipboard
        BOARD board;
        board.SetCopperLayerCount( MAX_CU_LAYERS );
        board.SetEnabledLayers( LSET::AllLayersMask() );

        GRAPHICS_IMPORTER_PCBNEW importer( &board );
        importer.ClearLayerMap();
        importer.SetLayer( ToLAYER_ID( s.value( "layer", int( F_SilkS ) ) ) );

        if( !run( importer ) )
            return errorJson( wxEmptyString ).dump();

        // The items on the scratch board (the coordinates stay the importer's)
        for( std::unique_ptr<EDA_ITEM>& ptr : importer.GetItems() )
        {
            if( !ptr->IsBOARD_ITEM() )
                continue;

            BOARD_ITEM* item = static_cast<BOARD_ITEM*>( ptr.release() );

            if( seed )
                item->ResetUuidDirect();

            board.Add( item, ADD_MODE::APPEND, true );
            count++;
        }

        importer.ClearItems();
        warnings = importer.GetMessages();

        if( count )
        {
            // As pcbnew's clipboard holds a board: the board saved whole, its items in the file's order (a
            // selection would go in pointer order, which differs from build to build)
            wxString     saved;
            CLIPBOARD_IO io;
            io.SetWriter( [&]( const wxString& aData ) { saved = aData; } );
            io.SaveBoard( wxEmptyString, board );
            text = utf8( saved );
        }
    }

#ifdef __EMSCRIPTEN__
    // The browser build has no Fontconfig (web/stubs/fontconfig_stub.c matches no font), so nanosvg draws no SVG
    // text here, where pcbnew draws it with the system's fonts. Say so rather than drop it quietly (ISSUES.md).
    if( kind == "svg" )
    {
        std::ifstream      in( aPath, std::ios::binary );
        std::ostringstream svg;
        svg << in.rdbuf();

        if( svg.str().find( "<text" ) != std::string::npos )
            warnings += _( "SVG text was skipped because it isn't supported in the browser. Convert text to paths or "
                           "outlines and import again." ) + wxS( "\n" );
    }
#endif

    json j;
    j["ok"] = true;
    j["count"] = count;
    j["warnings"] = utf8( warnings );
    j["text"] = text;
    return j.dump();
}
