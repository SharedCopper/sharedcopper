// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of what is drawn on a sheet and of its points (core-harness/src/sch_drawing.cpp, sch_points.cpp,
// sch_table_properties.cpp) under Node: every shape, a text box, a table, and an image, each one edit shared through a
// server copy; points dragged, a drag given up, corners added and removed. The copies must save the same files after
// every step, and what they save must load again.
//
//   node sch-shapes-smoke.mjs <kicad-web-core.mjs> <project dir> <root.kicad_sch>

import { crc32, deflateSync } from "node:zlib";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const [modulePath, projectDir, root] = process.argv.slice(2);
const { default: create } = await import(pathToFileURL(modulePath).href);
const core = await create();
const cfg = "/home/web_user/.config/kicad";
for (const dir of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(dir);
  core.FS.writeFile(`${dir}/kicad_advanced`, "MaximumThreads=8\n");
  core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
  core.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
}
core.init("{}");

const J = JSON.parse;
const files = {};
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(kicad_sch|kicad_pro|kicad_sym)$|^sym-lib-table$/.test(name)) files[relative(projectDir, p).split("\\").join("/")] = readFileSync(p);
  }
})(projectDir);

const checks = [];
const check = (name, ok, extra) => {
  checks.push({ name, ok: !!ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(extra ?? {}).slice(0, 900)}`}`);
};
const S = core.schLoad(files, root), A = core.schLoad(files, root), B = core.schLoad(files, root);
const view = core.schViewerCreate(A, 1200, 900);
core.schViewerShowSheet(view, J(core.schSheets(A))[0].path);

const save = (h) => core.schCollabSave(h);
const sha = (text) => createHash("sha256").update(text).digest("hex").slice(0, 12);
const has = (h, k) => core.schCollabStateOf(h, k) !== "null";
const apply = (h, ops, capture = false) => J(core.schCollabApply(h, JSON.stringify(ops), capture));
const converge = (name) => {
  const saved = [S, A, B].map(save);
  check(`${name}: converge`, new Set(saved).size === 1, saved.map(sha));
};
/** What the server makes of a client's edit (server/src/session.ts plan()). */
const planned = (ops) => ops.map((o) =>
  o.kind === "remove" ? { kind: "remove", kiid: o.kiid }
  : o.kind === "add" ? { kind: "add", kiid: o.kiid, parent: o.parent, state: o.after, ...(o.files ? { files: o.files } : {}) }
  : { kind: "modify", kiid: o.kiid, state: o.after });
/** The server's canonical ops set on a client's copy, whatever it has already. */
const setTo = (h, ops) => apply(h, ops.flatMap((o) => {
  if (o.kind === "remove") return has(h, o.kiid) ? [{ kind: "remove", kiid: o.kiid }] : [];
  return [{ kind: has(h, o.kiid) ? "modify" : "add", kiid: o.kiid, parent: o.parent, state: o.after, ...(o.files ? { files: o.files } : {}) }];
}));
/** An edit made on A, through the server, to everyone. */
function share(name, r) {
  check(`${name}: ok`, r.ok !== false && Array.isArray(r.ops), r);
  if (!r.ops) return r;
  const s = apply(S, planned(r.ops), true);
  check(`${name}: server accepts`, s.ok, s);
  if (!s.ok) return r;
  for (const h of [B, A]) check(`${name}: ${h === A ? "the author" : "the other"} takes it`, setTo(h, s.ops).ok);
  converge(name);
  return r;
}
/** A's undo of @a r (app/src/collab/session.ts inverse()). */
const inverse = (r) => ({
  ok: true,
  ops: J(core.schCollabApply(A, JSON.stringify([...r.ops].reverse().map((o) =>
    o.kind === "add" ? { kind: "remove", kiid: o.kiid }
    : o.kind === "remove" ? { kind: "add", kiid: o.kiid, parent: o.parent, state: o.before }
    : { kind: "modify", kiid: o.kiid, state: o.before })), true)).ops,
});

const items = (h) => J(core.schListItems(h, root, 0));
const original = save(A);
const MM = 1e6;
const G = 2.54 * MM;
let row = 0;
/** Where the next thing is drawn (nm): free paper, on the grid. */
const next = () => [15.24 * MM + 25.4 * MM * (row % 8), 15.24 * MM + 25.4 * MM * Math.floor(row++ / 8)];
const click = (x, y, double = false) => J(core.schDrawClick(A, x, y, true, double));
const tool = (name) => J(core.schDrawTool(A, name));
const kinds = (r) => r.ops?.map((o) => `${o.kind} ${o.type}`);

core.schSelectionConfigure(A, JSON.stringify({ editPoints: true }));

