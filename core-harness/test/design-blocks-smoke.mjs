// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of design blocks (core-harness/src/design_blocks.cpp, sch_design_blocks.cpp, pcb_design_blocks.cpp)
// under Node: a selection, a sheet and part of a board saved as blocks in a library of the project's, drawn, and placed
// (as loose items, as a linked group, as a sheet of its own), each placement shared through a server copy; the copies
// must save the same files after every step, and what they save must load again. A block's layout is given back to a
// group of its own, by hand and by Update PCB from Schematic.
//
//   node design-blocks-smoke.mjs <kicad-web-core.mjs> <project dir> <root.kicad_sch>

import { readFileSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const [modulePath, projectDir, root] = process.argv.slice(2);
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

const J = JSON.parse;
const files = {};
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(kicad_sch|kicad_pro|kicad_sym)$|^sym-lib-table$/.test(name)) files[relative(projectDir, p).split("\\").join("/")] = readFileSync(p);
  }
})(projectDir);

const checks = [];
const check = (name, ok, extra) => {
  checks.push({ name, ok: !!ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(extra ?? {}).slice(0, 900)}`}`);
};
const S = core.schLoad(files, root), A = core.schLoad(files, root), B = core.schLoad(files, root);
const view = core.schViewerCreate(A, 1200, 900);
const sheets = J(core.schSheets(A));
core.schViewerShowSheet(view, sheets[0].path);

const save = (h) => core.schCollabSave(h);
const sha = (text) => createHash("sha256").update(text).digest("hex").slice(0, 12);
const has = (h, k) => core.schCollabStateOf(h, k) !== "null";
const apply = (h, ops, capture = false) => J(core.schCollabApply(h, JSON.stringify(ops), capture));
/** An edit made on A, through the server (server/src/session.ts plan()), to everyone. */
function share(name, r) {
  check(`${name}: ok`, r.ok !== false && Array.isArray(r.ops), r);
  if (!r.ops) return r;
  const files = (o) => (o.files ? { files: o.files } : {});
  const s = apply(S, r.ops.map((o) => (o.kind === "remove" ? { kind: o.kind, kiid: o.kiid } : { kind: o.kind, kiid: o.kiid, parent: o.parent, state: o.after, ...files(o) })), true);
  check(`${name}: server accepts`, s.ok, s);
  if (!s.ok) return r;
  for (const h of [B, A]) {
    const ops = s.ops.flatMap((o) =>
      o.kind === "remove" ? (has(h, o.kiid) ? [{ kind: "remove", kiid: o.kiid }] : []) : [{ kind: has(h, o.kiid) ? "modify" : "add", kiid: o.kiid, parent: o.parent, state: o.after, ...files(o) }],
    );
    check(`${name}: ${h === A ? "the author" : "the other"} takes it`, apply(h, ops).ok);
  }
  const saved = [S, A, B].map(save);
  check(`${name}: converge`, new Set(saved).size === 1, saved.map(sha));
  return r;
}
const inverse = (r) => ({
  ok: true,
  ops: apply(A, [...r.ops].reverse().map((o) =>
    o.kind === "add" ? { kind: "remove", kiid: o.kiid }
    : o.kind === "remove" ? { kind: "add", kiid: o.kiid, parent: o.parent, state: o.before }
    : { kind: "modify", kiid: o.kiid, state: o.before }), true).ops,
});
const items = (h, file = root) => J(core.schListItems(h, file, 0));
const symbols = (h, file = root) => items(h, file).filter((i) => i.class === "SCH_SYMBOL" && !i.power);
/** The links of the groups in a file as KiCad saves them. */
const links = (text) => [...text.matchAll(/\(group "([^"]*)"[^]*?\(lib_id "([^"]*)"\)/g)].map(([, name, id]) => [name, id]);

