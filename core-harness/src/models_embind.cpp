/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the models module (kicad-web-models), M13's "OCCT as a lazily loaded wasm module". KiCad's own 3D model
 * loaders (plugins/3d: OCCT for STEP and IGES, KiCad's VRML/X3D parser) turn a model file into its scene, written
 * as KiCad's `.3dc` scene file under the name the core looks for (model_scenes.h). The loaders run as KiCad's
 * loader plugins do for S3D_CACHE (oce.cpp and vrml/plugin.cpp's Load(), with the default import options),
 * so the core sees the scene KiCad's 3D viewer would.
 *
 *   convert(modelPath, outDir) -> JSON {"ok", "scene" (file name written in outDir), "error"?}
 *   sceneGlb(scenePath) -> Uint8Array   such a scene as binary glTF, for the browser's 3D view (model_glb.h)
 *   setEnv(name, value)
 */

#include "model_glb.h"
#include "model_scenes.h"

#include <plugins/3d/model_import_internal.h>
#include <plugins/3d/oce/loadmodel.h>
#include <plugins/3d/vrml/loadmodel.h>
#include <plugins/3dapi/ifsg_api.h>

#include <emscripten/bind.h>
#include <emscripten/val.h>
#include <nlohmann/json.hpp>
#include <wx/filename.h>
#include <wx/init.h>
#include <wx/log.h>

#include <cstdlib>
#include <stdexcept>
#include <string>

using json = nlohmann::json;

namespace
{

json fail( const std::string& aError )
{
    return json{ { "ok", false }, { "error", aError } };
}


std::string convert( const std::string& aModel, const std::string& aOutDir )
{
    static wxInitializer wx;    // wxString, wxFileName, wxLog: wx's base library, no GUI

    std::string scene = SHAREDCOPPER::ModelSceneName( aModel );

    if( scene.empty() )
        return fail( "cannot read " + aModel ).dump();

    wxFileName fileName( wxString::FromUTF8( aModel ) );
    std::string ext = fileName.GetExt().Lower().ToStdString();
    std::string name = fileName.GetFullName().Lower().ToStdString();

    bool occ = ext == "stp" || ext == "step" || ext == "stpz" || ext == "stepz" || ext == "igs" || ext == "iges"
               || name.ends_with( ".stp.gz" ) || name.ends_with( ".step.gz" );
    bool vrml = ext == "wrl" || ext == "wrz" || ext == "x3d";

    if( !occ && !vrml )
        return fail( "not a 3D model format KiCad reads: " + fileName.GetFullName().ToStdString() ).dump();

    S3D::MODEL_IMPORT_OPTIONS options;    // the loader plugins' defaults
    MODEL_IMPORT_STATUS       status;
    SCENEGRAPH*               graph = nullptr;

    {
        S3D::MODEL_IMPORT_LOCK      lock;
        MODEL_IMPORT_NUMERIC_LOCALE locale;
        wxLogNull                   quiet;

        graph = occ ? LoadModel( aModel.c_str(), &options, &status )
                    : LoadVRMLModel( aModel.c_str(), &options, &status );
    }

    if( !graph )
        return fail( status.diagnostic.empty() ? "the file is damaged, or isn't what its name says" : status.diagnostic ).dump();

    std::string out = aOutDir + "/" + scene;
    bool        written = S3D::WriteCache( out.c_str(), true, reinterpret_cast<SGNODE*>( graph ),
                                           SHAREDCOPPER::MODEL_SCENE_TAG );
    S3D::DestroyNode( reinterpret_cast<SGNODE*>( graph ) );

    if( !written )
        return fail( "could not write " + out ).dump();

    return json{ { "ok", true }, { "scene", scene } }.dump();
}


emscripten::val sceneGlb( const std::string& aScene )
{
    static wxInitializer wx;
    std::string          err;
    std::string          glb = SHAREDCOPPER::SceneGlb( aScene, &err );

    if( glb.empty() )
        throw std::runtime_error( "sceneGlb: " + err );

    // (copied out of the wasm heap: the view dies with glb)
    return emscripten::val::global( "Uint8Array" )
            .new_( emscripten::val( emscripten::typed_memory_view(
                    glb.size(), reinterpret_cast<const uint8_t*>( glb.data() ) ) ) );
}


void setEnv( const std::string& aName, const std::string& aValue )
{
    setenv( aName.c_str(), aValue.c_str(), 1 );
}

} // namespace


EMSCRIPTEN_BINDINGS( kicad_web_models )
{
    emscripten::function( "convert", &convert );
    emscripten::function( "sceneGlb", &sceneGlb );
    emscripten::function( "setEnv", &setEnv );
}
