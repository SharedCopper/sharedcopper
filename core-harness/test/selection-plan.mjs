// SPDX-License-Identifier: AGPL-3.0-or-later
// Plans the core-level selection test (scripts/selection/smoke.sh): explores a board with the wasm
// core's own selection calls (Embind) to find points that hit a pad, a footprint's body, its
// reference text, empty space, then writes a script of selection steps with what pcbnew's selection
// tool does at each (expectations from PCB_SELECTION_TOOL's rules). The script is replayed by the
// native and the wasm harness (`core-harness select`), whose answers must match each other and the
// expectations. With --grid, the script is a grid of clicks over the whole board (no expectations); with --tab,
// Tab (Altium's, KiCad patch 0112) from a track and from a via on a routed board.
//
//   node selection-plan.mjs <kicad-web-core.mjs> <board.kicad_pcb> <script.json> [--grid N | --tab]

import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const [modulePath, boardPath, scriptPath, ...rest] = process.argv.slice(2);
const gridN = rest[0] === "--grid" ? Number(rest[1] || 40) : 0;
const tabOnly = rest[0] === "--tab";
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
const pro = boardPath.replace(/\.kicad_pcb$/, ".kicad_pro");
const A = core.loadBoard(readFileSync(boardPath), existsSync(pro) ? readFileSync(pro) : null);
const W = 1400, H = 900;
const V = core.viewerCreate(A, W, H);
const cam = J(core.viewerCamera(V));
const viewer = { width: W, height: H, x0: cam.centerX - (W / 2) * cam.nmPerPixel, y0: cam.centerY - (H / 2) * cam.nmPerPixel, nmPerPixel: cam.nmPerPixel };
const toWorld = (px, py) => ({ x: Math.round(viewer.x0 + px * cam.nmPerPixel), y: Math.round(viewer.y0 + py * cam.nmPerPixel) });

if (gridN) {
  // Every point of an N x N grid over the view: what a click would consider, and what it takes
  const steps = [{ op: "configure", config: { platform: "linux", dragAction: "dragSelected" } }];
  for (let i = 0; i < gridN; i++) {
    for (let j = 0; j < gridN; j++) {
      const p = toWorld(((i + 0.5) / gridN) * W, ((j + 0.5) / gridN) * H);
      steps.push({ op: "candidates", ...p, label: `grid ${i},${j}` });
      steps.push({ op: "click", ...p, mods: 0, label: `grid ${i},${j}` });
    }
  }
  writeFileSync(scriptPath, JSON.stringify({ viewer, steps }, null, 1));
  console.error(`grid script: ${steps.length} steps`);
  process.exit(0);
}