// ---- The library: a table row and block files among the project's files, as the page puts them there
const dir = core.schProjectDir(A);
const LIB = "libs/Blocks.kicad_blocks";
const put = (path, text) => {
  core.FS.mkdirTree(dirname(`${dir}/${path}`));
  core.FS.writeFile(`${dir}/${path}`, text);
  core.libFilesChanged();
};
const { row } = J(core.libTableRowFor("block", `\${KIPRJMOD}/${LIB}`));
put("design-block-lib-table", J(core.libTableWrite("block", JSON.stringify([row]))).text);
const info = (name, more = {}) => J(core.designBlockMeta(JSON.stringify({ name, description: "", keywords: "", fields: [], ...more })));
const putBlock = (name, ext, text, more) => {
  put(`${LIB}/${name}.kicad_block/${name}.${ext}`, text);
  put(`${LIB}/${name}.kicad_block/${name}.json`, info(name, more).text);
};
const catalog = () => J(core.libDesignBlockCatalog(A)).libs[0];
const ref = (name, more = {}) => JSON.stringify({ lib: "Blocks", name, ...more });

check("a block needs a name", !info("").ok && !!info("").error, info(""));
check("a name that leaves the library is refused", !info("../x").ok && !info("a:b").ok, [info("../x"), info("a:b")]);

// ---- A selection saved, listed, and drawn
const taken = symbols(A).slice(0, 2);
const wire = items(A).find((i) => i.class === "SCH_LINE");
const made = J(core.schBlockText(A, JSON.stringify([...taken, wire].map((i) => i.kiid))));
check("a selection's sheet", made.ok && made.text.startsWith("(kicad_sch") && taken.every((s) => made.text.includes(s.kiid)), made);
putBlock("Filter", "kicad_sch", made.text, { description: "an input filter", keywords: "power emi", fields: [["Vout", "5V"], ["Class", "B"]] });
check("it is listed, with what it says about itself", JSON.stringify(catalog().blocks) === JSON.stringify([["Filter", "an input filter", "power emi", true, false, { Vout: "5V", Class: "B" }]]), catalog());
const before = save(A);
const drawn = J(core.schBlockPreview(A, ref("Filter")));
check("it draws", drawn.ok && /<svg\b/.test(drawn.svg) && drawn.symbols === 2 && drawn.bbox[2] > 0 && drawn.bbox[3] > 0, { ...drawn, svg: drawn.svg?.length });
check("drawing a block changes nothing in the project", save(A) === before);
{
  const none = J(core.schBlockPreview(A, ref("Nothing")));
  const out = J(core.schBlockPreview(A, ref("../../x")));
  const lib = J(core.schBlockPlace(A, JSON.stringify({ lib: "None", name: "Filter" }), 0, 0));
  check("what isn't there is refused, in words", !none.ok && !!none.error && !out.ok && !lib.ok && !!lib.error, { none, out, lib });
}

