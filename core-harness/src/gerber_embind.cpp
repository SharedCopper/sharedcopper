/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Embind API of the Gerber viewer (kicad-web-gerber.mjs): KiCad's gerbview readers and painter, apart from the core.
 * The page for Gerber files loads it in a Worker of its own. A module has one set of open files and one viewer.
 *
 *   setEnv(name, value)           process environment (KICAD_WEB_FONT_DIRS), before init()
 *   init()                        -> 0 on success (idempotent)
 *   version()
 *
 * The files (gerber_doc.h has the JSON):
 *   gerberOpen(name, data, options) -> JSON; gerberReread(layer, options) -> JSON
 *   addColorTheme(id, json) -> "", or why not (color_themes.h); gerberLayers(theme) -> JSON; gerberJob() -> JSON; gerberLists() -> JSON; gerberInfo(layer) -> JSON
 *   gerberSetLayer(layer, json); gerberMoveLayer(layer, to); gerberSortLayers(); gerberCloseLayer(layer);
 *   gerberCloseAll()
 *   gerberPng(layer, json) -> {"data": Uint8Array} | {"error"}; gerberToBoard(json) -> the same
 *
 * The canvas, with the core's names and arguments (embind.cpp), so that a page draws either the same way:
 *   viewerCreate(0, w, h) -> v; viewerCreateGpu(0, w, h, canvasKey) -> v | 0; viewerGpuError(); viewerBackend(v);
 *   viewerFree(v); viewerResize(v, w, h); viewerZoomFit(v); viewerPan(v, dx, dy); viewerZoom(v, factor, sx, sy);
 *   viewerSetViewport(v, x0, y0, nmPerPixel); viewerCamera(v) -> JSON; viewerRender(v, force) -> bool;
 *   viewerPixels(v) -> Uint8Array view of the RGBA frame; viewerFrameStats(v) -> JSON; viewerConfigure(v, json)
 * and gerber_viewer.h's own:
 *   gerberPick(v, sx, sy, most) -> JSON; gerberSelect(v, layer, index); gerberSnap(v, sx, sy) -> JSON;
 *   gerberMeasure(v, json) -> JSON; gerberCompare(v, json) -> JSON
 */

#include "color_themes.h"
#include "gerber_app.h"
#include "gerber_doc.h"
#include "gerber_viewer.h"

#include <build_version.h>

#include <tool/pointer_reach.h>

#include <nlohmann/json.hpp>

#include <emscripten/bind.h>
#include <emscripten/val.h>

#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iterator>
#include <stdexcept>
#include <string>
#include <vector>

using emscripten::val;


namespace
{
void setEnv( std::string aName, std::string aValue )
{
    setenv( aName.c_str(), aValue.c_str(), 1 );
}


int init()
{
    static char  arg0[] = "/usr/bin/kicad-web-gerber";
    static char* argv[] = { arg0, nullptr };
    wxString     err;

    if( !SHAREDCOPPER::StartGerber( 1, argv, &err ) )
        throw std::runtime_error( "init failed: " + err.ToStdString() );

    return 0;
}


std::string version()
{
    return std::string( GetBuildVersion().utf8_str() );
}


std::string gerberOpen( std::string aName, val aData, std::string aOptions )
{
    return SHAREDCOPPER::GerberOpen( aName, emscripten::convertJSArrayToNumberVector<uint8_t>( aData ), aOptions );
}


/// A file the module made, taken out of its file system
val fileOf( const std::string& aPath, const std::string& aError )
{
    val out = val::object();

    if( aPath.empty() )
    {
        out.set( "error", aError );
        return out;
    }

    std::ifstream        in( aPath, std::ios::binary );
    std::vector<uint8_t> bytes{ std::istreambuf_iterator<char>( in ), std::istreambuf_iterator<char>() };
    val                  view( emscripten::typed_memory_view( bytes.size(), bytes.data() ) );

    out.set( "data", val::global( "Uint8Array" ).new_( view ) );
    std::remove( aPath.c_str() );
    return out;
}


val gerberPng( int aLayer, std::string aJson )
{
    std::string error;
    std::string path = SHAREDCOPPER::GerberPng( aLayer, aJson, &error );
    return fileOf( path, error );
}


val gerberToBoard( std::string aJson )
{
    std::string error;
    std::string path = SHAREDCOPPER::GerberToBoard( aJson, &error );
    return fileOf( path, error );
}


int viewerCreate( int, int aWidth, int aHeight )
{
    return SHAREDCOPPER::GerberViewerCreate( aWidth, aHeight, 0 );
}


int viewerCreateGpu( int, int aWidth, int aHeight, int aCanvasKey )
{
    return SHAREDCOPPER::GerberViewerCreate( aWidth, aHeight, aCanvasKey );
}


val viewerPixels( int aViewer )
{
    const uint8_t* px = SHAREDCOPPER::GerberViewerPixels( aViewer );

    if( !px )
        return val::null();

    nlohmann::json camera = nlohmann::json::parse( SHAREDCOPPER::GerberViewerCamera( aViewer ) );
    size_t         n = camera["width"].get<size_t>() * camera["height"].get<size_t>() * 4;
    return val( emscripten::typed_memory_view( n, px ) );
}
} // namespace


