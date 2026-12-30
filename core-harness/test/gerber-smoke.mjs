// SPDX-License-Identifier: AGPL-3.0-or-later
// The Gerber viewer's module (core-harness/src/gerber_embind.cpp) under Node: a board's fabrication files read, sorted
// and drawn; what's under the pointer, what clear items take away, highlights, snapping, measuring, and comparing; files
// that aren't what they seem; zips; a file read again; and a board made from the files. With the files that
// scripts/gerber/smoke.sh had kicad-cli make, the numbers, pictures, and differences are KiCad's own.
//
//   node gerber-smoke.mjs <kicad-web-gerber.mjs> <KiCad's source tree> [<folder of kicad-cli's output>]

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { deflateRawSync, crc32 } from "node:zlib";
import { pathToFileURL } from "node:url";

const [modulePath, kicad, oracle] = process.argv.slice(2);
const { default: create } = await import(pathToFileURL(modulePath).href);
const core = await create();
const cfg = "/home/web_user/.config/kicad/10.99";
core.FS.mkdirTree(cfg);
core.FS.writeFile(`${cfg}/kicad_advanced`, "MaximumThreads=4\n");
core.init();

const J = JSON.parse;
const S = JSON.stringify;
let failed = 0;
const check = (name, ok, extra) => {
  if (!ok) failed++;
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${S(extra ?? {}).slice(0, 900)}`}`);
};
const near = (a, b, by) => Math.abs(a - b) <= by;
const demo = `${kicad}/demos/tiny_tapeout/pcba/gerber/v0p9p4/`;
const qa = `${kicad}/qa/data/gerbview/`;
const open = (name, bytes, options = {}) => J(core.gerberOpen(name, new Uint8Array(bytes), S(options)));
const openFile = (path) => open(path.split("/").pop(), readFileSync(path));
const layers = () => J(core.gerberLayers("dark"));

const W = 900;
const H = 600;
const v = core.viewerCreate(0, W, H);
const draw = () => {
  core.viewerRender(v, true);
  return Uint8Array.from(core.viewerPixels(v));
};
const at = (px, x, y) => "#" + Buffer.from(px.subarray((y * W + x) * 4, (y * W + x) * 4 + 3)).toString("hex");
const conf = (o) => core.viewerConfigure(v, S(o));
const camera = () => J(core.viewerCamera(v));
/// Where a point of the files (nm) is on the canvas
const screen = ([x, y]) => {
  const c = camera();
  const dx = (x - c.centerX) / c.nmPerPixel;
  return [Math.round(W / 2 + (c.mirrored ? -dx : dx)), Math.round(H / 2 + (y - c.centerY) / c.nmPerPixel)];
};
const pick = (point, most = 10) => J(core.gerberPick(v, ...screen(point), most));

// ---- Nothing open
const empty = draw();
check("nothing open: a plain canvas", new Set(Array.from({ length: 50 }, (_, i) => at(empty, i * 17, i * 11))).size === 1);

// ---- A board's files, in no order
const names = readdirSync(demo);
const id = {};
for (const name of names) {
  const r = openFile(demo + name);
  if (r.opened.length) id[name.replace("tinytapeout-demo-", "").replace(/\..*/, "")] = r.opened[0];
  if (name.endsWith("gbrjob")) check("the job file is read, and is no layer", r.messages[0]?.kind === "job" && !r.opened.length, r);
}
core.gerberSortLayers();
const order = layers().map((l) => l.boardLayer);
check(
  "each is on the board layer it says, from the top down",
  S(order) === S(["holes", "holes", "Edge.Cuts", "F.Paste", "F.SilkS", "F.Mask", "F.Cu", "In1.Cu", "In2.Cu", "B.Cu", "B.Mask", "B.SilkS", "B.Paste", "User.2"]),
  order,
);
const job = J(core.gerberJob());
check("the job file's board", job.copperLayers === 4 && job.files.every((f) => f.open) && near(job.size[0], 104.6e6, 1) && job.revision === "0.9.4", job);
const byId = Object.fromEntries(layers().map((l) => [l.id, l]));
check("a drill file says what it drills", byId[id.NPTH].function[0] === "NonPlated" && byId[id.PTH].function[0] === "Plated", byId[id.NPTH]);
const lists = J(core.gerberLists());
check(
  "nets, components, functions, and tools",
  lists.nets.some((n) => n.name === "+3V3") && lists.components.some((c) => c.name === "C1") && lists.functions.some((f) => f.name === "ViaPad") && lists.apertures.some((a) => a.layer === id.PTH && a.function === "Plated,PTH,ViaDrill"),
  lists.functions,
);

