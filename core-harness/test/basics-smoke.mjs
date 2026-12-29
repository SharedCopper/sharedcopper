// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of the editing basics (core-harness/src/basics.cpp) under Node: rotate, flip, box
// selection (KiCad's selection tool, selection.h), copy and paste in KiCad's clipboard format, each
// shared through a server copy; the three copies must converge after every step.
//
//   node basics-smoke.mjs <kicad-web-core.mjs> <board.kicad_pcb>

import { readFileSync, existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const [modulePath, boardPath] = process.argv.slice(2);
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
const load = () => core.loadBoard(readFileSync(boardPath), existsSync(pro) ? readFileSync(pro) : null);
const sha = (u8) => createHash("sha256").update(u8).digest("hex").slice(0, 16);
const checks = [];
const check = (name, ok, extra) => {
  checks.push({ name, ok: !!ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : " " + JSON.stringify(extra ?? {}).slice(0, 800)}`);
};
const S = load(), A = load(), B = load();
core.viewerCreate(A, 1000, 800);

function share(name, r) {
  check(`${name}: ok`, r.ok, r);
  if (!r.ok) return;
  const sops = r.ops.map((op) =>
    op.kind === "remove" ? { kind: "remove", kiid: op.kiid }
    : op.kind === "add" ? { kind: "add", kiid: op.kiid, state: op.after }
    : { kind: "modify", kiid: op.kiid, state: op.after });
  const s = J(core.collabApply(S, JSON.stringify(sops), true));
  check(`${name}: server accepts`, s.ok, s);
  if (!s.ok) return;
  // Every client (the author too) sets its copy to the server's canonical states, as the session does
  const canonical = JSON.stringify(s.ops.map((o) => ({ kind: o.kind, kiid: o.kiid, state: o.after })));
  J(core.collabApply(B, canonical, false));
  // (the author already has its own items: the canonical states replace them, as setTo() does)
  const own = s.ops.flatMap((o) => {
    const has = core.collabStateOf(A, o.kiid) !== "null";
    if (o.kind === "remove") return has ? [{ kind: "remove", kiid: o.kiid }] : [];
    return [{ kind: has ? "modify" : "add", kiid: o.kiid, state: o.after }];
  });
  const ra = J(core.collabApply(A, JSON.stringify(own), false));
  check(`${name}: author takes the canonical states`, ra.ok, ra);
  const h = [S, A, B].map((x) => sha(core.collabSave(x)));
  check(`${name}: converge`, new Set(h).size === 1, h);
}

const fps = J(core.listItems(A, "FOOTPRINT", 0)).filter((f) => !f.locked);
const F = fps[0].kiid;
const o0 = J(core.itemInfo(A, F)).orientation;
// (the layers can have names of the board's own)
const front = J(core.itemInfo(A, F)).layer;
share("rotate", J(core.editRotate(A, JSON.stringify([F]), 90)));
check("rotate: +90°", ((J(core.itemInfo(A, F)).orientation - o0 + 360) % 360) === 90);
share("flip", J(core.editFlip(A, JSON.stringify([F]))));
check("flip: on the other side", (front === "F.Cu" ? J(core.itemInfo(A, F)).layer === "B.Cu" : J(core.itemInfo(A, F)).layer !== front), { front, now: J(core.itemInfo(A, F)).layer });

const [x, y, w, h] = fps[1].bbox;
/** A selection box dragged from (x0, y0) to (x1, y1) with KiCad's selection tool. */
const box = (x0, y0, x1, y1) => {
  core.selectionCancel(A);
  core.selectionDragStart(A, x0, y0, 0);
  core.selectionAreaMove(A, x1, y1);
  core.selectionAreaMove(A, x1 + Math.sign(x1 - x0), y1);
  return J(core.selectionAreaEnd(A, x1 + Math.sign(x1 - x0), y1)).selection;
};
const inside = box(x - 1e5, y - 1e5, x + w + 1e5, y + h + 1e5);
check("box (window) takes the footprint inside", inside.includes(fps[1].kiid), inside);
const touching = box(x + w + 1e5, y - 1e5, x + w / 2, y + h / 2);
check("box (crossing) takes what it touches", touching.includes(fps[1].kiid), touching);

/** The same with a lasso along @a points (x, y, ...). */
const lasso = (points) => {
  core.selectionCancel(A);
  core.selectionDragStart(A, points[0], points[1], 0);
  const { mode } = J(core.selectionLasso(A, JSON.stringify(points), false));
  return { mode, taken: J(core.selectionLasso(A, JSON.stringify(points), true)).selection };
};
const around = [x - 1e5, y - 1e5, x + w + 1e5, y - 1e5, x + w + 1e5, y + h + 1e5, x - 1e5, y + h + 1e5];
const clockwise = lasso(around);
check("lasso, clockwise: takes the footprint inside", clockwise.mode === "inside" && clockwise.taken.includes(fps[1].kiid), clockwise);
const half = [x - 1e5, y - 1e5, x + w / 2, y - 1e5, x + w / 2, y + h + 1e5, x - 1e5, y + h + 1e5];
const partly = lasso(half);
check("lasso, clockwise around half of it: doesn't", partly.mode === "inside" && !partly.taken.includes(fps[1].kiid), partly);
const counter = lasso([half[0], half[1], half[6], half[7], half[4], half[5], half[2], half[3]]);
check("lasso, counterclockwise around half of it: takes what it touches", counter.mode === "touching" && counter.taken.includes(fps[1].kiid), counter);
check("lasso: a line takes nothing", lasso(half.slice(0, 4)).taken.length === 0);

const c = J(core.editCopy(A, JSON.stringify([fps[1].kiid])));
check("copy: KiCad clipboard text", c.ok && /^\(kicad_pcb|^\(footprint/.test(c.text.trim()), { ok: c.ok, head: c.text?.slice(0, 120) });
const n0 = J(core.listItems(A, "FOOTPRINT", 0)).length;
const p = J(core.editPaste(A, c.text, x + 5e6, y + 5e6, ""));
share("paste", p);
check("paste: one more footprint, at the point", J(core.listItems(A, "FOOTPRINT", 0)).length === n0 + 1 && p.kiids?.length === 1, p);
if (p.kiids?.length) {
  const i = J(core.itemInfo(A, p.kiids[0]));
  check("paste: new UUID, same reference", p.kiids[0] !== fps[1].kiid && i.reference === fps[1].ref, i);
}
// pcbnew's paste: the copy follows the pointer (a drag) until the drop, which sends the paste and the
// move as one group (one add per item, where it landed); Esc before the drop takes the copy away
{
  const held = sha(core.collabSave(A));
  const pos = J(core.itemInfo(A, p.kiids[0]));
  const pd = J(core.editPasteDrag(A, c.text, x + 8e6, y + 8e6, ""));
  check("paste drag: the copy is on the board, held", pd.ok && pd.kiids?.length === 1
    && J(core.listItems(A, "FOOTPRINT", 0)).length === n0 + 2, pd);
  core.editDragMove(A, 1e6, 2e6);
  core.editDragCancel(A);
  check("paste drag: Esc takes the copy away (board as before)", sha(core.collabSave(A)) === held
    && J(core.listItems(A, "FOOTPRINT", 0)).length === n0 + 1);
  const pd2 = J(core.editPasteDrag(A, c.text, x + 8e6, y + 8e6, ""));
  core.editDragMove(A, 1e6, 2e6);
  const e = J(core.editDragEnd(A));
  const i = J(core.itemInfo(A, pd2.kiids?.[0] ?? ""));
  // (a board with teardrops has them updated in the same group)
  const own = e.ops?.filter((o) => o.type !== "ZONE");
  check("paste drag: the drop is one add, where it landed", e.ok && own?.length === 1 && own[0].kind === "add"
    && own[0].kiid === pd2.kiids[0] && i.x === pos.x + 4e6 && i.y === pos.y + 5e6,
    { ops: e.ops?.map((o) => `${o.kind} ${o.type}`), at: [i.x - pos.x, i.y - pos.y] });
  share("paste drag", e);
}
// Groups (groups.h): made, changed, entered, copied and taken apart
{
  const kiids = (...a) => JSON.stringify(a);
  const [f1, f2, f3] = J(core.listItems(A, "FOOTPRINT", 0)).filter((f) => !f.locked).map((f) => f.kiid);
  const group = (name, action, ids, title = "") => {
    const r = J(core.editGroup(A, action, JSON.stringify(ids), title));
    share(name, r);
    return r;
  };
  const members = (k) => J(core.itemInfo(A, k))?.members;
  const g = group("group", "group", [f1, f2], "Input filter").kiids?.[0];
  const gi = J(core.itemInfo(A, g));
  check("group: two footprints in a named group, to select next", gi.class === "PCB_GROUP" && gi.members === 2 && gi.name === "Input filter", gi);
  check("group: one item alone is refused", !J(core.editGroup(A, "group", kiids(f1), "")).ok);
  group("add to group", "add", [g, f3]);
  check("add to group: three members", members(g) === 3, members(g));
  // A click takes the group; entered, it takes the member; leaving selects the group
  let r = J(core.selectionSet(A, kiids(g)));
  check("a selected group isn't entered", !r.group && !r.grouped, r);
  r = J(core.selectionEnterGroup(A));
  check("enter: says which group", r.group?.kiid === g && r.group.name === "Input filter" && !r.selection.length, r);
  r = J(core.selectionSet(A, kiids(f3)));
  check("inside: a member is selected on its own", r.group?.kiid === g && r.grouped && r.selection[0] === f3, r);
  // What someone else adds meanwhile doesn't join the group
  {
    const one = J(core.editPaste(B, J(core.editCopy(B, kiids(f1))).text, x + 12e6, y, ""));
    const add = one.ops.map((o) => ({ kind: o.kind, kiid: o.kiid, state: o.after }));
    J(core.collabApply(S, JSON.stringify(add), true));
    J(core.collabApply(A, JSON.stringify(add), false));
    check("inside: another client's new item doesn't join", members(g) === 3, members(g));
    const h = [S, A, B].map((d) => sha(core.collabSave(d)));
    check("inside: converge", new Set(h).size === 1, h);
  }
  r = J(core.selectionLeaveGroup(A));
  check("leave: the group is selected", !r.group && r.selection[0] === g, r);
  group("remove from group", "remove", [f3]);
  check("remove from group: two members left", members(g) === 2, members(g));
  // Copy and paste keep the group: a new one, of the copies
  const c3 = J(core.editCopy(A, kiids(g)));
  check("copy a group", c3.ok, { ok: c3.ok, error: c3.error });
  const groups0 = J(core.listItems(A, "PCB_GROUP", 0)).length;
  const p3 = J(core.editPaste(A, c3.text, x + 20e6, y + 20e6, ""));
  share("paste a group", p3);
  const pi = J(core.itemInfo(A, p3.kiids?.[0] ?? ""));
  check("paste a group: selected as one, with its name and two members", p3.kiids?.length === 1 && p3.kiids[0] !== g
    && pi?.class === "PCB_GROUP" && pi.members === 2 && pi.name === "Input filter" && members(g) === 2
    && J(core.listItems(A, "PCB_GROUP", 0)).length === groups0 + 1, { p: p3.kiids, pi, first: members(g), groups: [groups0, J(core.listItems(A, "PCB_GROUP", 0)).length] });
  // Ungrouping the group one is in leaves it
  core.selectionSet(A, kiids(g));
  core.selectionEnterGroup(A);
  const u = group("ungroup", "ungroup", [g]);
  r = J(core.selectionGet(A));
  check("ungroup: gone, its members stay, nobody is in it", !r.group && J(core.itemInfo(A, g)) === null && u.kiids?.length === 2
    && u.kiids.every((k) => J(core.itemInfo(A, k))), { r, u: u.kiids });
  group("remove all from group", "remove", J(core.selectionSet(A, kiids(p3.kiids[0]))) && [...new Set(p3.ops.filter((o) => o.type === "FOOTPRINT").map((o) => o.kiid))]);
  check("remove all from group: the group goes", J(core.itemInfo(A, p3.kiids[0])) === null);
}
// Many items at once: everything a box around the whole board takes (footprints, tracks, drawings, zones)
const all = box(-1e9, -1e9, 1e9, 1e9);
const c2 = J(core.editCopy(A, JSON.stringify(all)));
check(`copy ${all.length} items`, c2.ok, { ok: c2.ok, error: c2.error, len: c2.text?.length });
const t0 = performance.now();
const p2 = J(core.editPaste(A, c2.text, 50e6, 50e6, ""));
console.error(`paste of ${all.length} items: ${(performance.now() - t0).toFixed(0)} ms, ${p2.kiids?.length} pasted`);
share("paste many", p2);
process.exit(checks.every((x) => x.ok) ? 0 : 1);
