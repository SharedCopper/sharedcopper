/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a 3D model's scene as binary glTF, for the browser's 3D view (M13).
 *
 * KiCad's viewers draw a model from the meshes and materials S3D::GetModel() flattens its scene into. This writes
 * those as one GLB: a mesh per material (a part of a few colors is a few draw calls however many of it a board has),
 * equal vertices once, normals in bytes (KHR_mesh_quantization). Its unit is KiCad's for a model's meshes, the
 * millimeter, and z is up, where glTF says meters and y up: a scene places it with the footprint's own matrix.
 */

#ifndef SHAREDCOPPER_MODEL_GLB_H
#define SHAREDCOPPER_MODEL_GLB_H

#include <string>

namespace SHAREDCOPPER
{
/// The GLB of a scene file (`.3dc`: model_scenes.h); empty with @a aError set when it can't be read or has no shapes
std::string SceneGlb( const std::string& aScenePath, std::string* aError );
} // namespace SHAREDCOPPER

#endif