core.viewerZoomFit(v);
const all = draw();
const box = layers().find((l) => l.id === id.Edge_Cuts).bbox;
check("fitted", screen([box[0], box[1]])[0] > 0 && screen([box[0] + box[2], box[1] + box[3]])[0] < W, camera());
check("drawn", new Set(Array.from({ length: 4000 }, (_, i) => at(all, (i * 37) % W, (i * 53) % H))).size > 8);

// ---- What's under the pointer
const flash = (() => {
  // The first pad found on the front, a corner of the board at a larger scale
  core.viewerSetViewport(v, box[0], box[1], 20000);
  for (let y = 5; y < H; y += 7)
    for (let x = 5; x < W; x += 7) {
      const hit = J(core.gerberPick(v, x, y, 12)).find((i) => i.layer === id.F_Cu && i.shape === "flash" && i.component && i.net);
      if (hit) return hit;
    }
})();
check("a pad: its net, component, and aperture", flash && flash.pad && flash.aperture.dcode === flash.dcode && flash.function.includes("Pad"), flash);
const [px, py] = screen(flash.at);
const snap = J(core.gerberSnap(v, px + 3, py - 3));
check("the pointer snaps to its center", snap.kind === "center" && near(snap.at[0], flash.at[0], 1) && near(snap.at[1], flash.at[1], 1), snap);
check("what's picked is on top first", S([...new Set(pick(flash.at).map((i) => i.layer))]) === S(layers().map((l) => l.id).filter((l) => pick(flash.at).some((i) => i.layer === l))));

// ---- Only a net stays bright
conf({ highlight: { net: flash.net } });
for (const l of layers()) if (l.id !== id.F_Cu) core.gerberSetLayer(l.id, S({ visible: false }));
const lit = at(draw(), px, py);
check("a highlighted pad has its layer's color", lit === byId[id.F_Cu].color, { lit, color: byId[id.F_Cu].color });
conf({ highlight: { net: "no such net" } });
check("and the rest is dimmed", at(draw(), px, py) !== byId[id.F_Cu].color);
conf({ highlight: null });
check("until it isn't", at(draw(), px, py) === byId[id.F_Cu].color);

// ---- Turned over, and a layer in another color and place
conf({ flip: true });
check("seen from behind", camera().mirrored && at(draw(), ...screen(flash.at)) === byId[id.F_Cu].color);
conf({ flip: false });
core.gerberSetLayer(id.F_Cu, S({ color: "#00ff00", offset: [2e6, 1e6] }));
const moved = pick([flash.at[0] + 2e6, flash.at[1] + 1e6]).find((i) => i.index === flash.index);
check("a layer moved and recolored", moved && at(draw(), ...screen(moved.at)) === "#00ff00", moved);
core.gerberSetLayer(id.F_Cu, S({ color: null, offset: [0, 0] }));
for (const l of layers()) core.gerberSetLayer(l.id, S({ visible: true }));

// ---- The active layer on top, the others dimmed or hidden
conf({ active: id.B_Cu, inactive: "hidden" });
const hidden = pick(flash.at);
check("only the active layer", hidden.every((i) => i.layer === id.B_Cu), hidden);
conf({ active: null, inactive: "normal" });

// ---- Measured
const m = J(core.gerberMeasure(v, S({ from: [0, 0], to: [3e6, -4e6], units: "mm" })));
check("measured, up is up", m.distance === 5e6 && m.dy === 4e6 && near(m.angle, 53.13, 0.01), m);
core.gerberMeasure(v, "null");

// ---- Two layers compared
const diff = J(core.gerberCompare(v, S({ from: id.In1_Cu, to: id.In2_Cu })));
check("what differs between two layers", diff.added > 0.05 && diff.removed > 0.05 && diff.same > 7000, diff);
check("the same layer twice: nothing", J(core.gerberCompare(v, S({ from: id.In1_Cu, to: id.In1_Cu }))).added === 0);
core.gerberCloseLayer(id.In1_Cu);
check("closing one of them ends the comparison", pick(flash.at).length > 0 && layers().length === 13);

