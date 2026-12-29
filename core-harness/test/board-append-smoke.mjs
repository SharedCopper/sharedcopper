// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of Append Board (core-harness/src/pcb_design_blocks.cpp EditAppendDrag(), pcbnew's File > Append
// Board) under Node: what comes along, the layers this board lacks, nets by name, the group, Esc, undo, and a second
// copy, on small boards and on KiCad's demos.
//
//   [OUT=report.json] node board-append-smoke.mjs <kicad-web-core.mjs> <kicad demos folder>

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [modulePath, demos] = process.argv.slice(2);
const { default: create } = await import(pathToFileURL(modulePath).href);
const core = await create();
const cfg = "/home/web_user/.config/kicad";
for (const dir of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(dir);
  core.FS.writeFile(`${dir}/kicad_advanced`, "MaximumThreads=4\n");
  core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
  core.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
}
core.init("{}");

const J = JSON.parse;
const S = JSON.stringify;
const same = (a, b) => S(a) === S(b);
const out = { checks: [] };
const check = (name, ok, extra) => {
  out.checks.push({ name, detail: ok ? undefined : extra, ok: !!ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : " " + S(extra)?.slice(0, 1500)}`);
};

const pro = new TextEncoder().encode('{ "meta": { "filename": "test.kicad_pro", "version": 3 } }');
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const boardOf = ({ inner = "", user = "", title = "", nets = [], items = [] }) => `(kicad_pcb (version 20240108) (generator "test") (general (thickness 1.6)) (paper "A4")
  ${title ? `(title_block (title "${title}"))` : ""}
  (layers (0 "F.Cu" signal) ${inner} (31 "B.Cu" signal) (37 "F.SilkS" user) (44 "Edge.Cuts" user) (45 "Margin" user) (46 "B.CrtYd" user) (47 "F.CrtYd" user) ${user})
  (net 0 "") ${nets.map((n, i) => `(net ${i + 1} "${n}")`).join(" ")}
  ${items.join("\n  ")}
)`;
const part = (n, ref, x, y, net) => `(footprint "test:P" (layer "F.Cu") (uuid "${id(n)}") (at ${x} ${y})
  (path "/${id(900 + n)}")
  (property "Reference" "${ref}" (at 0 2 0) (layer "F.SilkS") (uuid "${id(500 + n)}") (effects (font (size 1 1) (thickness 0.15))))
  (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu") (net ${net[0]} "${net[1]}") (uuid "${id(700 + n)}")))`;
const line = (n, layer, x) => `(gr_line (start ${x} 0) (end ${x} 10) (stroke (width 0.2) (type solid)) (layer "${layer}") (uuid "${id(n)}"))`;

const load = (text) => {
  const h = core.loadBoard(new TextEncoder().encode(text), pro);
  core.viewerCreate(h, 800, 600);
  return h;
};
const text = (h) => Buffer.from(core.collabSave(h)).toString("utf8");
const list = (h, cls) => J(core.listItems(h, cls, 0));
const forward = (ops) => S(ops.map((o) => ({ kind: o.kind, kiid: o.kiid, state: o.after })));
const back = (ops) => S([...ops].reverse().map((o) => (o.kind === "add" ? { kind: "remove", kiid: o.kiid } : { kind: o.kind === "remove" ? "add" : "modify", kiid: o.kiid, state: o.before })));
const append = (h, board, opts = {}, at = [100e6, 100e6]) => J(core.editAppendDrag(h, board, S({ name: "Other", group: false, ...opts }), ...at));
const layersOf = (h) => J(core.boardProjectPieces(h)).pieces;

// ---- a small board onto another
const here = boardOf({ title: "Here", nets: ["GND", "Net-(R1-Pad1)"], items: [part(1, "R1", 10, 10, [2, "Net-(R1-Pad1)"]), part(2, "C1", 20, 10, [1, "GND"])] });
const other = boardOf({
  title: "There",
  inner: '(1 "In1.Cu" power "Ground") (2 "In2.Cu" signal)',
  user: '(50 "User.1" user "Notes") (51 "User.2" user)',
  nets: ["GND", "Net-(R1-Pad1)", "VBUS"],
  items: [
    part(1, "R1", 50, 50, [2, "Net-(R1-Pad1)"]), part(3, "U7", 60, 50, [3, "VBUS"]),
    `(segment (start 50 50) (end 60 50) (width 0.2) (layer "In1.Cu") (net 1) (uuid "${id(20)}"))`,
    line(21, "Edge.Cuts", 40), line(22, "User.1", 45),
  ],
});
{
  // (the second copy from what the first saves: a field the file lacks gets its id when it is read)
  const h = load(here), was = text(h), b = load(was);
  const p = J(core.boardAppendPreview(h, other));
  check("what the other board holds, and what they share", p.ok && p.copperLayers === 4 && p.copperLayersHere === 2 && p.footprints === 2 && p.items === 5 && same(p.sameReferences, ["R1"]), { ...p, layers: undefined });
  check("not a board: said", !J(core.boardAppendPreview(h, "hello")).ok && !append(h, "(footprint").ok && text(h) === was);

  let d = append(h, other);
  check("on the pointer: everything, held", d.ok && d.kiids.length === 5 && !d.notice && list(h, "FOOTPRINT").length === 4, d);
  core.editDragCancel(h);
  check("Esc: nothing of it stays, its layers neither", text(h) === was, { now: layersOf(h)["board-layers"] });

  d = append(h, other);
  core.editDragMove(h, 1e6, 0);
  const r = J(core.editDragEnd(h));
  const { "board-layers": layers, "board-stackup": stackup } = layersOf(h);
  check("one group, with the copper layers this board lacked", r.ok && stackup.copper_layers === 4 && layers.copper["In1.Cu"].name === "Ground" && layers.copper["In1.Cu"].type === "power", { ok: r.ok, layers, copper: stackup.copper_layers, ops: r.ops?.map((o) => [o.kind, o.type]) });
  check("a user layer that is used comes too, an empty one doesn't", layers.user["User.1"]?.name === "Notes" && !layers.user["User.2"], layers.user);
  const now = text(h);
  check("the title and paper stay", /\(title "Here"\)/.test(now) && !/There/.test(now));
  const at = (x) => { const i = J(core.itemInfo(h, x)); return [i.x, i.y]; };
  const fresh = list(h, "FOOTPRINT").filter((f) => ![id(1), id(2)].includes(f.kiid));
  const track = list(h, "PCB_TRACK");
  check("new ids, and the pieces as they lay", fresh.length === 2 && Math.abs(at(fresh[1].kiid)[0] - at(fresh[0].kiid)[0]) === 10e6 && track.length === 1, fresh.map((f) => at(f.kiid)));
  check("a named net is one net, an automatic name isn't", J(core.itemInfo(h, track[0].kiid)).net === "GND" && /Net-\(R1-Pad1\)_2/.test(now) && /"VBUS"/.test(now), J(core.itemInfo(h, track[0].kiid)));
  core.collabApply(b, forward(r.ops), false);
  check("the same in a second copy", text(b) === now);
  const states = (x) => r.ops.map((o) => J(core.collabStateOf(x, o.kiid))?.state ?? null);
  check("every item's state is the same in both, as the edit's own", same(states(h), states(b)) && same(states(h), r.ops.map((o) => o.after ?? null)), r.ops.filter((o, i) => states(b)[i] !== (o.after ?? null)).map((o) => [o.kind, o.type]));
  core.collabApply(b, back(r.ops), false);
  check("undo in the second copy", text(b) === was);
  core.collabApply(h, back(r.ops), false);
  check("undo, and again", text(h) === was && (core.collabApply(h, forward(r.ops), false), text(h) === now));

  const g = append(h, other, { group: true, name: "Panel A" });
  const info = J(core.itemInfo(h, g.kiids?.[0] ?? ""));
  check("as a group named after the board", g.ok && g.kiids.length === 1 && info.class === "PCB_GROUP" && info.name === "Panel A" && info.members === 5 && !info.block, info);
  const again = J(core.editDragEnd(h));
  check("a second time: no more layers", again.ok && again.ops.every((o) => o.kind === "add"), again.ops?.map((o) => [o.kind, o.type]).filter(([k]) => k !== "add"));
}

// ---- a layer's name that this board uses for another layer
{
  const h = load(boardOf({ user: '(50 "User.1" user "Notes")' }));
  const d = append(h, boardOf({ user: '(51 "User.2" user "Notes")', items: [line(1, "User.2", 5)] }));
  J(core.editDragEnd(h));
  const { user } = layersOf(h)["board-layers"];
  check("a name taken here: the layer has its standard name", d.ok && user["User.1"].name === "Notes" && user["User.2"].name === "User.2", user);
}

// ---- KiCad's demos: a board of four copper layers onto one of two
{
  const read = (p) => readFileSync(join(demos, p), "utf8");
  const h = load(read("pic_programmer/pic_programmer.kicad_pcb")), b = load(read("pic_programmer/pic_programmer.kicad_pcb"));
  const there = read("video/video.kicad_pcb");
  const [n, was] = [list(h, "FOOTPRINT").length, text(h)];
  const p = J(core.boardAppendPreview(h, there));
  const t0 = performance.now();
  const d = append(h, there, { group: true }, [400e6, 100e6]);
  const r = J(core.editDragEnd(h));
  out.appendMs = Math.round(performance.now() - t0);
  check("a demo's whole board", p.ok && d.ok && r.ok && list(h, "FOOTPRINT").length === n + p.footprints && layersOf(h)["board-stackup"].copper_layers === p.copperLayers, { p: { ...p, layers: undefined }, error: d.error ?? r.error, ms: out.appendMs });
  core.collabApply(b, forward(r.ops), false);
  const unrouted = (x) => J(core.listRatsnest(x, 0)).length;
  const counts = [unrouted(h), unrouted(b), unrouted(load(text(h)))];
  check("a demo's: the same board and connections in a second copy", text(b) === text(h) && counts.every((c) => c === counts[0]), counts);
  core.collabApply(h, back(r.ops), false);
  check("a demo's: undo", text(h) === was);
}

if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(out, null, 1));
const good = out.checks.filter((c) => c.ok).length;
console.error(`${good}/${out.checks.length} checks passed`);
process.exit(good === out.checks.length ? 0 : 1);
