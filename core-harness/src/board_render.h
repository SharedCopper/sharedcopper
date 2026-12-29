/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a picture of a board, traced by KiCad's raytracer (M13 d, Render Image).
 *
 * It runs in the page's own core, on the board as it is there, from where the 3D view looks. The raytracer works in
 * steps of under a second, so the page gets progress and the picture so far, and edits go on in between. The models
 * are the ones the page shows already (BOARD_ADAPTER::m_ModelSource, KiCad patch 0165): the core reads no model files.
 *
 * One render at a time: starting another ends the one before.
 */

#ifndef SHAREDCOPPER_BOARD_RENDER_H
#define SHAREDCOPPER_BOARD_RENDER_H

#include <cstdint>
#include <string>
#include <vector>

namespace SHAREDCOPPER
{
/**
 * Start a render of a board.
 *
 * @param aOptsJson {"width", "height": the picture's pixels,
 *   "camera": {"projection": "perspective" | "orthographic", "direction": {"azimuth", "polar"} (radians),
 *              "target": [x, y, z] (mm, as in the board's scene: board_scene.h), "distance" (mm)},
 *   "halfAngle": half of the view's height, radians,
 *   "shown": {"board", "mask", "silk", "paste", "tht", "smd", "other", "dnp", "notInPos"}: true or false,
 *   "clipSilk",
 *   "background": "transparent" | "gradient" (KiCad's) | [r, g, b] (0 to 1),
 *   "shadows", "reflections", "textures" (the materials' fine relief), "floor" (one under the board, which takes its
 *   shadow)}
 * @return {"ok", "error"?}
 */
std::string BoardRenderStart( int aBoard, const std::string& aOptsJson );

/**
 * One of the models, before the first step.
 *
 * @param aKey the file as the footprint names it, or, of an embedded one, its hash, a space and that name (as in the
 *   board's scene: "embedded" and "file").
 * @param aModel "SCM1", the head's length (uint32), the head (JSON, padded to 4 bytes), the numbers. Little endian. Head:
 *   {"materials": [{"ambient", "diffuse", "emissive", "specular": [r, g, b] (sRGB), "shininess", "transparency"}],
 *    "meshes": [{"material" (an index), "positions", "normals", "colors"? (sRGB), "index"}]}, each of a mesh's
 *   {"at" (bytes into the numbers), "count"}: floats, but index is uint32. Lengths in mm.
 */
std::string BoardRenderModel( const std::string& aKey, const std::vector<uint8_t>& aModel );

/// Go on for a moment: {"ok", "error"?, "progress" (0 to 1), "done"}
std::string BoardRenderStep();

/// The picture so far: RGBA, not premultiplied, top row first, every @a aEvery th pixel both ways. Empty: there is none.
std::vector<uint8_t> BoardRenderImage( int aEvery, int* aWidth, int* aHeight );

/// Leave it, done or not
void BoardRenderEnd();

/// The board goes (FreeBoard())
void BoardRenderForget( int aBoard );
} // namespace SHAREDCOPPER

#endif
