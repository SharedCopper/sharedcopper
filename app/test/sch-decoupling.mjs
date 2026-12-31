// SPDX-License-Identifier: AGPL-3.0-or-later
// Placement links on the schematic, end to end (core-harness/src/sch_decoupling.h) with the
// document server (data dir) and headless Chromium pages (Alice, Bob) on one project (KiCad's
// pic_programmer demo, board and schematic).
//   L1  the edit actions open Placement Links: the overlay switch on, the links listed; nothing sent
//   L2  the pick tool: a click on a capacitor, then on a part, is one op group (the capacitor symbol's
//       "Decouples" field); both pages list the link ending at the part's supply pin; it is drawn
//   L3  the pick tool on a pin: the claim names the pin ("U1:7"); both pages list it
//   L4  undo is one step everywhere; redo brings it back
//   L5  a claim with no such part (set by Bob in the Properties panel's way) is listed with its problem
//       on Alice's page; its row shows the capacitor's sheet and selects it
//   L9  the pick tool on a part that is no capacitor sets its "Near" field; drawn in the other colour
//   L6  Update PCB carries the symbols' fields to the footprints: the board's links have them
//   L7  the switch hides the links on the canvas and shows them again; nothing sent
//   L10 on the board, Arrange > Placement Links… reads the project's schematic by itself: no file
//       picker, what the fields say shown as set, a suggestion ticked and added as one edit
//   L8  phone width (390 px, touch): the panel fits; taps link a capacitor
// Then the project downloaded for KiCad 10.0 is written to <out>/kicad10/ for
// scripts/compare/sch-v10-check.sh.
//
//   node sch-decoupling.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --fplib <dir>
//                           --symlib <dir> --app <dist> --demos <kicad demos dir> --out <dir>
//                           [--renderer cairo|webgpu]
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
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
const port = Number(opt("port", "8777"));
const serverPath = opt("server");
const { zipSync, unzipSync } = createRequire(serverPath)("fflate");
const PROJECT = "pic_programmer";

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const dataDir = join(out, "data");

async function walk(dir) {
  const files = {};
  async function go(d) {
    for (const name of await readdir(d)) {
      const p = join(d, name);
      if ((await stat(p)).isDirectory()) await go(p);
      else files[relative(dir, p).split("\\").join("/")] = await readFile(p);
    }
  }
  await go(dir);
  return files;
}

