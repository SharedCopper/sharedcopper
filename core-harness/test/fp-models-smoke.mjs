// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of a placed footprint's 3D models (core-harness/src/fp_models.cpp) under Node: read, changed as one edit
// and undone; what is wrong is refused and changes nothing; an embedded file comes back as it was; the footprint alone as
// a 3D scene, with other models than its own, front up whichever side it is on.
//
//   node fp-models-smoke.mjs <kicad-web-core.mjs> <board.kicad_pcb with parts on both sides>

import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";

const [modulePath, pcb] = process.argv.slice(2);
const { default: create } = await import(pathToFileURL(modulePath).href);
const core = await create();
const cfg = "/home/web_user/.config/kicad/10.99";
core.FS.mkdirTree(cfg);
core.FS.writeFile(`${cfg}/kicad_advanced`, "MaximumThreads=4\n");
core.init("{}");

const J = JSON.parse;
let failed = 0;
const check = (name, ok, extra) => {
  if (!ok) failed++;
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(extra ?? {}).slice(0, 900)}`}`);
};
const board = core.loadBoardNamed(new Uint8Array(readFileSync(pcb)), null, basename(pcb));
const head = (bytes) => J(new TextDecoder().decode(bytes.slice(8, 8 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(4, true))));
const step = (op, kiid, more = {}) => J(core.boardFootprintModels(board, JSON.stringify({ op, kiid, ...more })));
const scene = (kiid, more = {}) => {
  const r = core.footprintScene(board, JSON.stringify({ kiid, ...more }));
  return typeof r === "string" ? { error: r } : head(r);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const save = () => new TextDecoder().decode(core.collabSave(board));

const all = head(core.boardScene(board, "{}")).footprints;
const front = all.find((f) => !f.back && f.models.length);
const back = all.find((f) => f.back && f.models.length);
check("a part with a model on each side", front && back, { front, back });

const was = step("get", front.id);
check("read", was.ok && was.reference === front.reference && was.models.length === front.models.length && was.models[0].file === front.models[0].file && was.body === null, was);

// ---- One edit, and undone
const saved = save();
const model = { file: " ${KIPRJMOD}\\3d\\part.step ", show: true, opacity: 0.5, offset: [1, 2, 3], scale: [1, 1, 2], rotation: [0, 0, 90] };
const body = { height: 2e6, standoff: 1e5, layer: "courtyard", color: "#336699", material: "metal", show: true, offset: [0, 0, 0], scale: [1, 1, 1], rotation: [0, 0, 0] };
const vrml = Buffer.from("#VRML V2.0 utf8\n");
const embedded = { add: [{ name: "in.wrl", data: vrml.toString("base64") }] };
const set = step("set", front.id, { changes: { models: [...was.models, model], body, embedded } });
check("changed as one edit of the footprint", set.ok && set.ops.length === 1 && set.ops[0].kind === "modify" && set.ops[0].kiid === front.id, { error: set.error, ops: set.ops?.map((o) => [o.kind, o.kiid]) });
const now = step("get", front.id);
const added = now.models?.at(-1);
check("a path is cleaned as KiCad does", added?.file === "${KIPRJMOD}/3d/part.step", added);
check("its values", Object.entries(model).every(([k, v]) => k === "file" || same(added?.[k], v)) && now.body?.height === 2e6 && now.body.layer === "courtyard" && now.body.material === "metal", { added, body: now.body });
check("the embedded file comes back as it was", step("file", front.id, { name: "in.wrl" }).data === vrml.toString("base64"), step("file", front.id, { name: "in.wrl" }));
check("only what is embedded does", step("file", front.id, { name: "other.wrl" }).ok === false && step("file", back.id, { name: "in.wrl" }).ok === false);

// ---- Refused: the footprint stays as it is
const before = save();
for (const [name, changes, at] of [
  ["a model without a file", { models: [{ ...model, file: " " }] }, "models"],
  ["a body with no height", { body: { ...body, height: 0 } }, "body"],
  ["a standoff above its top", { models: [], body: { ...body, standoff: 3e6 } }, "body"],
  ["a color that isn't one", { body: { ...body, color: "blue-ish" } }, "body"],
  ["a value of the wrong kind", { models: [{ ...model, offset: "here" }] }, undefined],
]) {
  const r = step("set", front.id, { changes });
  check(`${name} is refused`, r.ok === false && !!r.error && r.at === at, r);
}
check("nothing of what is refused is kept", save() === before);
check("a footprint that isn't there", step("get", "00000000-0000-0000-0000-000000000000").ok === false && !!scene("00000000-0000-0000-0000-000000000000").error);

const undo = set.ops?.map((o) => ({ kind: "modify", kiid: o.kiid, state: o.before }));
const undone = J(core.collabApply(board, JSON.stringify(undo), true));
check("undone", undone.ok && save() === saved && same(step("get", front.id), was), undone.error);

// ---- The footprint alone
const alone = scene(front.id);
check("alone, on a piece of board", alone.footprints?.length === 1 && alone.footprints[0].id && alone.parts.some((p) => p.kind === "board") && alone.footprints[0].models.length === was.models.filter((m) => m.show).length, { error: alone.error, footprints: alone.footprints });
const [, , w, h] = alone.footprints?.[0].box ?? [];
check("the whole of it fits the scene's size", alone.size?.[0] >= w && alone.size[1] >= h, { size: alone.size, w, h });
const other = scene(front.id, { models: [model, { ...model, file: "" }], body });
check("with the models and body it is given", other.footprints?.[0].models.length === 1 && other.footprints[0].models[0].opacity === 0.5 && other.parts.some((p) => p.kind === "body"), { error: other.error, models: other.footprints?.[0].models });
check("the board keeps its own", save() === saved);
const turned = scene(back.id);
check("one of the back is shown front up", turned.footprints?.[0].back === false && turned.parts.filter((p) => p.kind === "silk" || p.kind === "finish").some((p) => p.z[1] > 0), { error: turned.error, footprint: turned.footprints?.[0] });

console.error(failed ? `${failed} failed` : "all ok");
process.exit(failed ? 1 : 0);
