/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: 3D models in the core, through KiCad's own scene cache (M13's foundation).
 *
 * KiCad turns a model file (STEP, IGES, VRML, X3D) into a SCENEGRAPH with a loader plugin (plugins/3d: OCCT for
 * STEP/IGES) that S3D_CACHE finds through S3D_PLUGIN_MANAGER, and keeps the result as a `.3dc` scene file. The
 * core has no loaders: OCCT stays out of the module the browsers load. The models module (kicad-web-models,
 * models_embind.cpp) runs KiCad's loaders and writes each model's scene as a `.3dc` file named by the SHA-256 of
 * the model file; the host puts those in a folder and names it in the core's environment (MODEL_SCENES_ENV). The
 * core's S3D_PLUGIN_MANAGER (model_scenes.cpp) "loads" a model by reading its scene from there, so S3D_CACHE, the
 * board adapter and the raytracer run unchanged.
 */

#ifndef SHAREDCOPPER_MODEL_SCENES_H
#define SHAREDCOPPER_MODEL_SCENES_H

#include <string>

namespace SHAREDCOPPER
{
/// The loader tag the models module writes into each scene and the core's plugin manager accepts (KiCad's
/// "<plugin>:<version>"). Bump the version when what the scenes hold changes (KiCad's loaders, their options or
/// OCCT): the core then refuses older scenes. Hosts keep scenes per models module build anyway.
inline constexpr const char* MODEL_SCENE_TAG = "SHAREDCOPPER_MODELS:1";

/// The environment variable naming the folder of scenes the core reads
inline constexpr const char* MODEL_SCENES_ENV = "SHAREDCOPPER_3D_SCENES";

/// A model file's scene file name: the lowercase hex SHA-256 of its bytes, then ".3dc"; empty if unreadable
/// (model_scene_name.cpp: the core and the models module both name scenes with it)
std::string ModelSceneName( const std::string& aModelPath );

/// The models of a loaded board's footprints as the 3D view resolves them (the raytracer's own loop:
/// create_scene.cpp), for the host to provide scenes for before a render.
/// @return JSON {"ok", "error"?, "projectDir" (the board's project folder, with a trailing slash), "center" ([x, y] of
///         the board's outline, nm), "models": [{"footprint" (KIID), "reference", "model" (as written), "expanded" (its variables expanded: where the file would be, absolute
///         or relative to the project), "path" (the file found; "" when not found), "scene" (ModelSceneName of the
///         file; "" when not found)}]}
std::string PcbModels( int aBoard );
} // namespace SHAREDCOPPER

#endif
