// SPDX-License-Identifier: AGPL-3.0-or-later
// Groups and generators (tuning patterns) as collaboration ops (core-harness/src/collab.cpp), under Node:
// one core holds three copies of each board, "server", "a" and "b", as collab-smoke.mjs does. For the
// first group with two or more members, then the first generator with two or more:
//   1  A deletes one member: the server and B apply it; the group keeps the others everywhere
//   2  A deletes the group (pcbnew's DeleteItems: with everything in it)
//   3  undo of 2 as the server sends it (adds from the before-states, the group first): back as after 1
//   4  undo of 1 and the group's first state (an add and a modify of its membership): the board as loaded
// Every step: the three saved boards identical.
//
//   node collab-groups-smoke.mjs <kicad-web-core.mjs> <board.kicad_pcb>...
// Prints one JSON line per board and exits 1 if any check failed.

import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const [modulePath, ...boards] = process.argv.slice(2);
if (!modulePath || boards.length === 0) {
  console.error("usage: node collab-groups-smoke.mjs <kicad-web-core.mjs> <board.kicad_pcb>...");
  process.exit(2);
}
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
const sha = (u8) => createHash("sha256").update(u8).digest("hex").slice(0, 16);
const load = (path) => {
  const pro = path.replace(/\.kicad_pcb$/, ".kicad_pro");
  return core.loadBoard(readFileSync(path), existsSync(pro) ? readFileSync(pro) : null);
};

/** Groups and generators of a saved board: kind, uuid, members. */
function groupings(text) {
  const out = [];
  for (const m of text.matchAll(/\n\t\((group|generated)\b[^\n]*\n\t\t\(uuid "([0-9a-f-]+)"\)([\s\S]*?)\n\t\)/g)) {
    const members = /\(members\s([\s\S]*?)\)/.exec(m[3]);
    out.push({ kind: m[1], kiid: m[2], members: members ? [...members[1].matchAll(/"([0-9a-f-]+)"/g)].map((x) => x[1]) : [] });
  }
  return out;
}