if (tabOnly) {
  core.selectionConfigure(A, JSON.stringify({ platform: "linux", dragAction: "dragSelected" }));
  const steps = [{ op: "configure", config: { platform: "linux", dragAction: "dragSelected" } }];
  const step = (s, expect) => steps.push(expect ? { ...s, expect } : s);
  // Tab (Altium's, KiCad patch 0112): a track's connected tracks on its layer, then across vias; a through
  // via's first Tab is already across every layer. The planner checks what each answer must be from the items
  // themselves (layer, class, net); the script then asks the replays for the same answers.
  const tabFails = [];
  const info = new Map();
  const infoOf = (k) => info.get(k) ?? (info.set(k, J(core.itemInfo(A, k))), info.get(k));
  const tabRun = (start, presses) => {
    core.selectionSet(A, JSON.stringify([start]));
    return Array.from({ length: presses }, () => J(core.selectionExpandConnection(A)));
  };
  const tracks = J(core.listItems(A, "PCB_TRACK", 0)).filter((t) => !t.locked);
  const vias = J(core.listItems(A, "PCB_VIA", 0)).filter((v) => !v.locked);
  let Tt = null, Vt = null;
  for (const t of tracks.slice(0, 400)) {
    const [r1, r2, r3] = tabRun(t.kiid, 3);
    if (r1.grew && r2.grew && !r3.grew) {
      Tt = { kiid: t.kiid, r1, r2 };
      break;
    }
  }
  for (const v of vias.slice(0, 200)) {
    const [r1, r2] = tabRun(v.kiid, 2);
    // A via with tracks on two layers or more: its first Tab must take both (it is on every layer)
    const trackLayers = new Set(r1.selection.filter((k) => infoOf(k).class !== "PCB_VIA").map((k) => infoOf(k).layer));
    if (r1.grew && trackLayers.size >= 2) {
      Vt = { kiid: v.kiid, r1, r2 };
      break;
    }
  }
  if (!Tt) tabFails.push("no track whose first and second Tab both add tracks");
  if (!Vt) tabFails.push("no via whose first Tab adds tracks on two layers");
  if (Tt) {
    const t = infoOf(Tt.kiid);
    const s1 = Tt.r1.selection, s2 = Tt.r2.selection;
    if (!s1.includes(Tt.kiid)) tabFails.push("first Tab dropped the track");
    for (const k of s1) {
      const i = infoOf(k);
      if (i.class !== "PCB_TRACK" && i.class !== "PCB_ARC") tabFails.push(`first Tab took a ${i.class}`);
      else if (i.layer !== t.layer) tabFails.push(`first Tab left ${t.layer} for ${i.layer}`);
    }
    if (!s1.every((k) => s2.includes(k))) tabFails.push("second Tab dropped what the first took");
    if (!s2.some((k) => infoOf(k).class === "PCB_VIA")) tabFails.push("second Tab took no via");
    if (!s2.every((k) => infoOf(k).net === t.net)) tabFails.push(`second Tab left net ${t.net}`);
  }
  if (Vt && Vt.r2.grew) tabFails.push("a through via's second Tab added more: its first did not go across every layer");
  for (const f of tabFails) console.error(`FAIL Tab: ${f}`);
  if (Tt) {
    step({ op: "set", kiids: [Tt.kiid], label: "Tab: one track" });
    step({ op: "expandConnection", label: "Tab: its tracks on its layer" }, { grew: true, selection: Tt.r1.selection });
    step({ op: "expandConnection", label: "Tab again: across vias" }, { grew: true, selection: Tt.r2.selection });
    step({ op: "expandConnection", label: "Tab a third time: nothing more" }, { grew: false, selection: Tt.r2.selection });
  }
  if (Vt) {
    step({ op: "set", kiids: [Vt.kiid], label: "Tab: one via" });
    step({ op: "expandConnection", label: "Tab on a through via: every layer at once" }, { grew: true, selection: Vt.r1.selection });
    step({ op: "expandConnection", label: "Tab again: nothing more" }, { grew: false, selection: Vt.r1.selection });
  }
  writeFileSync(scriptPath, JSON.stringify({ viewer, steps, board: boardPath.split("/").pop() }, null, 1));
  console.error(`tab script: ${steps.length} steps; track ${Tt?.kiid ?? "-"}, via ${Vt?.kiid ?? "-"}`);
  process.exit(tabFails.length ? 1 : 0);
}

core.selectionConfigure(A, JSON.stringify({ platform: "linux", dragAction: "dragSelected" }));
const cands = (p) => J(core.selectionCandidates(A, p.x, p.y));
const fps = J(core.listItems(A, "FOOTPRINT", 0));

/** For a footprint: points whose best candidate is one of its pads, its body, its reference. */
function explore(fp) {
  const [x, y, w, h] = fp.bbox;
  const found = {};
  const n = 24;
  for (let i = 1; i < n; i++) {
    for (let j = 1; j < n; j++) {
      const p = { x: Math.round(x + (w * i) / n), y: Math.round(y + (h * j) / n) };
      // One candidate left after KiCad's heuristics: a click takes it without a menu
      const c = cands(p);
      if (c.length !== 1) continue;
      const top = c[0];
      if (top.top !== fp.kiid) continue;
      if (top.class === "PAD" && !found.pad) found.pad = { ...p, kiid: top.uuid };
      if (top.class === "FOOTPRINT" && !found.body) found.body = { ...p, kiid: top.uuid };
      if (top.class === "PCB_FIELD" && !found.ref) found.ref = { ...p, kiid: top.uuid };
    }
  }
  return found;
}

let F = null, F2 = null, L = null;
for (const fp of fps) {
  if (fp.locked) {
    if (!L) {
      const e = explore(fp);
      if (e.body) L = { fp, ...e };
    }
    continue;
  }
  const e = explore(fp);
  if (!F && e.pad && e.body && e.ref) F = { fp, ...e };
  else if (F && !F2 && e.body) F2 = { fp, ...e };
  if (F && F2 && L) break;
}
if (!F || !F2) {
  console.error("no footprint with a pad, a body and a reference to click on");
  process.exit(1);
}

