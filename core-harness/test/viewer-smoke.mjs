// SPDX-License-Identifier: AGPL-3.0-or-later
// Smoke test of the board viewer (viewer.h through the Embind API) under Node: loads each board,
// renders a zoom-to-fit frame with KiCad's VIEW + PCB_PAINTER into the Cairo buffer GAL, writes it
// as PNG, and prints one JSON line per board with layer count, frame timings and a hit test.
//
//   node viewer-smoke.mjs <kicad-web-core.mjs> <out-dir> <board.kicad_pcb>...
//   env: WIDTH, HEIGHT (default 1200x800), THREADS, FONT_DIR (sets KICAD_WEB_FONT_DIRS)

import { readFileSync, existsSync, mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { deflateSync } from "node:zlib";

const [modulePath, outDir, ...boards] = process.argv.slice(2);
const W = Number(process.env.WIDTH || 1200);
const H = Number(process.env.HEIGHT || 800);
const threads = Number(process.env.THREADS || 8);
const t = () => performance.now();

/** Minimal PNG writer (RGBA8). */
function png(width, height, rgba) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const { default: createKiCadCore } = await import(pathToFileURL(modulePath).href);
const core = await createKiCadCore();

const cfg = "/home/web_user/.config/kicad";
for (const dir of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(dir);
  core.FS.writeFile(`${dir}/kicad_advanced`, `MaximumThreads=${threads}\n`);
  core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
  core.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
}

if (process.env.FONT_DIR && existsSync(process.env.FONT_DIR)) {
  core.FS.mkdirTree("/fonts");
  for (const f of readdirSync(process.env.FONT_DIR).filter((n) => /\.(ttf|otf)$/i.test(n)))
    core.FS.writeFile(`/fonts/${f}`, readFileSync(join(process.env.FONT_DIR, f)));
  core.setEnv("KICAD_WEB_FONT_DIRS", "/fonts");
}

core.init("{}");
mkdirSync(outDir, { recursive: true });

for (const boardPath of boards) {
  const name = basename(boardPath, ".kicad_pcb");
  const proPath = boardPath.replace(/\.kicad_pcb$/, ".kicad_pro");
  const r = { board: name };
  try {
    let t1 = t();
    const h = core.loadBoard(readFileSync(boardPath), existsSync(proPath) ? readFileSync(proPath) : null);
    r.loadMs = t() - t1;

    t1 = t();
    const v = core.viewerCreate(h, W, H);
    r.createMs = t() - t1;
    r.layers = JSON.parse(core.viewerLayers(v)).length;

    // first frame, then a few forced redraws of the same view for steady-state timing
    t1 = t();
    core.viewerRender(v, true);
    r.firstFrameMs = t() - t1;
    r.firstStats = JSON.parse(core.viewerFrameStats(v));
    const times = [];
    for (let i = 0; i < 3; i++) {
      t1 = t();
      core.viewerRender(v, true);
      times.push(t() - t1);
    }
    r.fitFrameMs = times;
    writeFileSync(join(outDir, `${name}-fit.png`), png(W, H, core.viewerPixels(v)));

    r.hit = JSON.parse(core.viewerHitTest(v, W / 2, H / 2));
    if (r.hit?.net > 0) {
      core.viewerHighlightNet(v, r.hit.net);
      core.viewerRender(v, false);
      writeFileSync(join(outDir, `${name}-highlight.png`), png(W, H, core.viewerPixels(v)));
    }

    core.viewerZoom(v, 8, W / 2, H / 2);
    t1 = t();
    core.viewerRender(v, false);
    r.zoom8FrameMs = t() - t1;
    writeFileSync(join(outDir, `${name}-zoom8.png`), png(W, H, core.viewerPixels(v)));

    core.freeBoard(h);
  } catch (e) {
    r.error = String(e?.stack || e);
  }
  console.log(JSON.stringify(r));
}
process.exit(0);
