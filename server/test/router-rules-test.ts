// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The board rules a DSN leaves out (core-harness/src/autoroute_rules.h) through the wasm core: KiCad's pic_programmer
// demo without its tracks, two of its nets renamed into a pair, and custom rules for length, skew, vias, and the pair;
// and a small board with a bit of all that a router is told of shapes and constraints.
//
//   node server/test/router-rules-test.ts --core <dir> --demos <kicad demos> [--router-bin <SharedCopper Router>] [--dump <file.json>]
// With --router-bin the router must also take them, and its session goes back onto the board. --dump writes what the small board's export has. Exits 1 if a check fails.

import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadCore } from "../src/core.ts";
import { coreBoardSide } from "../src/router/board-side.ts";
import { autoroute, type BoardPiece, type BoardRules } from "../src/router/router.ts";
import { sharedCopperRouterFromEnv } from "../src/router/sharedcopper.ts";

const { values } = parseArgs({ options: { core: { type: "string" }, demos: { type: "string" }, "router-bin": { type: "string" }, dump: { type: "string" } } });
if (!values.core || !values.demos) throw new Error("--core and --demos are required");

let failed = 0;
const check = (name: string, pass: boolean, detail?: unknown) => {
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass ? "" : `: ${JSON.stringify(detail)}`}`);
  if (!pass) failed++;
};

const RULES = `(version 1)
(rule "long" (constraint length (min 60mm) (max 90mm)) (condition "A.NetName == '/PC-DATA-IN'"))
(rule "delay" (constraint length (max 100ps)) (condition "A.NetName == '/VPP_ON'"))
(rule "even" (constraint skew (max 2mm)) (condition "A.NetName == '/PAIR_P' || A.NetName == '/PAIR_N'"))
(rule "gap" (constraint diff_pair_gap (min 0.2mm) (opt 0.25mm) (max 5mm)) (condition "A.inDiffPair('*')"))
(rule "vias" (constraint via_diameter (min 0.9mm)))
`;
const demo = join(values.demos, "pic_programmer", "pic_programmer");
const text = readFileSync(`${demo}.kicad_pcb`, "utf8")
  .replace(/^\t\((?:segment|via|arc)\b[\s\S]*?^\t\)\r?\n/gm, "")
  .replaceAll('"/PC-CLOCK-OUT"', '"/PAIR_P"')
  .replaceAll('"/PC-DATA-OUT"', '"/PAIR_N"');

const core = await loadCore({ coreDir: values.core });
const side = coreBoardSide(core);
const project = readFileSync(`${demo}.kicad_pro`, "utf8");
const board = (rules: string) => ({ pcb: new TextEncoder().encode(text), pro: new TextEncoder().encode(core.projectFileWithRules(project, rules)), stem: "rules", seq: 0 });

const exported = await side.exportDsn(board(RULES), { keepExisting: true, boardMinimums: true });
const rules = exported.rules as BoardRules;
check("B1 the rules parse", !("error" in exported.rules), exported.rules);
check("B2 a length rule, in mm", JSON.stringify(rules.lengths) === '[{"max":90.0,"min":60.0,"net":"/PC-DATA-IN"}]'.replaceAll(".0", ""), rules.lengths);
check("B3 a rule given as a delay is named as not sent", rules.notSent.some((r) => /delay.*: it is a delay/.test(r)), rules.notSent);
check("B4 a skew rule's nets are a group", rules.skewGroups.length === 1 && rules.skewGroups[0].maxSkew === 2 && [...rules.skewGroups[0].nets].sort().join() === "/PAIR_N,/PAIR_P", rules.skewGroups);
check("B5 a pair by its names, with its gap", rules.diffPairs.length === 1 && rules.diffPairs[0].positive === "/PAIR_P" && rules.diffPairs[0].negative === "/PAIR_N" && rules.diffPairs[0].gap === 0.25, rules.diffPairs);
check("B6 the smallest via", rules.minViaDiameter === 0.9, rules.minViaDiameter);
const zones = text.match(/^\t\(zone$/gm)?.length ?? 0;
check("B7 every zone, on copper layers", zones > 0 && rules.zones.length + rules.noPour.length === zones && rules.zones.every((z) => z.layers.length > 0 && z.layers.every((l) => /\.Cu$|^(top|bottom)_/.test(l))), { zones, sent: rules.zones, noPour: rules.noPour.length });
const wrong = await side.exportDsn(board('(version 1)\n(rule "x" (constraint lenght (max 1mm)))\n'), { keepExisting: true });
check("B8 rules that do not parse are an error", "error" in wrong.rules, wrong.rules);

if (values["router-bin"]) {
  const router = sharedCopperRouterFromEnv({ SHAREDCOPPER_ROUTER: resolve(values["router-bin"]) }, 4)!;
  const said: string[] = [];
  const r = await autoroute(side, router, () => board(RULES), { timeLimit: 40 }, (p) => said.push(p.message), new AbortController().signal, { save: true }).catch((e: Error) => e);
  if (r instanceof Error) check("B9 SharedCopper Router takes them", false, r.message);
  else {
    check("B9 SharedCopper Router takes them, and routes", r.imported.added > 0 && said.some((m) => /Warning: .*delay/.test(m)), { added: r.imported.added, said });
    const vias = [...new TextDecoder().decode(r.imported.pcb).matchAll(/^\t\(via\n(?:\t\t.*\n)*?\t\t\(size ([\d.]+)\)/gm)].map((m) => Number(m[1]));
    check("B10 its vias are no smaller than the rule", vias.every((d) => d >= 0.9), vias);
    console.log(`     ${r.imported.added} tracks and vias (${vias.length} vias), ${r.imported.unconnected} unconnected`);
  }
}
// ---- what is on a board, and what its constraints ask: a small one with a bit of each
const NETS = ["", "GND", "HV1", "HV2", "SIG", "TIE_A", "TIE_B", "USB_P", "USB_N"];
const net = (name: string) => `(net ${NETS.indexOf(name)} "${name}")`;
const pad = (pin: string, x: number, y: number, on: string, more = "") => `(pad "${pin}" smd rect (at ${x} ${y}) (size 1 1) (layers "F.Cu" "F.Mask") ${net(on)} ${more})`;
const part = (name: string, x: number, y: number, its: string, more = "") =>
  `(footprint "t:${name}" (layer "F.Cu") (at ${x} ${y}) (property "Reference" "${name}" (at 0 0) (layer "F.Fab")) (property "Value" "v" (at 0 0) (layer "F.Fab")) ${more} ${its})`;
const line = (layer: string, x0: number, y0: number, x1: number, y1: number, width = 0.1) => `(gr_line (start ${x0} ${y0}) (end ${x1} ${y1}) (stroke (width ${width}) (type solid)) (layer "${layer}"))`;
const box = (layer: string, x0: number, y0: number, x1: number, y1: number, fill = "no") => `(gr_rect (start ${x0} ${y0}) (end ${x1} ${y1}) (stroke (width 0) (type solid)) (fill ${fill}) (layer "${layer}"))`;
const area = (name: string, x0: number, y0: number, x1: number, y1: number, no: string[]) =>
  `(zone (net 0) (net_name "") (layers "F.Cu" "B.Cu") (name "${name}") (hatch edge 0.5) (connect_pads (clearance 0)) (min_thickness 0.25)
    (keepout ${["tracks", "vias", "pads", "copperpour", "footprints"].map((w) => `(${w} ${no.includes(w) ? "not_allowed" : "allowed"})`).join(" ")})
    (fill (thermal_gap 0.5) (thermal_bridge_width 0.5)) (polygon (pts (xy ${x0} ${y0}) (xy ${x1} ${y0}) (xy ${x1} ${y1}) (xy ${x0} ${y1}))))`;
const small = `(kicad_pcb (version 20241229) (generator "test") (general (thickness 1.6)) (paper "A4")
  (layers (0 "F.Cu" signal) (2 "B.Cu" signal) (1 "F.Mask" user) (3 "B.Mask" user) (5 "F.SilkS" user) (25 "Edge.Cuts" user) (27 "Margin" user) (35 "F.Fab" user))
  (setup (pad_to_mask_clearance 0))
  ${NETS.map((n, i) => `(net ${i} "${n}")`).join(" ")}
  ${part("U1", 10, 10, pad("1", 0, 0, "HV1") + pad("2", 5, 0, "SIG", "(clearance 0.7) (zone_connect 2)") + pad("3", 10, 0, "GND", "(zone_connect 2)") + pad("4", 15, 0, "GND", "(solder_mask_margin 0.6)"))}
  ${part("U2", 10, 30, pad("1", 0, 0, "HV1") + pad("2", 5, 0, "HV2") + pad("3", 10, 0, "SIG") + pad("4", 15, 0, "HV2") + pad("5", 20, 0, "USB_P") + pad("6", 22, 0, "USB_N"))}
  ${part("U3", 40, 30, pad("5", 0, 0, "USB_P") + pad("6", 2, 0, "USB_N"))}
  ${part("C1", 40, 10, `(pad "1" smd custom (at 0 0) (size 0.5 0.5) (layers "F.Cu" "F.Mask") ${net("GND")} (options (clearance outline) (anchor circle)) (primitives (gr_line (start 0 0) (end 3 0) (width 0.4))))`)}
  ${part("NT1", 40, 20, pad("1", 0, 0, "TIE_A") + pad("2", 4, 0, "TIE_B") + `(fp_line (start 0 0) (end 4 0) (stroke (width 0.4) (type solid)) (layer "F.Cu"))`, `(net_tie_pad_groups "1, 2")`)}
  ${part("H1", 25, 20, `(pad "" np_thru_hole circle (at 0 0) (size 2 2) (drill 2) (layers "*.Cu" "*.Mask"))`)}
  ${part("FID1", 55, 5, `(pad "" smd circle (at 0 0) (size 1 1) (layers "F.Cu" "F.Mask") (clearance 0.6))`)}
  ${box("Edge.Cuts", 0, 0, 60, 45)}
  ${box("Edge.Cuts", 28, 26, 32, 28)}
  ${line("F.Cu", 5, 40, 9, 40, 0.5)}
  ${box("F.Mask", 48, 38, 52, 42, "yes")}
  (barcode (at 50 30 0) (layer "F.SilkS") (size 4 4) (text "x") (text_height 1) (type qr) (ecc_level L) (hide yes))
  ${area("QUIET", 2, 34, 20, 44, [])}
  ${area("KEEP", 33, 35, 38, 40, ["tracks", "vias"])}
  (zone ${net("GND").replace(/ "GND"/, "")} (net_name "GND") (layer "B.Cu") (name "") (hatch edge 0.5) (priority 3) (connect_pads (clearance 0.3)) (min_thickness 0.25) (fill yes (thermal_gap 0.4) (thermal_bridge_width 0.6))
    (polygon (pts (xy 1 1) (xy 59 1) (xy 59 44) (xy 1 44))))
  (zone ${net("GND").replace(/ "GND"/, "")} (net_name "GND") (layer "F.Cu") (name "") (hatch edge 0.5) (connect_pads (clearance 0.3)) (min_thickness 0.25) (fill yes (thermal_gap 0.4) (thermal_bridge_width 0.6))
    (polygon (pts (xy 1 1) (xy 59 1) (xy 59 44) (xy 1 44))))
)`;
const SMALL_RULES = `(version 1)
(rule "high voltage" (constraint clearance (min 2mm)) (condition "A.NetName == 'HV*' && B.NetName != 'HV*'"))
(rule "quiet" (constraint clearance (min 0.8mm)) (condition "A.intersectsArea('QUIET')"))
(rule "wide" (layer "B.Cu") (constraint track_width (min 0.4mm) (opt 0.5mm)) (condition "A.NetName == 'SIG'"))
(rule "one side" (layer "B.Cu") (constraint disallow track) (condition "A.NetName == 'USB_*'"))
(rule "no vias" (constraint disallow via) (condition "A.NetName == 'USB_*'"))
(rule "edge" (constraint edge_clearance (min 0.7mm)))
(rule "via" (constraint hole_size (min 0.35mm)))
(rule "codes" (constraint physical_clearance (min 0.4mm)) (condition "A.Type == 'Barcode'"))
(rule "far" (constraint creepage (min 3mm)) (condition "A.NetName == 'HV1'"))
`;
const smallBoard = (rules: string) => ({ pcb: new TextEncoder().encode(small), pro: new TextEncoder().encode(core.projectFileWithRules(project, rules)), stem: "small", seq: 0 });
const got = (await side.exportDsn(smallBoard(SMALL_RULES), { keepExisting: true, boardMinimums: true })).rules as BoardRules;
const plain = (await side.exportDsn(smallBoard(""), { keepExisting: true, boardMinimums: true })).rules as BoardRules;
if (values.dump) writeFileSync(values.dump, JSON.stringify({ got, plain }, null, 1));
const near = (a: number | undefined, b: number, by = 0.002) => a !== undefined && Math.abs(a - b) <= by;
const names = (of?: string[]) => [...(of ?? ["all"])].sort().join();
const its = (of: BoardRules, name: string, pin: string) => of.pads.find((p) => p.part === name && p.pin === pin);
const inside = (p: BoardPiece, [x0, y0, x1, y1]: number[]) => p.points.every(([x, y]) => x >= x0 && x <= x1 && y >= y0 && y <= y1);
const around = (of: BoardRules, where: number[]) => of.keepouts.filter((k) => inside(k, where));

check("C1 without custom rules, none of their clearances, widths, or bans", !plain.gaps.length && !plain.widths.length && !plain.noTracks.length && !plain.noVias.length && !plain.notKept.length && plain.customRules === 0, plain.gaps);
const high = got.gaps.filter((g) => g.clearance === 2);
check("C2 a clearance between some nets and the rest", high.length === 1 && !high[0].area && !high[0].layers && [names(high[0].nets), names(high[0].from)].sort().join("|") === "GND,SIG,TIE_A,TIE_B,USB_N,USB_P|HV1,HV2", high);
const quiet = got.gaps.filter((g) => g.area);
check("C3 a clearance in an area, for what touches it", quiet.length > 0 && quiet.every((g) => g.clearance === 0.8 && g.area!.length === 4 && g.both === false), quiet);
check("C4 a width on a layer, with its least", got.widths.length === 1 && names(got.widths[0].nets) === "SIG" && names(got.widths[0].layers) === "B.Cu" && got.widths[0].width === 0.5 && got.widths[0].least === 0.4, got.widths);
check("C5 nets without tracks on a layer, and without vias", got.noTracks.length === 1 && names(got.noTracks[0].nets) === "USB_N,USB_P" && names(got.noTracks[0].layers) === "B.Cu" && names(got.noVias) === "USB_N,USB_P", { tracks: got.noTracks, vias: got.noVias });
check("C6 limits from the rules, and else from Board Setup", got.edgeClearance === 0.7 && got.leastVia.drill === 0.35 && plain.edgeClearance !== 0.7 && plain.leastVia.drill !== 0.35 && plain.holeToHole > 0, { got: [got.edgeClearance, got.leastVia], plain: [plain.edgeClearance, plain.leastVia] });
check("C7 rules that no router keeps to are named", got.notKept.length === 1 && /"far".*creepage/.test(got.notKept[0]) && got.customRules === 9, { notKept: got.notKept, n: got.customRules });
const code = (of: BoardRules) => of.ruleAreas.filter((a) => a.outline.every(([x]) => x > 45)).map((a) => ({ ...a, reach: Math.max(...a.outline.map(([x]) => x)) - 52 }));
check("C8 vias stay 1 mm from a barcode", code(plain).length === 1 && near(code(plain)[0].reach, 1, 0.3) && code(plain)[0].tracks && !code(plain)[0].vias && names(code(plain)[0].layers) === "F.Cu", plain.ruleAreas);
check("C9 or as far as a custom rule says", code(got).length === 1 && near(code(plain)[0].reach - code(got)[0].reach, 0.6), got.ruleAreas);
check("C10 a rule area", got.ruleAreas.some((a) => !a.tracks && !a.vias && a.outline.length === 4 && a.layers.length === 2 && a.outline.every(([x, y]) => x >= 33 && x <= 38 && y >= 35 && y <= 40)), got.ruleAreas);
check("C11 a pad's own clearance, and how zones join it", its(got, "U1", "2")?.clearance === 0.7 && its(got, "U1", "3")?.zones === "solid" && its(got, "U1", "1")?.zones === undefined, got.pads);
const hole = around(got, [24, 19, 26, 21]);
check("C12 a hole without copper", hole.length > 0 && hole.every((k) => k.width === 2 && k.points.length === 1 && (k.clearance ?? 0) > 0), hole);
const cut = around(got, [27, 25, 33, 29]);
check("C13 a cutout keeps copper as far away as an edge", cut.length === 6 && cut.every((k) => k.clearance === 0.7), cut);
check("C14 the outline that the design has is not sent again", got.keepouts.every((k) => !k.points.every(([x, y]) => x < 0.1 || x > 59.9 || y < 0.1 || y > 44.9)));
const tie = around(got, [39, 19, 45, 21]);
check("C15 copper that ties two nets is halved between them", tie.length === 2 && names(tie.map((k) => k.net!)) === "TIE_A,TIE_B" && tie.every((k) => k.ownHoles !== undefined && Math.abs(k.points[0][0] - k.points[1][0]) === 2), tie);
check("C16 drawn copper", got.copper.length === 1 && got.copper[0].width === 0.5 && !got.copper[0].net && JSON.stringify(got.copper[0].points) === "[[5,40],[9,40]]", got.copper);
const open = around(got, [47, 37, 53, 43]);
check("C17 an opening in the mask that bares no pad is for no net", open.length === 1 && !open[0].net && open[0].width === undefined && names(open[0].layers) === "F.Cu", open);
check("C18 a pad's mask opening that reaches further than its clearance", around(got, [24, 9, 26, 11]).some((k) => k.net === "GND" && near(k.clearance, 0.601)), around(got, [24, 9, 26, 11]));
check("C19 a pad without a name keeps its clearance", around(got, [54, 4, 56, 6]).some((k) => k.clearance === 0.6 && k.width === 1), around(got, [54, 4, 56, 6]));
const shape = got.padShapes.find((p) => p.part === "C1");
check("C20 a pad's own shape", got.padShapes.length === 1 && shape?.pieces.length === 2 && shape.pieces.some((p) => p.width === 0.4 && p.points.length === 2), got.padShapes);
check("C21 a zone's settings", got.zones.length === 2 && got.zones.some((z) => z.priority === 3 && z.thermalGap === 0.4 && z.thermalWidth === 0.6 && z.pads === "thermal" && JSON.stringify(z.bounds) === "[1,1,59,44]"), got.zones);
check("C22 how deep the layers lie", got.layerDepths.length === 2 && got.layerDepths[0] === 0 && got.layerDepths[1] > 1.4 && got.layerDepths[1] < 1.65, got.layerDepths);
// A pad whose middle is too close to a slot's edge, though its other end is not; a barcode of copper; an arc; lines in the mask around a pad, and around two; and spokes as wide as their pad
const frame = (x0: number, y0: number, x1: number, y1: number) => `(gr_rect (start ${x0} ${y0}) (end ${x1} ${y1}) (stroke (width 0.01) (type solid)) (fill no) (layer "F.Mask"))`;
const more = small.replaceAll("(thermal_bridge_width 0.6)", "(thermal_bridge_width 2147.483637)").replace(/\)$/, `
  ${frame(19, 29, 21, 31)} ${frame(29, 29, 33, 31)} ${part("W1", 55, 40, pad("1", 0, 0, "GND", "(thermal_bridge_width 2000)"))}
  ${part("E1", 55, 15, pad("1", 0, 0, "SIG"))} ${box("Edge.Cuts", 54, 15.6, 56, 17)}
  (barcode (at 10 40 0) (layer "F.Cu") (size 4 4) (text "x") (text_height 1) (type qr) (ecc_level L) (hide yes))
  (gr_arc (start 26 38) (mid 30 34) (end 34 38) (stroke (width 0.3) (type solid)) (layer "B.Cu")))`);
const extra = (await side.exportDsn({ ...smallBoard(SMALL_RULES), pcb: new TextEncoder().encode(more) }, { keepExisting: true, boardMinimums: true })).rules as BoardRules;
const slot = around(extra, [53.9, 15.5, 56.1, 17.1]);
check("C30 an edge near a pad keeps its distance where a track can end at the pad's other end", slot.length >= 4 && slot.every((k) => k.clearance === 0.7 && k.layers.length === 2), slot);
const over = (areas: { outline: [number, number][] }[]) => areas.filter((a) => a.outline.every(([x, y]) => x > 5 && x < 15 && y > 35 && y < 45)).length;
check("C31 no zone fills over a barcode of copper", over(extra.ruleAreas) > 0 && over(extra.noPour) > 0 && !over(got.noPour), { areas: extra.ruleAreas, noPour: extra.noPour });
const arc = extra.copper.filter((c) => near(c.width, 0.302, 0.0021) && inside(c, [25.9, 33.9, 34.1, 38.1]));
const short = Math.max(...arc.map(({ points: [a, b], width }) => 4.15 - Math.hypot((a[0] + b[0]) / 2 - 30, (a[1] + b[1]) / 2 - 38) - width! / 2));
const sag = Math.max(...arc.map(({ points: [a, b] }) => 4 - Math.hypot((a[0] + b[0]) / 2 - 30, (a[1] + b[1]) / 2 - 38)));
check("C32 an arc's pieces are no more than 0.004 mm from it", arc.length > 10 && sag <= 0.0041, { sag, n: arc.length });
check("C45 and cover all of its copper", arc.length > 10 && short <= 0.0003, { short, widths: arc.map((c) => c.width) });
const bowed = small.replace(box("Edge.Cuts", 0, 0, 60, 45), `${line("Edge.Cuts", 60, 0, 0, 0)} ${line("Edge.Cuts", 0, 0, 0, 45)} ${line("Edge.Cuts", 0, 45, 60, 45)} (gr_arc (start 60 0) (mid 65 22.5) (end 60 45) (stroke (width 0.1) (type solid)) (layer "Edge.Cuts"))`);
const round = (await side.exportDsn({ ...smallBoard(""), pcb: new TextEncoder().encode(bowed) }, { keepExisting: true, boardMinimums: true })).rules as BoardRules;
const bow = round.keepouts.filter((k) => k.width === 0.01 && inside(k, [59.9, -0.1, 65.1, 45.1]));
check("C46 an arc of the edge is sent, as the design has it in pieces, and its straight sides are not", bow.length > 10 && !round.keepouts.some((k) => k.width === 0.01 && k.points.every(([x, y]) => x < 59.9 && (x < 0.1 || y < 0.1 || y > 44.9))), bow.length);
const framed = around(extra, [18.9, 28.9, 21.1, 31.1]).filter((k) => k.width === 0.01);
check("C33 lines in the mask around a pad are for its net", framed.length === 4 && framed.every((k) => k.net === "SIG"), framed);
check("C34 those around pads of two nets are left out", !around(extra, [28.9, 28.9, 33.1, 31.1]).some((k) => k.width === 0.01), around(extra, [28.9, 28.9, 33.1, 31.1]));
check("C35 a pad's spokes are no wider than it is", its(extra, "W1", "1")?.spokes?.width === 1, its(extra, "W1", "1"));
const silent = JSON.parse(project) as { board: { design_settings: { rules: Record<string, unknown> } } };
silent.board.design_settings.rules = {};
const left = (await side.exportDsn({ ...smallBoard(""), pro: new TextEncoder().encode(JSON.stringify(silent)) }, { keepExisting: true, boardMinimums: true })).rules as BoardRules;
check("C36 limits that a project leaves out are KiCad's own", left.edgeClearance === 0.5 && left.holeClearance === 0.25 && left.holeToHole === 0.25 && left.leastSpokes === 2 && left.leastVia.diameter === 0.5 && left.leastVia.drill === 0.3 && left.leastVia.ring === 0.1, [left.edgeClearance, left.holeClearance, left.holeToHole, left.leastSpokes, left.leastVia]);
// A connector's shield pad, whose round hole is wider than its copper, and one whose hole is not; and a project that ignores starved pads
const shield = (name: string, x: number, drill: number) => part(name, x, 41, `(pad "1" thru_hole oval (at 0 0) (size 1 2.4) (drill ${drill}) (layers "*.Cu" "*.Mask") ${net("GND")})`);
const shielded = { ...smallBoard(""), pcb: new TextEncoder().encode(small.replace(/\)$/, `${shield("S1", 15, 1.6)} ${shield("S2", 20, 0.6)})`)) };
const holes = (await side.exportDsn(shielded, { keepExisting: true, boardMinimums: true })).rules as BoardRules;
check("C47 a pad's round hole is sent where it reaches beyond the copper, and only there", its(holes, "S1", "1")?.spokes?.hole === 1.6 && holes.pads.filter((p) => p.spokes?.hole !== undefined).length === 1, holes.pads);
// Pads that share a name, which KiCad's design numbers ("81", "81@1", ...) without those that have no copper: only a later one has its own clearance and joint, only the first has, and both alike
const shared = { ...smallBoard(""), pcb: new TextEncoder().encode(small.replace(/\)$/, `
  ${part("T1", 22, 40, `(pad "81" smd rect (at -2 0) (size 1 1) (layers "F.Mask"))` + pad("81", 0, 0, "GND") + pad("81", 2, 0, "GND", "(clearance 0.7) (zone_connect 2)") + pad("81", 4, 0, "GND"))}
  ${part("T2", 22, 42, pad("1", 0, 0, "HV1", "(clearance 0.01)") + pad("1", 2, 0, "HV1") + pad("2", 4, 0, "GND", "(zone_connect 2) (thermal_gap 0.9)") + pad("2", 6, 0, "GND"))}
  ${part("T3", 45, 15, pad("1", 0, 0, "SIG", "(clearance 0.7)") + pad("1", 2, 0, "SIG", "(clearance 0.7)"))})`)) };
const alike = (await side.exportDsn(shared, { keepExisting: true, boardMinimums: true })).rules as BoardRules;
const told = (name: string) => alike.pads.filter((p) => p.part === name).map(({ part: _, ...p }) => p);
check("C53 of pads with one name, a later one has its own clearance and joint", JSON.stringify(told("T1").map((p) => [p.pin, p.clearance, p.zones])) === '[["81@1",0.7,"solid"]]', told("T1"));
const t2 = Object.fromEntries(told("T2").map((p) => [p.pin, p]));
check("C54 and what only the first has is not for the others", t2["1"]?.clearance === 0.01 && t2["1@1"]?.clearance! > 0.01 && t2["2"]?.zones === "solid" && t2["2"]?.spokes?.gap === 0.9 && t2["2@1"]?.zones === "thermal" && t2["2@1"]?.spokes?.gap === 0.4, told("T2"));
check("C55 those that are alike are sent once", told("T3").length === 1 && told("T3")[0].pin === "1" && told("T3")[0].clearance === 0.7, told("T3"));
// KiCad's design has no zone whose outline crosses itself, which the router would refuse settings for
const crossed = { ...smallBoard(""), pcb: new TextEncoder().encode(small.replace(/\)$/, `
  (zone ${net("SIG").replace(/ "SIG"/, "")} (net_name "SIG") (layer "B.Cu") (name "") (hatch edge 0.5) (priority 5) (connect_pads (clearance 0.3)) (min_thickness 0.25) (fill yes (thermal_gap 0.4) (thermal_bridge_width 0.6))
    (polygon (pts (xy 20 40) (xy 20 34) (xy 14 34) (xy 14 39) (xy 21.5 39)))))`)) };
const knot = (await side.exportDsn(crossed, { keepExisting: true, boardMinimums: true })).rules as BoardRules;
check("C50 a zone whose outline crosses itself is not sent", knot.zones.length === got.zones.length && !knot.zones.some((z) => z.net === "SIG"), knot.zones);
const calm = JSON.parse(project) as { board: { design_settings: { rule_severities?: Record<string, string> } } };
calm.board.design_settings.rule_severities = { ...calm.board.design_settings.rule_severities, starved_thermal: "ignore" };
const ignoring = (await side.exportDsn({ ...smallBoard(""), pro: new TextEncoder().encode(JSON.stringify(calm)) }, { keepExisting: true, boardMinimums: true })).rules as BoardRules;
check("C48 a project that ignores starved pads asks for no spokes", ignoring.leastSpokes === undefined && plain.leastSpokes === 1, [ignoring.leastSpokes, plain.leastSpokes]);
// Some nets' own distance from the edge, one for vias alone, a pair that a layer has further apart, and copper text over a pad without a net
const OWN_RULES = `(version 1)
(rule "far" (constraint edge_clearance (min 1mm)) (condition "A.NetName == 'SIG'"))
(rule "close" (constraint edge_clearance (min 0.2mm)) (condition "A.NetName == 'USB_*' && A.Type == 'Track'"))
(rule "vias" (constraint clearance (min 0.6mm)) (condition "A.Type == 'Via' && B.Type == 'Via'"))
(rule "halves" (layer "B.Cu") (constraint clearance (min 0.55mm)) (condition "A.NetName == 'USB_P' && B.NetName == 'USB_N'"))
`;
const written = more.replace(/\)$/, `
  (gr_text "HI" (at 23 42) (layer "F.Cu") (effects (font (size 2 2) (thickness 0.3))))
  ${part("FID2", 23, 42, `(pad "" smd circle (at 0 0) (size 3 3) (layers "F.Cu" "F.Mask"))`)})`);
const ownBoard = { ...smallBoard(OWN_RULES), pcb: new TextEncoder().encode(written) };
const own = (await side.exportDsn(ownBoard, { keepExisting: true, boardMinimums: true })).rules as BoardRules;
const minimum = (JSON.parse(project) as { board: { design_settings: { rules: { min_clearance: number } } } }).board.design_settings.rules.min_clearance;
check("C38 the board's least clearance", own.leastClearance === minimum, [own.leastClearance, minimum]);
const edgeOf = (name: string) => own.edges.find((e) => e.nets.includes(name));
check("C39 nets with their own distance from the edge, and that of their vias", own.edgeClearance === plain.edgeClearance && !plain.edges.length && own.edges.length === 2 && names(edgeOf("SIG")?.nets) === "SIG" && edgeOf("SIG")!.clearance === 1 && edgeOf("SIG")!.vias === undefined && names(edgeOf("USB_P")?.nets) === "USB_N,USB_P" && edgeOf("USB_P")!.clearance === 0.2 && edgeOf("USB_P")!.vias === plain.edgeClearance, { all: own.edgeClearance, edges: own.edges });
const ownSlot = around(own, [53.9, 15.5, 56.1, 17.1]);
check("C40 a slot says how far they can stay from it", ownSlot.length > 0 && ownSlot.every((k) => (k.edge ?? 0) > 0 && k.clearance === plain.edgeClearance) && ownSlot.some((k) => k.edge! < 1) && plain.keepouts.every((k) => k.edge === undefined), ownSlot);
const everywhere = own.gaps.filter((g) => names(g.nets).includes("GND") || g.nets === undefined);
check("C41 a clearance for vias alone leaves tracks theirs, from each other and from vias", everywhere.some((g) => g.clearance === 0.6 && !g.tracksOnly && !g.trackToVia) && everywhere.some((g) => g.trackToVia && g.clearance < 0.6) && everywhere.some((g) => g.tracksOnly && g.clearance < 0.6), own.gaps);
const pair = own.diffPairs.find((p) => p.positive === "USB_P");
check("C42 a pair stays as far apart as a rule on its clearance says, on its layer", (pair?.gap ?? 1) < 0.55 && pair?.on?.length === 1 && names(pair.on[0].layers) === "B.Cu" && pair.on[0].gap === 0.55, own.diffPairs);
const letters = own.copper.filter((c) => c.points.every(([x, y]) => x > 20 && x < 26 && y > 40 && y < 44));
check("C43 copper text goes letter by letter, over a pad without a net too", letters.length === 2 && letters.every((c) => c.width === undefined && !c.net && names(c.layers) === "F.Cu"), letters);
const bad = '(version 1)\n(rule "good" (constraint clearance (min 1mm)))\n(rule "x"\n  (constraint lenght (max 1mm)))\n';
const stopped = (await side.exportDsn(smallBoard(bad), { keepExisting: true })).rules as { error?: string };
check("C23 rules that do not parse: which one, and where", /^rule "x", line 4: /.test(stopped.error ?? ""), stopped);
const mistaken = (await side.exportDsn(smallBoard('(version 1)\n(rule "y"\n  (condition "A.NetNam == 1 &&")\n  (constraint clearance (min 1mm)))\n'), { keepExisting: true })).rules as { error?: string };
check("C28 a condition that does not compile is an error too", /^rule "y", line 3: /.test(mistaken.error ?? ""), mistaken);
const skipped = (await side.exportDsn(smallBoard(bad), { keepExisting: true, skipBrokenRules: true })).rules as BoardRules;
check("C24 left out where the run says so, all of them", /^rule "x", line 4: /.test(skipped.brokenRules ?? "") && skipped.customRules === 0 && !skipped.gaps.length && skipped.edgeClearance === plain.edgeClearance && skipped.keepouts.length === plain.keepouts.length, skipped.brokenRules);

// A session's vias on a net whose class has another drill than Default (0.6 mm): one with Default's, one with its own class's, and one that is on the board already, without a drill of its own
const classes = JSON.parse(project) as { net_settings: { classes: { name: string; via_drill: number }[] } };
classes.net_settings.classes.find((c) => c.name === "POWER")!.via_drill = 0.8;
const viaNamed = (drill: number) => `"Via[0-1]_1600:${drill}_um"`;
const holed = small.replace(/\)$/, `(via (at 30 15) (size 1.6) (layers "F.Cu" "B.Cu") (net ${NETS.indexOf("GND")})))`);
const session = `(session small.ses (base_design small.dsn) (placement (resolution um 10)) (was_is) (routes (resolution um 10) (parser (host_cad "KiCad's Pcbnew") (host_version "test"))
  (library_out ${[600, 800].map((d) => `(padstack ${viaNamed(d)} (shape (circle F.Cu 16000 0 0)) (shape (circle B.Cu 16000 0 0)) (attach off))`).join(" ")})
  (network_out (net GND (via ${viaNamed(600)} 340000 -150000) (via ${viaNamed(800)} 380000 -150000) (via ${viaNamed(800)} 300000 -150000)))))`;
const vias = await side.importSes({ ...smallBoard(""), pro: new TextEncoder().encode(JSON.stringify(classes)), pcb: new TextEncoder().encode(holed) }, session, { routable: [], swaps: [], save: true });
const drills = Object.fromEntries([...new TextDecoder().decode(vias.pcb!).matchAll(/^\t\(via\r?\n([\s\S]*?)^\t\)/gm)].map(([, b]) => [/\(at ([\d.]+) /.exec(b)?.[1], /\(drill ([\d.]+)\)/.exec(b)?.[1]]));
check("C52 a via keeps the session's drill where its net's class has another, and one that was there stays as it was", vias.added === 2 && vias.kept === 1 && vias.removed === 0 && drills["34"] === "0.6" && drills["38"] === "0.8" && drills["30"] === "0.8", { ...vias, pcb: undefined, ops: undefined, drills });

if (values["router-bin"]) {
  const router = sharedCopperRouterFromEnv({ SHAREDCOPPER_ROUTER: resolve(values["router-bin"]) }, 4)!;
  const run = (rules: string, options = {}) => autoroute(side, router, () => smallBoard(rules), { timeLimit: 15, ...options }, () => undefined, new AbortController().signal, { save: true }).catch((e: Error) => e);
  const r = await run(SMALL_RULES);
  check("C25 SharedCopper Router takes all of it, and routes", !(r instanceof Error) && r.imported.added > 0 && r.warnings.some((w) => /creepage/.test(w)), r instanceof Error ? r.message : r.warnings);
  if (!(r instanceof Error)) {
    console.log(`     ${r.imported.added} tracks and vias, ${r.imported.unconnected} unconnected`);
    if (values.dump) writeFileSync(`${values.dump}.kicad_pcb`, r.imported.pcb!);
    const h = core.loadBoardNamed(r.imported.pcb!, smallBoard(SMALL_RULES).pro, "small");
    core.zoneFill(h, "[]", false);
    const found = (JSON.parse(core.runDrc(h, "{}")) as { report: { violations: { type: string; severity: string; description: string }[] } }).report.violations;
    core.freeBoard(h);
    // (creepage: the rule it does not keep to)
    const errors = found.filter((v) => v.severity === "error" && v.type !== "creepage").map((v) => v.description);
    check("C29 and KiCad's DRC finds nothing wrong with the copper", !errors.length, errors);
  }
  const wide = await autoroute(side, router, () => ({ ...smallBoard(""), pcb: new TextEncoder().encode(more) }), { timeLimit: 15 }, () => undefined, new AbortController().signal, { save: true }).catch((e: Error) => e);
  check("C37 it takes spokes as wide as their pad, and routes", !(wide instanceof Error) && wide.imported.added > 0, wide instanceof Error ? wide.message : wide.imported.added);
  const theirs = await autoroute(side, router, () => ownBoard, { timeLimit: 15 }, () => undefined, new AbortController().signal, { save: true }).catch((e: Error) => e);
  check("C44 it takes nets with their own distance from the edge, and gaps for vias alone", !(theirs instanceof Error) && theirs.imported.added > 0, theirs instanceof Error ? theirs.message : theirs.imported.added);
  const shells = await autoroute(side, router, () => shielded, { timeLimit: 15 }, () => undefined, new AbortController().signal, { save: true }).catch((e: Error) => e);
  check("C49 it takes a hole wider than its pad", !(shells instanceof Error) && shells.imported.added > 0, shells instanceof Error ? shells.message : shells.imported.added);
  const twins = await autoroute(side, router, () => shared, { timeLimit: 15 }, () => undefined, new AbortController().signal, { save: true }).catch((e: Error) => e);
  check("C56 it takes pads that share a name", !(twins instanceof Error) && twins.imported.added > 0, twins instanceof Error ? twins.message : twins.imported.added);
  const knots = await autoroute(side, router, () => crossed, { timeLimit: 15 }, () => undefined, new AbortController().signal, { save: true }).catch((e: Error) => e);
  check("C51 a board with one routes", !(knots instanceof Error) && knots.imported.added > 0, knots instanceof Error ? knots.message : knots.imported.added);
  const b = await run(bad);
  check("C26 a broken rule stops the run", b instanceof Error && /error in custom rules \(rule "x", line 4/.test(b.message), b);
  const s = await run(bad, { skipBrokenRules: true });
  check("C27 and a run without them says so", !(s instanceof Error) && /^Skipped custom rules/.test(s.warnings[0]), s instanceof Error ? s.message : s.warnings);
}
process.exit(failed ? 1 : 0);
