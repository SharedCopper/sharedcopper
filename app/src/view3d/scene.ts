// SPDX-License-Identifier: AGPL-3.0-or-later
// A board's 3D scene as the core works it out (core-harness/src/board_scene.h), read, and made into meshes: each
// layer's flat shapes given their thickness, and the holes' platings turned into tubes. No drawing here (view.ts does
// that), so it runs and is tested anywhere.

/** Where an array of the scene's numbers is: bytes from the first number, and how many. */
export interface Numbers {
  at: number;
  count: number;
}
export type Rgba = [number, number, number, number];
export type PartKind = "board" | "copper" | "finish" | "mask" | "silk" | "paste" | "other" | "body" | "pin";

export interface ScenePart {
  kind: PartKind;
  /** The board layer's name, for a part that is (part of) one. */
  layer?: string;
  /** The footprint's KIID, for its extruded body and pins. */
  footprint?: string;
  color?: Rgba;
  metal?: boolean;
  /** Its bottom and top, mm. */
  z: [number, number];
  points: Numbers;
  triangles: Numbers;
  loops: Numbers;
  loopPoints: Numbers;
}

export interface SceneModel {
  /** As the footprint names it, "${KICAD10_3DMODEL_DIR}/Package_SO.3dshapes/SOIC-8.step". */
  file: string;
  /** Embedded in the footprint or the board: its content's hash. */
  embedded?: string;
  /** Column-major, from the model's millimeters to the scene. */
  matrix: number[];
  opacity: number;
}

export interface SceneFootprint {
  id: string;
  reference: string;
  value: string;
  back: boolean;
  type: "smd" | "tht" | "other";
  dnp: boolean;
  notInPos: boolean;
  matrix: number[];
  /** What it covers on the board, in its own millimeters: x, y, width, height. */
  box: [number, number, number, number];
  models: SceneModel[];
}

export interface SceneHead {
  /** The board's center in the board's own coordinates, mm. */
  origin: [number, number];
  size: [number, number];
  thickness: number;
  /** What is wrong with the board's outline, or "". */
  outline: string;
  colors: Record<"board" | "finish" | "silkTop" | "silkBottom" | "maskTop" | "maskBottom" | "paste", Rgba>;
  parts: ScenePart[];
  plating: Numbers;
  fill: Numbers;
  footprints: SceneFootprint[];
}

export interface BoardScene {
  head: SceneHead;
  floats(n: Numbers): Float32Array;
  uints(n: Numbers): Uint32Array;
}

export interface MeshData {
  positions: Float32Array;
  normals: Float32Array;
  index: Uint32Array;
}

const MAGIC = 0x31534353; // "SCS1", little endian

export function readScene(data: ArrayBuffer): BoardScene {
  const view = new DataView(data);
  if (data.byteLength < 8 || view.getUint32(0, true) !== MAGIC) throw new Error("not a board's 3D scene");
  const length = view.getUint32(4, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 8, length))) as SceneHead;
  const start = 8 + length;
  return {
    head,
    floats: (n) => new Float32Array(data, start + n.at, n.count),
    uints: (n) => new Uint32Array(data, start + n.at, n.count),
  };
}

/** Which faces a part's mesh has: its flat ones up, down, or both, and its walls. */
export interface Faces {
  up: boolean;
  down: boolean;
  walls: boolean;
}

/** Edges that turn less than this look round (a circle's), more look like a corner. */
const SMOOTH = Math.cos((32 * Math.PI) / 180);

/** A part's flat shapes with the thickness between its two heights. */
export function extrude(scene: BoardScene, part: ScenePart, faces: Faces): MeshData {
  const points = scene.floats(part.points);
  const triangles = scene.uints(part.triangles);
  const loops = scene.uints(part.loops);
  const loopPoints = scene.floats(part.loopPoints);
  const flat = points.length / 2;
  const edges = faces.walls ? loopPoints.length / 2 : 0;
  const caps = (faces.up ? 1 : 0) + (faces.down ? 1 : 0);
  const positions = new Float32Array((flat * caps + edges * 4) * 3);
  const normals = new Float32Array(positions.length);
  const index = new Uint32Array(triangles.length * caps + edges * 6);
  const [low, high] = part.z;
  let v = 0;
  let k = 0;
  const cap = (z: number, up: boolean) => {
    const base = v;
    for (let i = 0; i < flat; i++, v++) {
      positions[v * 3] = points[i * 2];
      positions[v * 3 + 1] = points[i * 2 + 1];
      positions[v * 3 + 2] = z;
      normals[v * 3 + 2] = up ? 1 : -1;
    }
    for (let i = 0; i < triangles.length; i += 3) {
      index[k++] = base + triangles[i];
      index[k++] = base + triangles[i + (up ? 1 : 2)];
      index[k++] = base + triangles[i + (up ? 2 : 1)];
    }
  };
  if (faces.up) cap(high, true);
  if (faces.down) cap(low, false);
  if (!edges) return { positions, normals, index };

  // The walls: the shape is on the left of its loops' direction, so an edge faces to its right
  let first = 0;
  for (const n of loops) {
    const nx = new Float32Array(n);
    const ny = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = first + i;
      const b = first + ((i + 1) % n);
      const dx = loopPoints[b * 2] - loopPoints[a * 2];
      const dy = loopPoints[b * 2 + 1] - loopPoints[a * 2 + 1];
      const d = Math.hypot(dx, dy) || 1;
      nx[i] = dy / d;
      ny[i] = -dx / d;
    }
    for (let i = 0; i < n; i++) {
      const after = (i + 1) % n;
      const put = (point: number, neighbor: number) => {
        // Round corners share a normal with the edge beside them
        let x = nx[i];
        let y = ny[i];
        if (x * nx[neighbor] + y * ny[neighbor] > SMOOTH) {
          x += nx[neighbor];
          y += ny[neighbor];
          const d = Math.hypot(x, y);
          x /= d;
          y /= d;
        }
        for (const z of [low, high]) {
          positions[v * 3] = loopPoints[(first + point) * 2];
          positions[v * 3 + 1] = loopPoints[(first + point) * 2 + 1];
          positions[v * 3 + 2] = z;
          normals[v * 3] = x;
          normals[v * 3 + 1] = y;
          v++;
        }
      };
      const base = v;
      put(i, (i + n - 1) % n);
      put(after, after);
      index[k++] = base;
      index[k++] = base + 2;
      index[k++] = base + 3;
      index[k++] = base;
      index[k++] = base + 3;
      index[k++] = base + 1;
    }
    first += n;
  }
  return { positions, normals, index };
}