let allOk = true;
for (const path of boards) {
  // Every copy from the server's save, as the pages load it (a file with duplicate UUIDs gets new ones on each load)
  const original = load(path);
  const text0 = core.collabSave(original);
  const S = core.loadBoard(text0, null), A = core.loadBoard(text0, null), B = core.loadBoard(text0, null);
  const handles = [S, A, B];
  const saves = () => handles.map((h) => sha(core.collabSave(h)));
  const same = () => new Set(saves()).size === 1;
  const checks = [];
  /** Where two saved boards first differ (a few lines of each), for a failed check. */
  const diff = (h1, h2) => {
    const a = new TextDecoder().decode(core.collabSave(h1)).split("\n"), b = new TextDecoder().decode(core.collabSave(h2)).split("\n");
    const i = a.findIndex((l, k) => l !== b[k]);
    return i < 0 ? null : { line: i, a: a.slice(Math.max(0, i - 3), i + 4), b: b.slice(Math.max(0, i - 3), i + 4) };
  };
  const check = (name, ok, extra) => {
    if (!ok) extra = { ...extra, sb: diff(S, B), sa: diff(S, A) };
    checks.push({ name, ok: !!ok, ...(ok ? {} : { extra }) });
    allOk &&= !!ok;
  };

  /** The server applies a client's ops (as collab-smoke.mjs); the canonical ops go to the others. */
  const serverApply = (sops) => {
    const r = J(core.collabApply(S, JSON.stringify(sops), true));
    return r.ok ? { ok: true, ops: r.ops.map((o) => ({ kind: o.kind, kiid: o.kiid, state: o.after })) } : r;
  };
  const fromClient = (ops) =>
    ops.map((op) => (op.kind === "remove" ? { kind: "remove", kiid: op.kiid } : { kind: op.kind, kiid: op.kiid, state: op.after }));
  const broadcast = (canonical, to) => to.map((h) => J(core.collabApply(h, JSON.stringify(canonical), false)));

  const saved = new TextDecoder().decode(core.saveBoard(S));
  const all = groupings(saved);
  const loaded = saves()[0];
  const textOf = (h) => new TextDecoder().decode(core.collabSave(h));
  // (re-added items are listed at the end of their kind: compared as the set of top-level items)
  const blocks = (t) => t.split("\n\t(").slice(1).sort().join("\n\t(");
  /** The top-level items only one side has (a few of each), for a failed check. */
  const lines = (x, y) => {
    const a = new Set(x.split("\n\t(").slice(1)), b = new Set(y.split("\n\t(").slice(1));
    const only = (p, q) => [...p].filter((k) => !q.has(k));
    // (an item on both sides: just its lines that differ)
    const id = (k) => /\(uuid "([^"]+)"\)/.exec(k)?.[1];
    const [wa, gb] = [only(a, b), only(b, a)];
    return wa.slice(0, 4).map((w) => {
      const g = gb.find((x) => id(x) === id(w));
      if (!g) return { want: w.slice(0, 600) };
      const [wl, gl] = [w.split("\n"), g.split("\n")];
      return { item: `${w.split("\n")[0]} ${id(w)}`, want: wl.filter((l) => !gl.includes(l)), got: gl.filter((l) => !wl.includes(l)) };
    });
  };
  const loadedText = textOf(S);
  for (const kind of ["group", "generated"]) {
    const g = all.find((x) => x.kind === kind && x.members.length >= 2 && !all.some((y) => x.members.includes(y.kiid)));
    if (!g) continue;
    const tag = `${kind} ${g.kiid.slice(0, 8)}`;
    const first = J(core.collabStateOf(S, g.kiid));
    check(`${tag}: its state`, first && first.state, first);
    const members = () => groupings(new TextDecoder().decode(core.saveBoard(B))).find((x) => x.kiid === g.kiid)?.members ?? null;

    // 1 one member deleted
    const [M] = g.members;
    const memberState = J(core.collabStateOf(S, M)).state;
    let ops = J(core.editDelete(A, JSON.stringify([M])));
    let s = serverApply(fromClient(ops.ops ?? []));
    let peers = s.ok ? broadcast(s.ops, [B]) : [];
    const m1 = members();
    check(`${tag} 1: a member deleted, the others stay its members everywhere`,
      ops.ok && s.ok && peers.every((p) => p.ok) && same() && m1?.length === g.members.length - 1 && !m1.includes(M),
      { ops: ops.error, server: s.error, peers: peers.map((p) => p.error), members: m1?.length });
    const after1 = saves()[0];
    const after1Text = textOf(S);

    // 2 the group deleted, with everything in it
    ops = J(core.editDelete(A, JSON.stringify([g.kiid])));
    const removed = ops.ops ?? [];
    s = serverApply(fromClient(removed));
    peers = s.ok ? broadcast(s.ops, [B]) : [];
    check(`${tag} 2: the ${kind} deleted with its members everywhere`,
      ops.ok && s.ok && peers.every((p) => p.ok) && same() && members() === null && removed.length === g.members.length &&
        g.members.slice(1).every((k) => core.collabStateOf(B, k) === "null"),
      { ops: ops.error, server: s.error, peers: peers.map((p) => p.error), removed: removed.length });

    // 3 its undo as the server sends it: adds from the before-states, the group before its members
    const undo2 = removed.filter((o) => o.kind === "remove").map((o) => ({ kind: "add", kiid: o.kiid, state: o.before }));
    undo2.sort((a, b) => (b.kiid === g.kiid) - (a.kiid === g.kiid));
    s = serverApply(undo2);
    peers = s.ok ? broadcast(s.ops, [A, B]) : [];
    check(`${tag} 3: undo of 2 (the ${kind} added before its members): as after 1 everywhere`,
      s.ok && peers.every((p) => p.ok) && same() && blocks(textOf(S)) === blocks(after1Text),
      { server: s.error, peers: peers.map((p) => p.error), saves: saves(), after1, vs: lines(after1Text, textOf(S)) });

    // 4 undo of 1 with the group's first state: the member back, the membership as loaded
    s = serverApply([
      { kind: "add", kiid: M, state: memberState },
      { kind: "modify", kiid: g.kiid, state: first.state },
    ]);
    peers = s.ok ? broadcast(s.ops, [A, B]) : [];
    check(`${tag} 4: undo of 1 with the ${kind}'s first state: the board as loaded everywhere`,
      s.ok && peers.every((p) => p.ok) && same() && blocks(textOf(S)) === blocks(loadedText),
      { server: s.error, peers: peers.map((p) => p.error), saves: saves(), loaded, vs: lines(loadedText, textOf(S)) });
  }
  check("found a group and a generator to test", checks.length > 0, { groupings: all.length });
  console.log(JSON.stringify({ board: path.split("/").pop(), ok: checks.every((c) => c.ok), checks }));
}
process.exit(allOk ? 0 : 1);
