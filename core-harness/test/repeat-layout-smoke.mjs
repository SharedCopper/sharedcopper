// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of Repeat Layout (core-harness/src/layout_channels.cpp, pcbnew's Repeat Layout and linked layouts)
// under Node, on KiCad's vme-wren demo: 16 output channels of 11 parts each. What KiCad's own test of the tool checks
// (qa/tests/pcbnew/test_multichannel.cpp RepeatFromSelection), and what is ours: the choices, undo, and a second copy.
//
//   [OUT=report.json] node repeat-layout-smoke.mjs <kicad-web-core.mjs> <kicad demos folder>

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [modulePath, demos] = process.argv.slice(2);
const { default: create } = await import(pathToFileURL(modulePath).href);
const core = await create();
const cfg = "/home/web_user/.config/kicad";
for (const dir of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(dir);
  core.FS.writeFile(`${dir}/kicad_advanced`, "MaximumThreads=4\n");
  core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
}
core.init("{}");

const J = JSON.parse;
const S = JSON.stringify;
const same = (a, b) => S(a) === S(b);
const out = { checks: [], ms: {} };
const check = (name, ok, extra) => {
  out.checks.push({ name, detail: ok ? undefined : extra, ok: !!ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : " " + S(extra)?.slice(0, 1500)}`);
};
const timed = (what, fn) => {
  const t = performance.now();
  const r = fn();
  out.ms[what] = Math.round(performance.now() - t);
  return r;
};

const file = (n) => readFileSync(join(demos, "vme-wren", n));
const load = () => core.loadBoard(new Uint8Array(file("vme-wren.kicad_pcb")), new Uint8Array(file("vme-wren.kicad_pro")));
const list = (h, cls) => J(core.listItems(h, cls, 0));
const info = (h, kiid) => J(core.itemInfo(h, kiid));
const state = (h, kiid) => core.collabStateOf(h, kiid);
const repeat = (h, opts) => J(core.editRepeatLayout(h, S(opts)));
/** Take @a ops back, as the page does. */
const undo = (h, ops) =>
  J(core.collabApply(h, S([...ops].reverse().map((o) => (o.kind === "add" ? { kind: "remove", kiid: o.kiid } : { kind: o.kind === "remove" ? "add" : "modify", kiid: o.kiid, type: o.type, state: o.before, parent: o.parent }))), false));
/** Every item of the board as others get it. */
const all = (h) => Object.fromEntries(list(h, "*").map((i) => [i.kiid, state(h, i.kiid)]));
const differs = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]);

const h = load();
const SHEET = "/io_drivers_pp/bank0/out01/";
// Which sheet a footprint is on, and its symbol's own id, which a repeated sheet's parts share: from the file
const origin = new Map();
for (const block of file("vme-wren.kicad_pcb").toString().split(/\r?\n\t\(footprint /).slice(1)) {
  const at = (re) => re.exec(block)?.[1];
  origin.set(at(/\n\t\t\(uuid "([^"]+)"\)/), { sheet: at(/\n\t\t\(sheetname "([^"]*)"\)/), own: at(/\n\t\t\(path "[^"]*\/([^"/]+)"\)/) });
}
const own = (kiid) => origin.get(kiid)?.own;
const fps = list(h, "FOOTPRINT");
const sheets = new Map();
for (const fp of fps) {
  const s = origin.get(fp.kiid)?.sheet;
  sheets.set(s, [...(sheets.get(s) ?? []), fp.kiid]);
}
const chosen = sheets.get(SHEET) ?? [];
check("the demo has the channel", chosen.length === 11, { n: chosen.length, sheets: [...sheets.keys()].slice(0, 20) });
const start = timed("states", () => all(h));

// ---- What repeats
{
  const r = J(core.repeatingParts(h, S({ kiids: [chosen[0]], largest: true })));
  check("one part grows to its whole sheet", r.ok && same([...r.kiids].sort(), [...chosen].sort()), r);
  const step = J(core.repeatingParts(h, S({ kiids: [chosen[0]] })));
  check("or by one step", step.ok && step.kiids.length > 1 && step.kiids.includes(chosen[0]), step);
  // (A part next to the sheet repeats as well, and then nothing does)
  const beyond = J(core.repeatingParts(h, S({ kiids: chosen, largest: true })));
  const none = J(core.repeatingParts(h, S({ kiids: beyond.kiids })));
  check("nothing larger repeats: it says so", !none.ok && /Nothing larger/.test(none.error), none);
  check("nothing selected: it says so", /Select a footprint/.test(J(core.repeatingParts(h, S({ kiids: [] }))).error), null);
}

// ---- The first answer: every channel, on
const first = timed("repeat", () => repeat(h, { kiids: chosen }));
check("the 15 others are found, and all are on", first.ok && first.from === "selection" && first.channels.length === 15 && first.channels.every((c) => c.ok && c.on && c.parts.length === 11 && !c.missing.length), { ...first, ops: undefined });
check("with the reference's parts, and the biggest as the anchor", first.parts.length === 11 && first.parts.some((p) => p.kiid === first.options.anchor), { parts: first.parts, options: first.options });
{
  const at = (k) => info(h, k);
  const anchor = at(first.options.anchor);
  let off = 0, turned = 0;
  for (const c of first.channels) {
    const twin = c.parts.find((k) => own(k) === own(first.options.anchor));
    if (!twin || at(twin).orientation !== anchor.orientation) {
      turned++;
      continue;
    }
    for (const { kiid } of first.parts) {
      const other = c.parts.find((k) => own(k) === own(kiid));
      if (at(other).x - at(twin).x !== at(kiid).x - anchor.x || at(other).y - at(twin).y !== at(kiid).y - anchor.y) off++;
    }
  }
  check("every part is where its counterpart is, seen from the anchor", off === 0 && turned < 15, { off, turned });
}
check("the channels are groups with their areas", first.created && list(h, "PCB_GROUP").filter((g) => !(g.kiid in start)).length === 16, { created: first.created });
{
  // A second copy gets the edit's ops
  const h2 = load();
  // (A few old footprints have fields without an id in the file, which each load makes up)
  const own2 = new Set(differs(start, all(h2)));
  const applied = timed("apply", () => J(core.collabApply(h2, S(first.ops.map((o) => ({ kind: o.kind, kiid: o.kiid, type: o.type, state: o.after, parent: o.parent }))), false)));
  const d = differs(all(h), all(h2)).filter((k) => !own2.has(k));
  check("another copy that gets the edit is the same", applied.ok !== false && !d.length && own2.size < 10, { applied, n: d.length, some: d.slice(0, 3).map((k) => [state(h, k), state(h2, k)]) });
  core.freeBoard(h2);
}
{
  const back = timed("undo", () => undo(h, first.ops));
  const d = differs(start, all(h));
  check("and is taken back whole", back.ok !== false && !d.length, { back, n: d.length, some: d.slice(0, 3) });
}

// ---- The choices
{
  const [a, b] = first.channels;
  const r = repeat(h, { kiids: chosen, off: first.channels.filter((c) => c !== a && c !== b).map((c) => c.id) });
  const on = r.channels.filter((c) => c.on).map((c) => c.id);
  const touched = new Set(r.ops.filter((o) => o.kind === "modify" && /FOOTPRINT/.test(o.type)).map((o) => o.kiid));
  const others = first.channels.filter((c) => c !== a && c !== b).flatMap((c) => c.parts);
  check("a channel that is off stays as it is", same(on.sort(), [a.id, b.id].sort()) && !others.some((k) => touched.has(k)), { on, others: others.filter((k) => touched.has(k)).length });
  undo(h, r.ops);

  const none = repeat(h, { kiids: chosen, off: first.channels.map((c) => c.id) });
  check("all off: nothing to do", none.ok && !none.ops.length && !none.created && none.channels.length === 15, { ops: none.ops.length });

  const other = first.parts.find((p) => p.kiid !== first.options.anchor).kiid;
  const m = repeat(h, { kiids: chosen, off: first.channels.slice(1).map((c) => c.id), options: { ...first.options, routing: false, other: false, anchor: other } });
  check("without routing no track comes along, and the anchor is the one chosen", m.options.anchor === other && !m.ops.some((o) => /TRACK|VIA|ARC/.test(o.type)), { options: m.options, types: [...new Set(m.ops.map((o) => o.type))] });
  undo(h, m.ops);
  check("the board is as it was after all that", !differs(start, all(h)).length, differs(start, all(h)).slice(0, 3));
}
{
  const tracks = list(h, "PCB_TRACK")[0].kiid;
  check("without a footprint it says what to select", /Select the footprints/.test(repeat(h, { kiids: [tracks] }).error), repeat(h, { kiids: [tracks] }));
}

// ---- Linked: update the others from one, and unlink
{
  const r = repeat(h, { kiids: chosen, link: true });
  check("linked when asked to", r.link === true && r.channels.length === 15, { link: r.link });
  const menu = J(core.linkedLayouts(h, S([r.created])));
  check("the menu knows a linked channel by its group or a part", menu.linked === 1 && menu.areas === 1 && J(core.linkedLayouts(h, S([chosen[0]]))).linked === 1, menu);

  // A part moved out of the reference follows in every channel
  const moved = first.parts.find((p) => p.kiid !== first.options.anchor).kiid;
  const twins = r.channels.map((c) => c.parts.find((k) => own(k) === own(moved)));
  const before = twins.map((k) => info(h, k));
  const move = J(core.editMoveExact(h, S([moved]), S({ dx: 2e6, dy: 0 })));
  const u = timed("update", () => J(core.editUpdateLinked(h, S([chosen[0]]))));
  const after = twins.map((k) => info(h, k));
  const went = after.filter((a, i) => Math.hypot(a.x - before[i].x, a.y - before[i].y) === 2e6).length;
  check("Update Linked Layouts moves its counterparts too", move.ok && u.ok && u.updated > 0 && went === u.updated, { ok: u.ok, error: u.error, updated: u.updated, skipped: u.skipped, went });
  undo(h, u.ops);
  undo(h, move.ops);

  const again = repeat(h, { kiids: [r.created] });
  check("repeating from the group goes by its area, with what was chosen before", again.from === "area" && again.link && again.name && again.channels.filter((c) => c.linked).length === 15, { ...again, ops: undefined, channels: again.channels?.slice(0, 2) });
  undo(h, again.ops);

  const un = J(core.editUnlinkLayouts(h, S([r.created])));
  check("Unlink Layout takes one out", un.ok && un.ops.length === 1 && J(core.linkedLayouts(h, S([r.created]))).linked === 0 && J(core.linkedLayouts(h, S([r.channels[0].parts[0]]))).linked === 1, { un: un.ops?.length });
  check("which then can't update the others", /Select a linked layout/.test(J(core.editUpdateLinked(h, S([r.created]))).error), null);
  undo(h, un.ops);
  undo(h, r.ops);
  check("and all of it is undone", !differs(start, all(h)).length, differs(start, all(h)).slice(0, 3));
}

// ---- A channel that lacks an outer part
{
  const r0 = repeat(h, { kiids: chosen, options: { ...first.options, anchor: null }, off: first.channels.map((c) => c.id) });
  let lacking = null, gone = null;
  for (const part of r0.channels[3].parts) {
    const del = J(core.editDelete(h, S([part])));
    const strict = repeat(h, { kiids: chosen, off: r0.channels.map((c) => c.id) });
    const loose = repeat(h, { kiids: chosen, loose: true, off: r0.channels.map((c) => c.id) });
    if (strict.ops.length) undo(h, strict.ops);
    if (loose.ops.length) undo(h, loose.ops);
    undo(h, del.ops);
    if (strict.channels.length === 14 && loose.channels.length === 15) {
      lacking = loose.channels.find((c) => c.missing.length);
      gone = part;
      break;
    }
  }
  check("one without an outer part is found when asked for, and says what it lacks", lacking && lacking.missing.length === 1, { lacking, gone });
}

const n = out.checks.filter((c) => c.ok).length;
console.error(`${n}/${out.checks.length} checks passed`);
console.error(S(out.ms));
if (process.env.OUT) writeFileSync(process.env.OUT, S(out, null, 1));
process.exit(n === out.checks.length ? 0 : 1);
