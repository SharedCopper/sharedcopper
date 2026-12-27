// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The board rules a DSN leaves out (core-harness/src/autoroute_rules.h) through the wasm core: KiCad's pic_programmer
// demo without its tracks, two of its nets renamed into a pair, and custom rules for length, skew, vias, and the pair.
//
//   node server/test/router-rules-test.ts --core <dir> --demos <kicad demos> [--router-bin <SharedCopper Router>]
// With --router-bin the router must also take them, and its session goes back onto the board. Exits 1 if a check fails.

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadCore } from "../src/core.ts";
import { coreBoardSide } from "../src/router/board-side.ts";
import { autoroute, type BoardRules } from "../src/router/router.ts";
import { sharedCopperRouterFromEnv } from "../src/router/sharedcopper.ts";

const { values } = parseArgs({ options: { core: { type: "string" }, demos: { type: "string" }, "router-bin": { type: "string" } } });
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
    check("B9 SharedCopper Router takes them, and routes", r.imported.added > 0 && said.some((m) => /Not given to the router: .*delay/.test(m)), { added: r.imported.added, said });
    const vias = [...new TextDecoder().decode(r.imported.pcb).matchAll(/^\t\(via\n(?:\t\t.*\n)*?\t\t\(size ([\d.]+)\)/gm)].map((m) => Number(m[1]));
    check("B10 its vias are no smaller than the rule", vias.every((d) => d >= 0.9), vias);
    console.log(`     ${r.imported.added} tracks and vias (${vias.length} vias), ${r.imported.unconnected} unconnected`);
  }
}
process.exit(failed ? 1 : 0);