// Empty space: a point of the view with nothing to select
let empty = null;
for (let i = 0; i < 30 && !empty; i++) {
  const p = toWorld(10 + i * 3, 10 + i * 2);
  if (!cands(p).length) empty = p;
}
if (!empty) {
  console.error("no empty point in the view");
  process.exit(1);
}

const [fx, fy, fw, fh] = F.fp.bbox;
const pad = 2 * cam.nmPerPixel; // just outside the footprint's box
const steps = [];
const step = (s, expect) => steps.push(expect ? { ...s, expect } : s);
const SHIFT = 1, CTRL = 2, ALT = 4;

step({ op: "configure", config: { platform: "linux", dragAction: "dragSelected" }, label: "defaults" },
  { filter: { lockedItems: true, footprints: true, pads: true, text: true } });

// Click
step({ op: "click", ...empty, mods: 0, label: "click on empty space" }, { selection: [] });
step({ op: "click", x: F.pad.x, y: F.pad.y, mods: 0, label: "click on a pad takes the pad" }, { selection: [F.pad.kiid] });
step({ op: "click", x: F.body.x, y: F.body.y, mods: 0, label: "click on the body takes the footprint" }, { selection: [F.fp.kiid] });
step({ op: "click", x: F.ref.x, y: F.ref.y, mods: 0, label: "click on the reference takes the field" }, { selection: [F.ref.kiid] });
step({ op: "click", ...empty, mods: 0, label: "click on empty space clears" }, { selection: [] });

// Modifiers: Shift adds, Ctrl+Shift removes, Ctrl toggles (m_CtrlClickHighlight off)
step({ op: "click", x: F.body.x, y: F.body.y, mods: 0, label: "select F" }, { selection: [F.fp.kiid] });
step({ op: "click", x: F2.body.x, y: F2.body.y, mods: SHIFT, label: "Shift adds" }, { selection: [F.fp.kiid, F2.fp.kiid] });
step({ op: "click", x: F.body.x, y: F.body.y, mods: CTRL | SHIFT, label: "Ctrl+Shift removes" }, { selection: [F2.fp.kiid] });
step({ op: "click", x: F.body.x, y: F.body.y, mods: CTRL, label: "Ctrl toggles on" }, { selection: [F2.fp.kiid, F.fp.kiid] });
step({ op: "click", x: F.body.x, y: F.body.y, mods: CTRL, label: "Ctrl toggles off" }, { selection: [F2.fp.kiid] });
step({ op: "click", ...empty, mods: SHIFT, label: "Shift-click on empty space keeps" }, { selection: [F2.fp.kiid] });

// Esc: the selection, then the net highlight
step({ op: "cancel", label: "Esc clears the selection" }, { selection: [], cleared: "selection" });
step({ op: "cancel", label: "Esc again: the net highlight" }, { selection: [], cleared: "highlight" });

// Box: left to right takes what is inside (the footprint, not its children); right to left what it touches
step({ op: "dragStart", x: fx - pad, y: fy - pad, mods: 0, label: "drag from empty space, nothing selected" }, { action: "area" });
step({ op: "areaMove", x: fx + fw + pad, y: fy + fh + pad, label: "window" }, { mode: "inside", additive: false });
step({ op: "areaEnd", x: fx + fw + pad, y: fy + fh + pad, label: "window takes the footprint" }, { includes: [F.fp.kiid], excludes: [F.pad.kiid, F.ref.kiid] });
step({ op: "cancel" });
step({ op: "dragStart", x: fx + fw + pad, y: fy - pad, mods: 0, label: "drag right to left" }, { action: "area" });
step({ op: "areaMove", x: fx + fw / 2, y: fy + fh / 2, label: "crossing, from the first event" }, { mode: "touching" });
step({ op: "areaMove", x: fx + fw / 2 - 1, y: fy + fh / 2 + 1, label: "crossing" }, { mode: "touching" });
step({ op: "areaEnd", x: fx + fw / 2 - 1, y: fy + fh / 2 + 1, label: "crossing takes what it touches" }, { includes: [F.fp.kiid] });
step({ op: "cancel" });
step({ op: "dragStart", x: fx + fw + pad, y: fy - pad, mods: 0, label: "right to left again" }, { action: "area" });
step({ op: "areaEnd", x: fx + fw / 2, y: fy + fh / 2, label: "a drag that came as one event" }, { includes: [F.fp.kiid] });
step({ op: "set", kiids: [F2.fp.kiid] });
step({ op: "dragStart", x: fx - pad, y: fy - pad, mods: SHIFT, label: "Shift+drag adds" }, { action: "area" });
step({ op: "areaMove", x: fx + fw + pad, y: fy + fh + pad }, { additive: true });
step({ op: "areaEnd", x: fx + fw + pad, y: fy + fh + pad }, { includes: [F2.fp.kiid, F.fp.kiid] });
step({ op: "dragStart", x: fx - pad, y: fy - pad, mods: CTRL | SHIFT, label: "Ctrl+Shift+drag removes" }, { action: "area" });
step({ op: "areaMove", x: fx + fw + pad, y: fy + fh + pad }, { subtractive: true });
step({ op: "areaEnd", x: fx + fw + pad, y: fy + fh + pad }, { selection: [F2.fp.kiid] });

