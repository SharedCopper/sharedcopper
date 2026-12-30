// SPDX-License-Identifier: AGPL-3.0-or-later
// Moving items on a board as KiCad's tools do, end to end (tools.ts, move-commands.ts, point-picker.ts; the core's
// core-harness/src/move_aim.cpp): with the mouse and the keys, the right-click menu's Move submenu, Copy with Reference,
// Mirror About a Line, Set Offset Between Points, and what moves snap to, with the document server (data dir) and two
// headless Chromium pages (Alice, Bob) on the board of the commands' tests. Every drop is one op group that Bob gets, and
// Alice's undo takes back.
//   V1 a part dragged with the mouse lands on the grid; with M, Ctrl held takes it off the grid at once
//   V2 Move > Move with Reference…: a pad picked first is what lands at the click
//   V3 Move > Move Individually: a click places one, Tab skips one, Esc stops; the note says which one is held
//   V4 P: three parts side by side, one change; T: a part by its name; Shift+O: the nearest one to route to
//   V5 Copy with Reference…: the paste has the picked pad at the pointer
//   V6 Mirror About a Line…, and Position > Set Offset Between Points…
//   V7 Snap to > Pads: a track's end lands on a pad, and the choice is kept for the next visit
//   V8 a pick ends with Esc, its Cancel button, or another tool, and nothing changes
//   V9 on a phone's width the note and the dialogs fit
//   V11 courtyards that overlap are filled in while a part moves, with M and with the router's drag (D)
//
//   node board-moves.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --out <dir>
//                        [--renderer cairo|webgpu] [--only V4]
import { spawn } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { editsSince } from "./edits-since.mjs";
import { board, id } from "../../core-harness/test/board-commands-board.mjs";
import { TEST_ORG, signedIn, withTestAccount } from "../../server/test/test-org.ts";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const renderer = opt("renderer", "cairo");
const only = opt("only", "");
const port = Number(opt("port", "8799"));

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
const step = (name, checks, more = {}) => {
  const failedChecks = Object.keys(checks).filter((k) => checks[k] !== true);
  const ok = !failedChecks.length;
  result.steps.push({ name, ok, failedChecks, ...more });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${failedChecks.join(", ")} ${JSON.stringify(more).slice(0, 1500)}`}`);
};
const logs = [];
const live = new Set();

