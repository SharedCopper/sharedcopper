// SPDX-License-Identifier: AGPL-3.0-or-later
// The jobs of KiCad's jobsets (core-harness/src/pcb_exports.h PcbJobsetJob(), sch_exports.h SchJobsetJob()) under Node, on
// a demo project:
//   same     each export's options as a jobset has them, and that job's files: the ones that the export itself makes
//   named    an output with a name and a folder of its own, and one with a text variable
//   checks   DRC with the schematic's parity, and ERC: both report formats, their counts, and "fail on error"
//   types    every type that KiCad's sources register runs here, or says that it isn't known
//   wrong    settings that can't be read, and a type of the other editor
//
//   node jobsets-smoke.mjs <kicad-web-core.mjs> <project folder> <name> <KiCad's source folder>

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const [modulePath, projectDir, name, kicad] = process.argv.slice(2);
if (!kicad) {
  console.error("usage: node jobsets-smoke.mjs <kicad-web-core.mjs> <project folder> <name> <KiCad's source folder>");
  process.exit(2);
}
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

const J = JSON.parse, S = JSON.stringify;
const checks = [];
const check = (what, ok, extra) => {
  checks.push({ what, ok: !!ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : ` ${S(extra ?? {}).slice(0, 900)}`}`);
};

const files = {};
(function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(kicad_sch|kicad_pro|kicad_sym|kicad_mod)$|^(sym|fp)-lib-table$/.test(entry)) files[relative(projectDir, p).split("\\").join("/")] = readFileSync(p);
  }
})(projectDir);
const pro = files[`${name}.kicad_pro`] ?? null;
const load = () => core.loadBoardNamed(readFileSync(join(projectDir, `${name}.kicad_pcb`)), pro, name);
const sch = core.schLoad(files, `${name}.kicad_sch`);

/** A reply's files with their text, without what says when they were made (names and dates in Gerbers, PDFs, ODB++…). */
const dated = (text) =>
  text
    .replace(/\/work\/(sch)?\d+\//g, "/work/")
    .replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d)?([+-]\d\d:?\d\d|Z)?/g, "<time>")
    .replace(/\d\d\/\d\d\/\d\d(\d\d)? \d\d:\d\d(:\d\d)?/g, "<time>")
    .replace(/D:\d{14}[^)]*/g, "<time>")
    .replace(/\d{8}T?\d{6}/g, "<time>")
    .replace(/\d\d:\d\d:\d\d/g, "<time>")
    .replace(/\d{8}\.\d{6}/g, "<time>")
    .replace(/\w{3} \w{3} +\d+ <time> \d{4}/g, "<time>");
const filesOf = (r) => Object.fromEntries((r.files ?? []).map((f) => [f.name, dated(Buffer.from(f.data, "base64").toString("latin1"))]));
/** Where two texts first differ. */
const firstLines = (a = "", b = "") => {
  const [la, lb] = [a.split("\n"), b.split("\n")];
  const i = la.findIndex((l, n) => l !== lb[n]);
  return [la[i]?.slice(0, 120), lb[i]?.slice(0, 120)];
};
const same = (a, b) => {
  const [fa, fb] = [filesOf(a), filesOf(b)];
  // (a jobset's position file says which side it has in its name: kicad-cli's switch for a plain name isn't among the settings)
  for (const n of Object.keys(fb)) if (/-(top|bottom|all)-pos\.\w+$/.test(n)) fb[n.replace(/-(top|bottom|all)-pos/, "")] = fb[n], delete fb[n];
  const differ = [...new Set([...Object.keys(fa), ...Object.keys(fb)])].filter((n) => fa[n] !== fb[n]);
  return { ok: a.ok && b.ok && Object.keys(fa).length > 0 && !differ.length, extra: { ok: [a.ok, b.ok], error: [a.error, b.error], report: b.report, names: Object.keys(fb).slice(0, 4), differ: differ.slice(0, 4), lines: firstLines(fa[differ[0]], fb[differ[0]]) } };
};

// --- same: the board's exports ---
const BOARD = [
  ["gerbers", { "board-plot-params": true }],
  ["gerbers", { layers: "F.Cu,B.Cu,Edge.Cuts", "no-x2": true, "no-protel-ext": true }],
  ["drill", { format: "excellon", "excellon-units": "in", "generate-map": true, "map-format": "svg" }],
  ["pos", { format: "csv", units: "mm", side: "front", "exclude-dnp": true }],
  ["bom", { "group-by": "Value,Footprint", "ref-range-delimiter": "" }],
  ["ipc2581", { units: "in" }],
  ["odb", { compression: "none" }],
  ["ipcd356", {}],
  ["gencad", {}],
  ["hyperlynx", {}],
  ["pdf", { layers: "F.Cu,Edge.Cuts", "black-and-white": true, "mode-single": true }],
  ["svg", { layers: "F.Cu,Edge.Cuts", "mode-multi": true }],
  ["dxf", { layers: "Edge.Cuts", "output-units": "mm", "mode-multi": true }],
  ["ps", { layers: "B.Cu", "mode-multi": true }],
  ["png", { layers: "F.Cu,Edge.Cuts", dpi: 100 }],
  ["stats", { format: "json" }],
  ["stackup", { format: "csv" }],
  ["specctra", {}],
];
const boardEntries = [];
for (const [command, options] of BOARD) {
  const h = load();
  const entry = J(core.pcbJobsetSettings(h, command, S(options)));
  const wanted = J(core.pcbExportJob(h, command, S(options)));
  core.freeBoard(h);
  if (!entry.ok || !/^pcb_/.test(entry.type)) {
    check(`same: ${command} in a jobset`, false, entry);
    continue;
  }
  boardEntries.push(entry);
  const h2 = load();
  const got = J(core.pcbJobsetJob(h2, 0, S(entry)));
  core.freeBoard(h2);
  const { ok, extra } = same(wanted, got);
  check(`same: ${command} ${S(options)} as ${entry.type}`, ok, { ...extra, settings: entry.settings });
}
const SHEETS = [
  ["plot", { format: "pdf", "black-and-white": true, "exclude-pdf-metadata": true }],
  ["plot", { format: "svg", "exclude-drawing-sheet": true }],
  ["plot", { format: "png", dpi: 100 }],
  ["plot", { format: "dxf" }],
  ["plot", { format: "ps", pages: "1" }],
  ["netlist", { format: "kicadsexpr" }],
  ["netlist", { format: "spice" }],
  ["bom", { "group-by": "Value,Footprint", "exclude-dnp": true }],
];
for (const [kind, options] of SHEETS) {
  const entry = J(core.schJobsetSettings(sch, kind, S(options)));
  if (!entry.ok || !/^sch_/.test(entry.type)) {
    check(`same: ${kind} in a jobset`, false, entry);
    continue;
  }
  const run = kind === "plot" ? "schPlotJob" : kind === "netlist" ? "schNetlistJob" : "schBomJob";
  const wanted = J(core[run](sch, S(options)));
  // (the BOM's own job gives its text alone)
  if (kind === "bom") wanted.files = [{ name: `${name}.csv`, data: Buffer.from(wanted.text).toString("base64") }];
  const { ok, extra } = same(wanted, J(core.schJobsetJob(sch, S(entry))));
  check(`same: the schematic's ${kind} ${S(options)} as ${entry.type}`, ok, { ...extra, settings: entry.settings });
}

// --- named ---
{
  const h = load();
  const bom = boardEntries.find((e) => e.type === "pcb_export_bom");
  const names = (r) => (r.files ?? []).map((f) => f.name).join();
  const at = (settings) => J(core.pcbJobsetJob(h, 0, S({ type: bom.type, settings: { ...bom.settings, ...settings } })));
  const folder = at({ output_filename: "assembly/parts.csv" });
  check("named: a folder and a name of its own", names(folder) === "assembly/parts.csv", folder);
  const variable = at({ output_filename: "${PROJECTNAME}-parts.csv" });
  check("named: a text variable", names(variable) === `${name}-parts.csv`, { names: names(variable) });
  const gerbers = boardEntries.find((e) => e.type === "pcb_export_gerbers");
  const g = J(core.pcbJobsetJob(h, 0, S({ type: gerbers.type, settings: { ...gerbers.settings, output_filename: "gerbers/" } })));
  check("named: Gerbers in their folder", g.ok && g.files.length > 3 && g.files.every((f) => f.name.startsWith("gerbers/")), { ok: g.ok, names: names(g).slice(0, 300) });
  const plot = J(core.schJobsetJob(sch, S({ type: "sch_export_plot_pdf", settings: { output_filename: "docs/sheets.pdf" } })));
  check("named: the schematic's PDF in a folder", names(plot) === "docs/sheets.pdf", { names: names(plot), error: plot.error, report: plot.report });
  core.freeBoard(h);
}

// --- checks ---
{
  const h = load();
  const text = (r) => Buffer.from(r.files?.[0]?.data ?? "", "base64").toString("utf8");
  const drc = (settings) => J(core.pcbJobsetJob(h, sch, S({ type: "pcb_drc", settings })));
  const json = drc({ format: "json", severity: 48, fail_on_error: false, parity: true, output_filename: "drc.json" });
  const report = J(text(json) || "{}");
  const found = (report.violations?.length ?? 0) + (report.unconnected_items?.length ?? 0) + (report.schematic_parity?.length ?? 0);
  check("checks: DRC's report", json.ok && json.files[0].name === "drc.json" && Array.isArray(report.violations) && Array.isArray(report.schematic_parity), { error: json.error, report: json.report, files: json.files?.map((f) => f.name) });
  check("checks: DRC says what it found", json.report.some((l) => l.text.includes(`Found ${report.violations?.length} violations`)) && json.report.some((l) => /schematic parity/.test(l.text)), { report: json.report, found });
  const fails = drc({ format: "report", severity: 48, fail_on_error: true, parity: false, units: "in" });
  check("checks: DRC that shall fail", found === 0 || (fails.exitCode === 5 && !fails.ok), { exitCode: fails.exitCode, found });
  check("checks: DRC as text, in inches", fails.files[0]?.name === `${name}-drc.rpt` && /Drc report for/i.test(text(fails)), { names: fails.files.map((f) => f.name), text: text(fails).slice(0, 200) });
  const variant = drc({ variant: "No such variant" });
  check("checks: a variant the board doesn't have", !variant.ok && variant.report.some((l) => /no variant named/.test(l.text)), variant);
  core.freeBoard(h);

  const erc = (settings) => J(core.schJobsetJob(sch, S({ type: "sch_erc", settings })));
  const e = erc({ format: "json", severity: 48, fail_on_error: false });
  const er = J(text(e) || "{}");
  const n = (er.sheets ?? []).reduce((sum, s) => sum + s.violations.length, 0);
  check("checks: ERC's report", e.ok && e.files[0].name === `${name}-erc.json` && er.sheets?.length > 0 && e.report.some((l) => l.text.includes(`Found ${n} violations`)), { error: e.error, report: e.report, n });
  const ef = erc({ format: "report", severity: 48, fail_on_error: true });
  check("checks: ERC that shall fail", (n === 0 ? ef.ok : ef.exitCode === 5) && /ERC report/i.test(text(ef)), { exitCode: ef.exitCode, n });
}

// --- types: what KiCad registers (special ones and OpenCASCADE's aside: those are the server's and the 3D core's) ---
{
  const registered = [];
  for (const dir of ["common/jobs"])
    for (const file of readdirSync(join(kicad, dir)))
      if (file.endsWith(".cpp"))
        for (const [, type, face] of readFileSync(join(kicad, dir, file), "utf8").matchAll(/REGISTER_JOB\(\s*(\w+),[\s\S]*?KIWAY::(\w+)/g)) registered.push([type, face]);
  check("types: KiCad's sources register them", registered.length > 24, registered.length);
  const h = load();
  for (const [type, face] of registered) {
    if (/^special_/.test(type)) continue;
    const run = (settings) => J(face === "FACE_SCH" ? core.schJobsetJob(sch, S({ type, settings })) : core.pcbJobsetJob(h, 0, S({ type, settings })));
    if (/^pcb_(export_3d|export_idf)$/.test(type)) {
      const r = run({});
      check(`types: ${type} is for the core with OpenCASCADE`, !r.ok, r);
      continue;
    }
    if (type === "pcb_render") continue; // (its models come from the server: the jobsets test)
    const r = run(/plot|dxf|svg|png|ps$|pdf/.test(type) && face === "FACE_PCB" ? { layers: ["F.Cu"] } : {});
    check(`types: ${type}`, r.files.length > 0 && !/isn't known|doesn't run/.test(r.error ?? ""), { error: r.error, report: r.report, exitCode: r.exitCode });
  }
  core.freeBoard(h);
}

// --- wrong ---
{
  const h = load();
  const wrong = J(core.pcbJobsetJob(h, 0, S({ type: "pcb_export_drill", settings: { output_dir: 4 } })));
  check("wrong: settings that can't be read", !wrong.ok && /can't be read/.test(wrong.error), wrong);
  const other = J(core.pcbJobsetJob(h, 0, S({ type: "sch_erc", settings: {} })));
  check("wrong: a type of the other editor", !other.ok && /isn't known here/.test(other.error), other);
  const newer = J(core.schJobsetJob(sch, S({ type: "sch_from_the_future", settings: {} })));
  check("wrong: a type of a newer KiCad", !newer.ok && /isn't known here/.test(newer.error), newer);
  check("wrong: no job at all", !J(core.pcbJobsetJob(h, 0, "[]")).ok);
  core.freeBoard(h);
}

const failed = checks.filter((c) => !c.ok).length;
console.error(`${checks.length - failed}/${checks.length}`);
process.exit(failed ? 1 : 0);
