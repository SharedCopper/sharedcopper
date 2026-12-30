/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the models module (kicad-web-models), M13's "OCCT as a lazily loaded wasm module". KiCad's own 3D model
 * loaders (plugins/3d: OCCT for STEP and IGES, KiCad's VRML/X3D parser) turn a model file into its scene, written
 * as KiCad's `.3dc` scene file under the name the core looks for (model_scenes.h, model_load.h).
 *
 *   convert(modelPath, outDir) -> JSON {"ok", "scene" (file name written in outDir), "error"?}
 *   sceneGlb(scenePath) -> Uint8Array   such a scene as binary glTF, for the browser's 3D view (model_glb.h)
 *   setEnv(name, value)
 */

#include "model_glb.h"
#include "model_load.h"
#include "model_scenes.h"

#include <plugins/3dapi/ifsg_api.h>

#include <emscripten/bind.h>
#include <emscripten/val.h>
#include <nlohmann/json.hpp>
#include <wx/init.h>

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

    std::string error;
    SCENEGRAPH* graph = SHAREDCOPPER::LoadModelScene( aModel, &error );

    if( !graph )
        return fail( error ).dump();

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