// ---- Placed as items: a drag that follows the pointer to the drop
/** Place it as @a more says, and drop it. */
const place = (name, block, more, x, y) => {
  const n = new Set(items(A).map((i) => i.kiid));
  const r = J(core.schBlockPlace(A, ref(block, more), x, y));
  check(`${name}: follows the pointer`, r.ok !== false, r);
  core.schMoveTo(A, x + 2540000, y + 2540000, true);
  const e = share(name, J(core.schMoveEnd(A)));
  return { e, added: symbols(A).filter((s) => !n.has(s.kiid)) };
};
const refs = (list) => list.map((s) => s.ref).sort();
const right = Math.max(...items(A).map((i) => i.bbox[0] + i.bbox[2])) + 20e6;
{
  const { e, added } = place("loose", "Filter", { group: false }, right, 50e6);
  check("loose: its symbols, as items of their own", added.length === 2 && !added.some((s) => taken.some((t) => t.kiid === s.kiid)) && !e.ops.some((o) => o.type === "SCH_GROUP"), e.ops?.map((o) => `${o.kind} ${o.type}`));
  const all = refs(symbols(A));
  check("loose: annotated, no reference twice", new Set(all).size === all.length && all.every((r) => /\d$/.test(r)), all);
  share("undo it", inverse(e));
  check("undo it: gone", symbols(B).length === symbols(S).length && !added.some((s) => has(A, s.kiid)));
}
let group;
{
  const { e, added } = place("a group", "Filter", { group: true, keepAnnotations: true }, right, 50e6);
  group = e.ops?.find((o) => o.type === "SCH_GROUP")?.kiid;
  check("a group: linked to the block", JSON.stringify(links(J(save(B))[root])) === JSON.stringify([["Filter", "Blocks:Filter"]]), links(J(save(B))[root]));
  check("a group: it keeps its references when asked", JSON.stringify(refs(added)) === JSON.stringify(refs(taken)), refs(added));
  const again = J(core.schBlockText(A, JSON.stringify([group])));
  check("a group: saved again, it knows its block", again.ok && again.block?.lib === "Blocks" && again.block.name === "Filter" && !/\(group /.test(again.text), { ...again, text: again.text?.length });
  const second = place("a second one", "Filter", { group: true }, right, 100e6);
  check("a second one: nothing shared with the first", second.added.length === 2 && links(J(save(S))[root]).length === 2, links(J(save(S))[root]));
}
{
  // Save as Design Block on loose items makes the linked group
  const [a, b] = symbols(A).filter((s) => !taken.some((t) => t.kiid === s.kiid)).slice(-2);
  const loose = share("ungroup", J(core.schEditGroup(A, "ungroup", JSON.stringify([items(A).filter((i) => i.class === "SCH_GROUP").at(-1).kiid]), "")));
  const linked = share("link", J(core.schEditGroup(A, "block", JSON.stringify([a.kiid, b.kiid]), "Blocks:Filter")));
  check("link: a new group with the link", loose.ops.length && linked.kiids?.length === 1 && links(J(save(B))[root]).length === 2, links(J(save(B))[root]));
}

// ---- A whole sheet, and a block as a sheet of its own
{
  const nested = J(core.schBlockText(A, "[]"));
  check("a sheet with sheets in it is refused", !nested.ok && !!nested.error, nested);
  const child = sheets.find((s) => s.path !== sheets[0].path);
  core.schViewerShowSheet(view, child.path);
  const whole = J(core.schBlockText(A, "[]"));
  check("a whole sheet", whole.ok && !!whole.name && symbols(A, child.file).every((s) => whole.text.includes(s.kiid)), { ...whole, text: whole.text?.length });
  core.schViewerShowSheet(view, sheets[0].path);
  putBlock("Whole", "kicad_sch", whole.text, { fields: [["Vout", "5V"]] });

  core.schDrawTool(A, "sheet");
  core.schDrawBegin(A, right, 150e6, true, "null");
  core.schDrawMotion(A, right + 50e6, 180e6, true);
  const click = J(core.schDrawClick(A, right + 50e6, 180e6, true, false));
  check("a sheet: the dialog's turn", click.needProps && !!click.defaults, click);
  const n = J(core.schSheets(A)).length;
  const props = { name: "Amplifier", file: "Whole.kicad_sch", page: "", block: { lib: "Blocks", name: "Whole", group: false } };
  const placed = share("a sheet", J(core.schDrawSheetPlace(A, JSON.stringify(props))));
  const text = J(save(B));
  check("a sheet: a file of its own, with the block's items", J(core.schSheets(B)).length === n + 1 && symbols(B, "Whole.kicad_sch").length === symbols(A, child.file).length, Object.keys(text));
  check("a sheet: the block's fields", /\(property\s+"Vout" "5V"/.test(text[root]));
  const all = J(core.schSheets(A)).flatMap((s) => symbols(A, s.file)).filter((s, i, a) => a.findIndex((t) => t.kiid === s.kiid) === i);
  check("a sheet: nothing shared with the sheet it came from", all.length === new Set(all.map((s) => s.kiid)).size && !symbols(A, "Whole.kicad_sch").some((s) => whole.text.includes(s.kiid)));
  share("undo the sheet", inverse(placed));
  check("undo the sheet: gone", J(core.schSheets(B)).length === n);
}

// ---- What was saved loads again, and saves the same
{
  const enc = new TextEncoder();
  const again = core.schLoad({ ...files, ...Object.fromEntries(Object.entries(J(save(A))).map(([p, t]) => [p, enc.encode(t)])) }, root);
  check("saved, loaded, and saved: the same", J(save(again))[root] === J(save(A))[root] && links(J(save(again))[root]).length === 2);
}

// ---- A layout
{
  const pcb = join(projectDir, root.replace(/\.kicad_sch$/, ".kicad_pcb"));
  const loadBoard = () => core.loadBoard(readFileSync(pcb), null);
  const [SB, AB, BB] = [loadBoard(), loadBoard(), loadBoard()];
  core.viewerCreate(AB, 1000, 800);
  const list = (cls) => J(core.listItems(AB, cls, 0));
  const saved = (h) => sha(core.collabSave(h));
  const shareBoard = (name, r) => {
    check(`${name}: ok`, r.ok && !!r.ops, r);
    if (!r.ops) return;
    const s = J(core.collabApply(SB, JSON.stringify(r.ops.map((o) => ({ kind: o.kind, kiid: o.kiid, state: o.after }))), true));
    check(`${name}: server accepts`, s.ok, s);
    for (const h of [BB, AB]) J(core.collabApply(h, JSON.stringify(s.ops.map((o) => ({ kind: o.kind !== "remove" && core.collabStateOf(h, o.kiid) !== "null" ? "modify" : o.kind, kiid: o.kiid, state: o.after }))), false));
    const h = [SB, AB, BB].map(saved);
    check(`${name}: converge`, new Set(h).size === 1, h);
  };
  const [f1, f2] = list("FOOTPRINT");
  const track = list("PCB_TRACK")[0];
  const chosen = [f1, f2, track].filter(Boolean).map((i) => i.kiid);
  const part = J(core.boardBlockText(AB, JSON.stringify(chosen)));
  check("part of a board", part.ok && part.text.startsWith("(kicad_pcb") && part.count === chosen.length, { ...part, text: part.text?.length });
  putBlock("Filter", "kicad_pcb", part.text, { description: "an input filter" });
  check("the block has both now", catalog().blocks.find((b) => b[0] === "Filter")?.slice(3, 5).join() === "true,true", catalog());
  const p = J(core.boardBlockPreview(A, ref("Filter")));
  check("a layout draws", p.ok && p.footprints === 2 && p.copperLayers >= 1 && p.bbox[2] > 0 && Object.values(p.layers).some((l) => l.length), { ...p, layers: Object.keys(p.layers ?? {}) });
  const whole = J(core.boardBlockText(AB, "[]"));
  check("a whole board", whole.ok && whole.text.length > part.text.length, { ...whole, text: whole.text?.length });

  const held = saved(AB);
  const n = list("FOOTPRINT").length;
  const had = new Set(["FOOTPRINT", "PCB_TRACK"].flatMap(list).map((i) => i.kiid));
  let d = J(core.editBlockDrag(AB, A, ref("Filter", { group: true }), 10e6, 10e6));
  check("a layout: on the board, held", d.ok && d.kiids?.length === 1 && list("FOOTPRINT").length === n + 2, d);
  core.editDragCancel(AB);
  check("a layout: Esc takes it away (board as before)", saved(AB) === held && list("FOOTPRINT").length === n);
  d = J(core.editBlockDrag(AB, A, ref("Filter", { group: true }), 10e6, 10e6));
  core.editDragMove(AB, 1e6, 2e6);
  shareBoard("a layout", J(core.editDragEnd(AB)));
  const g = J(core.itemInfo(AB, d.kiids?.[0] ?? ""));
  const text = Buffer.from(core.collabSave(BB)).toString("utf8");
  check("a layout: a group linked to the block", g?.class === "PCB_GROUP" && g.members === chosen.length && links(text).some(([, id]) => id === "Blocks:Filter"), { g, links: links(text) });
  const again = J(core.boardBlockText(AB, JSON.stringify([d.kiids?.[0]])));
  check("a layout: saved again, it knows its block", again.ok && again.block?.name === "Filter", { ...again, text: again.text?.length });
  const fresh = list("FOOTPRINT").filter((f) => ![f1.kiid, f2.kiid].includes(f.kiid));
  check("a layout: no footprint twice", fresh.length === n && new Set(list("FOOTPRINT").map((f) => f.kiid)).size === n + 2);

  // ---- The group's own layout again (Apply Design Block Layout), after a part was moved and the track deleted
  const at = (h, k) => J(core.itemInfo(h, k));
  const apart = (h, [a, b]) => [at(h, b).x - at(h, a).x, at(h, b).y - at(h, a).y, at(h, b).orientation - at(h, a).orientation];
  const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 10);
  {
    const group = d.kiids[0];
    const copies = list("FOOTPRINT").filter((f) => !had.has(f.kiid)).map((f) => f.kiid);
    const tracks = () => list("PCB_TRACK").filter((t) => !had.has(t.kiid));
    const was = apart(AB, copies);
    const drawn = tracks().length;
    check("apply: what it starts from", copies.length === 2 && drawn === (track ? 1 : 0), { copies, drawn });
    shareBoard("a part moved away", J(core.editMoveExact(AB, JSON.stringify([copies[1]]), JSON.stringify({ dx: 3e6, dy: -2e6, rotation: 90 }))));
    if (drawn) shareBoard("its track deleted", J(core.editDelete(AB, JSON.stringify(tracks().map((t) => t.kiid)))));
    check("apply: the layout is spoiled", !near(apart(AB, copies), was) && !tracks().length, apart(AB, copies));

    shareBoard("a part locked", J(core.editLock(AB, JSON.stringify([copies[1]]), "lock")));
    const spoiled = saved(AB);
    const locked = J(core.editApplyBlockLayout(AB, A, JSON.stringify([group])));
    check("apply: refused with a part locked, in words, and the board stays", !locked.ok && /locked/.test(locked.error) && saved(AB) === spoiled, locked);
    shareBoard("a part unlocked", J(core.editLock(AB, JSON.stringify([copies[1]]), "unlock")));

    const applied = J(core.editApplyBlockLayout(AB, A, JSON.stringify([group])));
    shareBoard("apply", applied);
    check("apply: the parts are where the block has them", near(apart(BB, copies), was), { was, now: apart(BB, copies) });
    check("apply: the same parts and the group, its track back in it", list("FOOTPRINT").length === n + 2 && tracks().length === drawn && at(BB, group).members === chosen.length && at(BB, group).block === "Blocks:Filter" && applied.kiids?.[0] === group,
      { applied: applied.ops?.map((o) => `${o.kind} ${o.type}`), info: at(BB, group), tracks: tracks().length });

    // A group the block doesn't match, and one of no block
    const others = list("FOOTPRINT").filter((f) => !chosen.includes(f.kiid) && !copies.includes(f.kiid)).slice(0, 5).map((f) => f.kiid);
    const odd = J(core.editGroup(AB, "block", JSON.stringify(others.slice(0, 3)), "Blocks:Filter"));
    shareBoard("a group of other parts", odd);
    const plain = J(core.editGroup(AB, "group", JSON.stringify(others.slice(3)), "Plain"));
    shareBoard("a plain group", plain);
    const stays = saved(AB);
    const mismatch = J(core.editApplyBlockLayout(AB, A, JSON.stringify(odd.kiids)));
    const unlinked = J(core.editApplyBlockLayout(AB, A, JSON.stringify(plain.kiids)));
    check("apply: refused where the parts don't match, in words", !mismatch.ok && mismatch.error?.length > 20 && !/\n/.test(mismatch.error), mismatch);
    check("apply: refused for a group of no block", !unlinked.ok && /design block/.test(unlinked.error), unlinked);
    check("apply: refused leaves the board as it was", saved(AB) === stays);
    const some = J(core.editApplyBlockLayout(AB, A, JSON.stringify([odd.kiids[0], group])));
    check("apply: on several, it says which didn't work", some.ok && /Couldn't apply/.test(some.notice ?? ""), { ok: some.ok, notice: some.notice, error: some.error });
    shareBoard("apply on several", some);
  }

  // Loose, on a board that hasn't its nets
  const e = J(core.editBlockDrag(AB, A, ref("Filter", { group: false }), 60e6, 60e6));
  check("a loose layout: its items", e.ok && e.kiids?.length === chosen.length, e);
  shareBoard("a loose layout", J(core.editDragEnd(AB)));

  // ---- Update PCB from Schematic: a schematic's linked group on the board, with the block's layout
  {
    const P = core.schLoad(files, root), PB = loadBoard();
    core.schViewerCreate(P, 1000, 800);
    core.viewerCreate(PB, 1000, 800);
    const home = core.schProjectDir(P);
    const fps = J(core.listItems(PB, "FOOTPRINT", 0));
    const pair = symbols(P).filter((s) => fps.some((f) => f.ref === s.ref)).slice(0, 2);
    const parts = pair.map((s) => fps.find((f) => f.ref === s.ref).kiid);
    const layout = J(core.boardBlockText(PB, JSON.stringify(parts)));
    const sheet = J(core.schBlockText(P, JSON.stringify(pair.map((s) => s.kiid))));
    const was = apart(PB, parts);
    const base = `${LIB}/Pair.kicad_block`;
    for (const [path, text] of [["design-block-lib-table", J(core.libTableWrite("block", JSON.stringify([row]))).text], [`${base}/Pair.kicad_sch`, sheet.text], [`${base}/Pair.kicad_pcb`, layout.text], [`${base}/Pair.json`, info("Pair").text]]) {
      core.FS.mkdirTree(dirname(`${home}/${path}`));
      core.FS.writeFile(`${home}/${path}`, text);
    }
    core.libFilesChanged();
    const linked = J(core.schEditGroup(P, "block", JSON.stringify(pair.map((s) => s.kiid)), "Blocks:Pair"));
    core.editMoveExact(PB, JSON.stringify([parts[1]]), JSON.stringify({ dx: 4e6, dy: 5e6 }));
    const spoiled = apart(PB, parts);
    check("update: a linked group on the sheet, its parts moved on the board", pair.length === 2 && layout.ok && sheet.ok && linked.kiids?.length === 1 && !near(spoiled, was), { pair, layout: layout.error, sheet: sheet.error, linked });
    const update = (o, dry) => J(core.projectUpdatePcb(PB, P, "/none", JSON.stringify({ replaceFootprints: false, updateFields: false, ...o }), dry));
    const groups = () => J(core.listItems(PB, "PCB_GROUP", 0)).map((i) => at(PB, i.kiid)).filter((i) => i.block === "Blocks:Pair");
    const before = saved(PB);
    const dry = update({ transferGroups: true, applyBlockLayouts: true }, true);
    check("update: the preview changes nothing", dry.ok && saved(PB) === before, dry.error);
    const r = update({ transferGroups: true, applyBlockLayouts: true }, false);
    check("update: the group, linked, with the block's layout", r.ok && groups().length === 1 && near(apart(PB, parts), was) && r.report.some((l) => /Applied the layout of design block 'Blocks:Pair'/.test(l.text)),
      { groups: groups(), was, now: apart(PB, parts), report: r.report?.filter((l) => /block|group/i.test(l.text)), error: r.error });
    const s = J(core.collabApply(loadBoard(), JSON.stringify([]), true));
    check("update: one op group, the group's own op in it", s.ok && r.ops?.some((o) => o.type === "PCB_GROUP" || o.kiid === groups()[0]?.kiid), r.ops?.map((o) => `${o.kind} ${o.type}`));
    core.editMoveExact(PB, JSON.stringify([parts[1]]), JSON.stringify({ dx: 4e6, dy: 5e6 }));
    const again = update({ transferGroups: true, applyBlockLayouts: true }, false);
    check("update: a group already there keeps its layout", again.ok && groups().length === 1 && near(apart(PB, parts), spoiled), { now: apart(PB, parts), spoiled });
  }
}

const failed = checks.filter((c) => !c.ok);
console.log(JSON.stringify({ checks: checks.length, failed: failed.map((c) => c.name) }));
process.exit(failed.length ? 1 : 0);
