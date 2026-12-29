// SPDX-License-Identifier: AGPL-3.0-or-later
// A picture of the board made by KiCad's raytracer, in this browser's own core (core-harness/src/board_render.h). The
// core takes it a step at a time, so that the page and the board stay usable meanwhile; the models are those the 3D
// view shows, handed over with their own colors (server's GLB, core-harness/src/model_glb.cpp).

import type { BufferAttribute, InterleavedBufferAttribute, Material, Mesh } from "three";
import { Color, Matrix3, Vector3 } from "three";
import type { CoreClient } from "../client";
import type { BoardRenderImage, BoardRenderOptions } from "../protocol";
import type { Models } from "./models";
import type { SceneFootprint } from "./scene";

/** The most pixels a picture may have, and the most and fewest each way (board_render.cpp's own limits). */
export const MAX_PIXELS = 24_000_000;
export const MAX_SIDE = 8192;
export const MIN_SIDE = 64;

/** A material as KiCad has it: colors as sRGB numbers, 0 to 1. */
interface KicadMaterial {
  ambient: number[];
  diffuse: number[];
  emissive: number[];
  specular: number[];
  shininess: number;
  transparency: number;
}

type Attribute = BufferAttribute | InterleavedBufferAttribute;

/** A model's meshes as the core reads them: "SCM1", how long the head is, the head (JSON), and the numbers. */
export function packModel(meshes: Mesh[]): ArrayBuffer {
  const materials: KicadMaterial[] = [];
  const known = new Map<Material, number>();
  const chunks: (Float32Array | Uint32Array)[] = [];
  let size = 0;
  const put = (numbers: Float32Array | Uint32Array) => {
    const at = size;
    chunks.push(numbers);
    size += numbers.byteLength;
    return { at, count: numbers.length };
  };
  /** (Read one by one: a model's normals and colors are whole numbers that stand for fractions) */
  const triples = (from: Attribute, change?: (v: Vector3) => void) => {
    const out = new Float32Array(from.count * 3);
    const v = new Vector3();
    for (let i = 0; i < from.count; i++) {
      v.set(from.getX(i), from.getY(i), from.getZ(i));
      change?.(v);
      v.toArray(out, i * 3);
    }
    return put(out);
  };

  const list = meshes.map((mesh) => {
    const material = mesh.material as Material;
    let index = known.get(material);
    if (index === undefined) {
      const own = (material.userData as { kicad?: KicadMaterial }).kicad;
      if (!own) throw new Error("a model came without KiCad's materials");
      known.set(material, (index = materials.push(own) - 1));
    }
    const g = mesh.geometry;
    const turn = new Matrix3().getNormalMatrix(mesh.matrixWorld);
    const color = new Color();
    const faces = g.index ? Uint32Array.from(g.index.array) : Uint32Array.from({ length: g.attributes.position.count }, (_, i) => i);
    return {
      material: index,
      positions: triples(g.attributes.position, (v) => v.applyMatrix4(mesh.matrixWorld)),
      normals: triples(g.attributes.normal, (v) => v.applyMatrix3(turn).normalize()),
      ...(g.attributes.color
        ? {
            colors: triples(g.attributes.color, (v) => {
              color.setRGB(v.x, v.y, v.z).convertLinearToSRGB();
              v.set(color.r, color.g, color.b);
            }),
          }
        : {}),
      index: put(faces),
    };
  });

  const text = JSON.stringify({ materials, meshes: list });
  const head = new TextEncoder().encode(text.padEnd(text.length + 3));
  const length = head.length - (head.length % 4);
  const out = new Uint8Array(8 + length + size);
  out.set(new TextEncoder().encode("SCM1"));
  new DataView(out.buffer).setUint32(4, length, true);
  out.set(head.subarray(0, length), 8);
  let at = 8 + length;
  for (const c of chunks) {
    out.set(new Uint8Array(c.buffer, c.byteOffset, c.byteLength), at);
    at += c.byteLength;
  }
  return out.buffer;
}

/** The models @a footprints have, each once, by the name the core asks for it with. One that isn't there is left out. */
export async function packModels(footprints: SceneFootprint[], models: Models): Promise<Map<string, ArrayBuffer>> {
  const wanted = new Map<string, Promise<Mesh[]>>();
  for (const f of footprints) {
    for (const m of f.models) {
      const key = m.embedded ? `${m.embedded} ${m.file}` : m.file;
      if (!wanted.has(key)) wanted.set(key, models.get(m.file, m.embedded ? { hash: m.embedded, footprint: f.id } : undefined));
    }
  }
  const out = new Map<string, ArrayBuffer>();
  const there = await Promise.allSettled(wanted.values());
  for (const [i, key] of [...wanted.keys()].entries()) {
    const r = there[i];
    if (r.status === "fulfilled") out.set(key, packModel(r.value));
  }
  return out;
}

/** How many of the picture's pixels go into one of the pictures on the way, each way. */
export const everyFor = (width: number, height: number, across: number) => Math.max(1, Math.ceil(Math.max(width, height) / across));

export interface RenderWatch {
  /** How far it is, 0 to 1, and what there is of the picture so far (every so many pixels). */
  onProgress?(progress: number, soFar: BoardRenderImage | null): void;
  /** The pictures on the way are at most this many pixels across. */
  across?: number;
}

/** The renders asked for: the core has one at a time, so a new one ends the one before. */
let last = 0;

/** Renders the board. Null when @a signal ended it, or another render did. */
export async function renderBoard(client: CoreClient, options: BoardRenderOptions, models: Map<string, ArrayBuffer>, signal: AbortSignal, watch: RenderWatch = {}): Promise<BoardRenderImage | null> {
  const mine = ++last;
  const over = () => signal.aborted || mine !== last;
  // (Copies: the packed models are kept for the next picture)
  const list = [...models].map(([key, data]) => ({ key, data: data.slice(0) }));
  await client.request(
    "sharedcopper.board3d.v1.RenderStart",
    { options, models: list },
    list.map((m) => m.data),
  );
  const every = everyFor(options.width, options.height, watch.across ?? 640);
  try {
    while (!over()) {
      const step = await client.request("sharedcopper.board3d.v1.RenderStep", { every: watch.onProgress ? every : 0 });
      if (over()) break;
      if (step.done) return step.image;
      watch.onProgress?.(step.progress, step.image);
    }
    return null;
  } finally {
    if (mine === last) await client.request("sharedcopper.board3d.v1.RenderEnd", {});
  }
}