// ---- Shapes: click by click, one edit each
const CLICKS = {
  rectangle: [[0, 0], [4, 3]],
  circle: [[2, 2], [4, 2]],
  ellipse: [[0, 0], [6, 3]],
  arc: [[2, 2], [4, 2], [2, 0]],
  ellipseArc: [[0, 0], [6, 4], [6, 2], [3, 0]],
  bezier: [[0, 0], [1, 3], [4, 0], [3, -2]],
  polygon: [[0, 0], [4, 0], [4, 3]],
};
const drawn = {};
for (const [name, clicks] of Object.entries(CLICKS)) {
  const [x, y] = next();
  tool(name);
  const ops = [];
  let r;
  for (const [dx, dy] of clicks) {
    core.schDrawMotion(A, x + dx * G, y + dy * G, true);
    r = click(x + dx * G, y + dy * G);
    ops.push(...(r.ops ?? []));
  }
  if (name === "polygon") ops.push(...(J(core.schDrawFinish(A)).ops ?? []));
  check(`${name}: one new shape`, ops.length === 1 && ops[0].kind === "add" && ops[0].type === "SCH_SHAPE", { r, clicks: clicks.length });
  if (!ops.length) continue;
  const made = share(name, { ok: true, ops });
  drawn[name] = ops[0].kiid;
  core.schDrawCancel(A);
  tool("");
  if (name === "circle") {
    share("undo the circle", inverse(made));
    check("undo the circle: gone", !has(A, drawn.circle) && !has(B, drawn.circle));
  }
}

// Esc in the middle leaves nothing
{
  const [x, y] = next();
  tool("rectangle");
  click(x, y);
  const r = J(core.schDrawCancel(A));
  check("Esc: nothing is left, and the tool stays", !r.drawing && r.tool === "rectangle" && !r.ops?.length, r);
  tool("");
  converge("Esc");
}

// ---- A text box and a table wait for their dialogs; null drops them
{
  const [x, y] = next();
  tool("textBox");
  click(x, y);
  let r = click(x + 8 * G, y + 4 * G);
  check("text box: asks for its text", r.needProps && !r.ops?.length, r);
  r = share("text box", J(core.schDrawProps(A, JSON.stringify({ text: "Two\nlines" }))));
  check("text box: one new item with its text", r.ops?.length === 1 && J(save(B))[root].includes('(text_box "Two\\nlines"'), kinds(r));
  click(x, y);
  click(x + 8 * G, y + 4 * G);
  r = J(core.schDrawProps(A, "null"));
  check("text box: null drops it", r.ok && !r.ops?.length && !r.drawing, r);
  tool("");
  converge("text box dropped");
}
let table;
{
  const [x, y] = next();
  tool("table");
  core.schDrawBegin(A, x, y, true, "null");
  core.schDrawMotion(A, x + 16 * G, y + 6 * G, true);
  let r = click(x + 16 * G, y + 6 * G);
  const controls = r.dialog?.controls;
  check("table: asks for its properties", r.needProps && controls?.cells.length > 1, r);
  controls.cells[0][0] = "Rail";
  r = share("table", J(core.schDrawProps(A, JSON.stringify({ controls }))));
  table = r.ops?.[0]?.kiid;
  check("table: one new item with its cells", r.ops?.length === 1 && J(save(B))[root].includes('(table_cell "Rail"'), kinds(r));
  tool("");
  const d = J(core.schTableProperties(A, JSON.stringify({ kiid: table })));
  check("table: its properties", d.ok !== false && d.controls.cells[0][0] === "Rail" && !d.layers?.length, d);
  d.controls.cells[0][0] = "Supply";
  r = share("table properties", J(core.schSetTableProperties(A, JSON.stringify({ kiid: table, controls: d.controls }))));
  check("table properties: one change", r.ops?.length === 1 && r.ops[0].kind === "modify" && J(save(B))[root].includes('(table_cell "Supply"'), kinds(r));
  share("undo table properties", inverse(r));
  check("table properties: no such table", J(core.schTableProperties(A, JSON.stringify({ kiid: "00000000-0000-4000-8000-000000000001" }))).ok === false);
}

// ---- An image follows the pointer until a click
const png = (() => {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [len, crc] = [Buffer.alloc(4), Buffer.alloc(4)];
    len.writeUInt32BE(data.length);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(300, 0);
  head.writeUInt32BE(200, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const data = Buffer.concat(Array(200).fill(Buffer.concat([Buffer.from([0]), Buffer.alloc(900, 90)])));
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(data)), chunk("IEND", Buffer.alloc(0))]);
})();
let image;
{
  const [x, y] = next();
  tool("image");
  let r = J(core.schDrawBegin(A, x, y, true, JSON.stringify({ image: Buffer.from("not an image").toString("base64"), name: "x.png" })));
  check("image: what isn't one is refused", !r.placing && (!r.ok || !!r.message), r);
  r = J(core.schDrawBegin(A, x, y, true, JSON.stringify({ image: png.toString("base64"), name: "gray.png" })));
  check("image: it follows the pointer", r.ok && r.placing, r);
  core.schDrawMotion(A, x + G, y + G, true);
  r = share("image", click(x + G, y + G));
  image = r.ops?.[0]?.kiid;
  check("image: one new item", r.ops?.length === 1 && r.ops[0].type === "SCH_BITMAP" && J(save(B))[root].includes("(image"), kinds(r));
  tool("");
}

