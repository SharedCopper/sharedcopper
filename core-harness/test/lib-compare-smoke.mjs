// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of Compare Library with File (core-harness/src/lib_compare.h, KiCad's SYM_LIB_DIFFER and
// FP_LIB_DIFFER), under Node, on two small libraries made for it.
//
//   node lib-compare-smoke.mjs <kicad-web-core.mjs>

import { pathToFileURL } from "node:url";

const { default: create } = await import(pathToFileURL(process.argv[2]).href);
const core = await create();
const cfg = "/home/web_user/.config/kicad";
for (const d of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(d);
  core.FS.writeFile(`${d}/kicad_advanced`, `MaximumThreads=8\n`);
  core.FS.writeFile(`${d}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
}
core.init("{}");

const J = JSON.parse;
const checks = [];
const check = (what, ok, extra) => {
  checks.push(!!ok);
  console.error(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : " " + JSON.stringify(extra ?? {}).slice(0, 1500)}`);
};
const named = (r, name) => r.parts?.find((p) => p.name === name);
const item = (part, type, key) => part?.items.find((i) => i.type === type && i.key === key);

// ---- Symbols
{
  const field = (name, value, at = "0 0 0") => `(property "${name}" "${value}" (at ${at}) (effects (font (size 1.27 1.27))))`;
  const pin = (number, name, y, type = "passive") =>
    `(pin ${type} line (at -5.08 ${y} 0) (length 2.54) (name "${name}" (effects (font (size 1.27 1.27)))) (number "${number}" (effects (font (size 1.27 1.27)))))`;
  const symbol = (name, { value = name, description = "", pins, width = 2.54, second = "" }) => `(symbol "${name}" (exclude_from_sim no) (in_bom yes) (on_board yes)
    ${field("Reference", "U")} ${field("Value", value)} ${field("Footprint", "")} ${field("Datasheet", "")} ${field("Description", description)}
    (symbol "${name}_1_1" (rectangle (start -${width} 5.08) (end ${width} -5.08) (stroke (width 0.254) (type default)) (fill (type background))) ${pins.join(" ")})${second})`;
  const library = (...symbols) => ({ files: { "Parts.kicad_sym": `(kicad_symbol_lib (version 20241209) (generator "test") ${symbols.join("\n")})` } });
  const load = (l) => {
    const h = core.symLibLoad(JSON.stringify(l));
    if (!h) throw new Error(core.symLibError());
    return h;
  };
  const same = symbol("Same", { pins: [pin(1, "A", 2.54), pin(2, "B", 0)] });
  const here = load(library(same, symbol("Gone", { pins: [pin(1, "A", 0)] }), symbol("A{slash}B", { description: "Old", pins: [pin(1, "IN", 2.54), pin(2, "OUT", 0), pin(3, "NC", -2.54)] })));
  const before = core.symLibSave(here);
  const file = load(library(same, symbol("New", { pins: [pin(1, "A", 0)] }),
    symbol("A{slash}B", { description: "New text", width: 3.81, pins: [pin(1, "IN", 2.54, "input"), pin(2, "OUT", 0), pin(4, "EN", -2.54)], second: `(symbol "A{slash}B_2_1" ${pin(5, "VCC", 0)})` })));
  const again = load(J(before));

  const none = J(core.symLibCompare(here, again));
  check("a symbol library and its own file: all the same", none.ok && none.same === 3 && !none.parts.length, none);
  const r = J(core.symLibCompare(here, file));
  const ab = named(r, "A/B");
  check("symbols: one the same, one only here, one only in the file, one changed",
    r.ok && r.same === 1 && r.parts.length === 3 && named(r, "Gone")?.status === "here" && named(r, "New")?.status === "file" && ab?.status === "changed", r);
  const type = item(ab, "Pin", "1")?.changes.find((c) => /electrical/i.test(c.name));
  check("a pin's change, by its number, and what it was", type?.here === "Passive" && type.file === "Input", ab);
  check("a pin only here, and those only in the file", item(ab, "Pin", "3")?.status === "here" && item(ab, "Pin", "4")?.status === "file" && !item(ab, "Pin", "2"), ab?.items);
  const text = [...(ab?.changes ?? []), ...(ab?.items.flatMap((i) => i.changes) ?? [])];
  check("a field's text", text.some((c) => c.here === "Old" && c.file === "New text"), text);
  check("the body's shape", ab?.items.some((i) => i.type === "Graphic" && i.status === "changed"), ab?.items);

  const two = J(core.symLibComparePart(here, file, "A/B", 1, 1));
  const size = (svg) => /viewBox="([^"]+)"/.exec(svg ?? "")?.[1];
  check("both drawings, to one scale, and the units of the one with more", two.ok && size(two.here) && size(two.here) === size(two.file) && two.here !== two.file && two.units === 2 && two.unitNames.length === 2, { ...two, here: size(two.here), file: size(two.file) });
  const unit2 = J(core.symLibComparePart(here, file, "A/B", 2, 1));
  check("a unit that only the file has", unit2.ok && !unit2.here && !!unit2.file);
  const gone = J(core.symLibComparePart(here, file, "Gone", 1, 1));
  check("a symbol that only the library has", gone.ok && !!gone.here && !gone.file);
  check("neither is changed by it", core.symLibSave(here) === before);
  for (const h of [here, file, again]) core.symLibFree(h);
}

