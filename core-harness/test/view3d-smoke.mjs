// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of Render Image (core-harness/src/board_render.cpp) under Node: a board from above, a step at a time,
// is where the camera says it is; a model given to it stands on its part; what is asked for wrongly says so; a board
// closed during a render takes the render with it.
//
//   node view3d-smoke.mjs <kicad-web-core.mjs> <board.kicad_pcb>

import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";

const [modulePath, pcb] = process.argv.slice(2);
const { default: create } = await import(pathToFileURL(modulePath).href);
const core = await create();
const cfg = "/home/web_user/.config/kicad/10.99";
core.FS.mkdirTree(cfg);
core.FS.writeFile(`${cfg}/kicad_advanced`, "MaximumThreads=4\n");
core.init("{}");

const J = JSON.parse;
let failed = 0;
const check = (name, ok, extra) => {
  if (!ok) failed++;
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(extra ?? {}).slice(0, 900)}`}`);
};
const load = () => core.loadBoardNamed(new Uint8Array(readFileSync(pcb)), null, basename(pcb));
const board = load();

// The scene the page has: how large the board is, and the files its models are in
const bytes = core.boardScene(board, "{}");
const head = J(new TextDecoder().decode(bytes.slice(8, 8 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(4, true))));
const [w, h] = head.size;
const half = (17 * Math.PI) / 180;
const W = 400;
const H = 300;
const distance = (Math.max(h, (w * H) / W) * 1.25) / (2 * Math.tan(half));
const shown = { board: true, mask: true, silk: true, paste: false, tht: true, smd: true, other: true, dnp: true, notInPos: true };
/** From above, the board's top up. */
const options = (change = {}) => ({
  width: W,
  height: H,
  camera: { projection: "orthographic", direction: { azimuth: 0, polar: 0.001 }, target: [0, 0, 0], distance },
  halfAngle: half,
  shown,
  clipSilk: false,
  antialias: true,
  background: "transparent",
  shadows: true,
  reflections: true,
  textures: true,
  floor: false,
  ...change,
});
const run = (o, models = []) => {
  const start = J(core.boardRenderStart(board, JSON.stringify(o)));
  if (!start.ok) return { error: start.error };
  for (const [key, data] of models) {
    const r = J(core.boardRenderModel(key, data));
    if (!r.ok) return { error: r.error };
  }
  const progress = [];
  let s;
  do {
    s = J(core.boardRenderStep());
    if (!s.ok) return { error: s.error };
    progress.push(s.progress);
  } while (!s.done && progress.length < 1000);
  const image = core.boardRenderImage(1);
  const small = core.boardRenderImage(4);
  core.boardRenderEnd();
  return { progress, image, small };
};
const at = (i, x, y) => String(i ? [...i.data.subarray((y * i.width + x) * 4, (y * i.width + x) * 4 + 4)] : []);
/** The box of what isn't background, in pixels. */
const extent = (i) => {
  const box = [i.width, i.height, 0, 0];
  for (let y = 0; y < i.height; y++) {
    for (let x = 0; x < i.width; x++) {
      if (i.data[(y * i.width + x) * 4 + 3] < 128) continue;
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x + 1);
      box[3] = Math.max(box[3], y + 1);
    }
  }
  return box;
};

const bare = run(options());
check("it is made", bare.image?.width === W && bare.image.height === H && bare.image.data.length === W * H * 4, { error: bare.error });
check("progress only goes up, to 1", bare.progress?.every((p, i, a) => p >= 0 && p <= 1 && (!i || p >= a[i - 1])) && bare.progress.at(-1) === 1, bare.progress);
check("every fourth pixel is a smaller picture", bare.small?.width === W / 4 && bare.small.height === H / 4 && at(bare.small, 50, 37) === at(bare.image, 200, 148));
const scale = H / (2 * Math.tan(half) * distance);
const expected = [W / 2 - (w * scale) / 2, H / 2 - (h * scale) / 2, W / 2 + (w * scale) / 2, H / 2 + (h * scale) / 2];
const box = extent(bare.image);
check("the board is where the camera has it, on nothing", box.every((v, i) => Math.abs(v - expected[i]) <= 2), { box, expected });