/** Holes that look the same: one shape, and the places it is at (x and y of each). */
export interface RingGroup {
  mesh: MeshData;
  at: Float32Array;
}

/** Numbers of one ring in the scene's plating and fill. */
export const RING = 10;

/** The scene's rings (a hole's plating, or what is left of the board round it), one mesh per kind of hole. */
export function ringGroups(rings: Float32Array): RingGroup[] {
  const kinds = new Map<string, { first: number; at: number[] }>();
  const um = (v: number) => Math.round(v * 1000);
  for (let i = 0; i + RING <= rings.length; i += RING) {
    const r = rings.subarray(i, i + RING);
    const key = [r[2] - r[0], r[3] - r[1], ...r.subarray(4)].map(um).join();
    let kind = kinds.get(key);
    if (!kind) kinds.set(key, (kind = { first: i, at: [] }));
    kind.at.push(r[0], r[1]);
  }
  return [...kinds.values()].map(({ first, at }) => ({ mesh: ring(rings.subarray(first, first + RING)), at: new Float32Array(at) }));
}

/** Segments round a hole: enough that it looks round next to the parts on it. */
export const segments = (radius: number) => Math.min(64, Math.max(16, Math.round(Math.sqrt(radius) * 32) & ~3));

/** One ring, its first end at the origin: a tube with a wall, whose radii may differ from its top to its bottom. */
export function ring(r: ArrayLike<number>): MeshData {
  const dx = r[2] - r[0];
  const dy = r[3] - r[1];
  const [inTop, outTop, inBottom, outBottom, top, bottom] = [r[4], r[5], r[6], r[7], r[8], r[9]];
  const n = segments(Math.max(outTop, outBottom));
  const slot = Math.hypot(dx, dy) > 1e-6;
  const turn = slot ? Math.atan2(dy, dx) - Math.PI / 2 : 0;
  // Directions round the hole, and the end of the slot each belongs to: half a turn round each
  const round: [x: number, y: number, cx: number, cy: number][] = [];
  const arc = (from: number, to: number, cx: number, cy: number) => {
    for (let i = from; i <= to; i++) {
      const a = turn + (i / n) * 2 * Math.PI;
      round.push([Math.cos(a), Math.sin(a), cx, cy]);
    }
  };
  if (slot) {
    arc(0, n / 2, dx, dy);
    arc(n / 2, n, 0, 0);
  } else arc(0, n - 1, 0, 0);

  const positions: number[] = [];
  const normals: number[] = [];
  const index: number[] = [];
  /** A band round the hole from (radius, height) to (radius, height), facing left of the way from one to the other. */
  const band = (r1: number, z1: number, r2: number, z2: number) => {
    const length = Math.hypot(r2 - r1, z2 - z1);
    if (length < 1e-9 || (r1 < 1e-9 && r2 < 1e-9)) return;
    const nr = -(z2 - z1) / length;
    const nz = (r2 - r1) / length;
    const base = positions.length / 3;
    for (const [x, y, cx, cy] of round) {
      positions.push(cx + x * r1, cy + y * r1, z1, cx + x * r2, cy + y * r2, z2);
      normals.push(x * nr, y * nr, nz, x * nr, y * nr, nz);
    }
    for (let i = 0; i < round.length; i++) {
      const a = base + i * 2;
      const b = base + ((i + 1) % round.length) * 2;
      index.push(a, a + 1, b + 1, a, b + 1, b);
    }
  };
  band(inBottom, bottom, inTop, top); // the wall inside, toward the middle
  band(inTop, top, outTop, top); // the top
  band(outTop, top, outBottom, bottom); // the wall outside
  band(outBottom, bottom, inBottom, bottom); // the bottom
  return { positions: new Float32Array(positions), normals: new Float32Array(normals), index: new Uint32Array(index) };
}
