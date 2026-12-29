// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of groups on a sheet (core-harness/src/sch_groups.cpp, sch_collab.cpp) under Node: made, changed,
// entered, moved, copied, nested, taken apart, and undone, each shared through a server copy; the copies must save the
// same files after every step, and what they save must load again with the same groups.
//
//   node sch-groups-smoke.mjs <kicad-web-core.mjs> <project dir> <root.kicad_sch>

import { readFileSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, relative } from "node:path";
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
core.schViewerShowSheet(view, J(core.schSheets(A))[0].path);

const save = (h) => core.schCollabSave(h);
const sha = (text) => createHash("sha256").update(text).digest("hex").slice(0, 12);
const has = (h, k) => core.schCollabStateOf(h, k) !== "null";
const apply = (h, ops, capture = false) => J(core.schCollabApply(h, JSON.stringify(ops), capture));
const converge = (name) => {
  const saved = [S, A, B].map(save);
  check(`${name}: converge`, new Set(saved).size === 1, saved.map(sha));
};
/** What the server makes of a client's edit (server/src/session.ts plan()). */
const planned = (ops) => ops.map((o) =>
  o.kind === "remove" ? { kind: "remove", kiid: o.kiid }
  : o.kind === "add" ? { kind: "add", kiid: o.kiid, parent: o.parent, state: o.after, ...(o.files ? { files: o.files } : {}) }
  : { kind: "modify", kiid: o.kiid, state: o.after });
/** The server's canonical ops set on a client's copy, whatever it has already. */
const setTo = (h, ops) => apply(h, ops.flatMap((o) => {
  if (o.kind === "remove") return has(h, o.kiid) ? [{ kind: "remove", kiid: o.kiid }] : [];
  return [{ kind: has(h, o.kiid) ? "modify" : "add", kiid: o.kiid, parent: o.parent, state: o.after, ...(o.files ? { files: o.files } : {}) }];
}));
/** An edit made on A, through the server, to everyone. */
function share(name, r) {
  check(`${name}: ok`, r.ok !== false && Array.isArray(r.ops), r);
  if (!r.ops) return r;
  const s = apply(S, planned(r.ops), true);
  check(`${name}: server accepts`, s.ok, s);
  if (!s.ok) return r;
  for (const h of [B, A]) check(`${name}: ${h === A ? "the author" : "the other"} takes it`, setTo(h, s.ops).ok);
  converge(name);
  return r;
}
/** A's undo of @a r (app/src/collab/session.ts inverse()). */
const inverse = (r) => ({
  ok: true,
  ops: J(core.schCollabApply(A, JSON.stringify([...r.ops].reverse().map((o) =>
    o.kind === "add" ? { kind: "remove", kiid: o.kiid }
    : o.kind === "remove" ? { kind: "add", kiid: o.kiid, parent: o.parent, state: o.before }
    : { kind: "modify", kiid: o.kiid, state: o.before })), true)).ops,
});

const ids = (...a) => JSON.stringify(a);
const edit = (name, action, kiids, title = "") => share(name, J(core.schEditGroup(A, action, JSON.stringify(kiids), title)));
const items = (h, cls) => J(core.schListItems(h, root, 0)).filter((i) => i.class === cls);
const pos = (k) => { const i = J(core.schListItems(A, root, 0)).find((x) => x.kiid === k); return [i.x, i.y]; };
/** The groups in the root sheet's file as KiCad saves it: {uuid: {name, members}}. */
const groups = (h) => Object.fromEntries([...J(save(h))[root].matchAll(/\(group "([^"]*)"\s*\(uuid "([^"]+)"\)([^]*?)\(members([^)]*)\)/g)]
  .map(([, name, uuid, , members]) => [uuid, { name, members: [...members.matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort() }]));
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

const [s1, s2, s3, s4, s5] = items(A, "SCH_SYMBOL").filter((i) => !i.power).map((i) => i.kiid);
const original = save(A);

