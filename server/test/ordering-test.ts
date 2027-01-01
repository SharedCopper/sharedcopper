// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Ordering a board (server/src/ordering.ts, order-board.ts, order-files.ts), with a board made here, KiCad's own exports of
// it (a job worker), and stand-ins for PCBWay and AISLER in this process. Nothing is sent to a real board house:
//
//   F1  the board's file: its copper layers; a part's fields, its kind, and the middle of its pads, however it is turned
//   O1  each house's files: what its own plug-in packs, by name
//   O2  JLCPCB's BOM: parts that are the same in one line, a size for a resistor's footprint, the LCSC number from any of the
//       fields that designs keep it in; nothing for a part that isn't populated or isn't in the BOM
//   O3  JLCPCB's placement: where KiCad puts a part, turned as JLCPCB draws it, a part on the bottom seen from above, a part
//       with through holes by the middle of its pads, and the corrections of the plug-in Fabrication Toolkit
//   O4  what the page is told: size, layers, parts without a number, a reference that two parts share
//   O5  a board without an outline is refused, and so is a house that there isn't
//   S1  PCBWay gets the zip and the board's size; the answer is its page
//   S2  AISLER: a new project, the upload, asked until it has read it; its page. Its refusal is said
//   S3  an answer that leads to another site is refused, and so is a server that fails; the files are still there
//   S4  the files are those of their board alone
//
//   node server/test/ordering-test.ts --core-dir <dir>        exits 1 if any check fails

import { createServer } from "node:http";
import { parseArgs } from "node:util";
import { unzipSync } from "fflate";
import { JobRunner, type PcbExportOptions } from "../src/jobs.ts";
import { boardFacts, parseCsv } from "../src/order-board.ts";
import { Ordering, type OrderedBoard } from "../src/ordering.ts";

const { values } = parseArgs({ options: { "core-dir": { type: "string" } } });
if (!values["core-dir"]) throw new Error("--core-dir is required");

