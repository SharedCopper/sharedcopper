// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of how a board is shown (core-harness/src/saved_views.cpp, viewer.cpp) under Node, drawn with Cairo:
// KiCad's layer presets, the project's own presets and viewports (each shared through a second copy and undone), the
// view from the back, what a click and a lasso take in it, and outlines instead of filled tracks, vias, pads, graphics,
// text, and zones.
//
//   [OUT=report.json] node saved-views-smoke.mjs <kicad-web-core.mjs>

import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { board, id } from "./board-commands-board.mjs";

const [modulePath] = process.argv.slice(2);
const { default: create } = await import(pathToFileURL(modulePath).href);
const core = await create();
const cfg = "/home/web_user/.config/kicad";
for (const dir of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(dir);
  core.FS.writeFile(`${dir}/kicad_advanced`, `MaximumThreads=8\n`);
  core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
  core.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
}
core.init("{}");

const J = JSON.parse;
const MM = 1e6;
const W = 1200, H = 900;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const out = { checks: [] };
const check = (name, ok, extra) => {
  out.checks.push({ name, detail: ok ? undefined : extra, ok: !!ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : " " + JSON.stringify(extra)?.slice(0, 1500)}`);
};

// (a filled zone beside the commands' board)
const zone = `(zone (net 3) (net_name "/C") (layer "F.Cu") (uuid "${id(500)}") (hatch edge 0.5) (connect_pads (clearance 0.2)) (min_thickness 0.2)
  (fill yes (thermal_gap 0.3) (thermal_bridge_width 0.3))
  (polygon (pts (xy 60 60) (xy 90 60) (xy 90 80) (xy 60 80)))
  (filled_polygon (layer "F.Cu") (pts (xy 60 60) (xy 90 60) (xy 90 80) (xy 60 80))))`;
const text = new TextEncoder().encode(board.replace(/\)\s*$/, `${zone}\n)`));
const pro = new TextEncoder().encode('{ "meta": { "filename": "test.kicad_pro", "version": 3 } }');
const A = core.loadBoard(text, pro), B = core.loadBoard(text, pro);
const viewer = core.viewerCreate(A, W, H);
const configure = (o) => core.viewerConfigure(viewer, JSON.stringify(o));

// ---- KiCad's own presets
const builtins = J(core.builtinLayerPresets());
const builtin = (name) => builtins.find((p) => p.name === name);
{
  const names = ["All Layers", "No Layers", "All Copper Layers", "Inner Copper Layers", "Front Layers", "Front Assembly View", "Back Layers", "Back Assembly View"];
  check("KiCad's presets, in its order", same(builtins.map((p) => p.name), names), builtins.map((p) => p.name));
  check("the back's two are seen from the back", same(builtins.filter((p) => p.flip).map((p) => p.name), ["Back Layers", "Back Assembly View"]));
  const front = builtin("Front Layers").layers;
  check("Front Layers has the front's and the outline", ["F.Cu", "F.Silkscreen", "F.Mask", "Edge.Cuts"].every((l) => front.includes(l)) && !front.some((l) => l.startsWith("B.") || l.startsWith("In")), front);
  check("No Layers has none", builtin("No Layers").layers.length === 0);
  check("the assembly views work on their silkscreen", builtin("Front Assembly View").active === "F.Silkscreen" && builtin("Back Assembly View").active === "B.Silkscreen");
  const objects = J(core.viewerLayers(viewer)).filter((l) => l.kind === "object");
  check("the layer list says which objects a preset can have", ["tracks", "vias", "pads", "zones"].every((o) => objects.some((l) => l.object === o && l.shownByDefault)), objects.map((l) => l.object));
}

// ---- The project's own, shared and undone
const PRESETS = "board-layer-presets", VIEWPORTS = "board-viewports";
const piece = (h, kiid) => J(core.boardProjectPieces(h)).pieces[kiid];
const set = (kiid, changes) => J(core.boardProjectPieceSet(A, JSON.stringify({ kiid, changes })));
const share = (ops) => J(core.collabApply(B, JSON.stringify(ops.map((o) => ({ kind: o.kind, kiid: o.kiid, state: o.after }))), false));
function undo(ops) {
  const back = JSON.stringify([...ops].reverse().map((o) => ({ kind: o.kind, kiid: o.kiid, state: o.before })));
  for (const h of [A, B]) J(core.collabApply(h, back, false));
}
{
  check("a project starts with none", same(piece(A, PRESETS), { presets: {} }) && same(piece(A, VIEWPORTS), { viewports: {} }), [piece(A, PRESETS), piece(A, VIEWPORTS)]);

  const mine = { layers: ["F.Cu", "Edge.Cuts"], objects: { tracks: false, vias: true }, flip: true, active: "F.Cu" };
  const r = set(PRESETS, { "/presets/Mine": mine });
  const kept = piece(A, PRESETS).presets.Mine;
  check("a preset is saved", r.ok && r.ops.length === 1 && same([...kept.layers].sort(), ["Edge.Cuts", "F.Cu"]) && kept.flip === true && kept.active === "F.Cu", { r, kept });
  check("with its objects, the rest as KiCad shows them", kept.objects.tracks === false && kept.objects.vias === true && kept.objects.pads === true, kept.objects);
  share(r.ops);
  check("the other copy has it", same(piece(B, PRESETS), piece(A, PRESETS)));

  const again = set(PRESETS, { "/presets/Mine/flip": false });
  share(again.ops);
  check("saving over one replaces it", again.ok && piece(B, PRESETS).presets.Mine.flip === false && Object.keys(piece(B, PRESETS).presets).length === 1);
  undo(again.ops);
  check("undo brings the old one back", piece(A, PRESETS).presets.Mine.flip === true && piece(B, PRESETS).presets.Mine.flip === true);
  undo(r.ops);
  check("undo takes the preset out", same(piece(A, PRESETS), { presets: {} }) && same(piece(B, PRESETS), { presets: {} }), piece(A, PRESETS));

  const refused = (kiid, changes, error) => {
    const s = set(kiid, changes);
    return [!s.ok && error.test(s.error), s];
  };
  check("a built-in preset's name is refused", ...refused(PRESETS, { "/presets/Front Layers": mine }, /built-in/));
  check("a layer KiCad doesn't have is refused", ...refused(PRESETS, { "/presets/X": { ...mine, layers: ["F.Kuh"] } }, /F\.Kuh/));
  check("an object KiCad doesn't have is refused", ...refused(PRESETS, { "/presets/X": { ...mine, objects: { dragons: true } } }, /dragons/));
  check("a blank name is refused", ...refused(PRESETS, { "/presets/ ": mine }, /name/));

  const v = { x: 10 * MM, y: 10 * MM, w: 40 * MM, h: 30 * MM };
  const s = set(VIEWPORTS, { "/viewports/Power~1input": v });
  share(s.ops);
  const saved = piece(A, VIEWPORTS).viewports["Power/input"];
  check("a viewport is saved, with any name, and shared", s.ok && same(piece(B, VIEWPORTS).viewports["Power/input"], saved) && ["x", "y", "w", "h"].every((k) => saved[k] === v[k]), saved);
  const gone = set(VIEWPORTS, { "/viewports/Power~1input": null });
  share(gone.ops);
  check("a viewport is deleted", gone.ok && same(piece(B, VIEWPORTS), { viewports: {} }), piece(B, VIEWPORTS));
  undo(gone.ops);
  check("undo brings it back", piece(B, VIEWPORTS).viewports["Power/input"]?.w === v.w);
  undo(s.ops);
  const flippedOne = set(VIEWPORTS, { "/viewports/Back": { ...v, w: -v.w } });
  check("one pcbnew saved in a flipped view is kept", flippedOne.ok && piece(A, VIEWPORTS).viewports.Back.w === -v.w, flippedOne);
  undo(flippedOne.ops);
  check("one of no size is refused", ...refused(VIEWPORTS, { "/viewports/X": { ...v, w: 0 } }, /zero/));
}

// ---- What is drawn
let middle = [0, 0];
/** @a x, @a y (mm) in the middle, at @a perPixel mm a pixel. */
function lookAt(x, y, perPixel) {
  middle = [x, y];
  core.viewerSetViewport(viewer, (x - (W / 2) * perPixel) * MM, (y - (H / 2) * perPixel) * MM, perPixel * MM, W, H);
}
/** The frame's color at (x, y) mm. */
function frame() {
  core.viewerRender(viewer, true);
  const px = core.viewerPixels(viewer).slice();
  const cam = J(core.viewerCamera(viewer));
  const at = (x, y) => {
    const dx = ((x - middle[0]) * MM) / cam.nmPerPixel;
    const dy = ((y - middle[1]) * MM) / cam.nmPerPixel;
    const i = 4 * (Math.round(H / 2 + dy) * W + Math.round(W / 2 + (cam.mirrored ? -dx : dx)));
    return [px[i], px[i + 1], px[i + 2]].join();
  };
  return { cam, at };
}
{
  lookAt(60, 45, 0.1);
  const front = frame();
  const nothing = front.at(5, 5), copper = front.at(75, 70);
  check("the zone shows where it is", copper !== nothing && front.at(45, 70) === nothing, [nothing, copper]);
  configure({ flip: true });
  const back = frame();
  check("the view is seen from the back, about its middle", back.cam.mirrored === true && back.at(75, 70) !== nothing && back.at(45, 70) === nothing, { cam: back.cam, at: back.at(75, 70) });
  const px = (x, y) => [W / 2 - (x - 60) / 0.1, H / 2 + (y - 45) / 0.1];
  const hit = J(core.viewerHitTest(viewer, ...px(30, 60)));
  check("a click takes what is seen there", hit?.uuid === id(210), hit);

  // (all of R1 and a part of R2: what is clockwise on the board is counterclockwise as seen)
  const lasso = (points) => {
    core.selectionCancel(A);
    core.selectionDragStart(A, points[0], points[1], 0);
    return J(core.selectionLasso(A, JSON.stringify(points), true)).mode;
  };
  const clockwise = [15, 15, 40.5, 15, 40.5, 25, 15, 25].map((v) => v * MM);
  const turned = [15, 15, 15, 25, 40.5, 25, 40.5, 15].map((v) => v * MM);
  check("a lasso drawn clockwise as seen takes what is inside", lasso(turned) === "inside" && lasso(clockwise) === "touching", [lasso(turned), lasso(clockwise)]);

  configure({ flip: false });
  const again = frame();
  check("flipped again, it is as it was", !again.cam.mirrored && again.at(75, 70) === copper && again.at(45, 70) === nothing);
  check("and so is the lasso", lasso(clockwise) === "inside" && lasso(turned) === "touching", [lasso(clockwise), lasso(turned)]);
  core.selectionCancel(A);
}
{
  /** Whether the color at (x, y) goes with @a options, and comes back without them. */
  const compare = (name, x, y, options, perPixel = 0.005) => {
    lookAt(x, y, perPixel);
    const filled = frame().at(x, y);
    configure(options);
    const outline = frame().at(x, y);
    configure(JSON.parse(JSON.stringify(options), (_, v) => (typeof v === "boolean" ? !v : v)));
    const after = frame().at(x, y);
    check(`${name} as outlines, and filled again`, outline !== filled && after === filled, { filled, outline, after });
  };
  // (off its middle: a track's net name is written there)
  compare("tracks", 22.08, 60.08, { outlines: { tracks: true } });
  compare("vias", 30.29, 30, { outlines: { vias: true } });
  compare("pads", 18.6, 19.6, { outlines: { pads: true } });
  compare("graphics", 105.03, 20.05, { outlines: { graphics: true } });
  compare("zones", 63, 63, { zoneFills: false }, 0.05);

  // (text's strokes are thin: count what is painted around it)
  lookAt(171.5, 50, 0.005);
  const painted = () => {
    core.viewerRender(viewer, true);
    const px = core.viewerPixels(viewer);
    let n = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i] !== px[0] || px[i + 1] !== px[1] || px[i + 2] !== px[2]) n++;
    return n;
  };
  const filled = painted();
  configure({ outlines: { text: true } });
  const outline = painted();
  configure({ outlines: { text: false } });
  check("text as outlines, and filled again", filled > 0 && outline < filled * 0.8 && painted() === filled, { filled, outline });
}

// ---- Several pages of Board Setup at once (importing another board's settings): one op group, or nothing
{
  const all = (pages) => J(core.boardProjectPiecesSet(A, JSON.stringify(pages)));
  const now = () => J(core.boardProjectPieces(A)).pieces;
  const was = now();
  const stackup = { kiid: "board-stackup", changes: { "/copper_layers": 6 } };
  const layers = { kiid: "board-layers", changes: { "/copper/In3.Cu/name": "Deep" } };
  const sizes = { kiid: "board-sizes", changes: { "/track_widths": [0, 0.4] } };
  const r = all([stackup, layers, sizes]);
  const set = now();
  check("several pages at once: one of each, a layer that came with the count named", r.ok && same(r.ops.map((o) => o.kiid).sort(), ["board-layers", "board-sizes", "board-stackup"]) && set["board-layers"].copper["In3.Cu"].name === "Deep" && set["board-sizes"].track_widths[1] === 0.4, r);
  share(r.ops);
  check("the same in a second copy", same(J(core.boardProjectPieces(B)).pieces, set));
  undo(r.ops);
  check("undone", same(now(), was));
  const no = all([stackup, sizes, { kiid: "board-layers", changes: { "/copper/F.Cu/name": "B.Cu" } }]);
  check("one refused: named, and none of them set", !no.ok && no.kiid === "board-layers" && no.error && same(now(), was), no);
}

const failed = out.checks.filter((c) => !c.ok);
console.error(`${out.checks.length - failed.length}/${out.checks.length} checks passed`);
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(out, null, 2));
process.exit(failed.length ? 1 : 0);
