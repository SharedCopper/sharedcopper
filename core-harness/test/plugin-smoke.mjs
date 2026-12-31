// SPDX-License-Identifier: AGPL-3.0-or-later
// A plugin's commands on a board and a schematic (core-harness/src/plugin_request.cpp) under Node, with the messages that
// plugins are written with (plugins/api/src/messages: `bun run messages` in plugins/):
//   reads      documents, items, nets, the title block, text sizes; the reads change nothing
//   writes     create, update, and delete, each one op group, which another copy takes and an undo takes back
//   commits    the document stays as it is until the commit ends; reads within it see it; somebody else's edits meanwhile
//              (one of them deletes what the commit changed); a dropped commit; what a wrong EndCommit is told
//   review     edits that are held: seen by the plugin, dropped in part, taken as one
//   refusals   while something is moved, a plugin that may only read, commands that aren't for plugins, another project, what isn't a request
//   selection  asked, added to, and cleared, as the page has it
//   findings   what a plugin found, in the rules checker's report: replaced, excluded, gone with the next run, kept by a
//              server's report; and KiCad's own command for one
//
//   node plugin-smoke.mjs <kicad-web-core.mjs> <board.kicad_pcb> <schematic project dir> <root.kicad_sch>

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { create as make, fromBinary, toBinary } from "../../plugins/node_modules/@bufbuild/protobuf/dist/esm/index.js";
import { anyIs, anyPack, anyUnpack } from "../../plugins/node_modules/@bufbuild/protobuf/dist/esm/wkt/index.js";
import * as boardCommands from "../../plugins/api/src/messages/board/board_commands_pb.js";
import * as boardTypes from "../../plugins/api/src/messages/board/board_types_pb.js";
import * as base from "../../plugins/api/src/messages/common/commands/base_commands_pb.js";
import * as editor from "../../plugins/api/src/messages/common/commands/editor_commands_pb.js";
import * as projectCommands from "../../plugins/api/src/messages/common/commands/project_commands_pb.js";
import { ApiRequestSchema, ApiResponseSchema, ApiStatusCode } from "../../plugins/api/src/messages/common/envelope_pb.js";
import * as projectSettings from "../../plugins/api/src/messages/common/types/project_settings_pb.js";
import * as types from "../../plugins/api/src/messages/common/types/base_types_pb.js";
import { KiCadObjectType } from "../../plugins/api/src/messages/common/types/enums_pb.js";
import * as schCommands from "../../plugins/api/src/messages/schematic/schematic_commands_pb.js";
import * as schTypes from "../../plugins/api/src/messages/schematic/schematic_types_pb.js";

const [modulePath, boardPath, projectDir, root] = process.argv.slice(2);
if (!root) {
  console.error("usage: node plugin-smoke.mjs <kicad-web-core.mjs> <board.kicad_pcb> <schematic project dir> <root.kicad_sch>");
  process.exit(2);
}
const { default: start } = await import(pathToFileURL(modulePath).href);
const core = await start();
const cfg = "/home/web_user/.config/kicad";
for (const dir of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(dir);
  core.FS.writeFile(`${dir}/kicad_advanced`, "MaximumThreads=8\n");
  core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
  core.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
}
core.init("{}");

const J = JSON.parse;
/** A message with something of it replaced (create() takes what is a message already as it is). */
const plain = ({ $typeName: _, ...value }) => value;
let failed = 0;
const check = (name, ok, extra) => {
  if (!ok) failed++;
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(extra ?? {}, (_, v) => (typeof v === "bigint" ? String(v) : v)).slice(0, 1200)}`}`);
  return !!ok;
};

/** One request: what KiCad answers, and what the core tells the page. */
function ask(run, schema, value, { answer, write = true, client = "test", selection = [], ...more } = {}) {
  const request = make(ApiRequestSchema, { message: anyPack(schema, make(schema, value)) });
  const r = run(toBinary(ApiRequestSchema, request), JSON.stringify({ write, client, selection, ...more }));
  const response = fromBinary(ApiResponseSchema, r.response);
  return {
    status: response.status?.status,
    error: response.status?.errorMessage,
    message: answer && response.message && anyIs(response.message, answer) ? anyUnpack(response.message, answer) : undefined,
    ...J(r.result),
  };
}
const OK = ApiStatusCode.AS_OK;
const UNHANDLED = ApiStatusCode.AS_UNHANDLED;
const BAD = ApiStatusCode.AS_BAD_REQUEST;
const { CMA_COMMIT, CMA_DROP } = editor.CommitAction;

