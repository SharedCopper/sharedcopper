// SPDX-License-Identifier: AGPL-3.0-or-later
// Placement links (plans/decoupling-links.md, plans/b10-placement-links.md) under collaboration: server + two headless Chromium
// clients, "Alice" and "Bob" (Playwright image), on a KiCad demo project with its schematics.
//   D1  Arrange > Placement Links…: the project's .kicad_sch files through the file picker; the
//       expected parts suggested; ticked ones set as one op group; Bob converges and has
//       the links; the fields are in the saved board
//   D2  a part's small capacitors without a pin in the field get distinct supply pins
//   D3  the links are drawn (link colour along a link on the canvas), and the layer toggle hides them
//   D4  a link follows its capacitor during a drag and after the drop
//   D5  the inspector's Decouples field: shows the field, an edit relinks (to a named pin), one undo
//   D6  a field naming no part reports the problem
//   D7  the inspector's Near field on a part that is no capacitor: linked in the other colour, one undo
//   D8  one undo of D1 takes every link away again: the board is as it started
//
//   node decoupling.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist>
//                       --board <pcb> --sch <dir with the .kicad_sch files> --out <dir>
//                       --expect "C203=U202,C208=U203"  (capacitor=part pairs D1 must suggest)
import { spawn } from "node:child_process";
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { createRequire } from "node:module";
import { passed } from "./step-passed.mjs";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const board = opt("board");
const schDir = opt("sch");
const expected = Object.fromEntries(opt("expect", "").split(",").filter(Boolean).map((p) => p.split("=")));
const port = Number(opt("port", "8771"));
await mkdir(out, { recursive: true });

const docDir = join(out, "doc");
await mkdir(docDir, { recursive: true });
const stem = basename(board, ".kicad_pcb");
await copyFile(board, join(docDir, `${stem}.kicad_pcb`));
await copyFile(board.replace(/\.kicad_pcb$/, ".kicad_pro"), join(docDir, `${stem}.kicad_pro`)).catch(() => {});
const schFiles = (await readdir(schDir)).filter((f) => f.endsWith(".kicad_sch")).map((f) => join(schDir, f));

const server = spawn(
  process.execPath,
  [opt("server"), "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port),
    "--journal", join(out, "journal"), "--doc", `demo=${join(docDir, `${stem}.kicad_pcb`)}`],
  { stdio: ["ignore", "pipe", "pipe"] },
);
const serverLog = [];
server.stdout.on("data", (d) => serverLog.push(String(d)));
server.stderr.on("data", (d) => serverLog.push(String(d)));
await new Promise((resolve, reject) => {
  const check = setInterval(() => {
    if (serverLog.join("").includes("listening on")) {
      clearInterval(check);
      resolve();
    }
  }, 50);
  server.on("exit", (code) => reject(new Error(`server exited ${code}: ${serverLog.join("")}`)));
  setTimeout(() => reject(new Error(`server did not start: ${serverLog.join("")}`)), 60000);
});
const base = `http://127.0.0.1:${port}`;

const result = { board: stem, schematics: schFiles.map((f) => basename(f)), steps: [] };
const browser = await chromium.launch({ headless: true });
result.browser = `chromium ${browser.version()}`;

async function openClient(name) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const logs = [];
  page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  await page.goto(`${base}/?doc=demo&name=${name}`);
  await page.waitForFunction(() => window.sharedcopper?.collab, null, { timeout: 120000 });
  return { name, page, context, logs };
}

const A = await openClient("Alice");
const B = await openClient("Bob");
const ev = (c, fn, arg) => c.page.evaluate(fn, arg);
const shot = (c, name) => c.page.screenshot({ path: join(out, `${name}-${c.name}.png`) });
const links = (c) => ev(c, () => window.sharedcopper.collab.decouplingLinks());
const journal = async () =>
  (await readFile(join(out, "journal", "demo.jsonl"), "utf8").catch(() => "")).trim().split("\n").filter(Boolean)
    // (without the server's refills after them)
    .map((l) => JSON.parse(l)).filter((e) => e.seq && !e.gid?.startsWith("fill-auto-"));