// ---- Points
const point = (event, x = 0, y = 0, more = {}) => J(core.schPointEvent(A, JSON.stringify({ event, x, y, mods: 0, ...more })));
const select = (k) => J(core.schSelectionSet(A, JSON.stringify([k])));
const corner = (at) => at.reduce((a, b) => (b[0] + b[1] > a[0] + a[1] ? b : a));
const boxOf = (k) => items(A).find((i) => i.kiid === k).bbox;
const sheet = items(A).find((i) => i.class === "SCH_SHEET").kiid;
for (const [name, k] of Object.entries({ rectangle: drawn.rectangle, image, sheet })) {
  const p = select(k).points;
  check(`${name}: it has points`, (p?.at.length ?? 0) >= 4, p);
  if (!p) continue;
  const [x, y] = corner(p.at);
  const drag = () => {
    point("motion", x, y);
    point("down", x, y);
    for (const t of [1, 2]) point("drag", x + 2 * G * t, y + 2 * G * t);
  };
  const was = save(A);
  drag();
  point("cancel");
  check(`${name}: a drag given up changes nothing`, save(A) === was);
  select(k);
  const box = boxOf(k);
  drag();
  const r = share(`${name}: drag a point`, point("up", x + 4 * G, y + 4 * G));
  check(`${name}: one change, bigger, its points there`, r.ops?.length === 1 && r.ops[0].kind === "modify" && boxOf(k)[2] > box[2] && r.points?.at.length >= 4, { box, now: boxOf(k), ops: kinds(r) });
  share(`${name}: undo the drag`, inverse(r));
}
{
  // A table's are on its cells: the column's width, the row's height
  const [x, y, w, h] = boxOf(table);
  const c = J(core.schSelectionClick(A, x + 2 * G, y + G / 2, 0));
  check("table: a cell has its two points", c.points?.at.length === 2, c);
  const [px, py] = c.points.at.reduce((a, b) => (b[0] > a[0] ? b : a));
  point("motion", px, py);
  point("down", px, py);
  point("drag", px + 4 * G, py);
  const r = share("table: a wider column", point("up", px + 4 * G, py));
  const now = boxOf(table);
  check("table: one change, as much wider", r.ops?.length === 1 && r.ops[0].kiid === table && now[2] > w && now[3] === h, { was: [w, h], now, ops: kinds(r) });
  share("table: undo the drag", inverse(r));
}
{
  const at = select(drawn.polygon).points.at;
  const [x, y] = [(at[0][0] + at[1][0]) / 2, (at[0][1] + at[1][1]) / 2];
  const count = () => (J(save(A))[root].match(/\(xy /g) ?? []).length;
  const n = count();
  point("motion", x, y);
  share("polygon: a corner more", point("add", x, y));
  check("polygon: one corner more", count() === n + 1, { n, now: count() });
  select(drawn.polygon);
  point("motion", x, y);
  share("polygon: a corner less", point("remove", x, y));
  check("polygon: as many as before", count() === n, { n, now: count() });
}
{
  const now = select(drawn.arc).points?.arcEditMode;
  const modes = new Set([now]);
  for (const mode of ["center", "endpoints", "angle"]) modes.add(point("arcEdit", 0, 0, { mode }).points?.arcEditMode);
  check("arc: what its points keep can be chosen", !!now && modes.size === 3, [...modes]);
}
// Whoever only looks has none
core.schSelectionConfigure(A, JSON.stringify({ editPoints: false }));
check("without editing: no points", !select(drawn.rectangle).points);

// ---- The file loads again, with all of it
{
  const text = Object.fromEntries(Object.entries(J(save(A))).map(([k, v]) => [k, Buffer.from(v)]));
  const again = core.schLoad({ ...files, ...text }, root);
  const all = (h) => items(h).map((i) => `${i.class} ${i.kiid}`).sort().join();
  check("saved and loaded: the same items", all(again) === all(A) && save(A) !== original);
}

const failed = checks.filter((c) => !c.ok);
console.log(JSON.stringify({ ok: !failed.length, checks: checks.length, failed: failed.map((c) => c.name) }));
console.error(`${checks.length - failed.length}/${checks.length}`);
process.exit(failed.length ? 1 : 0);
