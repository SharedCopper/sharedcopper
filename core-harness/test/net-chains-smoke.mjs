// SPDX-License-Identifier: AGPL-3.0-or-later
// Net chains (core-harness/src/sch_net_chains.cpp, board_net_chains.cpp) under Node, on a demo with series resistors:
//   list     the chains that could be made: all of them, the ones at a part, at a net, and between two parts
//   light    a chain, or one that could be made, lights up with all its nets, and says where its ends are
//   create   one of them with a name; names that are taken or not allowed
//   hand     one between two pins that no part joins
//   select   what the context menu offers for a pin, a part, two parts, and an item that has no chain
//   ends     another pin becomes an end
//   take     a net is taken out, and an undo puts it back
//   property a symbol's Passthrough, in the Properties panel's list
//   board    Update PCB gives the board's nets their chains, ends, and net class on every copy, in the saved file, and again
//            after loading it; the board lights a chain's nets together, and another pad can be an end
//
//   node net-chains-smoke.mjs <kicad-web-core.mjs> <project folder> <root sheet>

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const [modulePath, projectDir, root] = process.argv.slice(2);
if (!root) {
  console.error("usage: node net-chains-smoke.mjs <kicad-web-core.mjs> <project folder> <root sheet>");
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

const J = JSON.parse, S = JSON.stringify;
const checks = [];
const check = (name, ok, extra) => {
  checks.push({ name, ok: !!ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${S(extra ?? {}).slice(0, 900)}`}`);
};

const files = {};
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(kicad_sch|kicad_pro|kicad_sym|kicad_mod)$|^(sym|fp)-lib-table$/.test(name)) files[relative(projectDir, p).split("\\").join("/")] = readFileSync(p);
  }
})(projectDir);
const name = root.replace(/\.kicad_sch$/, "");

const SRV = core.schLoad(files, root), A = core.schLoad(files, root), B = core.schLoad(files, root);
const view = core.schViewerCreate(A, 1200, 900);
const save = (h) => core.schCollabSave(h);
const has = (h, k) => core.schCollabStateOf(h, k) !== "null";
const apply = (h, ops, capture = false) => J(core.schCollabApply(h, S(ops), capture));
/** An edit made on A, through the server (server/src/session.ts plan()), to everyone. */
function share(what, r) {
  if (!r.ok && r.error) return check(`${what}: done`, false, r);
  const s = apply(SRV, r.ops.map((o) => ({ kind: o.kind, kiid: o.kiid, parent: o.parent, state: o.after })), true);
  check(`${what}: the server takes it`, s.ok, s);
  if (!s.ok) return;
  for (const h of [B, A]) {
    const ops = s.ops.map((o) => ({ kind: has(h, o.kiid) ? "modify" : "add", kiid: o.kiid, parent: o.parent, state: o.after }));
    check(`${what}: ${h === A ? "the author" : "the other"} takes it`, apply(h, ops).ok);
  }
  check(`${what}: converge`, new Set([SRV, A, B].map(save)).size === 1);
}
const undo = (r) => share("undo", { ops: apply(A, [...r.ops].reverse().map((o) => ({ kind: "modify", kiid: o.kiid, state: o.before })), true).ops });
const chains = (o = {}, h = A) => J(core.schNetChains(h, S(o)));
const createChain = (o) => J(core.schNetChainCreate(A, S(o)));
const end = (e) => e.join(".");
const same = (a, b) => S(a) === S(b);