const server = spawn(
  process.execPath,
  withTestAccount([serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--fplib", opt("fplib"), ...(opt("symlib") ? ["--symlib", opt("symlib")] : []), "--app", opt("app"), "--port", String(port), "--data", dataDir]),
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
result.browser = `chromium ${browser.version()}`;
const step = (s) => {
  const ok = s.ok === true; // a check that came out undefined or null fails
  result.steps.push({ ...s, ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${s.name}${ok ? "" : " " + JSON.stringify(s).slice(0, 2000)}`);
};
const logs = [];
let projectId = "";
/** The project's page (the upload's url: /<org>/<repo>). */
let projectUrl = "";
let boardId = "";

async function open(name, viewport = { width: 1400, height: 900 }, touch = false) {
  const ctx = await browser.newContext(signedIn({ viewport, deviceScaleFactor: 1, hasTouch: touch, isMobile: touch }, name));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  page.on("console", (m) => /error|warn/i.test(m.type()) && logs.push(`${name} ${m.type()}: ${m.text()}`));
  await page.goto(`${base}${projectUrl}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.project?.pane?.view?.camera && window.sharedcopper.project.session && window.sharedcopper.collab?.session, null, { timeout: 180000 });
  await page.waitForTimeout(300);
  return { ctx, page, name };
}

const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
const schServer = async () => (await (await fetch(`${base}/api/projects/${projectId}/schematic`)).json());
const boardSeq = async () => (await (await fetch(`${base}/api/boards/${boardId}`)).json()).seq;

/** Every page applied the server's latest groups (board and schematic) and has its sheets. */
async function converge(pages) {
  const t = Date.now();
  let last = null;
  while (Date.now() - t < 30000) {
    await Promise.all(pages.map((p) => ev(p, () => Promise.all([window.sharedcopper.project.session.settled(20000), window.sharedcopper.collab.session.settled(20000)]))));
    const srv = await schServer();
    const bseq = await boardSeq();
    const seqs = await Promise.all(pages.map((p) => ev(p, () => [window.sharedcopper.project.session.serverSeq, window.sharedcopper.collab.session.serverSeq])));
    if (seqs.every(([s, b]) => s === srv.seq && b === bseq)) {
      const sheets = await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.project.save())));
      const schAgree = sheets.every((f) => JSON.stringify(f) === JSON.stringify(srv.files));
      last = { schSeq: srv.seq, boardSeq: bseq, schAgree };
      if (schAgree) return { converged: true, ...last };
    } else last = { schSeq: srv.seq, boardSeq: bseq, seqs };
    await new Promise((r) => setTimeout(r, 200));
  }
  return { converged: false, ...last };
}

/** The schematic's links as a page's core lists them now. */
const linksOf = (p) => ev(p, () => window.sharedcopper.project.decoupling.refresh());
const linkOf = async (p, cap) => (await linksOf(p)).find((l) => l.capRef === cap) ?? null;
/** The capacitor symbol's "Decouples" field (or another one) in the server's sheets ("" for none). */
const fieldOnServer = async (cap, name = "Decouples") => {
  for (const text of Object.values((await schServer()).files)) {
    for (const chunk of text.split(/\(symbol\s*\(lib_id /).slice(1)) {
      if (chunk.includes(`(reference "${cap}")`) || chunk.includes(`"Reference" "${cap}"`)) {
        const m = new RegExp(`\\(property\\s+"${name}"\\s+"([^"]*)"`).exec(chunk);
        return m ? m[1] : "";
      }
    }
  }
  return null;
};

/** Show the sheet with both points, zoomed so both are in view (nm), as the panel's go-to does. */
const frame = (p, path, a, b) =>
  ev(
    p,
    async ({ path, a, b }) => {
      const prj = window.sharedcopper.project;
      if (prj.current()?.path !== path) await prj.showSheet(path);
      const r = document.getElementById("sch-canvas").getBoundingClientRect();
      const span = Math.max(Math.abs(b[0] - a[0]) / r.width, Math.abs(b[1] - a[1]) / r.height) * 2;
      await prj.pane.setViewport({ cx: (a[0] + b[0]) / 2, cy: (a[1] + b[1]) / 2, nmPerCssPixel: Math.max(span, 20000) });
    },
    { path, a, b },
  );
const centre = ([x, y, w, h]) => [x + w / 2, y + h / 2];
/** Page coordinates of a schematic point (nm). */
const client = async (p, [x, y]) => ev(p, ({ x, y }) => window.sharedcopper.project.toClient(x, y), { x, y });
/** Page coordinates near a pin's end where a click takes that pin (as a user aims along it). */
const pinPoint = (p, [x, y], number) =>
  ev(
    p,
    async ({ x, y, number }) => {
      const prj = window.sharedcopper.project;
      const r = document.getElementById("sch-canvas").getBoundingClientRect();
      for (const d of [0, 254000, 508000, 762000, 1016000, 1270000]) {
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const c = prj.toClient(x + dx * d, y + dy * d);
          if (!c) continue;
          const hit = await prj.hitTest(c.x - r.left, c.y - r.top);
          if (hit?.pin?.number === number) return c;
          if (!d) break;
        }
      }
      return null;
    },
    { x, y, number },
  );
/** Pixels of the decoupling links' amber (laid over a light sheet), or the "Near" links' blue, in the schematic's frame now. */
const amber = (p, near = false) =>
  ev(p, async (near) => {
    const { rgba } = await window.sharedcopper.project.snapshot();
    const px = new Uint8Array(rgba);
    let n = 0;
    for (let i = 0; i < px.length; i += 4) {
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]];
      if (near ? r < 160 && g > 100 && g < 215 && b > 155 && b - r > 55 : r > 150 && g > 90 && g < 180 && b < 100 && r - b > 100 && r - g > 35) n++;
    }
    return n;
  }, near);
const pick = async (p, at, tap = false) => {
  if (tap) await p.page.touchscreen.tap(at.x, at.y);
  else await p.page.mouse.click(at.x, at.y);
  await p.page.waitForTimeout(400);
};
const seqMoves = async (p, from) => {
  await p.page.waitForFunction((s) => window.sharedcopper.project.session.serverSeq > s, from, { timeout: 30000 });
};

