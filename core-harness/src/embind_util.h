/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * What the Embind files share (embind.cpp: the board and everything common; embind_sch.cpp: the
 * schematic, which only the full core links): files of the virtual filesystem, bytes to and from JS,
 * and the schematic viewer's half of the viewer* calls.
 */

#ifndef SHAREDCOPPER_EMBIND_UTIL_H
#define SHAREDCOPPER_EMBIND_UTIL_H

#include "image_preview.h"
#include "plugin_request.h"

#include <emscripten/bind.h>
#include <emscripten/val.h>

#include <algorithm>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <regex>
#include <sstream>
#include <string>
#include <vector>

#include <sys/stat.h>
#include <unistd.h>

namespace SHAREDCOPPER::EMBIND
{
using emscripten::val;

/// The next /work/<n> directory number (boards and schematics share the sequence).
inline int NextWorkDir()
{
    static int next = 1;
    return next++;
}


inline void WriteBytes( const std::string& aPath, const val& aBytes )
{
    std::vector<uint8_t> data = emscripten::convertJSArrayToNumberVector<uint8_t>( aBytes );
    std::ofstream        out( aPath, std::ios::binary );
    out.write( reinterpret_cast<const char*>( data.data() ), data.size() );
}


inline void WriteText( const std::string& aPath, const std::string& aData )
{
    std::ofstream out( aPath, std::ios::binary );
    out.write( aData.data(), aData.size() );
}


inline std::string ReadText( const std::string& aPath )
{
    std::ifstream      in( aPath, std::ios::binary );
    std::ostringstream ss;
    ss << in.rdbuf();
    return ss.str();
}


/// A file's contents, the file removed: a save read back is not kept in the virtual filesystem (its
/// files are JS memory, and a big board's save is tens of MB).
inline std::string TakeText( const std::string& aPath )
{
    std::string data = ReadText( aPath );
    unlink( aPath.c_str() );
    return data;
}


/// Remove a handle's directory of the virtual filesystem and everything in it.
inline void RemoveTree( const std::string& aDir )
{
    std::error_code ec;
    std::filesystem::remove_all( aDir, ec );
}


/// What KiCad said of files it can't load, on one line: where first, with the names that the files have in the project (@a
/// aDir: where they are in the virtual filesystem). KiCad says "Expecting '(' in '/work/3/a.kicad_sch', line 2, offset
/// 5.", which becomes "a.kicad_sch, line 2, offset 5: Expecting '('".
inline std::string LoadErrorText( wxString aError, const std::string& aDir )
{
    aError.Replace( wxString::FromUTF8( aDir + "/" ), wxEmptyString );
    static const std::regex where( "([^\n]+) in '([^'\n]*)', (line \\d+, offset \\d+)\\." );
    std::string said = std::regex_replace( std::string( aError.Trim( true ).Trim( false ).utf8_str() ), where, "$2, $3: $1" );
    std::replace( said.begin(), said.end(), '\n', ' ' );
    return said;
}


/// mkdir -p for the virtual filesystem.
inline void MakeDirs( const std::string& aDir )
{
    for( size_t i = 1; i <= aDir.size(); ++i )
    {
        if( i == aDir.size() || aDir[i] == '/' )
            mkdir( aDir.substr( 0, i ).c_str(), 0755 );
    }
}


inline val ToUint8Array( const std::string& aData )
{
    val view = val( emscripten::typed_memory_view( aData.size(),
                                                   reinterpret_cast<const uint8_t*>( aData.data() ) ) );
    // Copy out of the wasm heap: the view dies with aData.
    return val::global( "Uint8Array" ).new_( view );
}


/// {response: Uint8Array, result: JSON} (plugin_request.h)
inline val PluginVal( const SHAREDCOPPER::PLUGIN_REPLY& aReply )
{
    val r = val::object();
    r.set( "response", ToUint8Array( aReply.response ) );
    r.set( "result", aReply.result.dump() );
    return r;
}


inline std::string BytesOf( const val& aBytes )
{
    const std::vector<uint8_t> data = emscripten::convertJSArrayToNumberVector<uint8_t>( aBytes );
    return std::string( data.begin(), data.end() );
}


/// {width, height, level: Uint8Array}
inline val PreviewVal( const SHAREDCOPPER::IMAGE_PREVIEW& aPreview )
{
    val r = val::object();
    r.set( "width", aPreview.width );
    r.set( "height", aPreview.height );
    // (a copy, as above)
    r.set( "level", val::global( "Uint8Array" ).new_( val( emscripten::typed_memory_view( aPreview.level.size(),
                                                                                          aPreview.level.data() ) ) ) );
    return r;
}


/// The schematic viewer's side of the viewer* calls (sch_viewer.h), which take a board viewer's or a
/// schematic viewer's handle. embind_sch.cpp sets it; a core without the schematic has none.
struct SCH_VIEWER_CALLS
{
    std::string ( *backend )( int );
    void ( *free )( int );
    void ( *resize )( int, int, int );
    void ( *zoomFit )( int );
    void ( *pan )( int, double, double );
    void ( *zoom )( int, double, double, double );
    void ( *setViewport )( int, double, double, double );
    std::string ( *camera )( int );
    bool ( *render )( int, bool );
    std::string ( *frameStats )( int );
    std::string ( *hitTest )( int, double, double );
    std::string ( *highlight )( int );
    void ( *configure )( int, const std::string& );
    const uint8_t* ( *pixels )( int );
};

inline const SCH_VIEWER_CALLS*& SchViewerCalls()
{
    static const SCH_VIEWER_CALLS* calls = nullptr;
    return calls;
}

} // namespace SHAREDCOPPER::EMBIND

#endif