// ---- list
const all = chains();
check("list: a chain at the series parts", all.ok && all.potentials.length > 2 && !all.chains.length, { n: all.potentials.length });
check("list: each has two ends, its nets, and a name to begin with", all.potentials.every((p) => p.from.every(Boolean) && p.to.every(Boolean) && p.count >= 2 && p.nets.length <= p.count && p.name), all.potentials.slice(0, 4));
check("list: a name reads as the net's label does", all.potentials.some((p) => p.name === "VPP/MCLR") && !all.potentials.some((p) => /[{}]/.test(p.name)), all.potentials.map((p) => p.name));
check("list: each once", new Set(all.potentials.map((p) => S([p.from, p.to]))).size === all.potentials.length);
check("list: the same on another copy", same(chains({}, B), all));
const first = all.potentials.find((p) => p.nets.length >= 2 && p.from[0] !== p.to[0]);
{
  const at = chains({ from: first.from[0] });
  check("list: the ones at a part", at.potentials.some((p) => same(p, first)) && !at.problem, at);
  const net = chains({ net: first.nets[0] });
  check("list: the ones at a net", net.potentials.length > 0 && net.potentials.every((p) => p.nets.includes(first.nets[0])), net);
  const two = chains({ from: first.from[0].toLowerCase(), to: first.to[0] });
  check("list: the ones between two parts, named after them", two.potentials.some((p) => same(p.from, first.from) && same(p.to, first.to) && p.name.startsWith(`${first.from[0]}_${first.to[0]}`)), { two, first });
  const none = chains({ from: "R999", to: first.to[0] });
  check("list: a part that isn't there is said", !none.potentials.length && /no R999/.test(none.problem), none);
}

// ---- light
const highlight = (o) => J(core.schViewerHighlightChain(view, S(o)));
{
  const r = highlight({ from: first.from, to: first.to });
  check("light: one that could be made", r.ok && r.nets.length === first.nets.length && r.ends.length === 2 && r.ends.every((e) => e.sheet.startsWith("/") && Object.values(e.bbox).every(Number.isFinite)), r);
  check("light: none by a wrong name", !highlight({ chain: "nothing" }).ok);
}

// ---- create
const NAME = "LINE_A";
const made = createChain({ name: NAME, from: first.from, to: first.to });
check("create: one op, on the settings", made.ok && made.ops.length === 1 && made.ops[0].kiid === "net-chains", made);
share("create", made);
{
  const now = chains();
  check("create: it's a net chain, and no longer one that could be made", now.chains.length === 1 && now.chains[0].name === NAME && !now.potentials.some((p) => same(p, first)), now.chains);
  check("create: all of them still lists it", chains({ all: true }).potentials.some((p) => same(p.from, first.from) && same(p.to, first.to)));
  const other = now.potentials[0];
  check("create: a name that is taken", /already a net chain named/.test(createChain({ name: NAME, from: other.from, to: other.to }).error));
  check("create: a name that isn't allowed", createChain({ name: 'a b"(', from: other.from, to: other.to }).ok === false);
  check("create: one that isn't there", /schematic changed/.test(createChain({ name: "X", from: first.from, to: ["R999", "1"] }).error));
  const at = chains({ from: end(first.from), to: end(first.to) });
  check("create: between its ends says which it is", !at.potentials.length && at.problem?.includes(NAME), at);
}
{
  const r = highlight({ chain: NAME });
  check("light: a net chain", r.ok && r.ends.length === 2, r);
  const net = J(core.schViewerHighlightNet(view, first.nets[0]));
  check("light: a net says its chain", net.chain === NAME, net);
  check("light: a net without one", J(core.schViewerHighlightNet(view, "GND")).chain === "" && J(core.schViewerHighlightNet(view, "")).chain === "");
}

// ---- hand: two pins that no part joins
{
  const list = chains().potentials.filter((p) => p.nets.length);
  let hand = null;
  for (const p of list) {
    for (const q of list) {
      const r = hand || p === q || p.nets.some((n) => q.nets.includes(n)) ? null : chains({ from: end(p.from), to: end(q.to) });
      if (r?.potentials[0]?.manual) hand = r.potentials[0];
    }
  }
  check("hand: two pins' nets", hand && hand.nets.length === 2, hand);
  if (hand) {
    const r = createChain({ name: "BY_HAND", from: hand.from, to: hand.to, manual: true });
    share("hand", r);
    check("hand: it is one", chains().chains.some((c) => c.name === "BY_HAND" && c.nets === 2), chains().chains);
    undo(r);
    check("hand: undone", chains().chains.length === 1, chains().chains);
  }
  const net = chains({ from: `${first.from[0]}.99`, to: end(first.to) });
  check("hand: a pin that isn't there is said", /has no/.test(net.problem), net);
}