const white = run(options({ background: [1, 1, 1], shadows: false, reflections: false, textures: false }));
check("a white background", at(white.image, 2, 2) === "255,255,255,255", { error: white.error, at: at(white.image, 2, 2) });
const gradient = run(options({ background: "gradient" }));
check("KiCad's gradient", /,255$/.test(at(gradient.image, 2, 2)) && at(gradient.image, 2, 2) !== at(gradient.image, 2, H - 3), { error: gradient.error });

/** A model as the page packs one (app/src/view3d/render.ts): a red box, @a size mm each way, on the board. */
function pack(size) {
  const [p, n, f] = [[], [], []];
  for (const axis of [0, 1, 2]) {
    for (const side of [-1, 1]) {
      const first = p.length / 3;
      for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const v = [0, 0, 0];
        v[axis] = side;
        v[(axis + 1) % 3] = a;
        v[(axis + 2) % 3] = b;
        p.push((v[0] * size) / 2, (v[1] * size) / 2, ((v[2] + 1) * size) / 2);
        n.push(...[0, 1, 2].map((i) => (i === axis ? side : 0)));
      }
      f.push(...(side > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]).map((i) => first + i));
    }
  }
  const text = JSON.stringify({
    materials: [{ ambient: [0.5, 0, 0], diffuse: [1, 0, 0], emissive: [0, 0, 0], specular: [0.1, 0.1, 0.1], shininess: 0.1, transparency: 0 }],
    meshes: [{ material: 0, positions: { at: 0, count: p.length }, normals: { at: p.length * 4, count: n.length }, index: { at: p.length * 8, count: f.length } }],
  });
  const json = Buffer.from(text.padEnd(Math.ceil(text.length / 4) * 4));
  const lead = Buffer.alloc(8);
  lead.write("SCM1");
  lead.writeUInt32LE(json.length, 4);
  return new Uint8Array(Buffer.concat([lead, json, Buffer.from(new Float32Array(p).buffer), Buffer.from(new Float32Array(n).buffer), Buffer.from(new Uint32Array(f).buffer)]));
}
const red = (i) => {
  let count = 0;
  for (let k = 0; k < (i?.data.length ?? 0); k += 4) if (i.data[k] > 90 && i.data[k + 1] < 40 && i.data[k + 2] < 40 && i.data[k + 3] > 200) count++;
  return count;
};
const keys = new Set(head.footprints.flatMap((f) => f.models.map((m) => (m.embedded ? `${m.embedded} ${m.file}` : m.file))));
if (keys.size) {
  const models = [...keys].map((k) => [k, pack(6)]);
  const parts = run(options(), models);
  check("the models it is given stand on the board", red(parts.image) > red(bare.image) + 100, { error: parts.error, red: red(parts.image), before: red(bare.image) });
  const none = run(options({ shown: { ...shown, tht: false, smd: false, other: false } }), models);
  check("not when the parts aren't shown", none.image && red(none.image) <= red(bare.image) + 5, { error: none.error, red: red(none.image) });
}

for (const [name, change, said] of [
  ["too small", { width: 10 }, /64 to 8192/],
  ["too many pixels", { width: 8000, height: 8000 }, /24 megapixels/],
]) {
  const r = J(core.boardRenderStart(board, JSON.stringify(options(change))));
  check(`${name} is said`, !r.ok && said.test(r.error), r);
}
check("no step without a render", J(core.boardRenderStep()).ok === false && core.boardRenderImage(1) === null);
const good = pack(6);
for (const [name, data] of [
  ["no model at all", new Uint8Array([1, 2, 3])],
  ["one cut short", good.slice(0, -40)],
  ["a head cut short", good.slice(0, 30)],
]) {
  core.boardRenderStart(board, JSON.stringify(options()));
  const r = J(core.boardRenderModel("x", data));
  check(`${name} is refused`, !r.ok && !!r.error, r);
}
const other = load();
core.boardRenderStart(other, JSON.stringify(options()));
core.boardRenderStep();
core.freeBoard(other);
check("a board closed takes its render with it", J(core.boardRenderStep()).ok === false);

console.error(failed ? `${failed} failed` : "all ok");
process.exit(failed ? 1 : 0);
