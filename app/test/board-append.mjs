// SPDX-License-Identifier: AGPL-3.0-or-later
// Append Board, end to end (app/src/collab/append-board-dialog.ts, board-source.ts), with two people on a board of two
// copper layers.
//
//   A1  the Draw menu's entry: the person's other boards by name, searched; one chosen is shown, with what it brings
//   A2  Append: it follows the pointer; Esc leaves the board as it was, a click places it as one group: one edit
//   A3  its layers are here for both, and as much is unrouted for both; one undo takes it all back
//   A4  a file: KiCad's, dropped on the dialog, as separate items; one that is no board says so
//   A5  another tool's file is converted first
//   A6  a phone: everything in view
//
//   node board-append.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --demos <kicad demos>
//                         --out <dir> [--renderer cairo|webgpu] [--only A1,A2]
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { editsSince } from "./edits-since.mjs";
import { TEST_ORG, signedIn, testAccount, withTestAccount } from "../../server/test/test-org.ts";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const renderer = opt("renderer", "cairo");
const only = opt("only", "");
const port = Number(opt("port", "8807"));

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
const wanted = (name) => !only || only.split(",").includes(name);
const logs = [];
const live = new Set();

async function open(name, path, ctx) {
  ctx ??= await browser.newContext(signedIn({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 }, name));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  await page.goto(`${base}${path}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.layerPairs, null, { timeout: 180000 });
  await page.waitForTimeout(500);
  live.add(page);
  page.on("close", () => live.delete(page));
  return { ctx, page, name };
}
const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });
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
const status = (p) => p.page.locator("#status").textContent();
const tick = (p) => p.page.waitForTimeout(250);
const request = (p, method, params) => ev(p, ([m, q]) => window.sharedcopper.collab.client.request(m, q), [method, params]);
const selected = (p) => ev(p, () => window.sharedcopper.collab.tool.selectedItems.map((i) => ({ kiid: i.kiid, class: i.class })));
async function select(p, ...kiids) {
  await ev(p, (k) => window.sharedcopper.collab.select(k), kiids);
  await ev(p, () => window.sharedcopper.collab.tool.settledSelection());
}
async function zoomTo(p, x0, y0, across) {
  await ev(
    p,
    async ([x, y, a]) => {
      const st = document.getElementById("stage").getBoundingClientRect();
      await window.sharedcopper.collab.view.setViewport(x * 1e6, y * 1e6, (a * 1e6) / st.width);
    },
    [x0, y0, across],
  );
  await tick(p);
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
/** What @a act changes, on both pages. */
async function edit(p, act) {
  const s0 = await seqOf(p);
  await act();
  await p.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0, { timeout: 15000 });
  await settled([alice, bob]);
}
const undo = (p) => edit(p, () => ev(p, () => window.sharedcopper.collab.session.undo()));

/** Choose @a ids one after another in the Draw menu. */
async function draw(p, ...ids) {
  await p.page.locator("#tool-draw").click();
  for (const i of ids) await p.page.locator(`[role="menu"] [data-id="${i}"]`).last().click();
}
const okOf = (d) => d.locator('button[type="submit"]');

/** The board's file, as this person has it. */
const file = (p) => ev(p, async () => new TextDecoder().decode((await window.sharedcopper.collab.client.request("sharedcopper.board.v1.Save", {})).data));
/** How many of @a type stand in it by themselves. */
const count = async (p, type) => (await file(p)).split(`\n\t(${type}\n`).length + (await file(p)).split(`\n\t(${type} `).length - 2;
const unrouted = async (p) => (await request(p, "sharedcopper.board.v1.Ratsnest", {})).edges.length;
const dialog = (p) => p.page.locator("#append-board");
/** Once the dialog shows the board that was chosen, or says why not. */
const chosen = (p) =>
  p.page.waitForFunction(
    () => {
      const d = document.querySelector("#append-board");
      return !d.querySelector('button[type="submit"]').disabled || d.querySelector(".dlg-error").textContent;
    },
    null,
    { timeout: 60000 },
  );
const said = (p) => dialog(p).locator(".ab-info").innerText();
const errorOf = (p) => dialog(p).locator(".dlg-error").textContent();

async function upload(title, pcb) {
  const f = new FormData();
  f.append("pcb", new Blob([pcb]), "board.kicad_pcb");
  f.append("pro", new Blob(['{ "meta": { "filename": "board.kicad_pro", "version": 3 } }']), "board.kicad_pro");
  f.append("title", title);
  f.append("by", "Alice");
  f.set("org", TEST_ORG);
  const r = await fetch(`${base}/api/boards`, { method: "POST", body: f });
  const made = await r.json();
  if (!r.ok) throw new Error(`upload failed: ${JSON.stringify(made)}`);
  return made;
}

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const small = (ref) => `(kicad_pcb (version 20240108) (generator "test") (general (thickness 1.6)) (paper "A4")
  (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (37 "F.SilkS" user) (44 "Edge.Cuts" user) (46 "B.CrtYd" user) (47 "F.CrtYd" user))
  (net 0 "") (net 1 "GND")
  (footprint "test:P" (layer "F.Cu") (uuid "${id(1)}") (at 20 20)
    (property "Reference" "${ref}" (at 0 2 0) (layer "F.SilkS") (uuid "${id(2)}") (effects (font (size 1 1) (thickness 0.15))))
    (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu") (net 1 "GND") (uuid "${id(3)}")))
  (gr_rect (start 10 10) (end 40 30) (stroke (width 0.1) (type solid)) (fill none) (layer "Edge.Cuts") (uuid "${id(4)}"))
)`;
const wire = (x1, y1, x2, y2, more) => `<wire x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" ${more}/>`;
const eagle = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE eagle SYSTEM "eagle.dtd">
<eagle version="9.6.2"><drawing><settings/><grid distance="0.1" unitdist="inch" unit="inch"/>
<layers>${[[1, "Top"], [16, "Bottom"], [17, "Pads"], [18, "Vias"], [20, "Dimension"]].map(([n, name]) => `<layer number="${n}" name="${name}" color="4" fill="1" visible="yes" active="yes"/>`).join("")}</layers>
<board><plain>${[[0, 0, 30, 0], [30, 0, 30, 20], [30, 20, 0, 20], [0, 20, 0, 0]].map((c) => wire(...c, 'width="0" layer="20"')).join("")}</plain>
<libraries/><attributes/><variantdefs/><classes><class number="0" name="default" width="0" drill="0"/></classes><designrules name="default"/><autorouter/><elements/>
<signals><signal name="GND">${wire(5, 5, 20, 5, 'width="0.4" layer="1"')}</signal></signals></board></drawing></eagle>`;

let alice, bob;
try {
  const video = await readFile(join(opt("demos"), "video/video.kicad_pcb"), "utf8");
  const here = await upload("Carrier", small("R1"));
  await upload("Video card", video);
  await upload("Sensor", small("R1"));
  [alice, bob] = await Promise.all([open("Alice", here.url), open("Bob", here.url)]);
  const A = alice.page;
  await zoomTo(alice, -10, -10, 500);
  const start = await file(alice);
  const d = dialog(alice);
  const row = (name) => d.locator("#append-board-list [role=option]", { hasText: name });
  const listed = (n) => A.waitForFunction((k) => document.querySelectorAll("#append-board-list [role=option]").length === k, n, { timeout: 15000 });
  const show = async () => {
    await draw(alice, "append-board");
    await d.waitFor({ state: "visible" });
  };
  const here2 = async () => {
    await show();
    await d.getByRole("radio", { name: "Your Boards" }).click();
    await listed(2);
  };
  const files = async () => {
    await show();
    await d.getByRole("radio", { name: "Local File" }).click();
  };
  const pick = async (name) => {
    await row(name).click();
    await chosen(alice);
  };
  const choose = (name, text) => d.locator("input[type=file]").setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
  const following = (n) => A.waitForFunction((k) => window.sharedcopper.collab.tool.selectedItems.length === k, n, { timeout: 30000 });
  const place = async (x, y) => {
    const q = await at(alice, x, y);
    await A.mouse.move(q.x, q.y, { steps: 3 });
    await tick(alice);
    await A.mouse.click(q.x, q.y);
  };

  if (wanted("A1")) {
    await show();
    await listed(2);
    const names = await d.locator("#append-board-list [role=option]").allTextContents();
    await d.locator("input[type=search]").fill("vid");
    await listed(1);
    const found = await d.locator("#append-board-list [role=option]").allTextContents();
    await d.locator("input[type=search]").fill("");
    await listed(2);
    await pick("Video card");
    const info = await said(alice);
    await tick(alice);
    await shot(alice, "dialog");
    await pick("Sensor");
    const second = await said(alice);
    await shot(alice, "same-references");
    await d.getByRole("button", { name: "Cancel" }).click();
    step(
      "A1 the person's other boards, searched; the chosen one is shown, with what it brings; Cancel changes nothing",
      {
        others: names.length === 2 && !names.some((n) => /Carrier/.test(n)),
        found: found.length === 1 && /Video card/.test(found[0]),
        parts: /\d+ parts, 4 copper layers/.test(info),
        layers: /has 2 copper layers; 2 more will be added/.test(info),
        same: /Both boards use R1\./.test(second),
        nothing: (await file(alice)) === start,
      },
      { names, found, info, second },
    );
  }

  if (wanted("A2") || wanted("A3")) {
    await here2();
    await pick("Video card");
    const s0 = await seqOf(alice);
    await okOf(d).click();
    await following(1);
    const placing = await status(alice);
    const q = await at(alice, 150, 60);
    await A.mouse.move(q.x, q.y, { steps: 3 });
    await tick(alice);
    await shot(alice, "placing");
    await A.keyboard.press("Escape");
    await following(0).catch(() => {});
    const canceled = (await file(alice)) === start && (await seqOf(alice)) === s0;
    await here2();
    await chosen(alice);
    await row("Video card").dblclick();
    await d.waitFor({ state: "hidden" });
    await following(1);
    await edit(alice, () => place(150, 60));
    const [a, b] = [await file(alice), await file(bob)];
    const sel = await selected(alice);
    const now = await status(alice);
    await shot(alice, "placed");
    if (wanted("A2"))
      step(
        "A2 the board follows the pointer; Esc leaves everything as it was, a click places it as one group, in one edit",
        {
          placing: /^Appending Video card: click to place/.test(placing),
          canceled,
          oneEdit: (await editsSince(alice, s0)) === 1,
          same: a === b,
          group: sel.length === 1 && sel[0].class === "PCB_GROUP" && /\(group "Video card"/.test(a),
          said: /^Placed Video card/.test(now),
        },
        { placing, sel, now, seqs: [s0, await seqOf(alice)] },
      );
    const copper = await Promise.all([alice, bob].map((p) => ev(p, () => window.sharedcopper.collab.view.layers.filter((l) => /\.Cu$/.test(l.canonical ?? l.name)).length)));
    const boxes = await Promise.all([alice, bob].map((p) => p.page.locator("#layers input[data-layer]").count()));
    const toRoute = [await unrouted(alice), await unrouted(bob)];
    await undo(alice);
    const back = [await file(alice), await file(bob)];
    const boxesBack = await alice.page.locator("#layers input[data-layer]").count();
    await edit(alice, () => ev(alice, () => window.sharedcopper.collab.session.redo()));
    const again = [await file(alice), await file(bob)];
    await undo(alice);
    if (wanted("A3"))
      step(
        "A3 its layers are here for both, and as much is unrouted for both; one undo takes it all back, and redo brings it again",
        {
          copper: copper.every((n) => n === 4),
          boxes: boxes[0] === boxes[1] && boxes[0] > boxesBack,
          unrouted: toRoute[0] === toRoute[1] && toRoute[0] < 20,
          back: back.every((x) => x === start),
          again: again.every((x) => x === a),
        },
        { copper, boxes, boxesBack, toRoute },
      );
  }

  if (wanted("A4")) {
    const n = await count(alice, "footprint");
    await files();
    await shot(alice, "file");
    await choose("notes.txt", "hello");
    await chosen(alice);
    const wrong = await errorOf(alice);
    await choose("broken.kicad_pcb", "hello");
    await A.waitForFunction((was) => ![was, ""].includes(document.querySelector("#append-board .dlg-error").textContent), wrong, { timeout: 15000 });
    const broken = await errorOf(alice);
    const data = await A.evaluateHandle((text) => {
      const t = new DataTransfer();
      t.items.add(new File([text], "Tiny.kicad_pcb"));
      return t;
    }, small("U9"));
    await d.dispatchEvent("drop", { dataTransfer: data });
    await A.waitForFunction(() => !document.querySelector('#append-board button[type="submit"]').disabled, null, { timeout: 15000 });
    await tick(alice);
    await shot(alice, "file-chosen");
    await d.getByRole("radio", { name: "Separate Items" }).click();
    await okOf(d).click();
    await following(2);
    await edit(alice, () => place(100, 60));
    const [a, b] = [await file(alice), await file(bob)];
    step(
      "A4 a file dropped on the dialog, as separate items; a file that is no board says so",
      { wrong: /There is no board in this file/.test(wrong), broken: /can't be read/.test(broken), placed: (await count(alice, "footprint")) === n + 1, loose: !/\(group "Tiny"/.test(a), same: a === b },
      { wrong, broken, n: [n, await count(alice, "footprint")] },
    );
    await undo(alice);
  }

  if (wanted("A5")) {
    await files();
    await choose("old.brd", eagle);
    await A.waitForFunction(() => /1 copper|2 copper/.test(document.querySelector("#append-board .ab-info").textContent) || document.querySelector("#append-board .dlg-error").textContent, null, { timeout: 60000 });
    const [error, info] = [await errorOf(alice), await said(alice)];
    let checks = { read: false };
    if (!error) {
      await d.getByRole("radio", { name: "Group" }).click();
      await okOf(d).click();
      await following(1);
      await edit(alice, () => place(100, 60));
      const [a, b] = [await file(alice), await file(bob)];
      checks = { track: (await count(alice, "segment")) === 1, same: a === b, group: /\(group "old"/.test(a) };
      await undo(alice);
    }
    step("A5 another tool's file is converted first", checks, { error, info });
  }

  if (wanted("A6")) {
    await A.setViewportSize({ width: 390, height: 844 });
    await ev(alice, () => window.sharedcopper.collab.appendBoard.open());
    await d.getByRole("radio", { name: "Your Boards" }).click();
    await listed(2);
    await pick("Video card");
    await tick(alice);
    await shot(alice, "phone");
    const out = await ev(alice, () => {
      const dlg = document.querySelector("#append-board");
      return [...dlg.querySelectorAll("button, canvas, input:not([type=file])")]
        .filter((e) => e.checkVisibility() && !e.closest(".sym-list"))
        .map((e) => [e.textContent || e.tagName, e.getBoundingClientRect()])
        .filter(([, r]) => r.left < 0 || r.right > innerWidth || r.bottom > innerHeight || r.top < 0)
        .map(([name]) => name);
    });
    await d.getByRole("button", { name: "Cancel" }).click();
    step("A6 a phone: everything in view", { fits: !out.length }, { out });
  }
} catch (e) {
  step("exception", { none: false }, { error: String(e?.stack || e) });
  let i = 0;
  for (const p of live) await p.screenshot({ path: join(out, `exception-${i++}.png`) }).catch(() => {});
}

if (logs.length) step("no page errors", { none: false }, { logs: logs.slice(0, 20) });
result.serverLog = serverLog.join("").split("\n").slice(-80);
await writeFile(join(out, `results-${renderer}.json`), JSON.stringify(result, null, 2));
await browser.close();
server.kill("SIGTERM");
const failed = result.steps.filter((s) => !s.ok);
console.error(`${result.steps.length - failed.length}/${result.steps.length} steps passed (${renderer})`);
process.exit(failed.length ? 1 : 0);
