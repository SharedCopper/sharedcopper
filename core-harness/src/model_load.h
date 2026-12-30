/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a 3D model file as its scene, with KiCad's own loaders (plugins/3d: OCCT for STEP and IGES, KiCad's
 * VRML/X3D parser). They run as KiCad's loader plugins do for S3D_CACHE (oce.cpp and vrml/plugin.cpp's Load(), with the
 * default import options), so the scene is the one that KiCad's 3D viewer would get. Only the modules with OCCT have
 * it: the models module (models_embind.cpp) and the core with OCCT (pcb_exports_3d.cpp).
 */

#ifndef SHAREDCOPPER_MODEL_LOAD_H
#define SHAREDCOPPER_MODEL_LOAD_H

#include <string>

class SCENEGRAPH;

namespace SHAREDCOPPER
{
/// The scene of the model file @a aPath, the caller's to destroy, or null and why in @a aError.
/// What the file holds counts, not its name: a STEP file may stand where a board names a VRML one.
SCENEGRAPH* LoadModelScene( const std::string& aPath, std::string* aError );
} // namespace SHAREDCOPPER

#endif