// ---- Made, and changed
const made = edit("group", "group", [s1, s2], "Input filter");
const g = made.kiids?.[0];
check("group: one new item, its members unchanged", made.ops?.length === 1 && made.ops[0].kind === "add" && made.ops[0].type === "SCH_GROUP", made.ops?.map((o) => `${o.kind} ${o.type}`));
check("group: saved with its name and members", groups(B)[g]?.name === "Input filter" && same(groups(B)[g].members, [s1, s2]), groups(B));
check("group: one item alone is refused", !J(core.schEditGroup(A, "group", ids(s1), "")).ok);
const added = edit("add to group", "add", [g, s3]);
check("add to group: three members", same(groups(A)[g].members, [s1, s2, s3]), groups(A));
share("undo adding", inverse(added));
check("undo adding: two members", same(groups(A)[g].members, [s1, s2]), groups(A));
edit("add again", "add", [g, s3]);

// ---- A click takes the group; entered, it takes the member; leaving selects the group
{
  let r = J(core.schSelectionSet(A, ids(g)));
  check("a selected group isn't entered", !r.group && !r.grouped && r.groups === 1, r);
  r = J(core.schSelectionEnterGroup(A));
  check("enter: says which group", r.group?.kiid === g && r.group.name === "Input filter", r);
  r = J(core.schSelectionSet(A, ids(s3)));
  check("inside: a member is selected on its own", r.group?.kiid === g && r.grouped && same(r.selection, [s3]), r);
  const [x, y] = pos(s3);
  // What is pasted inside joins the group
  const text = J(core.schClipboardCopy(A, x, y)).text;
  core.schClipboardPaste(A, text, x + 5080000, y, "");
  core.schMoveTo(A, x + 7620000, y + 2540000, true);
  const pasted = share("inside: paste", J(core.schMoveEnd(A)));
  const joined = pasted.ops?.find((o) => o.kind === "add" && o.type === "SCH_SYMBOL")?.kiid;
  check("inside: what is pasted joins", !!joined && groups(B)[g].members.includes(joined), groups(B)[g]);
  // What someone else adds meanwhile doesn't
  const state = J(core.schCollabStateOf(A, s4)).state;
  const fresh = "00000000-0000-4000-8000-0000000000a1";
  const text4 = Buffer.from(state, "base64").toString().replaceAll(s4, fresh).replace(/\(uuid "(?!0000)[^"]+"\)/g, () => `(uuid "${crypto.randomUUID()}")`);
  const theirs = [{ kind: "add", kiid: fresh, parent: root, state: Buffer.from(text4).toString("base64") }];
  const s = apply(S, theirs, true);
  check("inside: another client's item is taken", s.ok && setTo(A, s.ops).ok && setTo(B, s.ops).ok, s);
  converge("inside: another client's item");
  check("inside: another client's item doesn't join", has(A, fresh) && !groups(A)[g].members.includes(fresh), groups(A)[g]);
  r = J(core.schSelectionCancel(A));
  r = r.cleared === "group" ? r : J(core.schSelectionCancel(A));
  check("Esc: the selection, then out of the group", r.cleared === "group" && !r.group, r);
  edit("remove from group", "remove", [joined]);
  check("remove from group: three left", same(groups(A)[g].members, [s1, s2, s3]), groups(A));
}

// ---- Moved as one, copied with the group
{
  core.schSelectionSet(A, ids(g));
  const before = [s1, s2, s3].map(pos);
  const [x, y] = before[0];
  core.schMoveBegin(A, "move", x, y);
  core.schMoveTo(A, x, y - 5080000, true);
  const moved = share("move a group", J(core.schMoveEnd(A)));
  const d = [s1, s2, s3].map((k, i) => pos(k).map((v, j) => v - before[i][j]));
  check("move a group: every member by the same", d.every((v) => v[0] === d[0][0] && v[1] === d[0][1]) && d[0][1] !== 0, d);
  share("undo the move", inverse(moved));
  check("undo the move: where they were", JSON.stringify([s1, s2, s3].map(pos)) === JSON.stringify(before));

  core.schSelectionSet(A, ids(g));
  const text = J(core.schClipboardCopy(A, x, y)).text;
  core.schClipboardPaste(A, text, x + 25400000, y, "");
  core.schMoveTo(A, x + 50800000, y, true);
  const pasted = share("paste a group", J(core.schMoveEnd(A)));
  const copy = pasted.ops?.find((o) => o.type === "SCH_GROUP" && o.kind === "add")?.kiid;
  check("paste a group: a group of the copies", copy && copy !== g && groups(B)[copy]?.members.length === 3 && !groups(B)[copy].members.some((k) => [s1, s2, s3].includes(k)), groups(B));
  const deleted = (core.schSelectionSet(A, ids(copy)), share("delete a group", J(core.schEditDeleteSelection(A, x, y))));
  check("delete a group: its members too", !has(A, copy) && deleted.ops.filter((o) => o.kind === "remove").length >= 4, deleted.ops?.map((o) => `${o.kind} ${o.type}`));
  share("undo the delete", inverse(deleted));
  check("undo the delete: the group and its members", groups(B)[copy]?.members.length === 3, groups(B));
  core.schSelectionSet(A, ids(copy));
  share("delete it again", J(core.schEditDeleteSelection(A, x, y)));
}

// ---- A group in a group, and one that loses its last member
{
  const outer = edit("group a group", "group", [g, s4], "Outer").kiids[0];
  check("group a group: the group is a member", same(groups(B)[outer].members, [g, s4]), groups(B));
  const other = edit("group from another group", "group", [s4, s5], "Other").kiids[0];
  check("group from another group: it left the first", same(groups(B)[outer].members, [g]) && same(groups(B)[other].members, [s4, s5]), groups(B));
  core.schSelectionSet(A, ids(s4, s5));
  const [x, y] = pos(s4);
  const gone = share("delete every member", J(core.schEditDeleteSelection(A, x, y)));
  check("delete every member: the group goes too", !has(A, other) && !has(B, other) && gone.ops.some((o) => o.kind === "remove" && o.kiid === other), gone.ops?.map((o) => `${o.kind} ${o.type}`));
  share("undo it", inverse(gone));
  check("undo it: the group is back", same(groups(B)[other]?.members ?? [], [s4, s5]), groups(B));
  // Two people at once: one takes a member out of the group the other deletes it from
  const mine = J(core.schEditGroup(A, "add", ids(g, s4), ""));
  const s = apply(S, [{ kind: "remove", kiid: s4 }], true);
  check("at once: a member deleted by someone else", s.ok && setTo(B, s.ops).ok, s);
  const late = apply(S, planned(mine.ops), true);
  check("at once: the late edit is taken without it", late.ok, late);
  for (const h of [A, B]) setTo(h, [...s.ops, ...late.ops]);
  converge("at once");
  check("at once: it isn't in the group", !groups(S)[g].members.includes(s4), groups(S));
  // Ungrouping the group one is in leaves it
  core.schSelectionSet(A, ids(g));
  core.schSelectionEnterGroup(A);
  const u = edit("ungroup", "ungroup", [g]);
  const r = J(core.schSelectionGet(A));
  check("ungroup: gone, its members stay, nobody is in it", !r.group && !has(A, g) && same(u.kiids, [s1, s2, s3]) && u.kiids.every((k) => has(A, k)), { r, u: u.kiids });
  check("ungroup: the group that held only it went", !has(A, outer) && !has(B, outer), groups(B));
}

// ---- What was saved loads again, and saves the same
{
  edit("one more", "group", [s1, s2, items(A, "SCH_LINE")[0].kiid], "Kept");
  const enc = new TextEncoder();
  const again = core.schLoad({ ...files, ...Object.fromEntries(Object.entries(J(save(A))).map(([p, t]) => [p, enc.encode(t)])) }, root);
  check("saved, loaded, and saved: the same", J(save(again))[root] === J(save(A))[root] && same(Object.keys(groups(again)).sort(), Object.keys(groups(A)).sort()), [groups(again), groups(A)]);
  check("a document with groups isn't the original", save(A) !== original);
}

const failed = checks.filter((c) => !c.ok);
console.log(JSON.stringify({ checks: checks.length, failed: failed.map((c) => c.name) }));
process.exit(failed.length ? 1 : 0);
