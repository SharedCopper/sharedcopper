// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a file that KiCad can't read says: KiCad's own words with the file and the line, for a board, a schematic, and a
// subsheet (which KiCad's loader leaves empty, so that saving would empty its file). A subsheet whose file isn't there
// still opens, as in KiCad.
//
//   node server/test/load-errors-test.ts --core <dir>       exits 1 if any check fails

import { parseArgs } from "node:util";
import { loadCore } from "../src/core.ts";

const { values: opt } = parseArgs({ options: { core: { type: "string" } } });
if (!opt.core) throw new Error("--core is required");
const core = await loadCore({ coreDir: opt.core, threads: 2 });
const bytes = (text: string) => new TextEncoder().encode(text);
let failed = 0;
/** @a load fails with exactly @a says ("…": KiCad's list of what may be there), and with nothing left behind. */
function fails(name: string, says: string, load: () => number) {
  const work = () => (core.FS as unknown as { readdir(path: string): string[] }).readdir("/work").length;
  const before = work();
  let said = "it loaded";
  try {
    load();
  } catch (e) {
    said = e instanceof Error ? e.message.replace(/Expecting (\w+, )+.*/, "…") : `not an Error: ${String(e)}`;
  }
  const pass = said === says && work() === before;
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass ? "" : `: ${JSON.stringify(said)}, files ${before} -> ${work()}`}`);
  if (!pass) failed++;
}

const HEAD = '(version 20250114) (generator "eeschema") (generator_version "9.0") (uuid "11111111-1111-4111-8111-111111111111") (paper "A4")';
const EMPTY = `(kicad_sch ${HEAD} (lib_symbols) (sheet_instances (path "/" (page "1"))))`;
const PARENT = `(kicad_sch ${HEAD} (lib_symbols)
  (sheet (at 50 50) (size 20 10) (uuid "22222222-2222-4222-8222-222222222222")
    (property "Sheetname" "Sub" (at 50 49 0)) (property "Sheetfile" "parts/sub.kicad_sch" (at 50 61 0))
    (instances (project "a" (path "/11111111-1111-4111-8111-111111111111" (page "2")))))
  (sheet_instances (path "/" (page "1"))))`;
const BROKEN = `(kicad_sch ${HEAD}\n  (lib_symbols)\n  (this is not a schematic))`;
const first = core.schLoad({ "a.kicad_sch": bytes(EMPTY) }, "a.kicad_sch"); // (so that /work is there)
core.schFree(first);

fails("a board", "loadBoard: a.kicad_pcb, line 3, offset 4: Unknown token 'nonsense'", () => core.loadBoardNamed(bytes('(kicad_pcb (version 20241229)\n  (generator "pcbnew")\n  (nonsense))'), null, "a"));
fails("a board that is something else", "loadBoard: it isn't a KiCad board file (.kicad_pcb)", () => core.loadBoardNamed(bytes("PCBNEW? No."), null, "a"));
fails("a schematic", "schLoad: a.kicad_sch, line 3, offset 4: …", () => core.schLoad({ "a.kicad_sch": bytes(BROKEN) }, "a.kicad_sch"));
fails("a schematic cut short", "schLoad: a.kicad_sch, line 2, offset 1: Expecting ''(''", () => core.schLoad({ "a.kicad_sch": bytes(EMPTY.slice(0, 150)) }, "a.kicad_sch"));
fails("a subsheet", "schLoad: parts/sub.kicad_sch, line 3, offset 4: …", () => core.schLoad({ "a.kicad_sch": bytes(PARENT), "parts/sub.kicad_sch": bytes(BROKEN) }, "a.kicad_sch"));
fails("a file name out of the project", "schLoad: bad file name '../a.kicad_sch'", () => core.schLoad({ "../a.kicad_sch": bytes(EMPTY) }, "../a.kicad_sch"));
{
  const h = core.schLoad({ "a.kicad_sch": bytes(PARENT) }, "a.kicad_sch");
  const sheets = JSON.parse(core.schSheets(h)) as unknown[];
  console.log(`${sheets.length === 2 ? "ok  " : "FAIL"} a subsheet whose file isn't there opens, empty`);
  if (sheets.length !== 2) failed++;
}
console.log(failed ? `${failed} checks failed` : "all checks passed");
process.exit(failed ? 1 : 0);