EMSCRIPTEN_BINDINGS( kicad_web_gerber )
{
    emscripten::function( "setEnv", &setEnv );
    emscripten::function( "init", &init );
    emscripten::function( "version", &version );
    emscripten::function( "setPointerReach", &SetPointerReach );

    emscripten::function( "gerberOpen", &gerberOpen );
    emscripten::function( "gerberReread", &SHAREDCOPPER::GerberReread );
    emscripten::function( "addColorTheme", &SHAREDCOPPER::AddColorTheme );
    emscripten::function( "gerberLayers", &SHAREDCOPPER::GerberLayersJson );
    emscripten::function( "gerberJob", &SHAREDCOPPER::GerberJobJson );
    emscripten::function( "gerberLists", &SHAREDCOPPER::GerberLists );
    emscripten::function( "gerberInfo", &SHAREDCOPPER::GerberInfo );
    emscripten::function( "gerberSetLayer", &SHAREDCOPPER::GerberSetLayer );
    emscripten::function( "gerberMoveLayer", &SHAREDCOPPER::GerberMoveLayer );
    emscripten::function( "gerberSortLayers", &SHAREDCOPPER::GerberSortLayers );
    emscripten::function( "gerberCloseLayer", &SHAREDCOPPER::GerberCloseLayer );
    emscripten::function( "gerberCloseAll", &SHAREDCOPPER::GerberCloseAll );
    emscripten::function( "gerberPng", &gerberPng );
    emscripten::function( "gerberToBoard", &gerberToBoard );

    emscripten::function( "viewerCreate", &viewerCreate );
    emscripten::function( "viewerCreateGpu", &viewerCreateGpu );
    emscripten::function( "viewerGpuError", &SHAREDCOPPER::GerberViewerGpuError );
    emscripten::function( "viewerBackend", &SHAREDCOPPER::GerberViewerBackend );
    emscripten::function( "viewerFree", &SHAREDCOPPER::GerberViewerFree );
    emscripten::function( "viewerResize", &SHAREDCOPPER::GerberViewerResize );
    emscripten::function( "viewerZoomFit", &SHAREDCOPPER::GerberViewerZoomFit );
    emscripten::function( "viewerPan", &SHAREDCOPPER::GerberViewerPan );
    emscripten::function( "viewerZoom", &SHAREDCOPPER::GerberViewerZoom );
    emscripten::function( "viewerSetViewport", &SHAREDCOPPER::GerberViewerSetViewport );
    emscripten::function( "viewerCamera", &SHAREDCOPPER::GerberViewerCamera );
    emscripten::function( "viewerRender", &SHAREDCOPPER::GerberViewerRender );
    emscripten::function( "viewerPixels", &viewerPixels );
    emscripten::function( "viewerFrameStats", &SHAREDCOPPER::GerberViewerFrameStats );
    emscripten::function( "viewerConfigure", &SHAREDCOPPER::GerberViewerConfigure );

    emscripten::function( "gerberPick", &SHAREDCOPPER::GerberViewerPick );
    emscripten::function( "gerberSelect", &SHAREDCOPPER::GerberViewerSelect );
    emscripten::function( "gerberSnap", &SHAREDCOPPER::GerberViewerSnap );
    emscripten::function( "gerberMeasure", &SHAREDCOPPER::GerberViewerMeasure );
    emscripten::function( "gerberCompare", &SHAREDCOPPER::GerberViewerCompare );
}