let failed = 0;
const check = (name: string, pass: boolean, detail?: unknown) => {
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass ? "" : `: ${JSON.stringify(detail)?.slice(0, 600)}`}`);
  if (!pass) failed++;
};

interface Part {
  ref: string;
  value: string;
  lib: string;
  at: [number, number, number];
  bottom?: boolean;
  attr: string;
  /** In the footprint's own frame. */
  pads: [number, number][];
  fields?: Record<string, string>;
}
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
function footprint({ ref, value, lib, at: [x, y, a], bottom, attr, pads, fields = {} }: Part) {
  const side = bottom ? "B" : "F";
  const all = { Reference: ref, Value: value, ...fields };
  const through = attr.includes("through_hole");
  return `(footprint "${lib}" (layer "${side}.Cu") (uuid "${uuid()}") (at ${x} ${y} ${a})
    ${Object.entries(all).map(([k, v]) => `(property "${k}" "${v.replaceAll('"', '\\"')}" (at 0 0 ${a}) (layer "${side}.Fab") (uuid "${uuid()}") (effects (font (size 1 1) (thickness 0.15))${bottom ? " (justify mirror)" : ""}))`).join("\n")}
    (attr ${attr})
    ${pads.map(([px, py], i) => `(pad "${i + 1}" ${through ? "thru_hole circle" : "smd rect"} (at ${px} ${py} ${a}) (size 1 1) ${through ? '(drill 0.6) (layers "*.Cu" "*.Mask")' : `(layers "${side}.Cu" "${side}.Mask" "${side}.Paste")`} (uuid "${uuid()}"))`).join("\n")})`;
}
const PARTS: Part[] = [
  { ref: "R1", value: "10k", lib: "Resistor_SMD:R_0603_1608Metric", at: [110, 110, 90], attr: "smd", pads: [[-1, 0], [1, 0]], fields: { LCSC: "C25804" } },
  { ref: "R2", value: "10k", lib: "Resistor_SMD:R_0603_1608Metric", at: [114, 110, 0], attr: "smd", pads: [[-1, 0], [1, 0]], fields: { "JLCPCB Part #": "C25804" } },
  { ref: "R10", value: '4k7, 1%"', lib: "Resistor_SMD:R_0603_1608Metric", at: [118, 110, 0], attr: "smd", pads: [[-1, 0], [1, 0]] },
  { ref: "R11", value: "0R", lib: "Resistor_SMD:R_0603_1608Metric", at: [122, 110, 0], attr: "smd dnp", pads: [[-1, 0], [1, 0]] },
  { ref: "Q1", value: "BSS138", lib: "Package_TO_SOT_SMD:SOT-23", at: [110, 116, 0], attr: "smd", pads: [[-1, -1], [-1, 1], [1, 0]], fields: { MPN: "BSS138" } },
  { ref: "Q2", value: "BSS138", lib: "Package_TO_SOT_SMD:SOT-23", at: [116, 116, 30], bottom: true, attr: "smd", pads: [[-1, 1], [-1, -1], [1, 0]], fields: { MPN: "BSS138" } },
  { ref: "J1", value: "Header", lib: "Connector:Pins_1x03", at: [130, 110, 90], attr: "through_hole", pads: [[0, 0], [0, 2.54], [0, 5.08]] },
  { ref: "U1", value: "Sensor", lib: "Own:Odd", at: [130, 118, 90], attr: "smd", pads: [[-1, 0], [1, 0]], fields: { "FT Rotation Offset": "45", "FT Position Offset": "1,0.5" } },
  { ref: "H1", value: "Hole", lib: "MountingHole:M3", at: [103, 103, 0], attr: "exclude_from_pos_files exclude_from_bom", pads: [] },
];
const board = (parts: Part[], outline = true) =>
  new TextEncoder().encode(`(kicad_pcb (version 20240108) (generator "test") (general (thickness 1.6)) (paper "A4")
  (layers (0 "F.Cu" signal) (1 "In1.Cu" signal) (2 "In2.Cu" signal) (31 "B.Cu" signal) (34 "B.Paste" user) (35 "F.Paste" user) (36 "B.SilkS" user) (37 "F.SilkS" user)
    (38 "B.Mask" user) (39 "F.Mask" user) (44 "Edge.Cuts" user) (46 "B.CrtYd" user) (47 "F.CrtYd" user) (48 "B.Fab" user) (49 "F.Fab" user))
  (setup (pad_to_mask_clearance 0)) (net 0 "")
  ${parts.map(footprint).join("\n")}
  ${outline ? `(gr_rect (start 100 100) (end 140 125) (stroke (width 0.1) (type solid)) (fill none) (layer "Edge.Cuts") (uuid "${uuid()}"))` : ""})`);

const jobs = new JobRunner({ coreDir: values["core-dir"] });
/** Each export that was made: "<board> <command>". */
const ran: string[] = [];
const doc = (id: string, data: Uint8Array): OrderedBoard => ({
  id,
  name: "Test/board",
  seq: 7,
  save: () => ({ data }),
  pcbExports: (exports: { command: string; options: PcbExportOptions }[], at) =>
    Promise.all(exports.map(async (e) => (ran.push(`${id} ${e.command}${at?.seq === undefined ? "" : ` at ${at.seq}`}`), { ...(await jobs.pcbExport({ pcb: data, pro: null, stem: "Test board", ...e })), seq: 7 }))),
});
const first = doc("first", board(PARTS));

const facts = boardFacts(first.save().data);
const fact = (ref: string) => facts.footprints.find((f) => f.fields.get("Reference") === ref)!;
const near = (a: number, b: number) => Math.abs(a - b) < 0.001;
check("F1 copper layers", facts.copper.join() === "F.Cu,In1.Cu,In2.Cu,B.Cu", facts.copper);
// (Turned by 90 degrees, pins that go down the footprint go right on the board)
check("F1 a header's middle", near(fact("J1").middle[0], 2.54) && near(fact("J1").middle[1], 0), fact("J1").middle);
check("F1 kinds and fields", fact("J1").mount === "tht" && fact("R1").mount === "smt" && fact("H1").mount === "" && fact("R10").fields.get("Value") === '4k7, 1%"', fact("R10"));

// The stand-ins
type Seen = { path: string; form: FormData | null };
const seen: Seen[] = [];
let answer = { pcbway: 200, redirect: "/quote/1", progress: [30, 100] as number[] };
let asked = 0;
const house = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const type = req.headers["content-type"];
  const form = type?.startsWith("multipart/") ? await new Response(Buffer.concat(chunks), { headers: { "content-type": type } }).formData() : null;
  seen.push({ path: req.url!, form });
  const say = (body: unknown, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (req.url === "/Common/KiCadUpFile/") return say({ redirect: answer.redirect }, answer.pcbway);
  if (req.url === "/p/new.json?ref=KiCadPush") return say({ project_id: "ABCDEFGH", upload_url: `${origin}/p/ABCDEFGH/uploads.json` }, 201);
  if (req.url === "/p/ABCDEFGH/uploads.json") return say({ callback: `${origin}/status`, redirect: `${origin}/p/ABCDEFGH` });
  if (req.url === "/status") return say({ progress: answer.progress[Math.min(asked++, answer.progress.length - 1)], message: "No outline" });
  return say({}, 404);
});
await new Promise<void>((done) => house.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${(house.address() as { port: number }).port}`;
const ordering = new Ordering({ pcbway: origin, aisler: origin });
const refused = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: Error & { status?: number }) => ({ status: e.status, message: e.message }),
  );
