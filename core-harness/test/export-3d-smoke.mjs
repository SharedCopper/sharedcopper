// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of the exports that draw or measure the parts' models themselves (core-harness/src/pcb_exports_3d.cpp)
// under Node, in the core with OpenCASCADE: VRML, whose board shapes Mesa's tessellator makes into triangles, and IDF.
// The board is 40 x 30 mm with a round hole, a part with a STEP model on each side, and one whose model is missing.
//
//   [OUT=report.json] node export-3d-smoke.mjs <kicad-web-core-mcad.mjs> <kicad>/demos

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [modulePath, demos] = process.argv.slice(2);
const { default: create } = await import(pathToFileURL(modulePath).href);
const core = await create();
const cfg = "/home/web_user/.config/kicad";
for (const dir of [cfg, `${cfg}/10.99`, "/models"]) core.FS.mkdirTree(dir);
for (const dir of [cfg, `${cfg}/10.99`]) {
  core.FS.writeFile(`${dir}/kicad_advanced`, "MaximumThreads=8\n");
  core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
  core.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
}
core.init("{}");
core.FS.writeFile("/models/crystal.step", readFileSync(join(demos, "stickhub/3dmodels/Crystal_SMD_4P_2520.step")));
core.FS.writeFile("/models/pot.wrl", readFileSync(join(demos, "pic_programmer/libs/3d_shapes/adjustable_rx2v4.wrl")));

const J = JSON.parse;
const S = JSON.stringify;
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const footprint = (n, ref, x, y, side, model) => `(footprint "test:X" (layer "${side}.Cu") (uuid "${id(n)}") (at ${x} ${y})
  (property "Reference" "${ref}" (at 0 -2 0) (layer "${side}.SilkS") (uuid "${id(n + 1)}") (effects (font (size 1 1) (thickness 0.15))))
  (property "Value" "V-${ref}" (at 0 2 0) (layer "${side}.Fab") (uuid "${id(n + 2)}") (effects (font (size 1 1) (thickness 0.15))))
  (attr smd)
  (fp_rect (start -2 -1.5) (end 2 1.5) (stroke (width 0.05) (type solid)) (fill no) (layer "${side}.CrtYd") (uuid "${id(n + 3)}"))
  (pad "1" smd rect (at -1 0) (size 1 1) (layers "${side}.Cu" "${side}.Mask") (uuid "${id(n + 4)}"))
  (model "${model}" (offset (xyz 0 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 0))))`;
const text = `(kicad_pcb (version 20240108) (generator "test") (general (thickness 1.6)) (paper "A4")
  (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (36 "B.SilkS" user) (37 "F.SilkS" user) (38 "B.Mask" user) (39 "F.Mask" user)
    (44 "Edge.Cuts" user) (46 "B.CrtYd" user) (47 "F.CrtYd" user) (48 "B.Fab" user) (49 "F.Fab" user))
  (setup (pad_to_mask_clearance 0) (aux_axis_origin 100 130)) (net 0 "")
  ${footprint(100, "Y1", 110, 110, "F", "/models/crystal.step")}
  ${footprint(110, "Y2", 130, 110, "B", "/models/crystal.step")}
  ${footprint(120, "X1", 120, 120, "F", "/models/gone.step")}
  ${footprint(130, "RV1", 130, 122, "F", "/models/pot.wrl")}
  (gr_rect (start 100 100) (end 140 130) (stroke (width 0.05) (type solid)) (fill no) (layer "Edge.Cuts") (uuid "${id(300)}"))
  (gr_circle (center 120 105) (end 122 105) (stroke (width 0.05) (type solid)) (fill no) (layer "Edge.Cuts") (uuid "${id(301)}")))`;

const out = { checks: [] };
const check = (name, ok, extra) => {
  out.checks.push({ name, ...(ok ? {} : { extra }), ok: !!ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${S(extra)?.slice(0, 1500)}`}`);
};
const load = () => core.loadBoardNamed(new TextEncoder().encode(text), null, "small");
const made = (command, options = {}, hide = []) => {
  const h = load();
  if (hide.length) core.pcbHideModels(h, S(hide));
  const r = J(core.pcbExportJob(h, command, S(options)));
  core.freeBoard(h);
  return {
    ok: r.ok,
    error: r.error,
    report: (r.report ?? []).map((l) => `${l.severity}: ${l.text}`),
    files: (r.files ?? []).map((f) => ({ name: f.name, text: Buffer.from(f.data, "base64").toString("latin1") })),
  };
};
const said = (r) => ({ ok: r.ok, error: r.error, report: r.report, files: r.files.map((f) => [f.name, f.text.length, f.text.slice(0, 600)]) });

/** The shapes' points of a VRML file, each list with the box of its points: a board's own shapes are in tenths of an
 *  inch under one scale for the whole file. */
const shapes = (wrl) => {
  const scale = Number(/scale (\S+)/.exec(wrl)?.[1]);
  return [...wrl.matchAll(/point\s*\[([^\]]*)\]/g)].map(([, list]) => {
    const v = list.trim().split(/[\s,]+/).map((x) => Number(x) * scale);
    const box = [0, 1, 2].map((a) => v.filter((_, i) => i % 3 === a).reduce((b, x) => [Math.min(b[0], x), Math.max(b[1], x)], [Infinity, -Infinity]));
    return { n: v.length / 3, box, size: box.map(([lo, hi]) => hi - lo) };
  });
};
const near = (a, b, by = 0.02) => Math.abs(a - b) <= by;

