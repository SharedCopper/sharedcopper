/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: embedded files as a piece's state (embedded_piece.h). Derived from KiCad sources
 * (PANEL_EMBEDDED_FILES, the file parsers; Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "embedded_piece.h"

#include <embedded_files.h>

#include <wx/ffile.h>
#include <wx/filefn.h>
#include <wx/filename.h>
#include <wx/string.h>

#include <memory>

using json = nlohmann::json;

namespace
{

const char* fileTypeName( EMBEDDED_FILES::EMBEDDED_FILE::FILE_TYPE aType )
{
    using FT = EMBEDDED_FILES::EMBEDDED_FILE::FILE_TYPE;

    switch( aType )
    {
    case FT::DATASHEET: return "datasheet";
    case FT::FONT: return "font";
    case FT::MODEL: return "model";
    case FT::WORKSHEET: return "worksheet";
    default: return "other";
    }
}


EMBEDDED_FILES::EMBEDDED_FILE::FILE_TYPE fileTypeOf( const std::string& aName )
{
    using FT = EMBEDDED_FILES::EMBEDDED_FILE::FILE_TYPE;

    return aName == "datasheet" ? FT::DATASHEET
           : aName == "font"    ? FT::FONT
           : aName == "model"   ? FT::MODEL
           : aName == "worksheet" ? FT::WORKSHEET
                                  : FT::OTHER;
}


json entryOf( const EMBEDDED_FILES::EMBEDDED_FILE& aFile )
{
    return { { "type", fileTypeName( aFile.type ) },
             { "checksum", aFile.data_hash },
             { "data", aFile.compressedEncodedData } };
}


wxString wx( const std::string& aText )
{
    return wxString::FromUTF8( aText.c_str() );
}

} // namespace


json SHAREDCOPPER::EmbeddedJson( EMBEDDED_FILES& aFiles )
{
    json files = json::object();

    for( const auto& [name, file] : aFiles.EmbeddedFileMap() )
    {
        // (the save skips a file without data)
        if( !file || file->compressedEncodedData.empty() )
            continue;

        files[std::string( name.utf8_str() )] = entryOf( *file );
    }

    return json{ { "embedded_fonts", aFiles.GetAreFontsEmbedded() }, { "files", files } };
}


json SHAREDCOPPER::EmbeddedView( EMBEDDED_FILES& aFiles, json aState )
{
    for( auto& [name, file] : aState["files"].items() )
    {
        EMBEDDED_FILES::EMBEDDED_FILE* f = aFiles.GetEmbeddedFile( wx( name ) );
        file.erase( "data" );
        file["size"] = f ? (double) f->decompressedData.size() : 0.0;
    }

    return aState;
}


std::set<std::string> SHAREDCOPPER::EmbeddedSet( EMBEDDED_FILES& aFiles, const json& aState )
{
    std::set<std::string> changed;

    if( aState.contains( "embedded_fonts" ) && aState["embedded_fonts"].is_boolean()
        && aState["embedded_fonts"].get<bool>() != aFiles.GetAreFontsEmbedded() )
    {
        aFiles.SetAreFontsEmbedded( aState["embedded_fonts"].get<bool>() );
        changed.insert( "embedded_fonts" );
    }

    if( !aState.contains( "files" ) || !aState["files"].is_object() )
        return changed;

    json        now = EmbeddedJson( aFiles )["files"];
    const json& want = aState["files"];

    for( const auto& [name, file] : now.items() )
    {
        if( !want.contains( name ) )
        {
            aFiles.RemoveFile( wx( name ) );
            changed.insert( "files" );
        }
    }

    for( const auto& [name, file] : want.items() )
    {
        if( now.contains( name ) && now[name] == file )
            continue;

        // As the file's parser reads one (name, type, data, checksum)
        auto f = std::make_shared<EMBEDDED_FILES::EMBEDDED_FILE>();
        f->name = wx( name );
        f->type = fileTypeOf( file.value( "type", "other" ) );
        f->compressedEncodedData = file.value( "data", "" );
        f->data_hash = file.value( "checksum", "" );

        if( EMBEDDED_FILES::DecompressAndDecode( *f ) != EMBEDDED_FILES::RETURN_CODE::OK )
            continue;

        aFiles.RemoveFile( f->name );
        aFiles.AddFile( f );
        changed.insert( "files" );
    }

    return changed;
}


json SHAREDCOPPER::EmbeddedEntry( const std::string& aName, const std::string& aBytes, std::string* aError )
{
    *aError = "Failed to add file '" + aName + "'.";

    if( aName.empty() || aName.find( '/' ) != std::string::npos || aName.find( '\\' ) != std::string::npos )
        return nullptr;

    wxFileName fn( wxFileName::GetTempDir(), wx( aName ) );

    {
        wxFFile out( fn.GetFullPath(), wxS( "wb" ) );

        if( !out.IsOpened() || out.Write( aBytes.data(), aBytes.size() ) != aBytes.size() )
        {
            *aError = "Failed to read file '" + aName + "'.";
            return nullptr;
        }
    }

    EMBEDDED_FILES                 scratch;
    EMBEDDED_FILES::EMBEDDED_FILE* added = scratch.AddFile( fn, true );
    wxRemoveFile( fn.GetFullPath() );

    if( !added )
        return nullptr;

    aError->clear();
    return entryOf( *added );
}


bool SHAREDCOPPER::EmbeddedBytes( EMBEDDED_FILES& aFiles, const std::string& aName, std::string* aBytes )
{
    EMBEDDED_FILES::EMBEDDED_FILE* file = aFiles.GetEmbeddedFile( wx( aName ) );

    if( !file )
        return false;

    aBytes->assign( file->decompressedData.begin(), file->decompressedData.end() );
    return true;
}


std::string SHAREDCOPPER::EmbeddedCheck( const json& aState, std::string* aInvalid )
{
    json::json_pointer ptr( "/files" );

    if( aState.contains( ptr ) && !aState[ptr].is_object() )
    {
        *aInvalid = ptr.to_string();
        return "Embedded files are a list.";
    }

    if( aState.contains( "embedded_fonts" ) && !aState["embedded_fonts"].is_boolean() )
    {
        *aInvalid = "/embedded_fonts";
        return "Embed fonts is on or off.";
    }

    return "";
}
