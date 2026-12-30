// SPDX-License-Identifier: AGPL-3.0-or-later
// M11 h end to end: KiCad's geometric constraints and Toggle Lock with two clients (core-harness/src/constraint_solve.h,
// app/src/collab/tools.ts), with the document server (data dir) and headless Chromium pages (Alice, Bob) on KiCad's
// complex_hierarchy board with constrained lines and circles added left of it. The mouse and keys are the page's own.
//   H1 a line dragged with the mouse takes the line joined to it along: one group, as Bob sees it; Ctrl+Z puts both
//      back in one step, byte for byte
//   H2 Bob changes the joined line's width while Alice drags: after the drop both have the move and the width;
//      Alice's undo takes back only her move
//   H3 Alice and Bob each move the same pair before either has the other's group: the boards are the same after it,
//      and after both undo
//   H4 a circle whose centre is fixed does not follow the pointer: no group, and Bob's view of the drag stays put
//   H5 R on a line whose relations cannot all hold: the status bar has pcbnew's warning
//   H6 L on two items of which one is locked unlocks (the menu says so), on none locked it locks: one group each, one
//      undo
//   H7 Ctrl+C, Ctrl+V of a joined pair brings a constraint of its own: the copies move together
//   H8 right-click > Constraints > Horizontal on a line: level, in one group; the menu has what the line fits
//   H9 Draw > Geometric Constraints > Coincident…: two clicked endpoints meet; the card says what each click takes
//   H10 Fixed Length asks for its value: the measured one first, zero refused; Cancel adds nothing
//   H11 the Geometric Constraints panel: states; rows select, edit, and delete; Bob's list follows
//   H12 a constraint's badge: click, E, double click, Delete
//   H13 badges always, or only those of the item under the pointer
//   H14 a conflicting constraint says so; Remove Geometric Constraints
//   H15 Always Show and Automatic Constraints are each person's own, kept over a reload
//   H16 a phone's hint card
//
//   node constraints.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist>
//                        --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { editsSince } from "./edits-since.mjs";
import { TEST_ORG, signedIn, withTestAccount } from "../../server/test/test-org.ts";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const demos = opt("demos");
const renderer = opt("renderer", "cairo");
const port = Number(opt("port", "8797"));
const BOARD = "complex_hierarchy";

// What the board gets: every item's id ends in its name's number
const id = (n) => `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const L1 = id(1), L2 = id(2), FIXED = id(3), BAD1 = id(4), PLAIN = id(5), OTHER = id(6);
const stroke = `(stroke (width 0.5) (type solid)) (layer "F.SilkS")`;
const line = (n, x1, y1, x2, y2) => `(gr_line (start ${x1} ${y1}) (end ${x2} ${y2}) ${stroke} (uuid "${id(n)}"))`;
const circle = (n, x, y, r) => `(gr_circle (center ${x} ${y}) (end ${x + r} ${y}) ${stroke} (fill no) (uuid "${id(n)}"))`;
const constraint = (n, type, members, value) =>
  `(constraint (type ${type}) (uuid "${id(n)}") (members ${members.map(([item, anchor]) => `(member "${item}" ${anchor})`).join(" ")})${value === undefined ? "" : ` (value ${value})`})`;
const EXTRA = [
  line(1, 50, 60, 60, 61),
  line(2, 60, 61, 61, 71),
  constraint(11, "coincident", [[L1, "end"], [L2, "start"]]),
  circle(3, 55, 85, 3),
  constraint(12, "fixed_position", [[FIXED, "center"]]),
  line(4, 50, 95, 60, 95),
  constraint(13, "horizontal", [[BAD1, "whole"]]),
  constraint(14, "vertical", [[BAD1, "whole"]]),
  constraint(15, "fixed_length", [[BAD1, "whole"]], 10),
  line(5, 50, 105, 60, 106),
  line(6, 50, 110, 60, 111),
].join("\n");

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const server = spawn(
  process.execPath,
  withTestAccount([opt("server"), "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", join(out, "data")]),
  { stdio: ["ignore", "pipe", "pipe"] },
);
const serverLog = [];
server.stdout.on("data", (d) => serverLog.push(String(d)));
server.stderr.on("data", (d) => serverLog.push(String(d)));
await new Promise((resolve, reject) => {
  const t = setInterval(() => {
    if (serverLog.join("").includes("listening on")) {
      clearInterval(t);
      resolve();
    }
  }, 50);
  server.on("exit", (code) => reject(new Error(`server exited ${code}: ${serverLog.join("")}`)));
  setTimeout(() => reject(new Error(`server did not start: ${serverLog.join("")}`)), 60000);
});
const base = `http://127.0.0.1:${port}`;