try {
  const files = await walk(join(demos, PROJECT));
  const zip = zipSync(Object.fromEntries(Object.entries(files).map(([p, d]) => [`${PROJECT}/${p}`, d])));
  const form = new FormData();
  form.append("zip", new Blob([zip]), `${PROJECT}.zip`);
  form.append("by", "Alice");
  form.set("org", TEST_ORG);
  const up = await fetch(`${base}/api/projects`, { method: "POST", body: form });
  const meta = await up.json();
  if (!up.ok) throw new Error(`upload failed: ${JSON.stringify(meta)}`);
  projectId = meta.id;
  projectUrl = meta.url;
  boardId = meta.board;

  const alice = await open("Alice");
  const bob = await open("Bob");
  for (const p of [alice, bob]) await ev(p, () => window.sharedcopper.project.setMode("sch"));

  // Capacitors and the parts they could decouple (the board's candidates), placed on one sheet
  const caps = await ev(alice, () => window.sharedcopper.collab.decouplingCandidates());
  const placed = async (refs) => ev(alice, (r) => window.sharedcopper.project.findSymbols(r), refs);
  const pairs = [];
  for (const c of caps) {
    if (c.claim) continue;
    for (const part of c.candidates) {
      const syms = await placed([c.ref, part.ref]);
      const cap = syms.find((s) => s.ref === c.ref);
      const unit = syms.find((s) => s.ref !== c.ref && s.path === cap?.path);
      if (cap && unit) {
        pairs.push({ cap: c.ref, capSym: cap, part: part.ref, partSym: unit, pads: part.pads });
        break;
      }
    }
  }
  result.pairs = pairs.map((x) => `${x.cap}->${x.part}`);
  if (pairs.length < 3) throw new Error(`too few capacitor/part pairs on one sheet: ${JSON.stringify(result.pairs)}`);
  const [A, B, D] = pairs;

  // L1 the edit actions open the panel; the overlay switch is on; nothing sent
  let before = [];
  {
    const seq0 = (await schServer()).seq;
    await alice.page.locator('#sch-draw [data-action="decoupling"]').click();
    await alice.page.waitForFunction(() => !document.getElementById("sch-decoupling").hidden, null, { timeout: 30000 });
    before = await linksOf(alice);
    const sw = await ev(alice, () => document.querySelector("#sch-decoupling [role=switch]")?.getAttribute("aria-checked"));
    const rows = await ev(alice, () => document.querySelectorAll("#sch-decoupling .decoupling-row").length);
    step({
      name: "L1 Placement Links opens from the edit actions: the overlay switch on, the links listed, nothing sent",
      ok: sw === "true" && Array.isArray(before) && rows === before.length && (await schServer()).seq === seq0,
      links: before.length,
      pairs: result.pairs,
    });
  }

  // L2 the pick tool: the capacitor, then the part: one op group; both pages list the link; it is drawn
  {
    const seq0 = (await schServer()).seq;
    await frame(alice, A.capSym.path, centre(A.capSym.bbox), centre(A.partSym.bbox));
    const off = await amber(alice);
    await alice.page.locator("#sch-decoupling button", { hasText: "Link Part" }).click();
    const picking = await ev(alice, () => document.getElementById("sch-decoupling").dataset.picking);
    await pick(alice, await client(alice, centre(A.capSym.bbox)));
    const second = await ev(alice, () => document.getElementById("sch-decoupling").dataset.picking);
    await pick(alice, await client(alice, centre(A.partSym.bbox)));
    await seqMoves(alice, seq0);
    const c = await converge([alice, bob]);
    const a = await linkOf(alice, A.cap);
    const b = await linkOf(bob, A.cap);
    await alice.page.waitForTimeout(300);
    const on = await amber(alice);
    step({
      name: "L2 the pick tool (capacitor, then part) is one op group; both pages list the link to the part's supply pin; it is drawn",
      ok: picking === "part" && second === "pin" && c.converged && (await schServer()).seq === seq0 + 1 && (await fieldOnServer(A.cap)) === A.part &&
        a?.partRef === A.part && a.source === "symbol" && a.kind === "decouples" && typeof a.pin === "string" && !!a.net && !a.problem && a.part != null &&
        JSON.stringify(a) === JSON.stringify(b) && on > off + 30,
      link: a,
      pixels: { off, on },
      ...c,
    });
    A.link = a;
  }

  // L3 the pick tool on a pin: the claim names it
  {
    const seq0 = (await schServer()).seq;
    await frame(alice, B.capSym.path, centre(B.capSym.bbox), centre(B.partSym.bbox));
    // the pin B's part has on the supply net (its link without one ends there), aimed at
    await ev(alice, ({ uuid, part }) => window.sharedcopper.project.setField(uuid, { name: "Decouples", text: part }), { uuid: B.capSym.uuid, part: B.part });
    await converge([alice, bob]);
    const free = await linkOf(alice, B.cap);
    const seq1 = (await schServer()).seq;
    await frame(alice, B.capSym.path, centre(B.capSym.bbox), free?.to ?? centre(B.partSym.bbox));
    await alice.page.locator("#sch-decoupling button", { hasText: "Link Part" }).click();
    await pick(alice, await client(alice, centre(B.capSym.bbox)));
    const at = free?.pin ? await pinPoint(alice, free.to, free.pin) : null;
    if (at) await pick(alice, at);
    if (at) await seqMoves(alice, seq1);
    const c = await converge([alice, bob]);
    const a = await linkOf(alice, B.cap);
    const b = await linkOf(bob, B.cap);
    step({
      name: "L3 the pick tool on a pin: the claim names the pin; both pages list it",
      ok: !!at && c.converged && (await schServer()).seq === seq1 + 1 && (await fieldOnServer(B.cap)) === `${B.part}:${free.pin}` &&
        a?.claim === `${B.part}:${free.pin}` && a.how === "field" && a.pin === free.pin && !a.problem && JSON.stringify(a) === JSON.stringify(b),
      free,
      link: a,
      seqs: [seq0, seq1],
    });
  }

  // L4 undo is one step everywhere; redo brings it back
  {
    await ev(alice, () => window.sharedcopper.project.undo());
    const c = await converge([alice, bob]);
    const undone = await linkOf(bob, B.cap);
    await ev(alice, () => window.sharedcopper.project.redo());
    const c2 = await converge([alice, bob]);
    const redone = await linkOf(bob, B.cap);
    step({
      name: "L4 undo of a link is one step everywhere; redo brings it back",
      ok: c.converged && c2.converged && undone?.claim === B.part && redone?.claim === `${B.part}:${redone?.pin}` && redone.how === "field",
      undone: undone?.claim,
      redone: redone?.claim,
    });
  }

  // L5 a claim with no such part: listed with its problem; its row shows the capacitor's sheet and selects it
  {
    const C = pairs[3] ?? D;
    await ev(bob, ({ uuid }) => window.sharedcopper.project.setField(uuid, { name: "Decouples", text: "U999" }), { uuid: C.capSym.uuid });
    const c = await converge([alice, bob]);
    await alice.page.waitForFunction((cap) => !!document.querySelector(`#sch-decoupling .decoupling-row[data-cap="${cap}"].erc-error`), C.cap, { timeout: 30000 });
    const l = await linkOf(alice, C.cap);
    // from another sheet if there is one
    const other = await ev(alice, (path) => window.sharedcopper.project.sheets().find((s) => s.path !== path)?.path ?? null, C.capSym.path);
    if (other) await ev(alice, (p) => window.sharedcopper.project.showSheet(p), other);
    await alice.page.locator(`#sch-decoupling .decoupling-row[data-cap="${C.cap}"] .erc-go`).click();
    // (what it shows is checked below)
    await alice.page
      .waitForFunction(({ path, uuid }) => window.sharedcopper.project.current()?.path === path && window.sharedcopper.project.tools.selection.includes(uuid), C.capSym, { timeout: 10000 })
      .catch(() => {});
    const shown = await ev(alice, () => ({ sheet: window.sharedcopper.project.current()?.path, selection: window.sharedcopper.project.tools.selection }));
    step({
      name: "L5 a claim with no such part is listed with its problem; its row shows the capacitor's sheet and selects it",
      ok: c.converged && l?.claim === "U999" && l.part === null && /No part U999/.test(l.problem ?? "") && shown.sheet === C.capSym.path &&
        shown.selection.includes(C.capSym.uuid),
      link: l,
      shown,
      other,
    });
    // cleared again with the row's Remove
    await alice.page.locator(`#sch-decoupling .decoupling-row[data-cap="${C.cap}"] button`, { hasText: "Remove" }).click();
    await converge([alice, bob]);
  }

  // L9 the pick tool on a part that is no capacitor: its "Near" field, in the other colour
  let N = null;
  {
    // a resistor on one sheet with a chip that shares a net of its own with it
    const { parts } = await ev(alice, () => window.sharedcopper.client.request("sharedcopper.board.v1.PlacementParts", {}));
    const chips = parts.filter((p) => /^U\d/.test(p.ref));
    for (const r of parts.filter((p) => /^R\d/.test(p.ref))) {
      const nets = new Set(r.pads.filter((p) => !p.ground).map((p) => p.net));
      const chip = chips.find((u) => u.pads.some((p) => nets.has(p.net)));
      if (!chip) continue;
      const syms = await placed([r.ref, chip.ref]);
      const sym = syms.find((s) => s.ref === r.ref);
      const unit = syms.find((s) => s.ref === chip.ref && s.path === sym?.path);
      if (sym && unit) {
        N = { ref: r.ref, sym, part: chip.ref, partSym: unit };
        break;
      }
    }
    if (!N) throw new Error("no resistor and chip on one sheet");
    const seq0 = (await schServer()).seq;
    await frame(alice, N.sym.path, centre(N.sym.bbox), centre(N.partSym.bbox));
    const off = await amber(alice, true);
    await alice.page.locator("#sch-decoupling button", { hasText: "Link Part" }).click();
    await pick(alice, await client(alice, centre(N.sym.bbox)));
    await pick(alice, await client(alice, centre(N.partSym.bbox)));
    await seqMoves(alice, seq0);
    const c = await converge([alice, bob]);
    const a = await linkOf(alice, N.ref);
    const b = await linkOf(bob, N.ref);
    await alice.page.waitForTimeout(300);
    const on = await amber(alice, true);
    await alice.page.screenshot({ path: join(out, `l9-near-${renderer}.png`) });
    N.claim = await fieldOnServer(N.ref, "Near");
    step({
      name: "L9 the pick tool on a part that is no capacitor sets its Near field: one op group, both pages, in the other colour",
      ok: c.converged && (await schServer()).seq === seq0 + 1 && N.claim.split(":")[0] === N.part && a?.kind === "near" && a.partRef === N.part &&
        !a.problem && !!a.pin && JSON.stringify(a) === JSON.stringify(b) && on > off + 30,
      link: a,
      pixels: { off, on },
      ...c,
    });
  }

  // L6 Update PCB carries the symbols' fields to the footprints: the board's links have them
  {
    await ev(alice, () => window.sharedcopper.project.updatePcb.show());
    await alice.page.waitForTimeout(500);
    const r = await ev(alice, () => window.sharedcopper.project.updatePcb.apply().then((x) => ({ ok: x.ok, error: x.error, ops: x.ops?.length ?? 0 })));
    const c = await converge([alice, bob]);
    const board = await ev(bob, () => window.sharedcopper.collab.decouplingLinks());
    const a = board.find((l) => l.capRef === A.cap);
    const b = board.find((l) => l.capRef === B.cap);
    const n = board.find((l) => l.capRef === N.ref);
    const sch = await linkOf(bob, B.cap);
    step({
      name: "L6 Update PCB carries the symbols' Decouples and Near fields to the footprints; the board's links have them",
      ok: r.ok && r.ops > 0 && c.converged && a?.claim === A.part && a.partRef === A.part && b?.claim === sch?.claim && b?.pad === sch?.pin &&
        n?.kind === "near" && n.claim === N.claim,
      update: r,
      board: [a, b, n],
    });
  }

  // L7 the switch hides the links on the canvas and shows them again; nothing sent
  {
    const seq0 = (await schServer()).seq;
    await frame(alice, A.capSym.path, centre(A.capSym.bbox), A.link?.to ?? centre(A.partSym.bbox));
    const on = await amber(alice);
    await alice.page.locator("#sch-decoupling [role=switch]").click();
    await alice.page.waitForTimeout(300);
    const off = await amber(alice);
    const sw = await ev(alice, () => document.querySelector("#sch-decoupling [role=switch]")?.getAttribute("aria-checked"));
    await alice.page.locator("#sch-decoupling [role=switch]").click();
    await alice.page.waitForTimeout(300);
    const again = await amber(alice);
    step({
      name: "L7 the switch hides the links on the canvas and shows them again; nothing sent",
      ok: sw === "false" && on > off + 30 && again > off + 30 && (await schServer()).seq === seq0,
      pixels: { on, off, again },
    });
  }

  // L10 on the board, the dialog reads the project's schematic by itself
  {
    await ev(bob, () => window.sharedcopper.project.setMode("board"));
    await bob.page.click("#arrange-btn");
    await bob.page.getByRole("menuitem", { name: "Placement Links…" }).click();
    await bob.page.waitForSelector('#placement-links-dialog[open] .dcp-row[data-field="Decouples"]', { timeout: 30000 });
    const rows = await ev(bob, () =>
      [...document.querySelectorAll("#dcp-list .dcp-row")].map((r) => ({ what: r.querySelector(".dcp-what").textContent, on: r.querySelector("input").checked, set: r.classList.contains("dcp-same"), field: r.dataset.field })),
    );
    const picker = await bob.page.isVisible("#dcp-pick");
    const box = bob.page.locator("#dcp-list .dcp-row.dcp-new input");
    const news = await box.count();
    // only the first new one
    for (let i = 0; i < news; i++) await box.nth(i).setChecked(i === 0);
    const label = await bob.page.textContent("#dcp-apply");
    const before = await ev(bob, () => window.sharedcopper.collab.decouplingLinks());
    await bob.page.screenshot({ path: join(out, `l10-dialog-${renderer}.png`) });
    if (news) await bob.page.click("#dcp-apply");
    else await bob.page.keyboard.press("Escape");
    const c = await converge([alice, bob]);
    let after = before;
    for (let i = 0; news && i < 50 && after.length === before.length; i++) {
      await bob.page.waitForTimeout(200);
      after = await ev(bob, () => window.sharedcopper.collab.decouplingLinks());
    }
    step({
      name: "L10 on the board, Placement Links… reads the project's schematic by itself; what is set shows so; one is added",
      ok: !picker && rows.length > 0 && news > 0 && label === "Apply 1 Link" && after.length === before.length + 1 && c.converged,
      rows,
      label,
      links: [before.length, after.length],
    });
    await ev(bob, () => window.sharedcopper.project.setMode("sch"));
  }

  // L8 phone width: the panel fits; taps link a capacitor
  {
    const phone = await open("Phone", { width: 390, height: 844 }, true);
    await ev(phone, () => window.sharedcopper.project.setMode("sch"));
    await phone.page.locator('#sch-draw [data-action="decoupling"]').tap();
    await phone.page.waitForFunction(() => !document.getElementById("sch-decoupling").hidden, null, { timeout: 30000 });
    await phone.page.locator("#sch-decoupling button", { hasText: "Link Part" }).tap();
    const fit = await ev(phone, () => {
      const d = document.documentElement;
      const r = document.getElementById("sch-decoupling").getBoundingClientRect();
      return { client: d.clientWidth, scroll: d.scrollWidth, left: r.left, right: r.right };
    });
    const seq0 = (await schServer()).seq;
    await frame(phone, D.capSym.path, centre(D.capSym.bbox), centre(D.partSym.bbox));
    await pick(phone, await client(phone, centre(D.capSym.bbox)), true);
    await pick(phone, await client(phone, centre(D.partSym.bbox)), true);
    await seqMoves(phone, seq0);
    const c = await converge([alice, bob, phone]);
    const l = await linkOf(alice, D.cap);
    step({
      name: "L8 phone width: Placement Links fits the screen; taps link a capacitor",
      ok: c.converged && (await schServer()).seq === seq0 + 1 && l?.partRef === D.part && l.source === "symbol" &&
        fit.scroll <= fit.client && fit.left >= 0 && fit.right <= fit.client + 1,
      fit,
      link: l,
      ...c,
    });
    await phone.ctx.close();
  }

  // The project for KiCad 10.0 (its sheets), for the round trip
  {
    const res = await fetch(`${base}/api/projects/${projectId}/download?format=kicad10&force=1`);
    const z = res.ok ? unzipSync(new Uint8Array(await res.arrayBuffer())) : {};
    const dir = join(out, "kicad10");
    for (const [n, d] of Object.entries(z)) {
      const p = join(dir, n.replace(new RegExp(`^${PROJECT}/`), ""));
      await mkdir(join(p, ".."), { recursive: true });
      await writeFile(p, d);
    }
    const sheets = Object.entries(z).filter(([n]) => n.endsWith(".kicad_sch")).map(([, d]) => new TextDecoder().decode(d));
    step({
      name: "the project downloaded for KiCad 10.0 has the Decouples fields",
      ok: res.ok && sheets.length > 0 && sheets.some((t) => t.includes('"Decouples"')),
      files: Object.keys(z),
    });
  }
  await alice.ctx.close();
  await bob.ctx.close();
} catch (e) {
  step({ name: "exception", ok: false, error: String(e?.stack || e) });
}

result.logs = logs.slice(0, 200);
result.serverLog = serverLog.join("").split("\n").slice(-80);
await writeFile(join(out, `results-${renderer}.json`), JSON.stringify(result, null, 2));
await browser.close();
server.kill("SIGTERM");
const failed = result.steps.filter((s) => !s.ok);
console.error(`${result.steps.length - failed.length}/${result.steps.length} steps passed (${renderer})`);
process.exit(failed.length ? 1 : 0);