const names = (o: { files: { name: string }[] }) => o.files.map((f) => f.name);
const text = (d: Uint8Array) => new TextDecoder().decode(d);

const [pcbway, aisler, jlcpcb] = [await ordering.prepare(first, "pcbway", ""), await ordering.prepare(first, "aisler", ""), await ordering.prepare(first, "jlcpcb", "")];
check("O1 each export once, whatever the houses", ran.filter((r) => r === "first gerbers").length === 1 && ran.filter((r) => r === "first odb at 7").length === 1, ran);
const plots = ["F_Cu", "In1_Cu", "In2_Cu", "B_Cu", "F_Paste", "B_Paste", "F_Mask", "B_Mask", "Edge_Cuts"];
const has = (files: string[], ...wanted: string[]) => wanted.every((w) => files.some((f) => f.includes(w)));
check("O1 PCBWay", has(names(pcbway), ...plots, ".drl", "PCBWay_netlist.ipc", "PCBWay_bom.csv", "PCBWay_positions.csv"), names(pcbway));
check("O1 AISLER", has(names(aisler), ...plots, ".drl", "netlist.ipc", "components.json", "odb.zip"), names(aisler));
check("O1 JLCPCB", names(jlcpcb).join() === "Test-board-gerbers.zip,Test-board-bom.csv,Test-board-positions.csv", names(jlcpcb));
check("O1 JLCPCB's zip", has(Object.keys(unzipSync(ordering.file("first", jlcpcb.id, "Test-board-gerbers.zip"))), ...plots, ".drl"));
const components = JSON.parse(text(ordering.file("first", aisler.id, "components.json"))) as { designator: string; place: boolean; mpn: string | null; side: string }[];
const c = (ref: string) => components.find((x) => x.designator === ref);
check("O1 AISLER's components", c("R11")?.place === false && c("Q2")?.mpn === "BSS138" && c("Q2")?.side === "bottom" && !c("H1"), components);
const pb = parseCsv(text(ordering.file("first", pcbway.id, "PCBWay_bom.csv")));
check("O1 PCBWay's BOM", pb.some((r) => r[0] === "Q1, Q2" && r[1] === "2" && r[5] === "BSS138") && pb.some((r) => r[0] === "R11" && r[6] === "Yes"), pb);

const bom = parseCsv(text(ordering.file("first", jlcpcb.id, "Test-board-bom.csv")));
const line = (refs: string) => bom.find((r) => r[1] === refs);
check("O2 columns", bom[0].join() === "Comment,Designator,Footprint,JLCPCB Part #", bom[0]);
check("O2 a line", line("R1,R2")?.join() === "10k,R1,R2,0603,C25804", bom);
check("O2 a value with a comma and a quote", line("R10")?.[0] === '4k7, 1%"', bom);
check("O2 left out", !bom.some((r) => /R11|H1/.test(r[1])), bom);