const result = { renderer, steps: [] };
const browser = await chromium.launch({ headless: true, args: renderer === "webgpu" ? WEBGPU_FLAGS : [] });
const step = (s) => {
  const ok = s.ok === true;
  result.steps.push({ ...s, ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${s.name}${ok ? "" : " " + JSON.stringify(s).slice(0, 2000)}`);
};
const checked = (checks) => ({ ok: Object.values(checks).every((v) => v === true), failedChecks: Object.keys(checks).filter((k) => checks[k] !== true) });
const logs = [];
const live = new Set();

async function open(name, path, viewport = { width: 1400, height: 900 }) {
  const ctx = await browser.newContext(signedIn({ viewport, deviceScaleFactor: 1 }, name));
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => {});
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  await page.goto(`${base}${path}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.drawing, null, { timeout: 180000 });
  await page.waitForTimeout(300);
  live.add(page);
  return { ctx, page, name };
}

const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
const seqOf = (p) => ev(p, () => window.sharedcopper.collab.session.serverSeq);
async function settled(pages) {
  await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.collab.session.settled(20000))));
  const t = Date.now();
  while (Date.now() - t < 20000) {
    const seqs = await Promise.all(pages.map(seqOf));
    if (seqs.every((s) => s === seqs[0])) return;
    await new Promise((r) => setTimeout(r, 200));
  }
}
const textOf = (p) => ev(p, () => window.sharedcopper.collab.boardText());
/** A graphic's points and width in a board's text, as "x,y x,y w". */
function shape(text, kiid) {
  const end = text.indexOf(`(uuid "${kiid}")`);
  if (end < 0) return null;
  const block = text.slice(Math.max(text.lastIndexOf("(gr_line", end), text.lastIndexOf("(gr_circle", end)), end);
  const n = (re) => (block.match(re) ?? []).slice(1).map(Number);
  return { a: n(/\((?:start|center) ([-\d.]+) ([-\d.]+)\)/), b: n(/\(end ([-\d.]+) ([-\d.]+)\)/), width: n(/\(width ([-\d.]+)\)/)[0] };
}
const near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.003;
const moved = (p, dx, dy) => [p[0] + dx, p[1] + dy];
const at = (p, x, y) => ev(p, ([wx, wy]) => window.sharedcopper.collab.toClient(wx, wy), [x * 1e6, y * 1e6]);
async function clickAt(p, x, y, modifiers = []) {
  const q = await at(p, x, y);
  for (const m of modifiers) await p.page.keyboard.down(m);
  await p.page.mouse.move(q.x, q.y);
  await p.page.mouse.click(q.x, q.y);
  for (const m of modifiers) await p.page.keyboard.up(m);
}
/** @a kiids are what is selected (waited for). */
const selected = (p, kiids) =>
  p.page
    .waitForFunction((k) => JSON.stringify([...window.sharedcopper.collab.tool.selection].sort()) === JSON.stringify([...k].sort()), kiids, { timeout: 10000 })
    .then(() => true, () => false);
/** Alice presses at one world point (mm) and moves to the other; the button stays down. */
async function pressAndMove(p, from, to) {
  const a = await at(p, ...from), b = await at(p, ...to);
  await p.page.mouse.move(a.x, a.y);
  await p.page.mouse.down();
  for (let i = 1; i <= 8; i++) await p.page.mouse.move(a.x + ((b.x - a.x) * i) / 8, a.y + ((b.y - a.y) * i) / 8);
  await p.page.waitForTimeout(150);
}
async function hashes(alice, bob) {
  const a = await ev(alice, () => window.sharedcopper.collab.boardHash());
  const b = await ev(bob, () => window.sharedcopper.collab.boardHash());
  const s = await ev(alice, () => window.sharedcopper.collab.serverHash());
  return { same: a === b && b === s.hash, hash: s.hash };
}
/** After a key that edits: Alice's group is on the server (the key's work is asynchronous). */
const grouped = (p, seq) =>
  p.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, seq, { timeout: 15000 }).then(() => true, () => false);
const statusSays = (p, text) =>
  p.page.waitForFunction((x) => document.querySelector("#status")?.textContent.includes(x), text, { timeout: 15000 }).then(() => true, () => false);
async function undo(p) {
  await p.page.evaluate(() => document.activeElement?.blur());
  const seq = await seqOf(p);
  await p.page.keyboard.press("Control+z");
  await grouped(p, seq);
}