// ---- Footprints
{
  const fp = (name, { descr = "", pads, line = 1 }) => `(footprint "${name}" (version 20240108) (generator "test") (layer "F.Cu") (descr "${descr}") (attr smd)
    (property "Reference" "REF**" (at 0 -2 0) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))))
    (property "Value" "${name}" (at 0 2 0) (layer "F.Fab") (effects (font (size 1 1) (thickness 0.15))))
    (fp_line (start -${line} -1) (end ${line} -1) (stroke (width 0.12) (type solid)) (layer "F.SilkS"))
    ${pads.map(([n, x, w]) => `(pad "${n}" smd rect (at ${x} 0) (size ${w} 1) (layers "F.Cu" "F.Mask" "F.Paste"))`).join("\n")})`;
  const load = (files) => {
    const h = core.fpLibLoad(JSON.stringify({ files }));
    if (!h) throw new Error(core.fpLibError());
    return h;
  };
  const same = fp("Same", { pads: [["1", -1, 0.8], ["2", 1, 0.8]] });
  const here = load({ "Same.kicad_mod": same, "Gone.kicad_mod": fp("Gone", { pads: [["1", 0, 1]] }), "R.kicad_mod": fp("R", { descr: "Old", pads: [["1", -1, 0.8], ["2", 1, 0.8], ["3", 3, 1]] }) });
  const before = core.fpLibSave(here);
  const file = load({ "Same.kicad_mod": same, "New.kicad_mod": fp("New", { pads: [["1", 0, 1]] }), "R.kicad_mod": fp("R", { descr: "New text", line: 2, pads: [["1", -1, 1.1], ["2", 1, 0.8], ["4", 3, 1]] }) });
  const again = load(J(before).files);

  const none = J(core.fpLibCompare(here, again));
  check("a footprint library and its own files: all the same", none.ok && none.same === 3 && !none.parts.length, none);
  const r = J(core.fpLibCompare(here, file));
  const rr = named(r, "R");
  check("footprints: one the same, one only here, one only in the files, one changed",
    r.ok && r.same === 1 && r.parts.length === 3 && named(r, "Gone")?.status === "here" && named(r, "New")?.status === "file" && rr?.status === "changed", r);
  const pad = rr?.items.find((i) => i.type === "Pad" && i.key === "1");
  check("a pad's size, by its number, in mm", pad?.changes.some((c) => /^0\.8\b/.test(c.here) && /^1\.1\b/.test(c.file)), rr?.items);
  check("the footprint's description", rr?.changes.some((c) => c.here === "Old" && c.file === "New text"), rr?.changes);
  const words = load({ ...J(before).files, "Same.kicad_mod": fp("Same", { descr: "Said otherwise", pads: [["1", -1, 0.8], ["2", 1, 0.8]] }) });
  const said = J(core.fpLibCompare(here, words));
  check("a description alone", said.same === 2 && said.parts.length === 1 && said.parts[0].name === "Same" && !said.parts[0].items.length && said.parts[0].changes.length === 1, said);
  core.fpLibFree(words);
  const zone = load({ ...J(before).files, "Same.kicad_mod": J(before).files["Same.kicad_mod"].replace("(attr smd)", "(zone_connect 2)\n\t(attr smd)") });
  const other = J(core.fpLibCompare(here, zone));
  check("a detail that has no name in the list still counts", other.same === 2 && other.parts[0]?.name === "Same" && !other.parts[0].changes.length, other);
  core.fpLibFree(zone);
  const two = J(core.fpLibComparePart(here, file, "R"));
  check("both drawings", two.ok && two.here?.ok !== false && Object.keys(two.here.layers).length > 0 && JSON.stringify(two.here) !== JSON.stringify(two.file), Object.keys(two));
  check("a footprint only in the files", !J(core.fpLibComparePart(here, file, "New")).here);
  check("neither is changed by it", core.fpLibSave(here) === before);
  for (const h of [here, file, again]) core.fpLibFree(h);
}

const failed = checks.filter((ok) => !ok).length;
console.error(`${checks.length - failed}/${checks.length} checks passed`);
process.exit(failed ? 1 : 0);