// ---- select. The parts and pins of the root sheet
const text = Object.values(J(save(A))).join("\n");
const symbols = text.split(/\(symbol ?(?=\(lib_(?:id|name) ")/).slice(1).map((t) => ({
  uuid: /\(uuid "([^"]+)"/.exec(t)[1],
  ref: /\(property +"Reference" "([^"]*)"/.exec(t)[1],
  pins: new Map([...t.matchAll(/\(pin "([^"]*)"\(uuid "([^"]+)"/g)].map((m) => [m[1], m[2]])),
}));
const pin = ([ref, number]) => symbols.find((s) => s.ref === ref && s.pins.has(number))?.pins.get(number);
const select = (...uuids) => {
  core.schSelectionSet(A, S(uuids));
  return J(core.schSelectionActions(A)).netChain;
};
{
  const a = select(pin(first.from));
  check("select: a pin at an end", a?.chain === NAME && a.net && a.end === false, { a, first });
  const part = symbols.find((s) => s.ref === first.from[0]);
  check("select: a part", select(part.uuid)?.from === first.from[0], select(part.uuid));
  const two = select(part.uuid, symbols.find((s) => s.ref === first.to[0]).uuid);
  check("select: two parts", two && same([two.from, two.to].sort(), [first.from[0], first.to[0]].sort()), two);
  const flag = symbols.find((s) => s.ref.startsWith("#FLG"));
  check("select: nothing about chains for a note", !flag || select(flag.uuid) === undefined || select(flag.uuid)?.from, select(flag?.uuid));
}

// ---- ends
{
  const other = symbols.filter((s) => !s.ref.startsWith("#")).flatMap((s) => [...s.pins].map(([number, uuid]) => ({ s, number, uuid }))).find(({ uuid }) => {
    const o = select(uuid);
    return o?.chain === NAME && o.end;
  });
  check("ends: a pin on it that isn't one", !!other, first);
  if (other) {
    select(other.uuid);
    const r = J(core.schNetChainEnd(A, 1));
    share("ends", r);
    check("ends: it is the end now", same(chains().chains[0].to, [other.s.ref, other.number]), chains().chains);
    check("ends: not offered again", select(other.uuid)?.end === false, select(other.uuid));
    check("ends: refused for one", !J(core.schNetChainEnd(A, 0)).ok);
    undo(r);
  }
}

// ---- take
{
  select(pin(first.from));
  const before = save(A), out = J(core.schNetChainTake(A));
  check("take: the parts that join it block", out.ok && out.count >= 1 && out.ops.length >= out.count, out);
  if (out.ok) {
    share("take", out);
    // The rest of the chain stays, if two of its nets do
    const now = chains().chains.find((c) => c.name === NAME);
    check("take: the chain has one net less, or is gone", out.left === !!now && (now ? now.nets < first.count : first.count === 2), { now, count: first.count });
    check("take: they no longer join their nets", !chains({ all: true }).potentials.some((p) => same(p.nets, first.nets)), chains().chains);
    undo(out);
    check("take: undone", save(A) === before);
  }
}

// ---- property
{
  const part = symbols.find((s) => s.ref === first.from[0]);
  const get = () => J(core.schItemProperties(A, part.uuid)).properties?.find((p) => p.name === "Passthrough");
  check("property: a symbol's", get()?.value === "Default" && get().choices.length === 3, get());
  const r = J(core.schEditSetProps(A, part.uuid, S({ Passthrough: "Force" })));
  share("property", r);
  check("property: set", get()?.value === "Force" && save(A).includes("passthrough"), get());
  undo(r);
}