async function groupsReach(n, timeout = 30000) {
  const t = Date.now();
  while ((await journal()).length < n) {
    if (Date.now() - t > timeout) throw new Error(`the server has ${(await journal()).length} groups, not ${n}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function converged(label) {
  const s0 = await ev(A, () => window.sharedcopper.collab.serverHash());
  for (const c of [A, B]) {
    await c.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq >= s, s0.seq, { timeout: 30000 });
    await ev(c, () => window.sharedcopper.collab.session.settled());
  }
  const a = await ev(A, () => window.sharedcopper.collab.boardHash());
  const b = await ev(B, () => window.sharedcopper.collab.boardHash());
  const s = await ev(A, () => window.sharedcopper.collab.serverHash());
  return { label, converged: a === b && b === s.hash, seq: s.seq, hash: s.hash };
}

const step = (s) => {
  const ok = passed(s);
  result.steps.push({ ...s, ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${s.name}${s.note ? ` (${s.note})` : ""}${ok ? "" : " " + JSON.stringify(s).slice(0, 900)}`);
};

async function zoomTo(c, x, y, mmAcross) {
  await ev(c, async ([x, y, w]) => {
    const st = document.getElementById("stage").getBoundingClientRect();
    const nmPerPx = (w * 1e6) / st.width;
    await window.sharedcopper.collab.view.setViewport(x - (st.width / 2) * nmPerPx, y - (st.height / 2) * nmPerPx, nmPerPx);
  }, [x, y, mmAcross]);
  await c.page.waitForTimeout(200);
}

/** How many of the samples along the middle of a link have its colour (amber, or blue for "Near"), on a fresh frame. */
async function linkPixels(c, link) {
  return ev(c, async (l) => {
    const api = window.sharedcopper.collab;
    const s = await window.sharedcopper.client.request("sharedcopper.viewer.v1.Snapshot", {});
    const px = new Uint8ClampedArray(s.rgba);
    let hits = 0;
    const samples = 40;
    for (let i = 0; i < samples; i++) {
      const t = 0.3 + (0.4 * i) / samples;
      const p = api.view.worldToCss(l.from[0] + (l.to[0] - l.from[0]) * t, l.from[1] + (l.to[1] - l.from[1]) * t);
      if (!p) continue;
      let found = false;
      for (let dy = -1; dy <= 1 && !found; dy++) {
        for (let dx = -1; dx <= 1 && !found; dx++) {
          const x = Math.round(p.x) + dx;
          const y = Math.round(p.y) + dy;
          if (x < 0 || y < 0 || x >= s.width || y >= s.height) continue;
          const k = (y * s.width + x) * 4;
          const [r, g, b] = [px[k], px[k + 1], px[k + 2]];
          // DECOUPLING_COLOR (255, 158, 26) or NEAR_COLOR (89, 184, 255) blended over the board
          found = l.kind === "near" ? r < 140 && g > 140 && g < 230 && b > 190 : r > 170 && g > 90 && g < 200 && b < 110 && r - b > 110;
        }
      }
      if (found) hits++;
    }
    return hits;
  }, link);
}

try {
  const start = await converged("start");
  const groups0 = (await journal()).length;

  // ---- D1: the dialog from the Arrange menu, the schematic through the file picker, apply
  {
    await A.page.click("#arrange-btn");
    await A.page.getByRole("menuitem", { name: "Placement Links…" }).click();
    await A.page.waitForSelector("#placement-links-dialog[open]");
    await A.page.setInputFiles("#dcp-files", schFiles);
    await A.page.waitForSelector('#dcp-list .dcp-row[data-field="Decouples"]', { timeout: 30000 });
    const rows = await ev(A, () =>
      [...document.querySelectorAll("#dcp-list .dcp-row")].map((r) => ({
        what: r.querySelector(".dcp-what").textContent,
        on: r.querySelector("input").checked,
        field: r.dataset.field,
      })),
    );
    await shot(A, "d1-dialog");
    const suggested = Object.fromEntries(rows.filter((r) => r.field === "Decouples").map((r) => {
      const [cap, value] = r.what.split(" → ");
      return [cap, { value, on: r.on }];
    }));
    const wrong = Object.entries(expected).filter(([cap, part]) => !suggested[cap] || suggested[cap].value.split(":")[0] !== part || !suggested[cap].on);
    const ticked = rows.filter((r) => r.on).length;
    const near = rows.filter((r) => r.on && r.field === "Near");
    await A.page.click("#dcp-apply");
    await groupsReach(groups0 + 1);
    const c = await converged("D1");
    const groups = (await journal()).length - groups0;
    const bobLinks = await links(B);
    const text = await ev(B, () => window.sharedcopper.collab.boardText());
    const inFile = (text.match(/\(property "(Decouples|Near)" "/g) ?? []).length;
    step({
      name: "D1 suggest from the schematic: expected parts ticked, one group, Bob has the links, fields in the file",
      ok: !wrong.length && ticked > 0 && groups === 1 && bobLinks.length === ticked && inFile === ticked && bobLinks.every((l) => !l.problem) &&
        bobLinks.filter((l) => l.kind === "near").length === near.length,
      rows: rows.length, near: near.map((r) => r.what), ticked, wrong, groups, bobLinks: bobLinks.length, inFile, ...c,
    });
  }

  // ---- D2: small capacitors of one part without a pin in the field get distinct supply pins
  {
    const all = await links(A);
    const byPart = new Map();
    for (const l of all) if (l.pin === "matched") byPart.set(l.partRef, [...(byPart.get(l.partRef) ?? []), l]);
    const [part, group] = [...byPart].sort((a, b) => b[1].length - a[1].length)[0] ?? [null, []];
    const pads = group.map((l) => l.pad);
    step({
      name: "D2 a part's small capacitors are matched to distinct supply pins",
      ok: group.length >= 2 && new Set(pads).size === pads.length && group.every((l) => l.net && l.pad),
      part, caps: group.map((l) => `${l.capRef}->${l.pad}`),
    });
    result.matchedPart = part;
  }

  // ---- D3: drawn on the canvas in the link colour; the layer toggle hides them
  const all = await links(A);
  const long = all.filter((l) => !l.problem && l.kind === "decouples").sort((a, b) => Math.hypot(b.to[0] - b.from[0], b.to[1] - b.from[1]) - Math.hypot(a.to[0] - a.from[0], a.to[1] - a.from[1]))[0];
  {
    const len = Math.hypot(long.to[0] - long.from[0], long.to[1] - long.from[1]) / 1e6;
    await zoomTo(A, (long.from[0] + long.to[0]) / 2, (long.from[1] + long.to[1]) / 2, Math.max(4, len * 1.6));
    const shown = await linkPixels(A, long);
    await shot(A, "d3-links");
    const layer = await ev(A, () => window.sharedcopper.client.request("sharedcopper.viewer.v1.Layers", {}).then((r) => r.layers.find((l) => l.name === "Placement links")));
    await ev(A, (id) => window.sharedcopper.client.request("sharedcopper.viewer.v1.SetLayerVisible", { layer: id, visible: false }), layer.id);
    const hidden = await linkPixels(A, long);
    await ev(A, (id) => window.sharedcopper.client.request("sharedcopper.viewer.v1.SetLayerVisible", { layer: id, visible: true }), layer.id);
    const again = await linkPixels(A, long);
    step({
      name: "D3 a link is drawn in its colour along its length; the Placement links toggle hides it",
      ok: shown >= 12 && hidden === 0 && again >= 12, link: `${long.capRef}->${long.partRef}:${long.pad}`, shown, hidden, again, layer,
    });
  }

  // ---- D4: a link follows its capacitor during a drag and after the drop
  {
    const groupsBefore = (await journal()).length;
    const before = (await links(A)).find((l) => l.cap === long.cap);
    await ev(A, (k) => window.sharedcopper.collab.select([k]), long.cap);
    const r = await ev(A, async (k) => {
      const api = window.sharedcopper.collab;
      const b = await api.session.beginDrag(() => api.client.request("sharedcopper.edit.v1.DragBegin", { kiids: [k] }));
      if (!b.ok) return { ok: false, error: b.error };
      api.client.notify("sharedcopper.edit.v1.DragMove", { dx: 2_000_000, dy: 1_000_000 });
      // Notifications are applied in order before the next request
      const mid = (await api.decouplingLinks()).find((l) => l.cap === k);
      const shownMid = mid;
      await api.session.endDrag(() => api.client.request("sharedcopper.edit.v1.DragEnd", {}));
      return { ok: true, mid: shownMid };
    }, long.cap);
    await groupsReach(groupsBefore + 1);
    const c = await converged("D4");
    const after = (await links(B)).find((l) => l.cap === long.cap);
    const moved = (l) => l && l.from[0] - before.from[0] === 2_000_000 && l.from[1] - before.from[1] === 1_000_000;
    step({
      name: "D4 the link follows its capacitor mid-drag and after the drop (on Bob too)",
      ok: r.ok && moved(r.mid) && moved(after) && after.partRef === before.partRef, before: before.from, mid: r.mid?.from, after: after?.from, ...c,
    });
    await ev(A, () => window.sharedcopper.collab.session.undo());
    await converged("D4 undo");
  }

  // ---- D5: the inspector's Decouples field: shows it, an edit to a named pin relinks, one undo
  {
    const l = (await links(A)).find((x) => x.pin === "matched" || x.pin === "nearest");
    const cand = (await ev(A, () => window.sharedcopper.collab.decouplingCandidates())).find((c) => c.kiid === l.cap);
    const part = cand.candidates.find((c) => c.ref === l.partRef);
    const pad = part.pads.find((p) => p !== l.pad) ?? part.pads[0];
    await ev(A, (k) => window.sharedcopper.collab.select([k]), l.cap);
    await A.page.waitForFunction((want) => document.getElementById("prop-decouples").value === want, l.claim, { timeout: 10000 });
    const rowShown = await ev(A, () => !document.getElementById("prop-decouples-row").hidden);
    const groupsBefore = (await journal()).length;
    await A.page.fill("#prop-decouples", `${l.partRef}:${pad}`);
    await A.page.press("#prop-decouples", "Enter");
    await groupsReach(groupsBefore + 1);
    const c = await converged("D5");
    const relinked = (await links(B)).find((x) => x.cap === l.cap);
    await A.page.waitForFunction(() => document.getElementById("prop-decouples-link").textContent.includes("pin from field"), null, { timeout: 10000 }).catch(() => {});
    const note = await ev(A, () => document.getElementById("prop-decouples-link").textContent);
    await shot(A, "d5-inspector");
    await ev(A, () => window.sharedcopper.collab.session.undo());
    const u = await converged("D5 undo");
    const back = (await links(B)).find((x) => x.cap === l.cap);
    step({
      name: "D5 the inspector shows Decouples; editing it to a pin relinks there (Bob too); one undo puts it back",
      ok: rowShown && relinked.pin === "field" && relinked.pad === pad && note.includes(`pin ${pad}`) && back.claim === l.claim,
      cap: l.capRef, was: l.claim, set: `${l.partRef}:${pad}`, relinked: { pin: relinked.pin, pad: relinked.pad }, note, ...c, undo: u.converged,
    });
  }

  // ---- D6: a field naming no part reports it
  {
    const l = (await links(A))[0];
    const r = await ev(A, (k) => window.sharedcopper.collab.setFields([{ kiid: k, fields: { Decouples: "U9999" } }]), l.cap);
    await converged("D6");
    const bad = (await links(A)).find((x) => x.cap === l.cap);
    step({ name: "D6 a field naming no part on the board is reported", ok: r.ok && bad.part === null && /no part U9999/i.test(bad.problem ?? ""), problem: bad.problem });
    await ev(A, () => window.sharedcopper.collab.session.undo());
    await converged("D6 undo");
  }

  // ---- D7: the inspector's Near field on a part that is no capacitor
  {
    const parts = (await ev(A, () => window.sharedcopper.client.request("sharedcopper.board.v1.PlacementParts", {}))).parts;
    const linked = new Set((await links(A)).map((l) => l.cap));
    const chip = parts.find((p) => p.ref === long.partRef);
    // one that shares no net with the chip: "Near" asks for none
    const nets = new Set(chip.pads.map((p) => p.net));
    const part = parts.find((p) => /^[RJLD]\d/.test(p.ref) && !linked.has(p.kiid) && !p.pads.some((x) => nets.has(x.net))) ?? parts.find((p) => /^[RJLD]\d/.test(p.ref) && !linked.has(p.kiid));
    const pad = chip.pads[0].number;
    const groupsBefore = (await journal()).length;
    await ev(A, (k) => window.sharedcopper.collab.select([k]), part.kiid);
    await A.page.waitForSelector("#prop-near", { state: "visible", timeout: 10000 });
    await A.page.fill("#prop-near", `${chip.ref}:${pad}`);
    await A.page.press("#prop-near", "Enter");
    await groupsReach(groupsBefore + 1);
    const c = await converged("D7");
    const l = (await links(B)).find((x) => x.cap === part.kiid);
    await A.page.waitForFunction(() => document.getElementById("prop-decouples-link").textContent.includes("pin from field"), null, { timeout: 10000 }).catch(() => {});
    const note = await ev(A, () => document.getElementById("prop-decouples-link").textContent);
    await ev(A, () => window.sharedcopper.collab.select([]));
    const len = l ? Math.hypot(l.to[0] - l.from[0], l.to[1] - l.from[1]) / 1e6 : 0;
    if (l) await zoomTo(A, (l.from[0] + l.to[0]) / 2, (l.from[1] + l.to[1]) / 2, Math.max(4, len * 1.6));
    const shown = l ? await linkPixels(A, l) : 0;
    await shot(A, "d7-near");
    await ev(A, () => window.sharedcopper.collab.session.undo());
    const u = await converged("D7 undo");
    const gone = !(await links(B)).some((x) => x.cap === part.kiid);
    step({
      name: "D7 the inspector's Near field links a part that is no capacitor (Bob too), in the other colour; one undo",
      ok: l?.kind === "near" && l.pin === "field" && l.partRef === chip.ref && l.pad === pad && !l.problem && note.includes(`pin ${pad}`) && shown >= 12 && gone && u.converged,
      part: part.ref, link: l, note, shown, ...c,
    });
  }

  // ---- D8: one undo of D1 takes every link away again
  {
    await ev(A, () => window.sharedcopper.collab.session.undo());
    const u = await converged("D8");
    const left = await links(B);
    step({ name: "D8 one undo of the suggestions: no links, the board as it started", ok: left.length === 0 && u.hash === start.hash, left: left.length, ...u });
  }
} catch (e) {
  step({ name: "exception", ok: false, error: String(e?.stack ?? e) });
}

result.ok = result.steps.every((s) => s.ok);
await writeFile(join(out, "results.json"), JSON.stringify(result, null, 1));
for (const c of [A, B]) await writeFile(join(out, `console-${c.name}.txt`), c.logs.join("\n"));
await writeFile(join(out, "server.log"), serverLog.join(""));
await browser.close();
server.kill();
console.error(result.ok ? "decoupling test: all steps passed" : "decoupling test: FAILED");
process.exit(result.ok ? 0 : 1);