// ---- VRML
const origin = { "user-origin": "120x115mm" };
{
  const r = made("vrml", { units: "mm", ...origin });
  const wrl = r.files[0]?.text ?? "";
  check("a VRML file is made", r.ok && r.files.length === 1 && r.files[0].name === "small.wrl" && wrl.startsWith("#VRML V2.0 utf8"), said(r));
  const all = shapes(wrl);
  const body = all.find((s) => near(s.size[0], 40, 0.1) && near(s.size[1], 30, 0.1));
  check("the board is 40 x 30 mm about the origin", body && near(body.box[0][0], -20, 0.1) && near(body.box[1][0], -15, 0.1), all.slice(0, 8));
  check("with its round hole made into triangles", body?.n > 30, body);
  check("the parts' models are in it", all.length > 6, all.length);
  out.report = r.report;

  const meters = shapes(made("vrml", { units: "m", ...origin }).files[0]?.text ?? "");
  check("in meters it is a thousandth of that", meters.length === all.length && meters.some((s) => near(s.size[0], 0.04, 1e-4) && near(s.size[1], 0.03, 1e-4)), meters.slice(0, 3));

  const fewer = shapes(made("vrml", { units: "mm", ...origin }, [id(110), id(130)]).files[0]?.text ?? "");
  const none = shapes(made("vrml", { units: "mm", ...origin }, [100, 110, 120, 130].map(id)).files[0]?.text ?? "");
  check("parts whose models are hidden aren't", none.length && none.length < fewer.length && fewer.length < all.length, [none.length, fewer.length, all.length]);
}

// ---- IDF
/** A section's lines. */
const section = (file, name) => (new RegExp(`\\.${name}[^\\n]*\\n([\\s\\S]*?)\\.END_${name}`).exec(file)?.[1] ?? "").trim().split(/\r?\n/);
/** The corners of the board's outline (its loop 0). */
const corners = (emn) =>
  section(emn, "BOARD_OUTLINE")
    .slice(1)
    .map((l) => l.trim().split(/\s+/).map(Number))
    .filter((l) => l[0] === 0);
{
  const r = made("idf", { units: "mm", origin: "drill", "part-number-field": "Value" });
  const emn = r.files.find((f) => f.name.endsWith(".emn"))?.text ?? "";
  const emp = r.files.find((f) => f.name.endsWith(".emp"))?.text ?? "";
  check("IDF is a board file and its library", r.ok && r.files.length === 2 && /^\.HEADER/.test(emn) && /^\.HEADER/.test(emp), said(r));
  const [, year, month] = /(\d{4})\/\s*(\d+)\//.exec(emn) ?? [];
  const now = new Date();
  check("dated now", [now, new Date(now - 86_400_000)].some((d) => d.getFullYear() === Number(year) && d.getMonth() + 1 === Number(month)), [year, month]);
  const span = [1, 2].map((a) => corners(emn).reduce((b, l) => [Math.min(b[0], l[a]), Math.max(b[1], l[a])], [Infinity, -Infinity]));
  check("the outline starts at the drill origin", near(span[0][0], 0) && near(span[0][1], 40) && near(span[1][0], 0) && near(span[1][1], 30), { span, emn: emn.slice(0, 900) });
  const parts = section(emp, "ELECTRICAL");
  check("parts have their number and a height", /V-Y1/.test(emp) && parts.length > 2, emp.slice(0, 1200));
  out.emp = emp.slice(0, 1500);
  const placed = section(emn, "PLACEMENT").join(" ");
  check("placed on both sides", /BOTTOM/.test(placed) && /TOP/.test(placed), placed);

  const fixed = made("idf", { units: "mm", origin: "drill", "explicit-height": true }).files.find((f) => f.name.endsWith(".emp"))?.text ?? "";
  check("without the models' heights the library is another", fixed && fixed.replace(/^.*\d{4}.*$/gm, "") !== emp.replace(/^.*\d{4}.*$/gm, ""), fixed.slice(0, 900));

  const moved = made("idf", { units: "mils", origin: "user", "user-origin-x": 1000, "user-origin-y": 1000 }).files.find((f) => f.name.endsWith(".emn"))?.text ?? "";
  const left = Math.min(...corners(moved).map((l) => l[1]));
  check("an origin of one's own is in the file's unit", /THOU/.test(moved) && near(left, 100 / 0.0254 - 1000, 0.5), { left, moved: moved.slice(0, 500) });
}

const failed = out.checks.filter((c) => !c.ok).length;
console.error(`${out.checks.length - failed}/${out.checks.length} checks passed`);
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(out, null, 1));
process.exit(failed ? 1 : 0);