try {
  const source = await readFile(join(demos, BOARD, `${BOARD}.kicad_pcb`), "utf8");
  const f = new FormData();
  f.append("pcb", new Blob([source.replace(/\)\s*$/, `${EXTRA}\n)\n`)]), `${BOARD}.kicad_pcb`);
  f.append("pro", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pro`))]), `${BOARD}.kicad_pro`);
  f.append("title", "Constraints");
  f.append("by", "Alice");
  f.set("org", TEST_ORG);
  const r = await fetch(`${base}/api/boards`, { method: "POST", body: f });
  const board = await r.json();
  if (!r.ok) throw new Error(`upload failed: ${JSON.stringify(board)}`);
  const alice = await open("Alice", board.url);
  const bob = await open("Bob", board.url);
  for (const p of [alice, bob]) await ev(p, () => window.sharedcopper.collab.view.setViewport(40e6, 50e6, 90000));

  // H1
  {
    const h0 = await hashes(alice, bob);
    const t0 = await textOf(bob);
    const s0 = await seqOf(alice);
    await clickAt(alice, 55, 60.5);
    const picked = await selected(alice, [L1]);
    await pressAndMove(alice, [55, 60.5], [58, 64.5]);
    await alice.page.screenshot({ path: join(out, "drag.png") });
    await alice.page.mouse.up();
    await settled([alice, bob]);
    const s1 = await seqOf(alice);
    const t1 = await textOf(bob);
    const was = { l1: shape(t0, L1), l2: shape(t0, L2) }, is = { l1: shape(t1, L1), l2: shape(t1, L2) };
    const h1 = await hashes(alice, bob);
    await undo(alice);
    await settled([alice, bob]);
    const h2 = await hashes(alice, bob);
    step({
      name: "H1 a dragged line takes the line joined to it along in one group; one undo puts both back",
      ...checked({
        picked,
        moved: near(is.l1.a, moved(was.l1.a, 3, 4)) && near(is.l1.b, moved(was.l1.b, 3, 4)),
        joined: near(is.l1.b, is.l2.a),
        oneGroup: (await editsSince(alice, s0, s1)) === 1,
        same: h1.same,
        undone: h2.same && h2.hash === h0.hash,
      }),
      was,
      is,
      groups: s1 - s0,
    });
  }

  // H2
  {
    const h0 = await hashes(alice, bob);
    const t0 = await textOf(bob);
    await selected(alice, [L1]);
    await pressAndMove(alice, [55, 60.5], [58, 60.5]);
    const set = await ev(bob, (kiid) => window.sharedcopper.collab.setProps(kiid, { "Line Width": 900000 }), L2);
    await bob.page.waitForTimeout(400);
    await alice.page.mouse.up();
    await settled([alice, bob]);
    const t1 = await textOf(alice);
    const h1 = await hashes(alice, bob);
    await undo(alice);
    await settled([alice, bob]);
    const t2 = await textOf(bob);
    const h2 = await hashes(alice, bob);
    await undo(bob);
    await settled([alice, bob]);
    const h3 = await hashes(alice, bob);
    const l = (t) => shape(t, L2);
    step({
      name: "H2 Bob's change of the joined line during Alice's drag: both stay; Alice's undo takes back only her move",
      ...checked({
        set: set.ok === true,
        both: near(l(t1).a, moved(l(t0).a, 3, 0)) && l(t1).width === 0.9,
        same: h1.same && h2.same,
        aliceUndone: near(l(t2).a, l(t0).a) && l(t2).width === 0.9,
        bothUndone: h3.same && h3.hash === h0.hash,
      }),
      before: l(t0),
      after: l(t1),
      undone: l(t2),
      set,
    });
  }

  // H3
  {
    const h0 = await hashes(alice, bob);
    const move = (p, kiid, dx, dy) => ev(p, ([k, x, y]) => window.sharedcopper.collab.moveBy([k], x, y), [kiid, dx * 1e6, dy * 1e6]);
    const [ma, mb] = await Promise.all([move(alice, L1, 2, 0), move(bob, L2, 0, 3)]);
    await settled([alice, bob]);
    const h1 = await hashes(alice, bob);
    const t1 = await textOf(bob);
    await undo(alice);
    await undo(bob);
    await settled([alice, bob]);
    const h2 = await hashes(alice, bob);
    step({
      name: "H3 Alice and Bob move the joined pair at once: the same boards, and again after both undo",
      ...checked({ moved: ma.ok === true && mb.ok === true, same: h1.same, undone: h2.same && h2.hash === h0.hash }),
      l1: shape(t1, L1),
      l2: shape(t1, L2),
    });
  }

  // H4
  {
    const s0 = await seqOf(alice);
    const t0 = await textOf(bob);
    await clickAt(alice, 55, 88);
    const picked = await selected(alice, [FIXED]);
    await pressAndMove(alice, [55, 88], [70, 92]);
    const seen = await ev(bob, () => [...window.sharedcopper.collab.session.peers.values()].map((p) => p.presence?.drag).find(Boolean) ?? null);
    await alice.page.mouse.up();
    await settled([alice, bob]);
    const t1 = await textOf(bob);
    step({
      name: "H4 a circle with a fixed centre does not follow the pointer: no group; Bob's view of the drag stays put",
      ...checked({
        picked,
        noGroup: (await seqOf(alice)) === s0,
        unchanged: t0 === t1,
        presence: !seen || (seen.dx === 0 && seen.dy === 0),
      }),
      seen,
    });
  }

  // H5
  {
    await clickAt(alice, 55, 95);
    const picked = await selected(alice, [BAD1]);
    await alice.page.keyboard.press("r");
    const warned = await statusSays(alice, "A geometric constraint could not be satisfied");
    await settled([alice, bob]);
    const status = await alice.page.locator("#status").textContent();
    const same = (await hashes(alice, bob)).same;
    step({
      name: "H5 an edit that leaves a constraint unsatisfied says so in the status bar",
      ...checked({ picked, warned, same }),
      status,
    });
  }

  // H6
  {
    const h0 = await hashes(alice, bob);
    const locked = async () => Promise.all([PLAIN, OTHER].map((k) => ev(bob, (kiid) => window.sharedcopper.collab.info(kiid).then((i) => i.locked), k)));
    await clickAt(alice, 55, 105.5);
    const one = await selected(alice, [PLAIN]);
    const sL = await seqOf(alice);
    await alice.page.keyboard.press("l");
    await grouped(alice, sL);
    await settled([alice, bob]);
    const first = await locked();
    await clickAt(alice, 55, 110.5, ["Shift"]);
    const two = await selected(alice, [PLAIN, OTHER]);
    const q = await at(alice, 55, 110.5);
    await alice.page.mouse.click(q.x, q.y, { button: "right" });
    await alice.page.waitForFunction(() => window.sharedcopper.collab.contextMenu.isOpen, null, { timeout: 10000 });
    const mixedLabel = (await ev(alice, () => window.sharedcopper.collab.contextMenu.menu.labels)).filter((l) => /^(Unl|L)ock/.test(l));
    await alice.page.keyboard.press("Escape");
    const still = await selected(alice, [PLAIN, OTHER]);
    const s0 = await seqOf(alice);
    await alice.page.keyboard.press("l");
    await grouped(alice, s0);
    await settled([alice, bob]);
    const unlocked = await locked();
    const s1 = await seqOf(alice);
    await alice.page.keyboard.press("l");
    await grouped(alice, s1);
    await settled([alice, bob]);
    const both = await locked();
    const s2 = await seqOf(alice);
    const status = await alice.page.locator("#status").textContent();
    await undo(alice);
    await settled([alice, bob]);
    const undone = await locked();
    await undo(alice);
    await undo(alice);
    await settled([alice, bob]);
    const h1 = await hashes(alice, bob);
    step({
      name: "H6 Toggle Lock by pcbnew's rule: any locked unlocks, none locks; one group and one undo for both items",
      ...checked({
        one,
        two,
        still,
        first: String(first) === "true,false",
        mixedLabel: mixedLabel.length === 1 && mixedLabel[0].startsWith("Unlock Selection"),
        unlocked: String(unlocked) === "false,false",
        both: String(both) === "true,true",
        oneGroup: (await editsSince(alice, s1, s2)) === 1,
        status: status.includes("Locked 2 items"),
        undone: String(undone) === "false,false",
        restored: h1.same && h1.hash === h0.hash,
      }),
      mixedLabel,
      status,
      first,
      unlocked,
      both,
      undone,
    });
  }

  // H7
  {
    const t0 = await textOf(bob);
    const count = (t) => (t.match(/\(constraint\b/g) ?? []).length;
    await clickAt(alice, 55, 60.5);
    await selected(alice, [L1]);
    await clickAt(alice, 60.5, 66, ["Shift"]);
    const two = await selected(alice, [L1, L2]);
    await alice.page.keyboard.press("Control+c");
    await alice.page.waitForTimeout(300);
    const to = await at(alice, 75, 70);
    await alice.page.mouse.move(to.x, to.y);
    await alice.page.keyboard.press("Control+v");
    await alice.page.waitForFunction((old) => window.sharedcopper.collab.tool.selection.length === 2 && !window.sharedcopper.collab.tool.selection.includes(old), L1, { timeout: 15000 });
    await alice.page.mouse.click(to.x, to.y);
    await settled([alice, bob]);
    const copies = await ev(alice, () => [...window.sharedcopper.collab.tool.selection]);
    const t1 = await textOf(bob);
    const r1 = await ev(alice, (k) => window.sharedcopper.collab.moveBy([k], 4e6, 0), copies[0]);
    await settled([alice, bob]);
    const t2 = await textOf(bob);
    const [c, d] = copies.map((k) => shape(t2, k));
    step({
      name: "H7 a copied pair has a constraint of its own: its lines move together, the originals stay",
      ...checked({
        two,
        copied: copies.length === 2,
        constraint: count(t1) - count(t0) === 1,
        moved: r1.ok === true && r1.ops.length === 2,
        joined: !!c && !!d && (near(c.b, d.a) || near(d.b, c.a)),
        originals: JSON.stringify(shape(t2, L1)) === JSON.stringify(shape(t0, L1)),
        same: (await hashes(alice, bob)).same,
      }),
      c,
      d,
      constraints: [count(t0), count(t1)],
    });
  }

  // ---- The constraint tool (M11 h2)
  const tool = (p) => ev(p, () => window.sharedcopper.collab.constraints.idle());
  const inMenu = (p, label) => p.page.locator(`.popup-menu [role="menuitem"][data-label="${label}"]`);
  /** The board's constraints as "type@item,item" (the test's items by number), sorted. */
  const relations = (t) =>
    t
      .split(/\(constraint\b/)
      .slice(1)
      .map((c) => {
        const ids = [...c.matchAll(/\(member "([^"]+)"/g)].map((k) => (k[1].startsWith("c0000000") ? Number(k[1].slice(-12)) : "new"));
        return `${/\(type (\w+)\)/.exec(c)?.[1]}@${ids.join(",")}`;
      })
      .sort();
  /** Right-click at a world point, then Constraints > @a label in the menu. */
  async function fromContext(p, x, y, label) {
    const q = await at(p, x, y);
    await p.page.mouse.click(q.x, q.y, { button: "right" });
    await p.page.waitForFunction(() => window.sharedcopper.collab.contextMenu.isOpen, null, { timeout: 10000 });
    await inMenu(p, "Constraints").click();
    await inMenu(p, label).waitFor({ timeout: 10000 });
    const labels = await ev(p, () => window.sharedcopper.collab.contextMenu.menu.submenuLabels);
    await inMenu(p, label).click();
    return labels;
  }
  /** A constraint's badge: 16 px up and right of what it labels (CONSTRAINT_OVERLAY::BadgeScreenOffset()). */
  async function badgeAt(p, x, y) {
    const q = await at(p, x, y);
    return { x: q.x + 16, y: q.y - 16 };
  }
  const dialogIs = (p, state) => p.page.locator("#constraint-value").waitFor({ state, timeout: 10000 }).then(() => true, () => false);
  const value = (p) => p.page.locator("#constraint-value input[type=text]");
  async function answer(p, text) {
    await value(p).fill(text);
    await value(p).press("Enter");
  }
  const lengthOf = (l) => Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]);
  const middle = (l) => [(l.a[0] + l.b[0]) / 2, (l.a[1] + l.b[1]) / 2];

  // H8
  {
    const h0 = await hashes(alice, bob);
    const s0 = await seqOf(alice);
    await alice.page.keyboard.press("Escape");
    await clickAt(alice, 55, 105.5);
    const picked = await selected(alice, [PLAIN]);
    const labels = await fromContext(alice, 55, 105.5, "Horizontal");
    await tool(alice);
    await settled([alice, bob]);
    const t1 = await textOf(bob);
    const s1 = await seqOf(alice);
    const l = shape(t1, PLAIN);
    const same = (await hashes(alice, bob)).same;
    await undo(alice);
    await settled([alice, bob]);
    const h1 = await hashes(alice, bob);
    step({
      name: "H8 Constraints > Horizontal on a selected line: it is level, in one group; the menu has what the line fits; one undo",
      ...checked({
        picked,
        fits: ["Horizontal", "Vertical", "Fixed Length", "Coincident…"].every((x) => labels.includes(x)) && !labels.includes("Parallel") && !labels.includes("Fixed Radius"),
        level: l.a[1] === l.b[1],
        added: relations(t1).includes("horizontal@5"),
        oneGroup: (await editsSince(alice, s0, s1)) === 1,
        same,
        undone: h1.same && h1.hash === h0.hash,
      }),
      labels,
      l,
    });
  }

  // H9
  {
    const h0 = await hashes(alice, bob);
    const s0 = await seqOf(alice);
    const hint = alice.page.locator(".constraint-hint");
    await alice.page.keyboard.press("Escape");
    await alice.page.locator("#tool-draw").click();
    await inMenu(alice, "Geometric Constraints").click();
    await inMenu(alice, "Coincident…").click();
    await hint.waitFor({ state: "visible", timeout: 10000 });
    const first = await hint.locator(".draw-hint-text").textContent();
    await clickAt(alice, 60, 106);
    await tool(alice);
    const second = await hint.locator(".draw-hint-text").textContent();
    await alice.page.screenshot({ path: join(out, "pick.png") });
    await clickAt(alice, 50, 110);
    await tool(alice);
    await settled([alice, bob]);
    const t1 = await textOf(bob);
    const s1 = await seqOf(alice);
    const over = await hint.isHidden();
    const same = (await hashes(alice, bob)).same;
    await undo(alice);
    await settled([alice, bob]);
    const h1 = await hashes(alice, bob);
    step({
      name: "H9 Draw > Geometric Constraints > Coincident…: two clicked endpoints meet; the card says what each click takes",
      ...checked({
        first: first.startsWith("Coincident: Click a point"),
        second: second.includes("join it to"),
        joined: near(shape(t1, PLAIN).b, shape(t1, OTHER).a),
        added: relations(t1).includes("coincident@5,6"),
        oneGroup: (await editsSince(alice, s0, s1)) === 1,
        over,
        same,
        undone: h1.same && h1.hash === h0.hash,
      }),
      first,
      second,
      groups: s1 - s0,
    });
  }

  // H10
  {
    const s0 = await seqOf(alice);
    await clickAt(alice, 55, 105.5);
    await selected(alice, [PLAIN]);
    await fromContext(alice, 55, 105.5, "Fixed Length");
    const opened = await dialogIs(alice, "visible");
    const measured = Number(await value(alice).inputValue());
    await alice.page.screenshot({ path: join(out, "value.png") });
    await answer(alice, "0");
    await tool(alice);
    const refused = (await alice.page.locator("#constraint-value .dlg-error").textContent()) ?? "";
    const stays = await alice.page.locator("#constraint-value").isVisible();
    await answer(alice, "15");
    const closed = await dialogIs(alice, "hidden");
    await tool(alice);
    await settled([alice, bob]);
    const s1 = await seqOf(alice);
    const l = shape(await textOf(bob), PLAIN);
    // Cancel leaves the board as it is
    await clickAt(alice, 55, 110.5);
    await selected(alice, [OTHER]);
    await fromContext(alice, 55, 110.5, "Fixed Length");
    await dialogIs(alice, "visible");
    await alice.page.keyboard.press("Escape");
    await dialogIs(alice, "hidden");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.constraints.state.pending === null, null, { timeout: 10000 }).catch(() => {});
    const after = await tool(alice);
    step({
      name: "H10 Fixed Length asks for its value: the measured one first, zero refused, 15 mm set in one group; Cancel adds nothing",
      ...checked({
        opened,
        measured: Math.abs(measured - Math.hypot(10, 1)) < 0.001,
        refused: refused.length > 0 && stays,
        closed,
        length: Math.abs(lengthOf(l) - 15) < 0.002,
        oneGroup: (await editsSince(alice, s0, s1)) === 1,
        cancelled: (await seqOf(alice)) === s1 && after.pending === null,
      }),
      measured,
      refused,
      l,
    });
  }

  // H11
  {
    const rows = (p) => p.page.locator("#constraints-list .net-row");
    const count = relations(await textOf(bob)).length;
    for (const p of [alice, bob]) await ev(p, () => window.sharedcopper.collab.constraintsPanel.show());
    const n0 = await rows(alice).count();
    const states = await ev(alice, () => window.sharedcopper.collab.constraintsPanel.rows.map((r) => [r.type, r.state]));
    await alice.page.screenshot({ path: join(out, "panel.png") });
    const joint = rows(alice).filter({ hasText: "Coincident" }).first();
    await joint.locator("td").nth(2).click();
    const both = await selected(alice, [L1, L2]);
    await alice.page.waitForTimeout(600);
    await joint.locator("td").nth(1).click();
    const one = await selected(alice, [L2]);
    // A double click edits the value; Bob's list follows
    await rows(alice).filter({ hasText: "15" }).first().locator("td").nth(2).dblclick();
    const opened = await dialogIs(alice, "visible");
    await answer(alice, "12");
    await dialogIs(alice, "hidden");
    await settled([alice, bob]);
    const bobs = await bob.page
      .waitForFunction(() => window.sharedcopper.collab.constraintsPanel.rows.some((r) => r.type === "fixed_length" && Math.abs(r.value - 12e6) < 1), null, { timeout: 10000 })
      .then(() => true, () => false);
    const l = shape(await textOf(bob), PLAIN);
    // Delete takes it off; one undo brings it back
    const h0 = await hashes(alice, bob);
    await rows(alice).filter({ hasText: "12" }).first().focus();
    await alice.page.keyboard.press("Delete");
    await tool(alice);
    await settled([alice, bob]);
    const gone = await bob.page
      .waitForFunction((n) => document.querySelectorAll("#constraints-list .net-row").length === n, n0 - 1, { timeout: 10000 })
      .then(() => true, () => false);
    await undo(alice);
    await settled([alice, bob]);
    const h1 = await hashes(alice, bob);
    for (const p of [alice, bob]) await ev(p, () => window.sharedcopper.collab.constraintsPanel.hide());
    step({
      name: "H11 the Geometric Constraints panel: every constraint with its state; rows select, edit, and delete; Bob's list follows",
      ...checked({
        all: n0 === count,
        // (horizontal, vertical, and 10 mm long cannot all hold)
        over: states.some(([, s]) => s === "over"),
        ok: states.some(([, s]) => s === "ok"),
        both,
        one,
        opened,
        bobs,
        length: Math.abs(lengthOf(l) - 12) < 0.002,
        gone,
        undone: h1.same && h1.hash === h0.hash,
      }),
      n0,
      count,
      states,
    });
  }

  // H12
  for (const p of [alice, bob]) await ev(p, () => window.sharedcopper.collab.view.setViewport(40e6, 50e6, 90000));
  {
    const h0 = await hashes(alice, bob);
    await alice.page.keyboard.press("Escape");
    await clickAt(alice, 45, 115);
    await ev(alice, () => window.sharedcopper.collab.constraints.setAlways(true));
    await alice.page.waitForTimeout(300);
    await alice.page.screenshot({ path: join(out, "badges.png") });
    const b = await badgeAt(alice, ...middle(shape(await textOf(alice), PLAIN)));
    await alice.page.mouse.move(b.x, b.y);
    await alice.page.mouse.click(b.x, b.y);
    const badge = await alice.page
      .waitForFunction(() => window.sharedcopper.collab.constraints.selected?.type === "fixed_length", null, { timeout: 10000 })
      .then(() => true, () => false);
    const none = await selected(alice, []);
    await alice.page.keyboard.press("e");
    const byKey = await dialogIs(alice, "visible");
    await alice.page.keyboard.press("Escape");
    await dialogIs(alice, "hidden");
    await alice.page.waitForTimeout(600);
    await alice.page.mouse.dblclick(b.x, b.y);
    const byDouble = await dialogIs(alice, "visible");
    await alice.page.keyboard.press("Escape");
    await dialogIs(alice, "hidden");
    await alice.page.waitForTimeout(600);
    await alice.page.mouse.click(b.x, b.y);
    await alice.page.waitForFunction(() => !!window.sharedcopper.collab.constraints.selected, null, { timeout: 10000 }).catch(() => {});
    await alice.page.keyboard.press("Delete");
    await alice.page.waitForTimeout(300);
    await tool(alice);
    await settled([alice, bob]);
    const t1 = await textOf(bob);
    await undo(alice);
    await settled([alice, bob]);
    const h1 = await hashes(alice, bob);
    step({
      name: "H12 a badge: a click selects the constraint, E and a double click ask for its value, Delete removes it and not the line",
      ...checked({
        badge,
        none,
        byKey,
        byDouble,
        removed: !relations(t1).includes("fixed_length@5"),
        lineStays: shape(t1, PLAIN) !== null,
        undone: h1.same && h1.hash === h0.hash,
      }),
      relations: relations(t1),
    });
  }

  // H13
  {
    const mid = middle(shape(await textOf(alice), PLAIN));
    const clip = async () => {
      const q = await badgeAt(alice, ...mid);
      return (await alice.page.screenshot({ clip: { x: q.x - 8, y: q.y - 8, width: 16, height: 16 } })).toString("base64");
    };
    const pointAt = async (x, y) => {
      const q = await at(alice, x, y);
      await alice.page.mouse.move(q.x, q.y);
      await tool(alice);
      await alice.page.waitForTimeout(400);
    };
    await pointAt(45, 115);
    const always = await clip();
    await fromContext(alice, 45, 115, "Show Geometric Constraints on Hover Only");
    await pointAt(45, 115);
    const off = await clip();
    await pointAt(...mid);
    const hovered = await clip();
    await pointAt(45, 115);
    const left = await clip();
    step({
      name: "H13 badges show always, or only those of the item under the pointer",
      ...checked({ always: always !== off, hovered: hovered !== off, left: left === off }),
    });
  }

  // H14
  {
    await clickAt(alice, 55, 60.5);
    await selected(alice, [L1]);
    const h0 = await hashes(alice, bob);
    for (const label of ["Horizontal", "Vertical"]) {
      await fromContext(alice, 55, 60.5, label);
      await tool(alice);
      await settled([alice, bob]);
      const l = shape(await textOf(alice), L1);
      if (label === "Horizontal") await clickAt(alice, ...middle(l));
    }
    const said = await alice.page.locator("#status").textContent();
    // All of the line's go, the join to the other line included
    const [x, y] = middle(shape(await textOf(alice), L1));
    await clickAt(alice, x, y);
    await selected(alice, [L1]);
    await fromContext(alice, x, y, "Remove Geometric Constraints");
    await tool(alice);
    await settled([alice, bob]);
    const bare = relations(await textOf(bob));
    for (let i = 0; i < 3; i++) {
      await undo(alice);
      await settled([alice, bob]);
    }
    const h1 = await hashes(alice, bob);
    step({
      name: "H14 a constraint against another says so; Remove Geometric Constraints takes all of an item's off",
      ...checked({
        said: said.includes("conflicts with existing constraints"),
        bare: !bare.some((r) => /[@,]1(,|$)/.test(r)),
        undone: h1.same && h1.hash === h0.hash,
      }),
      said,
      bare,
    });
  }

  // H15
  {
    await ev(alice, () => window.sharedcopper.collab.constraints.setAlways(true));
    await ev(alice, () => window.sharedcopper.collab.constraints.setAuto(false));
    await alice.page.waitForTimeout(1500);
    await alice.page.reload();
    await alice.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.drawing, null, { timeout: 180000 });
    const mine = await tool(alice);
    const theirs = await tool(bob);
    step({
      name: "H15 Always Show and Automatic Constraints are each person's own, and kept over a reload",
      ...checked({ mine: mine.always === true && mine.auto === false, theirs: theirs.always === false && theirs.auto === true }),
      mine,
      theirs,
    });
  }

  // H16
  {
    const phone = await open("Carol", board.url, { width: 390, height: 844 });
    await ev(phone, () => void window.sharedcopper.collab.constraints.start("coincident"));
    const hint = phone.page.locator(".constraint-hint");
    await hint.waitFor({ state: "visible", timeout: 10000 });
    const box = await hint.boundingBox();
    const button = await hint.locator("button").boundingBox();
    await phone.page.screenshot({ path: join(out, "phone.png") });
    await hint.locator("button").click();
    await tool(phone);
    step({
      name: "H16 on a phone the card fits, and its button ends the picking",
      ...checked({
        fits: box.x >= 0 && box.x + box.width <= 390,
        ended: (await hint.isHidden()) && (await ev(phone, () => !window.sharedcopper.collab.constraints.picking)),
      }),
      box,
      button,
    });
  }
} catch (e) {
  step({ name: "exception", ok: false, error: String(e?.stack || e) });
  let i = 0;
  for (const p of live) await p.screenshot({ path: join(out, `exception-${i++}.png`) }).catch(() => {});
}

result.logs = logs.slice(0, 200);
result.serverLog = serverLog.join("").split("\n").slice(-80);
await writeFile(join(out, `results-${renderer}.json`), JSON.stringify(result, null, 2));
await browser.close();
server.kill("SIGTERM");
const failed = result.steps.filter((s) => !s.ok);
console.error(`${result.steps.length - failed.length}/${result.steps.length} steps passed (${renderer})`);
process.exit(failed.length ? 1 : 0);