// ---- board
{
  share("board: a net class", J(core.schSetupSet(A, S({ kiid: "net-chains", changes: { [`/chains/${NAME}/net_class`]: "FAST" } }))));
  const boardText = readFileSync(join(projectDir, `${name}.kicad_pcb`)), pro = files[`${name}.kicad_pro`];
  const P = core.loadBoard(boardText, pro), Q = core.loadBoard(boardText, pro);
  const read = (state) => J(Buffer.from(state, "base64").toString());
  const state = (h) => read(J(core.collabStateOf(h, "board-net-chains")).state);
  check("board: none at first", same(state(P), { chains: {} }), state(P));
  const opts = S({ allowDuplicateSheetNames: true, replaceFootprints: false, updateFields: false });
  J(core.projectUpdatePcb(P, A, "/fplib", opts, true));
  check("board: a dry run changes nothing", same(state(P), { chains: {} }), state(P));
  const up = J(core.projectUpdatePcb(P, A, "/fplib", opts, false));
  const op = up.ops?.find((o) => o.kiid === "board-net-chains");
  check("board: Update PCB has them", up.ok && op && read(op.after).chains[NAME], { ok: up.ok, error: up.error, ops: up.ops?.length, state: state(P) });
  const chain = state(P).chains[NAME] ?? {};
  check("board: the nets, the pads at the ends, and the class", chain.nets?.length >= 2 && chain.pads?.filter(Boolean).length === 2 && chain.net_class === "FAST", chain);
  const taken = J(core.collabApply(Q, S(up.ops.map((o) => ({ kind: o.kind, kiid: o.kiid, parent: o.parent, state: o.after })))));
  check("board: another copy takes them", taken.ok !== false && same(state(Q), state(P)), { taken, q: state(Q) });
  const textOf = (h) => new TextDecoder().decode(core.collabSave(h));
  check("board: the same files", textOf(P) === textOf(Q) && textOf(Q).includes("net_chain"), { p: textOf(P).length, q: textOf(Q).length });
  const loaded = state(core.loadBoard(new TextEncoder().encode(textOf(Q)), pro)).chains[NAME] ?? {};
  check("board: saved and loaded", same([loaded.nets, loaded.pads], [chain.nets, chain.pads]), loaded);
  const twice = J(core.projectUpdatePcb(P, A, "/fplib", opts, false));
  check("board: a second update leaves them", twice.ok && !twice.ops.some((o) => o.kiid === "board-net-chains"), twice.ops?.map((o) => o.kiid).slice(0, 5));
  if (chain.nets) {
    const v = core.viewerCreate(P, 1200, 900);
    const codes = Array.from({ length: 400 }, (_, i) => i).filter((i) => J(core.viewerHighlightNet(v, S({ nets: [i] }))).chain === NAME);
    const lit = J(core.viewerHighlightNet(v, S({ nets: [codes[0] ?? 0], chain: true, color: "rgb(255, 0, 0)" })));
    check("light: the board's chain", lit.chain === NAME && codes.length === chain.nets.length && same(lit.nets, codes), { lit, codes });
    check("light: only the net, when not asked", J(core.viewerHighlightNet(v, S({ nets: [codes[0]] }))).nets.length === 1);
    check("light: nothing", J(core.viewerHighlightNet(v, "{}")).chain === "");
    // Ends, from the board's own menu
    const offers = (kiid) => {
      core.selectionSet(P, S([kiid]));
      return J(core.boardCommandState(P)).commands.filter((c) => c.startsWith("netChain"));
    };
    check("ends: not offered for an end", !offers(chain.pads[0]).length, offers(chain.pads[0]));
    const pads = [...textOf(P).matchAll(/\(pad "[^"]*"[\s\S]*?\(uuid "([^"]+)"\)/g)].filter((m) => chain.nets.some((n) => m[0].includes(`(net "${n}")`))).map((m) => m[1]);
    const other = pads.find((p) => !chain.pads.includes(p));
    check("ends: offered for another pad on it", other && offers(other).join() === "netChainStart,netChainEnd", { pads, offers: other && offers(other) });
    const moved = J(core.boardNetChainEnd(P, other, 1));
    check("ends: it is the end now", moved.ok && moved.ops.length === 1 && same(state(P).chains[NAME].pads, [chain.pads[0], other]), state(P));
    core.collabApply(P, S(moved.ops.map((o) => ({ kind: "modify", kiid: o.kiid, state: o.before }))));
    check("ends: and back", same(state(P), state(Q)), state(P));
  }
  // (the second update's ops are the first ones to go back)
  for (const r of [twice, up]) {
    const back = [...r.ops].reverse().map((o) => ({ kind: { add: "remove", remove: "add" }[o.kind] ?? "modify", kiid: o.kiid, parent: o.parent, state: o.before }));
    for (const h of r === up ? [P, Q] : [P]) core.collabApply(h, S(back));
  }
  check("board: undone", same(state(P), { chains: {} }) && textOf(P) === textOf(Q), state(P));
}

const failed = checks.filter((c) => !c.ok).length;
console.log(S({ checks: checks.length, failed }));
process.exit(failed ? 1 : 0);