// Drag start (left drag "drag selected", pcbnew's default): from the selection it moves, else a box
step({ op: "set", kiids: [F.fp.kiid] });
step({ op: "dragStart", x: F.body.x, y: F.body.y, mods: 0, label: "drag on the selection moves it" }, { action: "move", items: [F.fp.kiid] });
step({ op: "dragStart", x: F2.body.x, y: F2.body.y, mods: 0, label: "drag on an unselected item draws a box" }, { action: "area" });
step({ op: "cancel" });
step({ op: "dragStart", x: F.body.x, y: F.body.y, mods: 0, label: "nothing selected: a box" }, { action: "area" });
step({ op: "configure", config: { dragAction: "dragAny" }, label: "drag any" });
step({ op: "cancel" });
// (the move's RequestSelection() finds a selection, so it is no hover selection and stays: pcbnew too)
step({ op: "dragStart", x: F.body.x, y: F.body.y, mods: 0, label: "drag any: takes the item under it" }, { action: "move", hover: false, items: [F.fp.kiid] });
step({ op: "endAction", label: "and keeps it selected after the move" }, { selection: [F.fp.kiid] });
step({ op: "set", kiids: [F.pad.kiid] });
step({ op: "dragStart", x: F.pad.x, y: F.pad.y, mods: 0, label: "a pad drags its footprint (no free pads)" }, { action: "move", items: [F.fp.kiid] });
step({ op: "configure", config: { dragAction: "dragSelected" } });

// Overlapping items: the long click lists every candidate; the choice is selected
step({ op: "cancel" });
step({ op: "disambiguate", x: F.pad.x, y: F.pad.y, mods: 0, label: "long click on a pad" }, { pending: [F.pad.kiid, F.fp.kiid] });
step({ op: "choose", choice: { x: F.pad.x, y: F.pad.y, mods: 0, kind: "disambiguate", choice: F.fp.kiid }, label: "choose the footprint" }, { selection: [F.fp.kiid] });
step({ op: "cancel" });
step({ op: "click", x: F.pad.x, y: F.pad.y, mods: ALT, label: "Alt-click lists the candidates (not on Windows)" }, { pending: [F.pad.kiid, F.fp.kiid] });
step({ op: "configure", config: { platform: "windows" } });
step({ op: "click", x: F.pad.x, y: F.pad.y, mods: ALT, label: "Alt-click on Windows is a click" }, { selection: [F.pad.kiid] });
step({ op: "configure", config: { platform: "linux" } });