const cpl = parseCsv(text(ordering.file("first", jlcpcb.id, "Test-board-positions.csv")));
const place = (ref: string) => cpl.find((r) => r[0] === ref)?.slice(1).join();
check("O3 columns", cpl[0].join() === "Designator,Mid X,Mid Y,Rotation,Layer", cpl[0]);
check("O3 a resistor", place("R1") === "110,-110,90,top", place("R1"));
check("O3 a SOT-23 is drawn the other way around", place("Q1") === "110,-116,180,top", place("Q1"));
check("O3 on the bottom", place("Q2") === "116,-116,330,bottom", place("Q2"));
check("O3 a header by its middle", place("J1") === "132.54,-110,90,top", place("J1"));
// (1 to its right and 0.5 up, turned by 90 degrees: 1 up and 0.5 left)
check("O3 its own corrections", place("U1") === "129.5,-117,135,top", place("U1"));
check("O3 left out", !place("R11") && !place("H1"), cpl);

check("O4 size", jlcpcb.width > 39.9 && jlcpcb.width < 40.3 && jlcpcb.height > 24.9 && jlcpcb.height < 25.3 && jlcpcb.copperLayers === 4 && jlcpcb.seq === 7, jlcpcb);
check("O4 parts", jlcpcb.parts === 7 && jlcpcb.unnumbered.join() === "J1,Q1,Q2,R10,U1" && !pcbway.unnumbered.length && !jlcpcb.shared.length, jlcpcb);
const twice = await ordering.prepare(doc("twice", board([...PARTS, { ...PARTS[0], at: [110, 120, 0] }])), "jlcpcb", "");
check("O4 shared", twice.shared.join() === "R1" && twice.parts === 8, twice);
const open = await refused(ordering.prepare(doc("open", board(PARTS, false)), "pcbway", ""));
check("O5 no outline", open?.status === 422 && open.message.includes("outline"), open);
check("O5 no such house", (await refused(ordering.prepare(first, "toString", "")))?.status === 400);
const bare = await ordering.prepare(doc("bare", board([])), "jlcpcb", "");
check("O5 a board without parts has Gerbers alone", names(bare).join() === "Test-board-gerbers.zip", names(bare));

const to = await ordering.send("first", pcbway.id);
const up = seen.at(-1)!;
const sent = up.form?.get("upload[file]") as File;
check("S1 the page", to === `${origin}/quote/1`, to);
check("S1 the size", Number(up.form?.get("boardWidth")) === pcbway.width && up.form?.get("boardLayer") === "4", [...(up.form?.keys() ?? [])]);
check("S1 the zip", Object.keys(unzipSync(new Uint8Array(await sent.arrayBuffer()))).sort().join() === names(pcbway).sort().join() && sent.name === "Test-board.zip", sent.name);

const project = await ordering.send("first", aisler.id);
check("S2 the page", project === `${origin}/p/ABCDEFGH` && asked === 2, { project, asked });
check("S2 the title", seen.find((s) => s.path.endsWith("uploads.json"))?.form?.get("upload[title]") === "Test-board");
answer = { ...answer, progress: [-1] };
const no = await refused(ordering.send("first", aisler.id));
check("S2 its refusal", no?.status === 422 && no.message.includes("No outline"), no);

answer = { ...answer, redirect: "https://elsewhere.example/quote" };
const away = await refused(ordering.send("first", pcbway.id));
check("S3 another site", away?.status === 502 && away.message.includes("PCBWay"), away);
answer = { ...answer, pcbway: 500 };
const broken = await refused(ordering.send("first", pcbway.id));
check("S3 a failure", broken?.status === 502 && broken.message.includes("HTTP 500"), broken);
check("S3 the files are still there", Object.keys(unzipSync(ordering.download("first", pcbway.id).zip)).length === pcbway.files.length);
check("S3 nothing to send", (await refused(ordering.send("first", jlcpcb.id)))?.status === 400);
check("S4 of their board", (await refused(ordering.send("second", pcbway.id)))?.status === 404);

house.close();
console.log(failed ? `${failed} checks failed` : "all checks passed");
process.exit(failed ? 1 : 0);