/** What a document of either kind has to do. */
function kind({ name, copies, run, take, save, apply, stateOf, documentType, header, itemType, itemSchema, make: item, changed, read, checker }) {
  const [S, A, B] = copies;
  const on = (h) => (schema, value, o) => ask((bytes, json) => run(h, bytes, json), schema, value, o);
  const a = on(A);
  const saves = () => copies.map(save);
  const has = (h, k) => stateOf(h, k) !== "null";
  const planned = (h, ops) =>
    ops.flatMap((o) => (o.kind === "remove" ? (has(h, o.kiid) ? [{ kind: "remove", kiid: o.kiid }] : []) : [{ kind: has(h, o.kiid) ? "modify" : "add", kiid: o.kiid, parent: o.parent, state: o.after }]));
  const inverse = (ops) =>
    [...ops].reverse().map((o) => (o.kind === "add" ? { kind: "remove", kiid: o.kiid } : { kind: o.kind === "remove" ? "add" : "modify", kiid: o.kiid, parent: o.parent, state: o.before }));
  /** To everyone: through the server, as a page's edit goes. */
  const share = (what, ops) => {
    const s = J(apply(S, JSON.stringify(planned(S, ops)), true));
    check(`${name}: ${what}: the server takes it`, s.ok, s);
    for (const h of [A, B]) check(`${name}: ${what}: ${h === A ? "the author" : "the other"} takes the server's`, J(apply(h, JSON.stringify(planned(h, s.ops)), false)).ok);
    const all = saves();
    check(`${name}: ${what}: all copies are the same`, new Set(all).size === 1);
    return all[0];
  };
  const pack = (value) => anyPack(itemSchema, make(itemSchema, plain(value)));
  const unpack = (any) => anyUnpack(any, itemSchema);
  const getAll = (o) => a(editor.GetItemsSchema, { header, types: [itemType] }, { answer: editor.GetItemsResponseSchema, ...o }).message?.items.map(unpack) ?? [];
  const byId = (ids, o) => a(editor.GetItemsByIdSchema, { header, items: ids.map((value) => ({ value })) }, { answer: editor.GetItemsResponseSchema, ...o });
  const createItems = (items, o) => a(editor.CreateItemsSchema, { header, items: items.map(pack) }, { answer: editor.CreateItemsResponseSchema, ...o });
  const update = (items, o) => a(editor.UpdateItemsSchema, { header, items: items.map(pack) }, { answer: editor.UpdateItemsResponseSchema, ...o });
  const remove = (ids, o) => a(editor.DeleteItemsSchema, { header, itemIds: ids.map((value) => ({ value })) }, { answer: editor.DeleteItemsResponseSchema, ...o });
  const begin = (o) => a(editor.BeginCommitSchema, { header }, { answer: editor.BeginCommitResponseSchema, ...o });
  const end = (id, action, o) => a(editor.EndCommitSchema, { header, id, action, message: "Test" }, { answer: editor.EndCommitResponseSchema, ...o });
  const idOf = (item) => item.id.value;

  const start = saves()[0];
  check(`${name}: the copies start the same`, new Set(saves()).size === 1);

  // Reads
  let r = a(editor.GetOpenDocumentsSchema, { type: documentType }, { answer: editor.GetOpenDocumentsResponseSchema, write: false });
  check(`${name}: its document`, r.status === OK && r.message?.documents.length === 1, r);
  r = a(editor.GetOpenDocumentsSchema, { type: types.DocumentType.DOCTYPE_FOOTPRINT }, { write: false });
  check(`${name}: not another kind's`, r.status === UNHANDLED && r.unhandled, r);
  const had = getAll({ write: false }).length;
  read?.(a);
  r = a(editor.SaveDocumentToStringSchema, { document: header.document }, { answer: editor.SavedDocumentResponseSchema, write: false });
  // (As KiCad 10 writes it, whose versions are of 2025 and 2026's first months)
  const version = Number(/^\(kicad_\w+\s+\(version (\d+)\)/.exec(r.message?.contents ?? "")?.[1]);
  check(`${name}: its text, in KiCad 10's format`, r.status === OK && version > 20250000 && version < 20260700 && !r.message.contents.includes("(transform"), { ...r, message: undefined, version });
  check(`${name}: reads change nothing`, saves()[0] === start);

  // One write at a time
  r = createItems([item(1)]);
  const first = r.message?.createdItems[0]?.item && unpack(r.message.createdItems[0].item);
  check(`${name}: create`, r.status === OK && first && r.ops.length === 1 && r.ops[0].kind === "add" && r.ops[0].kiid === idOf(first), r);
  const added = r.ops;
  const one = share("create", added);
  check(`${name}: it is there`, one !== start && getAll().length === had + 1);
  r = update([changed(first, 2)]);
  check(`${name}: update`, r.status === OK && r.ops.length === 1 && r.ops[0].kind === "modify", r);
  const two = share("update", r.ops);
  share("undo of the update", J(apply(A, JSON.stringify(inverse(r.ops)), true)).ops);
  check(`${name}: undone`, saves()[0] === one && two !== one);
  r = remove([idOf(first)]);
  check(`${name}: delete`, r.status === OK && r.ops.length === 1 && r.ops[0].kind === "remove", r);
  check(`${name}: as it was`, share("delete", r.ops) === start);
  r = remove(["00000000-0000-4000-8000-000000000001"]);
  check(`${name}: deleting what isn't there is said for the item`, r.status === OK && r.ops.length === 0 && r.message?.deletedItems[0]?.status === editor.ItemDeletionStatus.IDS_NONEXISTENT, r);

  // A commit: everybody sees the document as it was until it ends
  r = begin();
  const commit = r.message?.id;
  check(`${name}: a commit begins`, r.status === OK && commit?.value, r);
  check(`${name}: only one at a time`, begin().status === BAD);
  check(`${name}: another plugin has its own`, end(commit, CMA_COMMIT, { client: "other" }).status === BAD);
  r = createItems([item(1), item(2), item(3)]);
  const made = r.message?.createdItems.map((c) => unpack(c.item)) ?? [];
  check(`${name}: created within it`, r.status === OK && made.length === 3 && r.ops.length === 0, r);
  check(`${name}: the document stays as it is`, saves()[0] === start);
  check(`${name}: a read within it has them`, getAll().length === had + 3);
  check(`${name}: and by their ids`, byId(made.map(idOf)).message?.items.length === 3);
  check(`${name}: another plugin doesn't see them`, getAll({ client: "other" }).length === had);
  check(`${name}: still as it was`, saves()[0] === start);
  r = update([changed(made[0], 5)]);
  check(`${name}: what it created can be changed`, r.status === OK && r.ops.length === 0 && r.message?.updatedItems[0]?.status?.code === editor.ItemStatusCode.ISC_OK, r);
  r = remove([idOf(made[2])]);
  check(`${name}: and deleted`, r.status === OK && r.message?.deletedItems[0]?.status === editor.ItemDeletionStatus.IDS_OK, r);
  check(`${name}: two are left`, getAll().length === had + 2 && saves()[0] === start);

  // Somebody else adds one meanwhile
  r = createItems([item(7)], { client: "somebody" });
  const others = unpack(r.message.createdItems[0].item);
  const meanwhile = share("somebody's edit meanwhile", r.ops);
  check(`${name}: a read within the commit has both`, getAll().length === had + 3);
  r = update([changed(others, 8)]);
  check(`${name}: the commit changes somebody's item`, r.status === OK && r.ops.length === 0 && saves()[0] === meanwhile, r);
  check(`${name}: a wrong id is refused`, end({ value: "00000000-0000-4000-8000-000000000001" }, CMA_COMMIT).status === BAD);
  // ... who deletes it before the commit ends
  r = remove([idOf(others)], { client: "somebody" });
  check(`${name}: somebody deletes it`, share("somebody's delete", r.ops) === start);
  r = end(commit, CMA_COMMIT);
  check(`${name}: the commit is one edit, without what is gone`, r.status === OK && r.ops.length === 2 && r.ops.every((o) => o.kind === "add") && r.gone === 1, r);
  const all = r.ops;
  share("the commit", all);
  const now = getAll();
  check(`${name}: it has the last state of each`, now.length === had + 2 && [0, 1].every((i) => now.some((n) => idOf(n) === idOf(made[i]))));
  check(`${name}: and is over`, end(commit, CMA_COMMIT).status === BAD);
  check(`${name}: one undo takes it back`, share("undo of the commit", J(apply(A, JSON.stringify(inverse(all)), true)).ops) === start);

  // Dropped
  const drop = begin().message.id;
  createItems([item(4)]);
  r = end(drop, CMA_DROP);
  check(`${name}: a dropped commit leaves nothing`, r.status === OK && r.ops.length === 0 && saves()[0] === start && getAll().length === had, r);
  begin();
  createItems([item(4)]);
  core.pluginForget("test");
  check(`${name}: nor does a plugin that is gone`, getAll().length === had && begin().status === OK);
  core.pluginForget("test");

  // While the person moves something: reads, but no writes
  r = createItems([item(1)], { moving: true });
  check(`${name}: nothing is written while something is moved`, r.status === ApiStatusCode.AS_BUSY && r.moving && r.ops.length === 0 && saves()[0] === start, r);
  check(`${name}: a read goes on`, getAll({ moving: true }).length === had);
  const waits = begin({ moving: true }).message.id;
  check(`${name}: a commit doesn't end then`, end(waits, CMA_COMMIT, { moving: true }).status === ApiStatusCode.AS_BUSY && end(waits, CMA_DROP).status === OK);

  // Edits that wait for review: all of them are kept, whether in a commit or not
  if (take) {
    const hold = { hold: true };
    r = createItems([item(1), item(2)], hold);
    const [p, q] = r.message.createdItems.map((c) => unpack(c.item));
    check(`${name}: held for review`, r.status === OK && r.held === 2 && !r.open && r.ops.length === 0 && saves()[0] === start, r);
    check(`${name}: the plugin sees them`, getAll(hold).length === had + 2);
    let id = begin(hold).message.id;
    check(`${name}: its commits are one at a time too`, begin(hold).status === BAD);
    remove([idOf(p)], hold);
    r = createItems([item(3)], hold);
    check(`${name}: a commit within it is open`, r.open && r.held === 2, r);
    r = end(id, CMA_DROP, hold);
    check(`${name}: dropping it leaves what was before`, r.status === OK && r.held === 2 && !r.open && byId([idOf(p), idOf(q)], hold).message?.items.length === 2, r);
    check(`${name}: and it is over`, end(id, CMA_COMMIT, hold).status === BAD);
    id = begin(hold).message.id;
    update([changed(q, 5)], hold);
    r = end(id, CMA_COMMIT, hold);
    check(`${name}: a commit within it adds to it`, r.status === OK && r.held === 2 && r.ops.length === 0, r);
    begin(hold);
    createItems([item(4)], hold);
    const taken = take(A, "test");
    check(`${name}: taken, without the commit that didn't end`, taken.ops.length === 2 && taken.ops.every((o) => o.kind === "add") && taken.messages.join() === "Test", taken);
    check(`${name}: nothing is held any more`, take(A, "test").ops.length === 0 && getAll(hold).length === had && saves()[0] === start);
    const s = J(apply(S, JSON.stringify(taken.ops), true));
    check(`${name}: what was taken applies elsewhere`, s.ok && s.ops.length === 2 && J(apply(S, JSON.stringify(inverse(s.ops)), false)).ok && saves()[0] === start, s);
  }

  // Refusals
  r = createItems([item(1)], { write: false, why: "only looking" });
  check(`${name}: why it may not write`, r.status === BAD && r.error === "only looking", r);
  for (const [what, r] of [
    ["create", createItems([item(1)], { write: false })],
    ["a commit", begin({ write: false })],
  ])
    check(`${name}: ${what} needs the permission`, r.status === BAD && /may not/.test(r.error) && r.ops.length === 0, r);
  r = a(projectCommands.SaveDocumentSchema, { document: header.document });
  check(`${name}: it is saved already`, r.status === OK && !r.ops.length && saves()[0] === start, r);
  r = a(editor.RevertDocumentSchema, { document: header.document });
  check(`${name}: reverting isn't for plugins`, r.status === UNHANDLED && r.error, r);
  r = a(editor.RunActionSchema, { action: "common.Control.zoomFitScreen" });
  check(`${name}: nor are KiCad's actions`, r.status === UNHANDLED, r);
  const { identifier } = header.document;
  const elsewhere = { document: { ...plain(header.document), project: { name: "other", path: "/other" }, identifier: identifier.case === "boardFilename" ? { ...identifier, value: "other.kicad_pcb" } : identifier } };
  r = a(editor.GetItemsSchema, { header: elsewhere, types: [itemType] });
  check(`${name}: another project's isn't open`, r.status === BAD || r.status === UNHANDLED, r);
  const nothing = run(A, new Uint8Array([1, 2, 3]), "{}");
  check(`${name}: what isn't a request`, fromBinary(ApiResponseSchema, nothing.response).status.status === BAD);
  r = createItems([{ ...item(1), id: { value: "not an id" } }]);
  check(`${name}: an id that isn't one`, r.status !== undefined, r);
  if (r.ops.length) J(apply(A, JSON.stringify(inverse(r.ops)), false));
  check(`${name}: nothing of that was done`, saves()[0] === start);

  // Selection
  r = createItems([item(1), item(2)]);
  const [x, y] = r.message.createdItems.map((c) => idOf(unpack(c.item)));
  share("two to select", r.ops);
  r = a(editor.GetSelectionSchema, { header }, { answer: editor.SelectionResponseSchema, selection: [x], write: false });
  check(`${name}: the selection`, r.status === OK && r.message?.items.length === 1 && idOf(unpack(r.message.items[0])) === x && !r.select, r);
  r = a(editor.GetSelectionSchema, { header, types: [documentType === types.DocumentType.DOCTYPE_PCB ? KiCadObjectType.KOT_PCB_FOOTPRINT : KiCadObjectType.KOT_SCH_SYMBOL] }, { answer: editor.SelectionResponseSchema, selection: [x] });
  check(`${name}: of a type`, r.status === OK && r.message?.items.length === 0, r);
  r = a(editor.AddToSelectionSchema, { header, items: [{ value: y }] }, { answer: editor.SelectionResponseSchema, selection: [x], write: false });
  check(`${name}: added to`, r.status === OK && r.message?.items.length === 2 && r.select?.join() === [x, y].join(), r);
  r = a(editor.RemoveFromSelectionSchema, { header, items: [{ value: x }] }, { answer: editor.SelectionResponseSchema, selection: [x, y] });
  check(`${name}: taken from`, r.status === OK && r.select?.join() === y, r);
  r = a(editor.ClearSelectionSchema, { header }, { selection: [x, y] });
  check(`${name}: cleared`, r.status === OK && r.select?.length === 0, r);
  if (documentType === types.DocumentType.DOCTYPE_PCB) {
    const move = (o, items = [{ value: x }]) => a(boardCommands.InteractiveMoveItemsSchema, { board: header.document, items }, o);
    r = move({});
    check(`${name}: moved with the pointer`, r.status === OK && r.move && r.select?.join() === x && !r.ops.length, r);
    r = move({ write: false });
    check(`${name}: not without leave to change it`, r.status !== OK && !r.move && !r.select, r);
    r = move({}, [{ value: "00000000-0000-0000-0000-0000000000ff" }]);
    check(`${name}: nothing to move`, r.status !== OK && /none of these items/.test(r.error), r);
  }

  // (With the project as the open documents name it)
  r = a(projectCommands.GetTextVariablesSchema, { document: { type: types.DocumentType.DOCTYPE_PROJECT, project: header.document.project } }, { answer: projectSettings.TextVariablesSchema, write: false });
  check(`${name}: the project's text variables`, r.status === OK && r.message, r);

  // The board's layers, which the page shows
  if (documentType === types.DocumentType.DOCTYPE_PCB) {
    const { BL_F_Cu, BL_B_Cu, BL_F_SilkS } = boardTypes.BoardLayer;
    r = a(boardCommands.GetVisibleLayersSchema, { board: header.document }, { answer: boardCommands.BoardLayersSchema, visible: [0, 2, 1000], write: false });
    check(`${name}: the layers shown`, r.status === OK && r.message?.layers.join() === [BL_F_Cu, BL_B_Cu].join() && !r.layers, r);
    r = a(boardCommands.SetVisibleLayersSchema, { board: header.document, layers: [BL_F_Cu, BL_F_SilkS] }, { write: false });
    check(`${name}: show others`, r.status === OK && r.layers?.visible.length === 2 && r.layers.visible[0] === 0 && r.layers.active === undefined, r);
    r = a(boardCommands.GetActiveLayerSchema, { board: header.document }, { answer: boardCommands.BoardLayerResponseSchema, write: false });
    check(`${name}: the active layer`, r.status === OK && r.message?.layer === BL_F_Cu, r);
    r = a(boardCommands.SetActiveLayerSchema, { board: header.document, layer: BL_B_Cu }, { write: false });
    check(`${name}: another one`, r.status === OK && r.layers?.active === 2, r);
    r = a(boardCommands.SetActiveLayerSchema, { board: header.document, layer: boardTypes.BoardLayer.BL_In7_Cu }, { write: false });
    check(`${name}: one that it hasn't`, r.status !== OK && !r.layers, r);
    r = a(boardCommands.SetActiveLayerSchema, { board: header.document, layer: BL_B_Cu }, { moving: true });
    check(`${name}: not while something moves`, r.status !== OK && r.moving && !r.layers, r);
  }

  // What a plugin found, among the violations
  const { found, run: check_, show, exclude, clear } = checker;
  const mine = (report) => report.violations.filter((v) => v.by);
  const violation = (n, more) => ({ severity: "error", title: `Finding ${n}`, x: n * 1e6, y: 2e6, items: [x], ...more });
  const before = saves()[0];
  const own = check_(A);
  const count = own.violations.length;
  let f = found(A, { plugin: "test.one", name: "One", findings: [violation(1, { detail: "0.1 mm" }), violation(2, { severity: "warning", x: undefined, y: undefined })] });
  const [e, w] = mine(f);
  check(`${name}: what a plugin found is among the violations`, f.ok && f.added.length === 2 && mine(f).length === 2 && f.violations.length === count + 2 && f.errors === own.errors + 1 && f.warnings === own.warnings + 1, { f: mine(f), count });
  check(`${name}: with its title, detail, place, and item`, e?.title === "Finding 1" && e.description === "Finding 1 (0.1 mm)" && e.by === "One" && e.severity === "error" && e.x === 1e6 && e.y === 2e6 && e.items[0]?.kiid === x && !!e.items[0].description, e);
  check(`${name}: one without a place is where its item is`, w?.severity === "warning" && Number.isFinite(w.x) && w.y !== 2e6, w);
  f = found(A, { plugin: "test.two", name: "Two", findings: [violation(3)] });
  f = found(A, { plugin: "test.one", name: "One", findings: [violation(4)] });
  check(`${name}: a plugin's new ones take the place of its own`, mine(f).map((v) => v.title).sort().join() === "Finding 3,Finding 4", mine(f));
  f = found(A, { plugin: "test.one", name: "One", findings: [{ severity: "error", title: "Nowhere", items: ["00000000-0000-4000-8000-000000000001"] }] });
  check(`${name}: one of an item that is gone is left out`, f.added.length === 0 && mine(f).length === 1, mine(f));
  f = show(A, own);
  check(`${name}: a server's report leaves them`, mine(f).length === 1 && f.violations.length === count + 1, mine(f));
  f = exclude(A, mine(f)[0].key, true);
  check(`${name}: one can be excluded`, f.ok && mine(f)[0].excluded && f.ops.length === 1, f);
  const back = f.ops;
  f = found(A, { plugin: "test.two", name: "Two", findings: [violation(3)] });
  check(`${name}: and still is when it's found again`, mine(f)[0].excluded, mine(f));
  f = exclude(A, mine(f)[0].key, false);
  check(`${name}: and back`, f.ok && !mine(f)[0].excluded && f.ops.length === 1 && back[0].after === f.ops[0].before, f.ops);
  check(`${name}: the next run takes them away`, mine(check_(A)).length === 0 && saves()[0] === before);
  found(A, { plugin: "test.two", name: "Two", findings: [violation(3)] });
  clear(A);
  check(`${name}: so does deleting all markers`, mine(checker.report(A)).length === 0);
  const inject = (n, client) => a(boardCommands.InjectDrcErrorSchema, { board: header.document, severity: boardCommands.DrcSeverity.DRS_WARNING, message: `Injected ${n}`, position: { xNm: 3000000n, yNm: 4000000n }, items: [{ value: x }] }, { answer: boardCommands.InjectDrcErrorResponseSchema, write: false, client, plugin: "test.kicad", name: "KiCad's" });
  r = inject(1, "first run");
  if (documentType === types.DocumentType.DOCTYPE_PCB) {
    check(`${name}: KiCad's own command for it`, r.status === OK && r.findings && r.message?.marker?.value, r);
    inject(2, "first run");
    f = checker.report(A);
    check(`${name}: one after the other`, mine(f).map((v) => `${v.title} ${v.severity} ${v.by} ${v.x}`).sort().join() === "Injected 1 warning KiCad's 3000000,Injected 2 warning KiCad's 3000000", mine(f));
    core.pluginForget("first run");
    inject(3, "second run");
    check(`${name}: the next time it runs, those are gone`, mine(checker.report(A)).map((v) => v.title).join() === "Injected 3", mine(checker.report(A)));
    clear(A);
  } else check(`${name}: KiCad has no command for it`, r.status === UNHANDLED, r);
  check(`${name}: nothing of that is in the document`, saves()[0] === before);
  return a;
}

// ---- a board
{
  const pro = boardPath.replace(/\.kicad_pcb$/, ".kicad_pro");
  const first = core.loadBoard(readFileSync(boardPath), existsSync(pro) ? readFileSync(pro) : null);
  const text = core.collabSave(first);
  const copies = [0, 1, 2].map(() => core.loadBoard(text, null));
  const open = ask((b, j) => core.boardPluginRequest(copies[1], b, j), editor.GetOpenDocumentsSchema, { type: types.DocumentType.DOCTYPE_PCB }, { answer: editor.GetOpenDocumentsResponseSchema });
  const document = open.message.documents[0];
  const F = boardTypes.BoardLayer.BL_F_Cu;
  const mm = (v) => BigInt(Math.round(v * 1e6));
  const a = kind({
    name: "board",
    copies,
    run: (h, b, j) => core.boardPluginRequest(h, b, j),
    take: (h, client) => J(core.boardPluginTake(h, client)),
    save: (h) => Buffer.from(core.collabSave(h)).toString(),
    apply: core.collabApply,
    stateOf: core.collabStateOf,
    documentType: types.DocumentType.DOCTYPE_PCB,
    header: { document },
    checker: {
      run: (h) => J(core.pcbDrcRun(h, 0, "{}")),
      report: (h) => J(core.pcbDrcReport(h)),
      show: (h, report) => J(core.pcbDrcShow(h, JSON.stringify(report))),
      found: (h, o) => J(core.pcbDrcFindings(h, JSON.stringify(o))),
      exclude: (h, key, exclude) => J(core.pcbDrcExclude(h, JSON.stringify({ keys: [key], exclude }))),
      clear: (h) => core.pcbDrcClear(h),
    },
    itemType: KiCadObjectType.KOT_PCB_TRACE,
    itemSchema: boardTypes.TrackSchema,
    make: (n) => ({ start: { xNm: mm(n), yNm: mm(300) }, end: { xNm: mm(n), yNm: mm(310) }, width: { valueNm: mm(0.25) }, layer: F }),
    changed: (track, n) => ({ ...track, width: { valueNm: mm(0.1 * n) } }),
    read(a) {
      let r = a(boardCommands.GetNetsSchema, { board: document }, { answer: boardCommands.NetsResponseSchema, write: false });
      check(`board: nets (${r.message?.nets.length})`, r.status === OK && r.message?.nets.length > 0, r);
      r = a(boardCommands.GetBoardStackupSchema, { board: document }, { answer: boardCommands.BoardStackupResponseSchema, write: false });
      check("board: the stackup", r.status === OK && r.message, r);
      r = a(base.GetVersionSchema, {}, { answer: base.GetVersionResponseSchema, write: false });
      check(`board: the version (${r.message?.version?.fullVersion})`, r.status === OK && r.message?.version?.major >= 9, r);
      r = a(projectCommands.GetNetClassesSchema, {}, { write: false });
      check("board: net classes", r.status === OK || r.error, r);
      r = a(base.GetTextExtentsSchema, { text: { text: "Hello", attributes: { size: { xNm: mm(1), yNm: mm(1) } } } }, { write: false });
      check("board: the size of a text", r.status === OK, r);
    },
  });

  // Footprints: an update makes a new one with the same id, and its pads are named within the commit
  const header = { document };
  const all = a(editor.GetItemsSchema, { header, types: [KiCadObjectType.KOT_PCB_FOOTPRINT] }, { answer: editor.GetItemsResponseSchema }).message.items.map((i) => anyUnpack(i, boardTypes.FootprintInstanceSchema));
  const f = all[0];
  const save = () => Buffer.from(core.collabSave(copies[1])).toString();
  const before = save();
  const id = a(editor.BeginCommitSchema, { header }, { answer: editor.BeginCommitResponseSchema }).message.id;
  const move = (by) => a(editor.UpdateItemsSchema, { header, items: [anyPack(boardTypes.FootprintInstanceSchema, make(boardTypes.FootprintInstanceSchema, { ...plain(f), position: { xNm: f.position.xNm + mm(by), yNm: f.position.yNm } }))] }, { answer: editor.UpdateItemsResponseSchema });
  let r = move(1);
  check("board: a footprint moves within a commit", r.status === OK && save() === before, r);
  r = move(2);
  check("board: and again", r.status === OK && save() === before, r);
  r = a(editor.EndCommitSchema, { header, id, action: CMA_COMMIT });
  check("board: one op for it", r.status === OK && r.ops.length === 1 && r.ops[0].kiid === f.id.value && r.ops[0].kind === "modify", r);
  const at = anyUnpack(a(editor.GetItemsByIdSchema, { header, items: [f.id] }, { answer: editor.GetItemsResponseSchema }).message.items[0], boardTypes.FootprintInstanceSchema);
  check("board: at the last place", at.position.xNm === f.position.xNm + mm(2), at.position);
  r = a(boardCommands.RefillZonesSchema, { board: document });
  check("board: zones filled", r.status === OK, r);

  // How long many take
  const many = Array.from({ length: 5000 }, (_, n) => anyPack(boardTypes.TrackSchema, make(boardTypes.TrackSchema, { start: { xNm: mm(400 + n / 10), yNm: mm(300) }, end: { xNm: mm(400 + n / 10), yNm: mm(310) }, width: { valueNm: mm(0.05) }, layer: F })));
  let t = performance.now();
  r = a(editor.CreateItemsSchema, { header, items: many }, { answer: editor.CreateItemsResponseSchema });
  console.error(`     5000 tracks at once: ${Math.round(performance.now() - t)} ms, ${r.ops.length} ops`);
  const commit = a(editor.BeginCommitSchema, { header }, { answer: editor.BeginCommitResponseSchema }).message.id;
  t = performance.now();
  for (let n = 0; n < 200; n++) a(editor.CreateItemsSchema, { header, items: [many[n]] });
  console.error(`     200 requests of one track in a commit: ${Math.round(performance.now() - t)} ms`);
  t = performance.now();
  r = a(editor.EndCommitSchema, { header, id: commit, action: CMA_COMMIT });
  console.error(`     the commit: ${Math.round(performance.now() - t)} ms, ${r.ops.length} ops`);
  for (const h of [first, ...copies]) core.freeBoard(h);
}

// ---- a schematic
{
  const files = {};
  (function walk(dir) {
    for (const n of readdirSync(dir)) {
      const p = join(dir, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(kicad_sch|kicad_pro|kicad_sym)$|^sym-lib-table$/.test(n)) files[relative(projectDir, p).split("\\").join("/")] = readFileSync(p);
    }
  })(projectDir);
  const copies = [0, 1, 2].map(() => core.schLoad(files, root));
  const open = ask((b, j) => core.schPluginRequest(copies[1], b, j), editor.GetOpenDocumentsSchema, { type: types.DocumentType.DOCTYPE_SCHEMATIC }, { answer: editor.GetOpenDocumentsResponseSchema });
  const document = open.message.documents[0];
  const at = (n) => ({ xNm: BigInt(n * 2540000), yNm: BigInt(-127000000) });
  const a = kind({
    name: "schematic",
    copies,
    run: (h, b, j) => core.schPluginRequest(h, b, j),
    save: (h) => core.schCollabSave(h),
    apply: core.schCollabApply,
    stateOf: core.schCollabStateOf,
    documentType: types.DocumentType.DOCTYPE_SCHEMATIC,
    header: { document },
    checker: {
      run: (h) => J(core.schErcRun(h, "{}")),
      report: (h) => J(core.schErcReport(h)),
      show: (h, report) => J(core.schErcShow(h, JSON.stringify(report))),
      found: (h, o) => J(core.schErcFindings(h, JSON.stringify(o))),
      exclude: (h, key, exclude) => J(core.schErcExclude(h, JSON.stringify({ key, exclude }))),
      clear: (h) => core.schErcClear(h),
    },
    itemType: KiCadObjectType.KOT_SCH_TEXT,
    itemSchema: schTypes.SchematicTextSchema,
    make: (n) => ({ text: { position: at(n), text: `Text ${n}`, attributes: { size: { xNm: 1270000n, yNm: 1270000n } } } }),
    changed: (t, n) => ({ ...t, text: { ...plain(t.text), text: `Changed ${n}` } }),
    read(a) {
      let r = a(schCommands.GetSchematicHierarchySchema, { document }, { answer: schCommands.SchematicHierarchyResponseSchema, write: false });
      check("schematic: the hierarchy", r.status === OK && r.message, r);
      r = a(schCommands.GetSchematicNetlistSchema, { document }, { answer: schCommands.SchematicNetlistResponseSchema, write: false });
      check(`schematic: the nets (${r.message?.nets.length})`, r.status === OK && r.message?.nets.length > 0, r);
      r = a(editor.GetItemsSchema, { header: { document }, types: [KiCadObjectType.KOT_SCH_SYMBOL] }, { answer: editor.GetItemsResponseSchema, write: false });
      check(`schematic: symbols (${r.message?.items.length})`, r.status === OK && r.message?.items.length > 0, r);
    },
  });

  // A symbol, whose state is another format than its message
  const header = { document };
  const symbols = a(editor.GetItemsSchema, { header, types: [KiCadObjectType.KOT_SCH_SYMBOL] }, { answer: editor.GetItemsResponseSchema }).message.items;
  const save = () => core.schCollabSave(copies[1]);
  const before = save();
  const s = anyUnpack(symbols[0], schTypes.SchematicSymbolInstanceSchema);
  const sheets = J(core.schSheets(copies[1]));
  const own = sheets.map((sheet) => ({ sheet: sheet.path, r: a(editor.UpdateItemsSchema, { header, items: [anyPack(schTypes.SchematicSymbolInstanceSchema, make(schTypes.SchematicSymbolInstanceSchema, { ...plain(s), position: { xNm: s.position.xNm + 2540000n, yNm: s.position.yNm } }))] }, { answer: editor.UpdateItemsResponseSchema, sheet: sheet.path }) })).filter((o) => o.r.ops.length);
  check("schematic: a symbol moves, on the sheet that is on screen", own.length === 1 && own[0].r.status === OK && own[0].r.ops.some((o) => o.kiid === s.id.value), own.length ? own : sheets.slice(0, 3));
  if (own.length) {
    const back = own[0].r.ops.map((o) => ({ kind: o.kind === "add" ? "remove" : o.kind === "remove" ? "add" : "modify", kiid: o.kiid, parent: o.parent, state: o.before })).reverse();
    check("schematic: and back", J(core.schCollabApply(copies[1], JSON.stringify(back), true)).ok && save() === before);
  }
  for (const h of copies) core.schFree(h);
}

console.log(JSON.stringify({ ok: !failed, failed }));
process.exit(failed ? 1 : 0);