// Selection filter
step({ op: "cancel" });
const TYPES = ["footprints", "text", "tracks", "vias", "pads", "graphics", "zones", "keepouts", "dimensions", "points", "otherItems"];
const only = (on) => Object.fromEntries(TYPES.map((c) => [c, c === on]));
step({ op: "configure", config: { filter: { footprints: false } }, label: "filter: no footprints" });
step({ op: "click", x: F.body.x, y: F.body.y, mods: 0, label: "the footprint is not taken" }, { excludes: [F.fp.kiid] });
step({ op: "click", x: F.pad.x, y: F.pad.y, mods: 0, label: "pads still select" }, { selection: [F.pad.kiid] });
step({ op: "configure", config: { filter: { footprints: true, pads: false } }, label: "filter: no pads" });
step({ op: "cancel" });
step({ op: "click", x: F.pad.x, y: F.pad.y, mods: 0, label: "the pad is not taken" }, { excludes: [F.pad.kiid] });
step({ op: "configure", config: { filter: only("") }, label: "filter: nothing" });
step({ op: "cancel" });
step({ op: "click", x: F.body.x, y: F.body.y, mods: 0, label: "everything filtered: the boxes that took it" }, { selection: [], rejected: ["footprints"] });
step({ op: "configure", config: { filter: only("footprints") }, label: "filter: only footprints" });
step({ op: "click", x: F.pad.x, y: F.pad.y, mods: 0, label: "only footprints: a pad's footprint" }, { selection: [F.fp.kiid] });
step({ op: "configure", config: { filter: only("pads") }, label: "filter: only pads" });
step({ op: "cancel" });
step({ op: "dragStart", x: fx - pad, y: fy - pad, mods: 0, label: "box with only pads" }, { action: "area" });
step({ op: "areaMove", x: fx + fw + pad, y: fy + fh + pad });
step({ op: "areaEnd", x: fx + fw + pad, y: fy + fh + pad, label: "only pads: the box takes the pads, not the footprint" }, { includes: [F.pad.kiid], excludes: [F.fp.kiid] });
step({ op: "configure", config: { filter: Object.fromEntries(TYPES.map((c) => [c, true])) }, label: "filter: everything again" });

// Edits take what EDIT_TOOL takes
step({ op: "set", kiids: [F.pad.kiid] });
step({ op: "forAction", action: "rotate", x: F.pad.x, y: F.pad.y, label: "rotate a pad: its footprint" }, { items: [F.fp.kiid] });
step({ op: "set", kiids: [F.pad.kiid] });
step({ op: "forAction", action: "delete", x: F.pad.x, y: F.pad.y, label: "delete a pad: promoted, nothing deleted" }, { promoted: true, items: [], selection: [F.fp.kiid] });
step({ op: "cancel" });
step({ op: "forAction", action: "move", x: F.body.x, y: F.body.y, label: "nothing selected: the item under the pointer" }, { hover: true, items: [F.fp.kiid] });
step({ op: "endAction" }, { selection: [] });
step({ op: "double", x: F.body.x, y: F.body.y, mods: 0, label: "double click: select and show properties" }, { selection: [F.fp.kiid], properties: true });

// Locked items
if (L) {
  step({ op: "cancel" });
  step({ op: "configure", config: { filter: { lockedItems: false } }, label: "filter: no locked items" });
  step({ op: "click", x: L.body.x, y: L.body.y, mods: 0, label: "a locked footprint is filtered" }, { selection: [], rejected: ["lockedItems"] });
  step({ op: "configure", config: { filter: { lockedItems: true } } });
  step({ op: "click", x: L.body.x, y: L.body.y, mods: 0, label: "locked items allowed: selected" }, { selection: [L.fp.kiid] });
  step({ op: "forAction", action: "move", x: L.body.x, y: L.body.y, label: "a locked footprint does not move" }, { lockedFiltered: true, items: [] });
}

// Tab with nothing connected (the tracks are the --tab run's, on a routed board)
step({ op: "set", kiids: [F.ref.kiid], label: "Tab: a reference field" });
step({ op: "expandConnection", label: "Tab on a field: nothing connected" }, { grew: false, selection: [F.ref.kiid] });
step({ op: "cancel" });
step({ op: "expandConnection", label: "Tab with nothing selected: nothing" }, { grew: false, selection: [] });

writeFileSync(scriptPath, JSON.stringify({ viewer, steps, board: boardPath.split("/").pop(), F: F.fp.ref, F2: F2.fp.ref, L: L?.fp.ref ?? null }, null, 1));

// A replaced item stays selected (remote footprint edits are a remove and an add): Embind only
core.selectionSet(A, JSON.stringify([F.fp.kiid]));
const state = J(core.collabStateOf(A, F.fp.kiid));
const applied = J(core.collabApply(A, JSON.stringify([{ kind: "modify", kiid: F.fp.kiid, state: state.state }]), false));
const after = J(core.selectionGet(A)).selection;
const ok = applied.ok && after.length === 1 && after[0] === F.fp.kiid;
console.error(`${ok ? "ok  " : "FAIL"} a footprint replaced by a remote edit stays selected ${ok ? "" : JSON.stringify({ applied, after })}`);
console.error(`script: ${steps.length} steps; F=${F.fp.ref} F2=${F2.fp.ref} L=${L?.fp.ref ?? "-"}`);
process.exit(ok ? 0 : 1);
