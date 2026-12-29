/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a board as the shapes a 3D view draws (M13).
 *
 * KiCad's 3D viewer works a board out on the CPU first (BOARD_ADAPTER: each layer's polygons, the holes, the
 * heights and the stackup's colors), then draws it with fixed-function OpenGL and the stencil buffer, which a
 * browser has no equal to. This gives the first half to the page, which draws it: every layer as triangles with its
 * holes cut out and its outlines for the edges (RENDER_3D_OPENGL::bgWorker's booleans, done to the polygons rather
 * than in the stencil), the platings of the holes as rings, and where each footprint's models go.
 *
 * Lengths are mm; x to the right, y up, z out of the front, from the board's center (its middle in z too), as
 * KiCad's 3D space at the scale of a model.
 */

#ifndef SHAREDCOPPER_BOARD_SCENE_H
#define SHAREDCOPPER_BOARD_SCENE_H

#include <cstdint>
#include <string>
#include <vector>

class BOARD;
class FOOTPRINT;
class FP_3DMODEL;

namespace SHAREDCOPPER
{
/// What tells a footprint's model file from the others of a board: its name as written, and of an embedded file the
/// hash of what it holds and a space before that (two footprints can have different files of one name).
std::string BoardModelKey( const BOARD& aBoard, const FOOTPRINT& aFootprint, const FP_3DMODEL& aModel );

/// A model file embedded in footprint @a aFootprint (a KIID) or, as KiCad looks it up next, in the board:
/// {"ok", "data": base64} ("error" if neither has a file named @a aName).
std::string BoardEmbeddedModel( int aBoard, const std::string& aFootprint, const std::string& aName );

/**
 * The scene of a board, for a 3D view.
 *
 * @param aOptsJson {"layers": [names] (more than what is always given: inner copper, F.Fab, User.1, ...),
 *                   "clipSilk" (the silkscreen cut by the solder mask's openings, KiCad's "Clip silkscreen at solder
 *                   mask edges"; false)}
 * @return "SCS1", the head's length (uint32), the head (JSON, padded to 4 bytes), the numbers. Little endian. Head:
 *   {"origin": [x, y] (the center on the board, mm, y down as on the board), "size": [w, h], "thickness" (the body's),
 *    "outline" (what is wrong with the board's outline; "" when nothing is: then the parts are cut to its bounding box),
 *    "colors": {"board", "finish", "silkTop", "silkBottom", "maskTop", "maskBottom", "paste"}: [r, g, b, a],
 *    "parts": [{"kind": "board" | "copper" (under the mask) | "finish" (exposed, plated) | "mask" | "silk" | "paste" |
 *               "other" (a layer asked for) | "body" (a footprint's extruded body) | "pin" (its pins),
 *               "layer"?, "footprint"? (KIID), "color"? (a body's), "z": [low, high],
 *               "points", "triangles" (3 indices into points each, counterclockwise from above), "loops" (points in
 *               each outline: counterclockwise round the shape, clockwise round a hole), "loopPoints"}],
 *    "plating", "fill": the holes' copper, and the body left between a hole and what is cut out for its counterbore,
 *               countersink or back drill: 10 numbers each: x1, y1, x2, y2 (the ends of a slot; the same for a round
 *               hole), inner and outer radius at the top, the same at the bottom, z of the top, z of the bottom,
 *    "footprints": [{"id" (KIID), "reference", "value", "back", "type": "smd" | "tht" | "other", "dnp", "notInPos",
 *               "matrix" (a model's mm to the scene, column-major), "box": [x, y, w, h] (what the footprint covers, in
 *               its own mm, y up), "models": [{"file" (as written), "matrix", "opacity"}]}]}
 *   An array of numbers is {"at" (bytes into the numbers), "count"}: points, loopPoints, plating and fill are float32,
 *   triangles and loops are uint32.
 * @return empty with @a aError set when there is no such board.
 */
std::vector<uint8_t> BoardScene( int aBoard, const std::string& aOptsJson, std::string* aError );

/// The same, of a board that has no handle
std::vector<uint8_t> SceneOf( BOARD& aBoard, const std::string& aOptsJson, std::string* aError );
} // namespace SHAREDCOPPER

#endif