// ---- A board of them
const board = core.gerberToBoard(S({ layers: Object.fromEntries(layers().map((l) => [l.id, l.boardLayer])), copperLayers: 4 }));
const text = board.data ? new TextDecoder().decode(board.data) : "";
check("made into a board", text.startsWith("(kicad_pcb") && text.includes("(layer Edge.Cuts)") && text.includes("(41 User.2 user)") && (text.match(/\(via/g) ?? []).length > 100, board.error);
if (oracle && board.data) writeFileSync(`${oracle}/made.kicad_pcb`, board.data);

// ---- What clear items take away isn't there
core.gerberCloseAll();
openFile(qa + "clear_polarity_plane.gbr");
core.viewerZoomFit(v);
const plane = draw();
const red = layers()[0].color;
check("a clear item takes from its layer", at(plane, ...screen([10e6, -2e6])) === red && at(plane, ...screen([10e6, -4.2e6])) !== red && at(plane, ...screen([10e6, -5e6])) === red);
check("and there is nothing there to pick", pick([10e6, -2e6]).length === 1 && pick([10e6, -4.2e6]).length === 0 && pick([10e6, -5e6])[0]?.shape === "line");
conf({ showClear: true });
check("unless clear items are shown", pick([10e6, -4.2e6])[0]?.clear === true && at(draw(), ...screen([10e6, -4.2e6])) !== at(plane, ...screen([10e6, -4.2e6])));
conf({ showClear: false });

// ---- The same file again, others, and none
const again = openFile(qa + "clear_polarity_plane.gbr");
check("the same file is read again in its place", again.replaced.length === 1 && !again.opened.length && layers().length === 1, again);
check("a text file is refused", open("notes.txt", Buffer.from("Dear fab,\nplease make this.\n")).messages[0]?.kind === "unknown");
check("and an empty one", ["unknown", "unreadable"].includes(open("empty.gbr", Buffer.alloc(0)).messages[0]?.kind));
for (const name of ["aperture_macro_eof_truncated.gbr", "aperture_macro_truncated.gbr", "fractional_scale.gbr", "mixed_coordinates.gbr", "step_and_repeat_block.gbr"]) {
  const r = openFile(qa + name);
  check(`${name} doesn't stop it`, r.opened.length + r.messages.length > 0 && draw().length === W * H * 4, r);
}
core.gerberCloseAll();

// ---- A zip
const zip = (files) => {
  const parts = [];
  const directory = [];
  let offset = 0;
  for (const [name, data] of files) {
    const packed = deflateRawSync(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(8, 8);
    head.writeUInt32LE(crc32(data), 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    head.copy(entry, 6, 4, 30);
    entry.writeUInt32LE(offset, 42);
    parts.push(head, Buffer.from(name), packed);
    directory.push(entry, Buffer.from(name));
    offset += 30 + name.length + packed.length;
  }
  const end = Buffer.alloc(22);
  const listing = Buffer.concat(directory);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(listing.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, listing, end]);
};
const packed = open("fab.zip", zip([...names.map((n) => [`gerbers/${n}`, readFileSync(demo + n)]), ["readme.txt", Buffer.from("hello")]]));
check("a zip's files", packed.opened.length === 14 && layers().every((l) => l.archive === "fab.zip"), packed);
check("a broken zip is refused", open("bad.zip", Buffer.concat([Buffer.from("PK\x03\x04"), Buffer.alloc(40, 7)])).messages[0]?.kind === "zip-bad");
core.gerberCloseAll();

// ---- A drill file that doesn't say its format
const drill = "M48\nINCH\nT1C0.0100\n%\nT1\nX010000Y020000\nM30\n";
open("holes.drl", Buffer.from(drill), { drill: { mm: false, leadingZeros: true, integer: 2, mantissa: 4 } });
const [holes] = layers();
const wide = holes.bbox;
J(core.gerberReread(holes.id, S({ drill: { mm: false, leadingZeros: true, integer: 3, mantissa: 3 } })));
check("read again in another format", Math.round(layers()[0].bbox[0] / wide[0]) === 10, [wide, layers()[0].bbox]);
core.gerberCloseAll();
check("all closed", layers().length === 0 && draw().length === W * H * 4);

// ---- KiCad's own answers
if (oracle) {
  const files = [...names.filter((n) => !n.endsWith("gbrjob")).map((n) => demo + n), ...readdirSync(qa).filter((n) => n.endsWith(".gbr")).map((n) => qa + n), `${qa}excellon/repeat_holes.drl`];
  for (const path of files) {
    const name = path.split("/").pop();
    if (!existsSync(`${oracle}/${name}.json`)) {
      check(`kicad-cli read ${name}`, false);
      continue;
    }
    const theirs = J(readFileSync(`${oracle}/${name}.json`, "utf8"));
    const read = openFile(path);
    if (!theirs.item_count && !theirs.aperture_count) {
      // (cut off before its first aperture: kicad-cli reads nothing from it, and the page says what it is)
      check(`${name}: nothing in it`, !read.opened.length && read.messages[0]?.kind === "unknown", read);
      continue;
    }
    const [layer] = read.opened;
    const info = J(core.gerberInfo(layer));
    const b = theirs.bounding_box;
    const mine = [info.items, info.apertures, ...info.bbox.map((x) => x / 1e6), info.area];
    const want = [theirs.item_count, theirs.aperture_count, b.origin_x, b.origin_y, b.width, b.height, theirs.copper_area];
    check(`${name}: kicad-cli's numbers`, mine.every((x, i) => near(x, want[i], 1e-6 * Math.max(1, Math.abs(want[i])))), { mine, want });
    if (existsSync(`${oracle}/${name}.png`)) {
      // (kicad-cli's background is white unless it is told otherwise; the page's, transparent)
      const png = core.gerberPng(layer, S({ dpi: 200, background: "#FFFFFF" }));
      check(`${name}: kicad-cli's picture`, png.data && Buffer.from(png.data).equals(readFileSync(`${oracle}/${name}.png`)), { bytes: png.data?.length, error: png.error });
    }
    core.gerberCloseAll();
  }
  const theirs = J(readFileSync(`${oracle}/diff.json`, "utf8"));
  const [a] = openFile(`${demo}tinytapeout-demo-In1_Cu.gbr`).opened;
  const [b] = openFile(`${demo}tinytapeout-demo-In2_Cu.gbr`).opened;
  const mine = J(core.gerberCompare(v, S({ from: a, to: b, align: true })));
  check("kicad-cli's difference", near(mine.added, theirs.additions.area, 1e-6) && near(mine.removed, theirs.removals.area, 1e-6) && near(mine.same, theirs.overlap.area, 1e-5), { mine, theirs });
}

// A person's own color theme (color_themes.h): the layers' colors and the canvas are its, and the rest KiCad's
{
  core.gerberCloseAll();
  openFile(`${demo}tinytapeout-demo-F_Cu.gbr`);
  openFile(`${demo}tinytapeout-demo-B_Cu.gbr`);
  const colorsIn = (theme) => J(core.gerberLayers(theme)).map((l) => l.color.slice(0, 7)).sort();
  const theme = S({ meta: { name: "Mine", version: 5 }, board: { background: "rgb(1, 2, 60)", copper: { f: "rgb(10, 200, 30)" } } });
  const kept = colorsIn("dark");
  const taken = [core.addColorTheme("mine-1", theme), core.addColorTheme("mine-1", theme), core.addColorTheme("Mine 1", theme), core.addColorTheme("mine-2", "[")];
  conf({ theme: "own:mine-1" });
  check("an own color theme", taken.slice(0, 2).join("") === "" && taken[2] && taken[3] && colorsIn("own:mine-1").includes("#0ac81e") && colorsIn("own:mine-1").filter((c) => kept.includes(c)).length === 1 && at(draw(), 2, 2) === "#01023c", {
    taken,
    kept,
    own: colorsIn("own:mine-1"),
    canvas: at(draw(), 2, 2),
  });
  conf({ theme: "dark" });
  check("and one that isn't there is KiCad's", S(colorsIn("own:nobody")) === S(kept));
}

console.error(failed ? `${failed} FAILED` : "all ok");
process.exit(failed ? 1 : 0);
