// SPDX-License-Identifier: AGPL-3.0-or-later
// What symbols say about footprints (pins, footprint filters, Footprint field, pin maps), for the footprint editor's Find
// Symbols: the core's reading of a project's library (LibSymbolUses(), core-harness/src/sch_symbols.h), and the bundle's
// uses.json (scripts/symlib/bundle.mjs) against the core's reading of the same official libraries.
//
//   node symbol-uses-smoke.mjs <kicad-web-core.mjs> <symlib dir>
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [modulePath, symlib] = process.argv.slice(2);
const { default: create } = await import(pathToFileURL(modulePath).href);
const core = await create();
const cfg = "/home/web_user/.config/kicad";
for (const d of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(d);
  core.FS.writeFile(`${d}/kicad_advanced`, "MaximumThreads=4\n");
}
core.setEnv("SHAREDCOPPER_PROJECT_LIBS", "/projectlibs");
core.init("{}");
core.FS.mkdirTree("/symlib");

const checks = [];
const check = (what, ok, extra) => {
  checks.push(!!ok);
  console.error(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : " " + JSON.stringify(extra ?? {}).slice(0, 1500)}`);
};
const is = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** @a libraries (nickname -> {file: text}, one of them "" for a .kicad_sym file) as a project's: what the core says of them. */
function usesOf(libraries) {
  const rows = [];
  for (const [name, files] of Object.entries(libraries)) {
    const at = `libs/${name}.${"" in files ? "kicad_sym" : "kicad_symdir"}`;
    core.FS.mkdirTree("/projectlibs/libs");
    if ("" in files) core.FS.writeFile(`/projectlibs/${at}`, files[""]);
    else {
      core.FS.mkdirTree(`/projectlibs/${at}`);
      for (const [n, text] of Object.entries(files)) core.FS.writeFile(`/projectlibs/${at}/${n}.kicad_sym`, text);
    }
    rows.push(`(lib (name "${name}") (type "KiCad") (uri "\${KIPRJMOD}/${at}") (options "") (descr ""))`);
  }
  core.FS.writeFile("/projectlibs/sym-lib-table", `(sym_lib_table (version 7)\n  ${rows.join("\n  ")}\n)\n`);
  core.libFilesChanged();
  const r = JSON.parse(core.libSymbolUses(0, "/symlib"));
  if (!r.ok) throw new Error(JSON.stringify(r));
  return new Map(r.libs.map((l) => [l.nickname, l.symbols]));
}

// ---- A project's library
{
  const effects = "(effects (font (size 1.27 1.27)))";
  const pin = (n) => `(pin passive line (at 0 0 0) (length 2.54) (name "P" ${effects}) (number "${n}" ${effects}))`;
  const props = (footprint, filters) =>
    `(property "Reference" "U" (at 0 0 0) ${effects}) (property "Value" "V" (at 0 0 0) ${effects}) (property "Footprint" "${footprint}" (at 0 0 0) ${effects}) (property "Datasheet" "" (at 0 0 0) ${effects})${
      filters ? ` (property "ki_fp_filters" "${filters}" (at 0 0 0) ${effects})` : ""
    }`;
  const flags = "(exclude_from_sim no) (in_bom yes) (on_board yes)";
  const text = `(kicad_symbol_lib (version 20260501) (generator "test")
    (symbol "Base" ${flags} ${props("Lib:Own", "SOIC* DIP?8")} (symbol "Base_0_1" ${pin(1)}) (symbol "Base_1_1" ${pin(2)} ${pin("[3,5-7]")}) (symbol "Base_2_1" ${pin(8)}) (symbol "Base_1_2" ${pin(2)}))
    (symbol "Same" (extends "Base") ${props("", "")})
    (symbol "Other" (extends "Base") ${props("Lib:Another", "QFN*")})
    (symbol "Mapped" ${flags} ${props("", "")} (associated_footprints (footprint "Lib:Mapped" (map "Wide")))
      (pin_maps (pin_map "Wide" (entry "1" "2"))) (symbol "Mapped_1_1" ${pin(1)}))
  )`;
  const rows = Object.fromEntries((usesOf({ Mine: { "": text } }).get("Mine") ?? []).map(([n, ...r]) => [n, r]));
  check("pins: every unit's, the first body style's, and stacked ones", rows.Base?.[0] === 7, rows);
  check("filters and the Footprint field", is(rows.Base?.slice(1, 4), [["SOIC*", "DIP?8"], "Lib:Own", false]), rows.Base);
  check("a derived symbol has its parent's", is(rows.Same?.slice(0, 4), [7, ["SOIC*", "DIP?8"], "Lib:Own", true]), rows.Same);
  check("or its own", is(rows.Other?.slice(0, 4), [7, ["QFN*"], "Lib:Another", true]), rows.Other);
  check("a pin map's footprint", is(rows.Mapped?.[4], [["Wide", "Lib:Mapped"]]), rows.Mapped);
}

// ---- The official libraries: the bundle's index says what KiCad does
{
  const { filters, libs } = JSON.parse(readFileSync(join(symlib, "uses.json"), "utf8"));
  const names = readdirSync(join(symlib, "libs")).map((f) => f.replace(/\.json$/, ""));
  check("every library is in the index", is([...names].sort(), Object.keys(libs).sort()), { files: names.length, index: Object.keys(libs).length });
  const wrong = [];
  let symbols = 0;
  for (const name of names) {
    const { symbols: files } = JSON.parse(readFileSync(join(symlib, "libs", `${name}.json`), "utf8"));
    const kicad = new Map((usesOf({ [name]: files }).get(name) ?? []).map(([n, ...r]) => [n, r]));
    if (kicad.size !== libs[name].length) wrong.push([name, kicad.size, libs[name].length]);
    for (const [n, pins, which, footprint, derived] of libs[name]) {
      symbols++;
      const k = kicad.get(n);
      const says = [pins, filters[which].split(" ").filter(Boolean), footprint, !!derived];
      if (!k || !is(k.slice(0, 4), says)) wrong.push([name, n, k?.slice(0, 4), says]);
    }
    const at = `/projectlibs/libs/${name}.kicad_symdir`;
    for (const n of Object.keys(files)) core.FS.unlink(`${at}/${n}.kicad_sym`);
    core.FS.rmdir(at);
  }
  check(`its ${symbols} symbols' pins, filters, and footprints are what KiCad reads`, symbols > 10_000 && !wrong.length, { wrong: wrong.length, first: wrong.slice(0, 6) });
}

console.error(`${checks.filter(Boolean).length}/${checks.length} checks passed`);
process.exit(checks.every(Boolean) ? 0 : 1);