async function open(name, path, viewport = { width: 1400, height: 900 }) {
  const ctx = await browser.newContext(signedIn({ viewport, deviceScaleFactor: 1 }, name));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  await page.goto(`${base}${path}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.drawing, null, { timeout: 180000 });
  await page.waitForTimeout(300);
  live.add(page);
  page.on("close", () => live.delete(page));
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
    await new Promise((r) => setTimeout(r, 100));
  }
}
const info = (p, kiid) => ev(p, (k) => window.sharedcopper.collab.info(k), typeof kiid === "number" ? id(kiid) : kiid);
/** Every item of the board, by the end of its KIID or (a new one) all of it, with its class and layer. */
const items = async (p) => {
  const text = await ev(p, () => window.sharedcopper.collab.boardText());
  return [...text.matchAll(/\n\t\((segment|arc|via|gr_line|gr_arc|gr_rect|gr_poly|zone|footprint)\b[\s\S]*?\n\t\)/g)].map(([t, kind]) => ({
    kind,
    kiid: t.match(/\(uuid "([^"]+)"\)/)?.[1],
    layer: t.match(/\(layers? "([^"]+)"/)?.[1],
    filled: t.includes("(filled_polygon"),
    net: t.match(/\(net (?:\d+ )?"([^"]*)"\)/)?.[1],
  }));
};
const count = (list, kind) => list.filter((i) => i.kind === kind).length;
const selected = (p) => ev(p, () => window.sharedcopper.collab.tool.selection);
const selectedNumbers = async (p) => (await selected(p)).map((k) => Number(k.slice(-12))).sort((a, b) => a - b);
const status = (p) => p.page.locator("#status").textContent();
async function select(p, ...n) {
  await ev(p, (k) => window.sharedcopper.collab.select(k), n.map(id));
  await ev(p, () => window.sharedcopper.collab.tool.settledSelection());
}

/** The view from (x0, y0), in mm, @a across mm wide. */
async function zoomTo(p, x0, y0, across) {
  await ev(
    p,
    async ([x, y, a]) => {
      const st = document.getElementById("stage").getBoundingClientRect();
      const nmPerPx = (a * 1e6) / st.width;
      await window.sharedcopper.collab.view.setViewport(x * 1e6, y * 1e6, nmPerPx);
    },
    [x0, y0, across],
  );
  await p.page.waitForTimeout(150);
}
const at = (p, x, y) =>
  ev(
    p,
    (q) => {
      const v = window.sharedcopper.collab.view;
      const c = v.worldToCss(q[0] * 1e6, q[1] * 1e6);
      const r = v.canvas.getBoundingClientRect();
      return { x: r.left + c.x, y: r.top + c.y };
    },
    [x, y],
  );
async function pointAt(p, x, y) {
  const q = await at(p, x, y);
  await p.page.mouse.move(q.x, q.y, { steps: 3 });
  await p.page.waitForTimeout(50);
  return q;
}
const entry = (p, name) => p.page.locator(`[role="menu"] [data-id="${name}"]`);
/** Right-click at (x, y) mm, then the entries' ids one after another: submenus, and at last a command. */
async function menu(p, x, y, ...ids) {
  const q = await pointAt(p, x, y);
  await p.page.mouse.click(q.x, q.y, { button: "right" });
  await p.page.waitForSelector('[role="menu"]', { timeout: 10000 });
  for (const i of ids) await entry(p, i).first().click();
}
const labels = (p) => p.page.locator('[role="menu"]').last().locator('[role^="menuitem"]').evaluateAll((els) => els.map((e) => e.dataset.label ?? e.textContent));

let alice, bob;
/** Do @a act on Alice's page: one group, which @a look checks on Bob's; then Alice's undo gives the board back. */
async function change(name, act, look) {
  const s0 = await seqOf(alice);
  const before = await items(bob);
  const print = JSON.stringify(before);
  await act();
  await alice.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0, { timeout: 15000 }).catch(() => {});
  await settled([alice, bob]);
  const one = (await editsSince(bob, s0)) === 1;
  const after = await items(bob);
  const checks = await look(after, before);
  await ev(alice, () => window.sharedcopper.collab.session.undo());
  await alice.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0 + 1, { timeout: 15000 }).catch(() => {});
  await settled([alice, bob]);
  const undone = JSON.stringify(await items(bob)) === print;
  step(name, { oneGroup: one, ...checks, undone }, { status: await status(alice), after: after.filter((i) => !print.includes(i.kiid)) });
}
const ok = (d) => d.locator('button[type="submit"]').click();
async function enter(d, label, text) {
  const e = d.getByLabel(label, { exact: true });
  await e.fill(text);
  await e.dispatchEvent("change");
}
const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });
const wanted = (name) => !only || only.split(",").includes(name);

const place = async (p, n) => {
  const i = await info(p, n);
  return [i.x / 1e6, i.y / 1e6];
};
const same = (a, b, by = 1e-6) => a.every((v, i) => Math.abs(v - b[i]) <= by);
const click = async (p, x, y) => {
  const q = await pointAt(p, x, y);
  await p.page.mouse.click(q.x, q.y);
};
const hint = (p) => p.page.locator(".step-hint:not([hidden])");
const hintText = async (p) => ((await hint(p).isVisible()) ? hint(p).locator(".draw-hint-text").textContent() : "");
const waitHint = (p, text) => p.page.waitForFunction((t) => [...document.querySelectorAll(".step-hint:not([hidden]) .draw-hint-text")].some((e) => e.textContent.includes(t)), text, { timeout: 10000 });
/** The items follow the pointer, and the core has them. */
const holding = (p) => p.page.waitForFunction(() => window.sharedcopper.collab.tool.holding && window.sharedcopper.collab.session.dragging, null, { timeout: 10000 });
const idle = (p) => p.page.waitForFunction(() => !window.sharedcopper.collab.tool.keyboardDragging && !window.sharedcopper.collab.session.dragging, null, { timeout: 10000 });
const grid = (p, nm) =>
  ev(
    p,
    (v) => {
      const s = document.getElementById("grid");
      s.value = String(v);
      s.dispatchEvent(new Event("change"));
    },
    nm,
  );
const key = (p, k) => p.page.keyboard.press(k);

try {
  const f = new FormData();
  f.append("pcb", new Blob([board]), "moves.kicad_pcb");
  f.append("title", "Board moves");
  f.append("by", "Alice");
  f.set("org", TEST_ORG);
  const r = await fetch(`${base}/api/boards`, { method: "POST", body: f });
  const doc = await r.json();
  if (!r.ok) throw new Error(`upload failed: ${JSON.stringify(doc)}`);
  alice = await open("Alice", doc.url);
  bob = await open("Bob", doc.url);
  // (0.5 mm: a distance to see)
  await grid(alice, 500_000);

  if (wanted("V1")) {
    await zoomTo(alice, 10, 5, 60);
    await select(alice, 100);
    await change("V1 a part dragged with the mouse lands on the grid", async () => {
      const from = await pointAt(alice, 20, 20.05);
      const to = await at(alice, 26.13, 27.32);
      await alice.page.mouse.move(from.x, from.y);
      await alice.page.mouse.down();
      await alice.page.mouse.move(to.x, to.y, { steps: 8 });
      await holding(alice);
      await shot(alice, "drag");
      await alice.page.mouse.up();
    }, async () => {
      const [x, y] = await place(bob, 100);
      return { grid: same([x, y], [26, 27.5]) || same([x, y], [26, 27]) };
    });
    await select(alice, 100);
    let on = [], off = [], back = [];
    await change("V1 M, and Ctrl held takes it off the grid at once", async () => {
      await pointAt(alice, 20, 20);
      await key(alice, "m");
      await holding(alice);
      await pointAt(alice, 26.13, 27.32);
      await alice.page.waitForTimeout(150);
      on = await place(alice, 100);
      await alice.page.keyboard.down("Control");
      await alice.page.waitForTimeout(150);
      off = await place(alice, 100);
      await alice.page.keyboard.up("Control");
      await alice.page.waitForTimeout(150);
      back = await place(alice, 100);
      await click(alice, 26.13, 27.32);
    }, async () => ({
      on: on.every((v) => Number.isInteger(Math.round(v * 1e6) / 5e5)),
      off: !same(on, off) && Math.abs(off[0] - 26.13) < 0.1 && Math.abs(off[1] - 27.32) < 0.1,
      back: same(on, back),
      dropped: same(await place(bob, 100), on),
    }));
  }

  if (wanted("V2")) {
    await zoomTo(alice, 10, 5, 60);
    await select(alice, 100);
    let listed = [], asked = "";
    await change("V2 Move > Move with Reference…: the picked pad lands at the click", async () => {
      await menu(alice, 20, 20.8, "cmd:move-menu");
      listed = await labels(alice);
      await shot(alice, "move-menu");
      await entry(alice, "cmd:moveWithReference").click();
      await waitHint(alice, "Click the reference point");
      asked = await hintText(alice);
      await pointAt(alice, 19.1, 20.1);
      await alice.page.waitForTimeout(200);
      await shot(alice, "pick-reference");
      await click(alice, 19.1, 20.1);
      await holding(alice);
      await click(alice, 30.1, 35.1);
    }, async () => ({
      listed: ["Move", "Move with Reference…"].every((l) => listed.includes(l)) && !listed.includes("Move Individually"),
      asked: asked === "Click the reference point to hold the selection by.",
      pad: same(await place(bob, 100), [31, 35]),
      hintGone: (await hintText(alice)) === "",
    }));
  }

  if (wanted("V3")) {
    await zoomTo(alice, 10, 5, 80);
    await select(alice, 100, 110, 120);
    const was = [await place(bob, 100), await place(bob, 110), await place(bob, 120)];
    const s0 = await seqOf(alice);
    await menu(alice, 20, 20.8, "cmd:move-menu", "cmd:moveIndividually");
    await waitHint(alice, "R1 (1 of 3)");
    await holding(alice);
    await pointAt(alice, 25, 40);
    await alice.page.waitForTimeout(150);
    await shot(alice, "individually");
    await click(alice, 25, 40);
    await waitHint(alice, "R2 (2 of 3)");
    await holding(alice);
    await key(alice, "Tab");
    await waitHint(alice, "R3 (3 of 3)");
    await holding(alice);
    await click(alice, 45, 40);
    await idle(alice);
    await settled([alice, bob]);
    const now = [await place(bob, 100), await place(bob, 110), await place(bob, 120)];
    const groups = await editsSince(bob, s0);
    await alice.page.waitForFunction(() => window.sharedcopper.collab.tool.selection.length === 3, null, { timeout: 5000 }).catch(() => {});
    const kept = await selectedNumbers(alice);
    for (let i = 0; i < 2; i++) await ev(alice, () => window.sharedcopper.collab.session.undo());
    await settled([alice, bob]);
    step("V3 Move Individually: placed, skipped, placed; two changes, and all three are selected again", {
      first: same(now[0], [25, 40]),
      skipped: same(now[1], was[1]),
      third: same(now[2], [45, 40]),
      groups: groups === 2,
      kept: kept.join() === "100,110,120",
      undone: same(await place(bob, 100), was[0]) && same(await place(bob, 120), was[2]),
      hintGone: (await hintText(alice)) === "",
    }, { now, was, groups, kept });

    await menu(alice, 20, 20.8, "cmd:move-menu", "cmd:moveIndividually");
    await waitHint(alice, "R1 (1 of 3)");
    await holding(alice);
    await pointAt(alice, 25, 40);
    await key(alice, "Escape");
    await idle(alice);
    await alice.page.waitForTimeout(200);
    step("V3 Esc puts the one held back, and stops", {
      back: same(await place(alice, 100), was[0]),
      hintGone: (await hintText(alice)) === "",
      nothingSent: (await editsSince(alice, s0)) === 4,
    }, { seq: await seqOf(alice), s0 });
  }

  if (wanted("V4")) {
    await zoomTo(alice, 10, 5, 80);
    await select(alice, 100, 110, 120);
    await change("V4 P: three parts side by side, one change", async () => {
      await pointAt(alice, 40, 40);
      await key(alice, "p");
      await holding(alice);
      await pointAt(alice, 45, 45);
      await alice.page.waitForTimeout(150);
      await shot(alice, "pack");
      await click(alice, 45, 45);
    }, async () => {
      const at = [await place(bob, 100), await place(bob, 110), await place(bob, 120)];
      return { near: at.every(([x, y]) => Math.abs(x - 45) < 10 && Math.abs(y - 45) < 10), moved: new Set(at.map(String)).size === 3 };
    });
    await select(alice);
    await change("V4 T: a part by its name", async () => {
      await pointAt(alice, 40, 40);
      await key(alice, "t");
      const d = alice.page.locator("#get-footprint-dialog");
      await d.waitFor();
      await alice.page.keyboard.type("r3");
      await shot(alice, "get-footprint");
      await key(alice, "Enter");
      await d.waitFor({ state: "hidden" });
      await holding(alice);
      await click(alice, 50, 42);
    }, async () => ({ place: same(await place(bob, 120), [50, 42]) }));
    await select(alice, 100);
    await change("V4 Shift+O: the nearest part to route to follows the pointer", async () => {
      await pointAt(alice, 20, 30);
      await key(alice, "Shift+O");
      await holding(alice);
      await click(alice, 20, 30);
      await alice.page.waitForTimeout(300);
      if (await ev(alice, () => window.sharedcopper.collab.tool.keyboardDragging)) await key(alice, "Escape");
    }, async () => {
      const got = [await place(bob, 110), await place(bob, 120)];
      return { one: got.filter((p) => same(p, [20, 30])).length === 1, self: same(await place(bob, 100), [20, 20]) };
    });
  }

  if (wanted("V5")) {
    await zoomTo(alice, 10, 5, 60);
    await select(alice, 100);
    await change("V5 Copy with Reference…: the paste has the picked pad at the pointer", async () => {
      await menu(alice, 20, 20.8, "cmd:copyWithReference");
      await waitHint(alice, "Click the reference point");
      await click(alice, 21.05, 20.05);
      await alice.page.waitForFunction(() => document.querySelector("#status")?.textContent.includes("Copied 1 item"), null, { timeout: 10000 });
      await pointAt(alice, 40, 40);
      await key(alice, "Control+v");
      await holding(alice);
      await click(alice, 41, 41);
    }, async (now, was) => {
      const made = now.filter((i) => !was.some((w) => w.kiid === i.kiid));
      const i = made.length === 1 && (await info(bob, made[0].kiid));
      return { one: made.length === 1, pad: !!i && same([i.x / 1e6, i.y / 1e6], [40, 41]) };
    });
  }

  if (wanted("V6")) {
    await zoomTo(alice, 90, 10, 60);
    await select(alice, 300, 301);
    await change("V6 Mirror About a Line…: two points", async () => {
      await menu(alice, 105, 20, "cmd:mirrorLine");
      await waitHint(alice, "first point");
      await click(alice, 115, 15);
      await waitHint(alice, "second point");
      await pointAt(alice, 115, 35);
      await alice.page.waitForTimeout(200);
      await shot(alice, "mirror-line");
      await click(alice, 115, 35);
    }, async () => {
      const [x, , w] = (await info(bob, 300)).bbox;
      return { mirrored: Math.abs(x + w - 130.1e6) < 2e4 };
    });
    await zoomTo(alice, 10, 5, 60);
    await select(alice, 100);
    let now = [];
    await change("V6 Position > Set Offset Between Points…: the distance now, and what it becomes", async () => {
      await menu(alice, 20, 20.8, "position-menu", "set-offset");
      await waitHint(alice, "on the selection");
      await click(alice, 21.05, 20.05); // pad 2 of R1
      await waitHint(alice, "measure from");
      await click(alice, 39.05, 20.05); // pad 1 of R2
      const d = alice.page.locator("#set-offset-dialog");
      await d.waitFor();
      await alice.page.waitForTimeout(150);
      now = [await d.getByLabel("Offset X").inputValue(), await d.getByLabel("Offset Y").inputValue()];
      await shot(alice, "set-offset");
      await enter(d, "Offset X", "-5");
      await enter(d, "Offset Y", "2");
      await ok(d);
      await d.waitFor({ state: "hidden" });
    }, async () => ({ shown: Number(now[0]) === -18 && Number(now[1]) === 0, place: same(await place(bob, 100), [33, 22]) }));
  }

  if (wanted("V7")) {
    await zoomTo(alice, 10, 25, 60);
    const chip = alice.page.locator('#snap-to [data-snap="pads"]');
    await grid(alice, 2_540_000);
    const end = async () => {
      await select(alice, 210);
      await pointAt(alice, 40, 60);
      await key(alice, "m");
      await holding(alice);
      await zoomTo(alice, 10, 5, 60);
      await pointAt(alice, 39.1, 20.15);
      await alice.page.waitForTimeout(200);
      const { bbox } = await info(alice, 210);
      await key(alice, "Escape");
      await idle(alice);
      await zoomTo(alice, 10, 25, 60);
      return [(bbox[0] + bbox[2]) / 1e6 - 0.125, bbox[1] / 1e6 + 0.125];
    };
    const without = await end();
    await ev(alice, () => window.sharedcopper.collab.selectionPanel.setSnap({ pads: true }));
    const pressed = await chip.getAttribute("aria-checked");
    const withPads = await end();
    await shot(alice, "snap-options");
    const kept = await ev(alice, () => JSON.parse(localStorage.getItem("sharedcopper.snap")));
    await ev(alice, () => window.sharedcopper.collab.selectionPanel.setSnap({ pads: false }));
    step("V7 Snap to > Pads: a track's end lands on a pad", {
      without: !same(without, [39, 20], 0.01),
      with: same(withPads, [39, 20], 0.01),
      pressed: pressed === "true",
      kept: kept.pads === true,
    }, { without, withPads, kept });
    await grid(alice, 500_000);
  }

  if (wanted("V10")) {
    await zoomTo(alice, 10, 5, 60);
    await grid(alice, 2_540_000);
    const under = async (picture) => {
      await select(alice, 110);
      await pointAt(alice, 40, 20);
      await key(alice, "m");
      await holding(alice);
      for (const x of [30, 24, 20.4]) {
        await pointAt(alice, x, 34);
        await alice.page.waitForTimeout(150);
      }
      if (picture) await shot(alice, "guide");
      const { x } = await info(alice, 110);
      await key(alice, "Escape");
      await idle(alice);
      return x / 1e6;
    };
    const off = await under(false);
    await alice.page.locator('#snap-to [data-snap="guides"]').click();
    const on = await under(true);
    await alice.page.locator('#snap-to [data-snap="guides"]').click();
    step("V10 Snap to > Alignment guides: a part lines up with the one above it", { off: Math.abs(off - 20.32) < 0.001, on: Math.abs(on - 20) < 0.001 }, { off, on });
    await grid(alice, 500_000);
  }

  if (wanted("V11")) {
    // (Two parts with courtyards of 4 x 3 mm, on a board of their own)
    const yard = (n, ref, x) => `(footprint "test:Y" (layer "F.Cu") (uuid "${id(n)}") (at ${x} 20)
      (property "Reference" "${ref}" (at 0 -2.5 0) (layer "F.SilkS") (uuid "${id(n + 1)}") (effects (font (size 1 1) (thickness 0.15))))
      (fp_rect (start -2 -1.5) (end 2 1.5) (stroke (width 0.05) (type solid)) (fill no) (layer "F.CrtYd") (uuid "${id(n + 2)}"))
      (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu" "F.Mask") (uuid "${id(n + 3)}")))`;
    const text = `(kicad_pcb (version 20240108) (generator "test") (general (thickness 1.6)) (paper "A4")
      (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (37 "F.SilkS" user) (39 "F.Mask" user) (44 "Edge.Cuts" user) (46 "B.CrtYd" user) (47 "F.CrtYd" user))
      (setup (pad_to_mask_clearance 0)) (net 0 "") ${yard(500, "U1", 20)} ${yard(510, "U2", 30)})`;
    const form = new FormData();
    form.append("pcb", new Blob([text]), "yards.kicad_pcb");
    form.append("title", "Courtyards");
    form.append("by", "Alice");
    form.set("org", TEST_ORG);
    const carol = await open("Carol", (await (await fetch(`${base}/api/boards`, { method: "POST", body: form })).json()).url);
    await grid(carol, 500_000);
    await zoomTo(carol, 10, 10, 40);
    /** How red the board is at (x, y) mm, over how blue. */
    const red = async (x, y) => {
      const q = await at(carol, x, y);
      const png = (await carol.page.screenshot({ clip: { x: Math.round(q.x), y: Math.round(q.y), width: 1, height: 1 } })).toString("base64");
      return ev(
        carol,
        async (b64) => {
          const cv = new OffscreenCanvas(1, 1);
          const ctx = cv.getContext("2d");
          ctx.drawImage(await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob()), 0, 0);
          const [r, , b] = ctx.getImageData(0, 0, 1, 1).data;
          return r - b;
        },
        png,
      );
    };
    // (Inside U2's courtyard, beside everything else; the router's drag dims what it doesn't touch)
    const corner = () => red(31.6, 18.8);
    const seen = {};
    for (const k of ["m", "d"]) {
      const before = await corner();
      await pointAt(carol, 20, 20);
      await key(carol, k);
      await carol.page.waitForFunction(() => window.sharedcopper.collab.tool.keyboardDragging, null, { timeout: 10000 });
      await pointAt(carol, 27.5, 20);
      await carol.page.waitForTimeout(250);
      const over = await corner();
      await shot(carol, `courtyards-${k}`);
      await pointAt(carol, 40, 20);
      await carol.page.waitForTimeout(250);
      const past = await corner();
      await pointAt(carol, 27.5, 20);
      await key(carol, "Escape");
      await idle(carol);
      await carol.page.waitForTimeout(150);
      seen[k] = { before, over, past, after: await corner() };
    }
    const clear = (r) => r < 20;
    const good = ({ before, over, past, after }) => clear(before) && over > 30 && clear(past) && clear(after);
    step("V11 courtyards that overlap are filled in while a part moves", { move: good(seen.m), drag: good(seen.d) }, seen);
    await carol.page.context().close();
  }

  if (wanted("V8")) {
    await zoomTo(alice, 10, 5, 60);
    const s0 = await seqOf(alice);
    const begin = async () => {
      await select(alice, 100);
      await menu(alice, 20, 20.8, "cmd:move-menu", "cmd:moveWithReference");
      await waitHint(alice, "Click the reference point");
    };
    const gone = async () => (await hintText(alice)) === "" && !(await ev(alice, () => window.sharedcopper.collab.tool.holding));
    const checks = {};
    await begin();
    await key(alice, "Escape");
    checks.esc = await gone();
    checks.stillSelected = (await selectedNumbers(alice)).join() === "100";
    await begin();
    await hint(alice).getByRole("button", { name: "Cancel" }).click();
    checks.button = await gone();
    await begin();
    await alice.page.locator("#tool-route").click();
    checks.tool = await gone();
    await alice.page.locator("#tool-select").click();
    checks.nothingSent = (await seqOf(alice)) === s0;
    step("V8 a pick ends with Esc, Cancel, or another tool, and nothing changes", checks);
  }

  if (wanted("V9")) {
    const phone = await open("Phone", doc.url, { width: 390, height: 780 });
    const fits = {};
    const inside = (l) => l.evaluate((e) => {
      const r = e.getBoundingClientRect();
      return e.scrollWidth <= e.clientWidth && r.left >= 0 && r.right <= innerWidth && [...e.querySelectorAll("button, input")].filter((b) => b.offsetParent).every((b) => b.scrollWidth <= b.clientWidth + 1);
    });
    await zoomTo(phone, 10, 5, 60);
    await select(phone, 300, 301);
    await ev(phone, () => void window.sharedcopper.collab.commands.run("cmd:mirrorLine"));
    await waitHint(phone, "first point");
    fits.hint = await inside(hint(phone));
    await shot(phone, "phone-hint");
    await hint(phone).getByRole("button", { name: "Cancel" }).click();
    await ev(phone, () => void window.sharedcopper.collab.commands.run("cmd:getFootprint"));
    const d = phone.page.locator("dialog[open]");
    await d.waitFor();
    fits.dialog = await inside(d);
    await shot(phone, "phone-get-footprint");
    await d.getByRole("button", { name: "Cancel" }).click();
    step("V9 on a phone's width the note and the dialogs fit", fits);
    await phone.ctx.close();
  }
} catch (e) {
  step("exception", { none: false }, { error: String(e?.stack || e) });
  let i = 0;
  for (const p of live) await p.screenshot({ path: join(out, `exception-${i++}.png`) }).catch(() => {});
}
if (logs.length) step("no page errors", { none: false }, { logs: logs.slice(0, 5) });

result.logs = logs.slice(0, 200);
result.serverLog = serverLog.join("").split("\n").slice(-80);
await writeFile(join(out, `results-${renderer}.json`), JSON.stringify(result, null, 2));
await browser.close();
server.kill("SIGTERM");
const failed = result.steps.filter((s) => !s.ok);
console.error(`${result.steps.length - failed.length}/${result.steps.length} steps passed (${renderer})`);
process.exit(failed.length ? 1 : 0);
