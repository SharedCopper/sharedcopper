/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the core's 3D model plugin manager and the board's model list (model_scenes.h). Built in place of
 * KiCad's 3d-viewer/3d_cache/3d_plugin_manager.cpp, which finds loader plugins as shared libraries: the core
 * links none, and reads each model's scene, made by the models module, from the host's folder instead. The core with
 * OCCT has the loaders themselves (SetModelLoader()).
 * Compiled against pcbnew's and the 3D viewer's headers.
 */

#include "model_scenes.h"
#include "harness.h"

#include <3d_cache/3d_cache.h>
#include <3d_cache/3d_plugin_manager.h>
#include <3d_canvas/board_adapter.h>
#include <board.h>
#include <board_design_settings.h>
#include <common.h>
#include <filename_resolver.h>
#include <footprint.h>
#include <plugins/3dapi/ifsg_api.h>
#include <project_pcb.h>

#include <nlohmann/json.hpp>
#include <wx/filename.h>
#include <wx/utils.h>

#include <cstring>
#include <set>


namespace
{

SHAREDCOPPER::MODEL_LOADER g_loader = nullptr;


bool checkTag( const char* aTag, void* aPluginMgr )
{
    return aPluginMgr && static_cast<S3D_PLUGIN_MANAGER*>( aPluginMgr )->CheckTag( aTag );
}

} // namespace


void SHAREDCOPPER::SetModelLoader( MODEL_LOADER aLoader )
{
    g_loader = aLoader;
}


S3D_PLUGIN_MANAGER::S3D_PLUGIN_MANAGER()
{
    m_FileFilters.emplace_back( _( "All Files" ) + wxT( " (*.*)|*.*" ) );
}


S3D_PLUGIN_MANAGER::~S3D_PLUGIN_MANAGER() = default;


std::list<wxString> const* S3D_PLUGIN_MANAGER::GetFileFilters( void ) const noexcept
{
    return &m_FileFilters;
}


SCENEGRAPH* S3D_PLUGIN_MANAGER::Load3DModel( const wxString& aFileName, std::string& aPluginInfo )
{
    wxString dir;

    if( !wxGetEnv( wxString::FromUTF8( SHAREDCOPPER::MODEL_SCENES_ENV ), &dir ) || dir.empty() )
    {
        if( !g_loader )
            return nullptr;

        SCENEGRAPH* scene = g_loader( std::string( aFileName.utf8_str() ) );

        if( scene )
            aPluginInfo = SHAREDCOPPER::MODEL_SCENE_TAG;

        return scene;
    }

    std::string name = SHAREDCOPPER::ModelSceneName( std::string( aFileName.utf8_str() ) );

    if( name.empty() )
        return nullptr;

    wxFileName scene( dir, wxString::FromUTF8( name ) );

    if( !scene.FileExists() )
        return nullptr;

    SGNODE* node = S3D::ReadCache( scene.GetFullPath().utf8_str(), this, checkTag );

    if( !node )
        return nullptr;

    aPluginInfo = SHAREDCOPPER::MODEL_SCENE_TAG;
    // A scene file's root is a SCENEGRAPH; SGNODE is its opaque handle here (3d_cache.cpp casts the same way)
    return reinterpret_cast<SCENEGRAPH*>( node );
}


void S3D_PLUGIN_MANAGER::ClosePlugins( void )
{
}


bool S3D_PLUGIN_MANAGER::CheckTag( const char* aTag )
{
    return aTag && strcmp( aTag, SHAREDCOPPER::MODEL_SCENE_TAG ) == 0;
}


void SHAREDCOPPER::PcbHideModels( int aBoard, const std::string& aKiidsJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return;

    std::set<KIID> hidden;

    for( const nlohmann::json& kiid : nlohmann::json::parse( aKiidsJson ) )
        hidden.insert( KIID( wxString::FromUTF8( kiid.get<std::string>() ) ) );

    for( FOOTPRINT* fp : board->Footprints() )
    {
        if( hidden.contains( fp->m_Uuid ) )
        {
            for( FP_3DMODEL& model : fp->Models() )
                model.m_Show = false;
        }
    }
}


std::string SHAREDCOPPER::PcbModels( int aBoard )
{
    using json = nlohmann::json;
    BOARD* board = GetBoard( aBoard );

    if( !board || !board->GetProject() )
        return json{ { "ok", false }, { "error", "bad board handle" }, { "models", json::array() } }.dump();

    // ${KIPRJMOD} as this board's folder, not the first project's (harness.h)
    PROJECT_DIR_ENV projectDir( wxFileName( board->GetProject()->GetProjectFullName() ).GetPath() );
    S3D_CACHE*      cache = PROJECT_PCB::Get3DCacheManager( board->GetProject() );
    BOARD_ADAPTER   adapter;
    adapter.SetBoard( board );
    adapter.Set3dCacheManager( cache );

    json models = json::array();

    for( FOOTPRINT* fp : board->Footprints() )
    {
        const wxString basePath = adapter.GetFootprintLibraryPath( fp );

        for( const FP_3DMODEL& model : fp->Models() )
        {
            if( !model.m_Show || model.m_Filename.empty() )
                continue;

            std::vector<const EMBEDDED_FILES*> embedded{ fp->GetEmbeddedFiles(), board->GetEmbeddedFiles() };
            wxString path = cache->GetResolver()->ResolvePath( model.m_Filename, basePath, std::move( embedded ) );
            std::string pathUtf8( path.utf8_str() );

            // Where the file would be: its variables expanded (an absolute path in the virtual filesystem, or one
            // relative to the project), for the host to put a missing file there
            wxFileName expanded( ExpandEnvVarSubstitutions( model.m_Filename, board->GetProject() ) );

            if( expanded.IsAbsolute() )
                expanded.Normalize( wxPATH_NORM_DOTS | wxPATH_NORM_ABSOLUTE );

            models.push_back( { { "footprint", std::string( fp->m_Uuid.AsString().utf8_str() ) },
                                { "reference", std::string( fp->GetReference().utf8_str() ) },
                                { "model", std::string( model.m_Filename.utf8_str() ) },
                                { "expanded", std::string( expanded.GetFullPath( wxPATH_UNIX ).utf8_str() ) },
                                { "path", pathUtf8 },
                                { "scene", path.empty() ? std::string() : ModelSceneName( pathUtf8 ) } } );
        }
    }

    // (as KiCad's Export 3D Model finds the board's center)
    const VECTOR2I center = board->ComputeBoundingBox( true, true ).GetCenter();

    const BOARD_DESIGN_SETTINGS& bds = board->GetDesignSettings();

    return json{ { "ok", true },
                 { "drillOrigin", { bds.GetAuxOrigin().x, bds.GetAuxOrigin().y } },
                 { "gridOrigin", { bds.GetGridOrigin().x, bds.GetGridOrigin().y } },
                 { "projectDir", std::string( board->GetProject()->GetProjectPath().utf8_str() ) },
                 { "center", { center.x, center.y } },
                 { "models", models } }
            .dump();
}
