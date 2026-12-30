// SPDX-License-Identifier: AGPL-3.0-or-later
// End-to-end test of a running SharedCopper server (the container), driven by
// scripts/deploy-test.sh in the Playwright image on the build host, headless.
//
//   node deploy.mjs --base <url> --cookie <cookie> --out <dir> --phase edit --board <file.kicad_pcb> [--move <ref>] [--value-of <ref>]
//   node deploy.mjs --base <url> --cookie <cookie> --out <dir> --phase verify      (after a restart; reads <out>/state.json)
// --cookie: the test user's session (a Cookie header; deploy-test.sh makes it with server/test/session.ts in the
// container): the browsers and the requests are signed in as them, an owner of the org "test".
//
// edit:   uploads the board through the list page's form, opens it in two browsers (Alice, Bob) at
//         its repo's page (/<org>/<repo>), Alice drags a footprint with the mouse, Bob changes another footprint's Value in
//         the properties panel, both converge with the server; Bob runs DRC on the server; Alice
//         downloads the board for KiCad 10.0 through the UI. Writes state.json and the download.
// verify: the board is still there at the same seq with the same content (a fresh client's copy
//         and the server's save hash the same as before the restart), downloads it again for
//         KiCad 10.0 (must equal the first download), then makes one more edit and records the
//         server's state for a crash test (the script kills the container and compares).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, basename } from "node:path";
import { createRequire } from "node:module";
import { TEST_ORG } from "../../server/test/test-org.ts";
import { passed } from "./step-passed.mjs";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const base = opt("base");
const out = opt("out");
const phase = opt("phase", "edit");
const cookie = opt("cookie");
if (!cookie) throw new Error("--cookie is required (the test user's session)");
/** A request to the server as the test user. */
const get = (path) => fetch(`${base}${path}`, { headers: { cookie } });
const host = new URL(base).hostname;
// (The image runs in production, where better-auth's cookies are __Secure-: Chrome takes those only when marked
// secure, which a loopback origin allows over plain HTTP)
const storageState = {
  cookies: cookie.split(/;\s*/).map((c) => ({ name: c.slice(0, c.indexOf("=")), value: c.slice(c.indexOf("=") + 1), domain: host, path: "/", expires: -1, httpOnly: true, secure: /^__(Secure|Host)-/.test(c), sameSite: "Lax" })),
  origins: [],
};
await mkdir(out, { recursive: true });
const sha = (data) => createHash("sha256").update(data).digest("hex");
const statePath = join(out, "state.json");
const result = { phase, base, steps: [] };
const step = (s) => {
  result.steps.push(s);
  console.error(`${s.ok === false ? "FAIL" : "ok  "} ${s.name}${s.note ? ` (${s.note})` : ""}`);
};

const browser = await chromium.launch({ headless: true });
result.browser = `chromium ${browser.version()}`;
const clients = [];

async function openClient(name, path) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1, acceptDownloads: true, storageState });
  const page = await context.newPage();
  const logs = [];
  page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  const c = { name, page, logs };
  clients.push(c);
  if (path) {
    const t = Date.now();
    await page.goto(`${base}${path}${path.includes("?") ? "&" : "?"}name=${name}`);
    await page.waitForFunction(() => window.sharedcopper?.collab, null, { timeout: 180000 });
    c.openMs = Date.now() - t;
  }
  return c;
}
const ev = (c, fn, arg) => c.page.evaluate(fn, arg);
const info = (c, kiid) => ev(c, (k) => window.sharedcopper.collab.info(k), kiid);
const shot = (c, name) => c.page.screenshot({ path: join(out, `${phase}-${name}-${c.name}.png`) });

async function waitIn(c, fn, arg, timeout = 20000) {
  const t = Date.now();
  while (!(await c.page.evaluate(fn, arg))) {
    if (Date.now() - t > timeout) throw new Error(`timed out in ${c.name} waiting for ${String(fn).slice(0, 120)}`);
    await new Promise((r) => setTimeout(r, 5));
  }
  return Date.now() - t;
}

async function settle(list) {
  for (const c of list) await ev(c, () => window.sharedcopper.collab.session.settled());
  const seq = (await ev(list[0], () => window.sharedcopper.collab.serverHash())).seq;
  for (const c of list) await c.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq >= s, seq, { timeout: 20000 });
  for (const c of list) await ev(c, () => window.sharedcopper.collab.session.settled());
}

/** Every client's copy and the server's save hash the same. */
async function converged(list, label) {
  await settle(list);
  const hashes = [];
  for (const c of list) hashes.push(await ev(c, () => window.sharedcopper.collab.boardHash()));
  const s = await ev(list[0], () => window.sharedcopper.collab.serverHash());
  const ok = hashes.every((h) => h === s.hash);
  step({ name: `converged: ${label}`, ok, seq: s.seq, server: s.hash.slice(0, 16), clients: hashes.map((h) => h.slice(0, 16)) });
  return s;
}

/** A page point where the hit test returns the footprint (scans its bounding box). */
async function grabPoint(c, kiid, body = false) {
  return ev(c, async ([k, body]) => {
    const api = window.sharedcopper.collab;
    const i = await api.info(k);
    const st = document.getElementById("stage").getBoundingClientRect();
    const cands = [[i.x, i.y]];
    for (let gy = 1; gy < 8; gy++) for (let gx = 1; gx < 8; gx++) cands.push([i.bbox[0] + (i.bbox[2] * gx) / 8, i.bbox[1] + (i.bbox[3] * gy) / 8]);
    for (const [x, y] of cands) {
      const p = api.toClient(x, y);
      if (!p) continue;
      const h = await api.view.hitTest(p.x - st.left, p.y - st.top);
      // body: the footprint itself and nothing else (a click there selects the footprint, not a
      // pad or a text, and needs no clarification menu)
      if (body ? h && h.uuid === k && (await api.candidates(x, y)).length === 1 : h && h.top === k) return p;
    }
    return null;
  }, [kiid, body]);
}

/** Download through the editor's Download button (the format menu at its default, KiCad 10.0). */
async function uiDownload(c, file) {
  const fmt = await c.page.$eval("#download-format", (s) => s.value);
  const [download] = await Promise.all([c.page.waitForEvent("download", { timeout: 60000 }), c.page.click("#download")]);
  const path = join(out, file);
  await download.saveAs(path);
  const data = await readFile(path);
  return { format: fmt, suggested: download.suggestedFilename(), bytes: data.length, sha256: sha(data), version: Number(/\(version (\d+)\)/.exec(data.subarray(0, 200).toString())?.[1]) };
}

async function footprintByRef(c, ref) {
  const fps = await ev(c, () => window.sharedcopper.collab.list("FOOTPRINT"));
  for (const f of fps) if (f.ref === ref) return f;
  throw new Error(`no footprint ${ref}`);
}

let failed = false;
try {
  const health = await (await fetch(`${base}/health`)).json();
  step({ name: "health", ok: health.status === "ok", health });

  if (phase === "edit") {
    // ---- upload through the board list page (the real form)
    const board = opt("board");
    const L = await openClient("Lister");
    await L.page.goto(`${base}/new`);
    await L.page.click(`#into [data-org="${TEST_ORG}"]`);
    await L.page.setInputFiles("#files", [board, board.replace(/\.kicad_pcb$/, ".kicad_pro")]);
    await L.page.fill("#title", "ESP-XB2 head (deploy test)");
    const t0 = Date.now();
    // The board's page: its repo's (/<org>/<repo>)
    await Promise.all([L.page.waitForURL((u) => u.pathname.startsWith(`/${TEST_ORG}/`), { timeout: 120000 }), L.page.click("#submit")]);
    const page = new URL(L.page.url()).pathname;
    const id = (await (await get(`/api/repos${page}`)).json()).boards[0].id;
    await L.page.waitForFunction(() => window.sharedcopper?.collab, null, { timeout: 180000 });
    step({ name: "upload via the list page, editor opens", ok: true, id, ms: Date.now() - t0 });
    await shot(L, "uploaded");
    await L.page.context().close();
    clients.splice(clients.indexOf(L), 1);
    const listing = await (await get("/api/boards")).json();
    step({ name: "board listed", ok: listing.some((b) => b.id === id), meta: listing.find((b) => b.id === id) });

    const A = await openClient("Alice", page);
    const B = await openClient("Bob", page);
    result.openMs = { Alice: A.openMs, Bob: B.openMs };
    await shot(A, "open");
    const stats = await ev(A, () => window.sharedcopper.collab.list("FOOTPRINT").then((f) => f.length));
    step({ name: "board renders in both", ok: stats > 0, footprints: stats });

    // ---- Alice drags a footprint with the mouse; Bob sees it
    const moveRef = opt("move", "C14");
    const F = await footprintByRef(A, moveRef);
    const before = await info(B, F.kiid);
    const from = await grabPoint(A, F.kiid);
    if (!from) throw new Error(`cannot grab ${moveRef}`);
    // pcbnew's default left drag ("drag selected"): click it first, then drag (a pad drags its footprint)
    await A.page.mouse.click(from.x, from.y);
    await waitIn(A, () => window.sharedcopper.collab.tool.selection.length > 0);
    await A.page.mouse.move(from.x, from.y);
    await A.page.mouse.down();
    for (let i = 1; i <= 12; i++) await A.page.mouse.move(from.x + i * 5, from.y + i * 2);
    await A.page.waitForTimeout(200);
    await shot(B, "alice-dragging");
    const t1 = Date.now();
    await A.page.mouse.up();
    await waitIn(B, ([k, x, y]) => window.sharedcopper.collab.info(k).then((i) => i && (i.x !== x || i.y !== y)), [F.kiid, before.x, before.y]);
    const after = await info(B, F.kiid);
    step({ name: `Alice drags ${moveRef}, Bob sees it`, ok: true, ms: Date.now() - t1, from: [before.x, before.y], to: [after.x, after.y] });

    // ---- Bob edits another footprint's Value in the properties panel
    const valueRef = opt("value-of", "R41");
    const G = await footprintByRef(B, valueRef);
    const gp = await grabPoint(B, G.kiid, true);
    if (!gp) throw new Error(`cannot grab ${valueRef}`);
    await B.page.mouse.click(gp.x, gp.y);
    await waitIn(B, () => !document.getElementById("props").hidden);
    const newValue = "DEPLOY-TEST";
    await B.page.fill("#prop-value", newValue);
    const t2 = Date.now();
    await B.page.press("#prop-value", "Enter");
    await waitIn(A, ([k, v]) => window.sharedcopper.collab.info(k).then((i) => i?.value === v), [G.kiid, newValue]);
    step({ name: `Bob sets ${valueRef}'s Value, Alice sees it`, ok: true, ms: Date.now() - t2 });

    const conv = await converged([A, B], "after the edits");

    // ---- DRC on the server (the ESP-XB2 head board in the web app)
    // (DRC opens the Design Rules Checker; Run on Server starts the job)
    await B.page.click("#drc");
    await B.page.click('#drc-panel button:text-is("Run on Server")');
    await waitIn(A, () => /violations/.test(document.getElementById("drc-summary").textContent), null, 120000);
    const drc = await ev(A, () => document.getElementById("drc-summary").textContent);
    await shot(A, "drc");
    step({ name: "DRC job on the server, both see the result", ok: true, drc });

    // ---- Alice downloads for KiCad 10.0 through the UI
    const dl = await uiDownload(A, "download-1.kicad_pcb");
    step({ name: "download for KiCad 10.0 (UI)", ok: dl.version === 20260206 && dl.format === "kicad10", ...dl });
    const native = Buffer.from(await (await get(`/api/boards/${id}/download?format=native`)).arrayBuffer());
    await writeFile(join(out, "native-1.kicad_pcb"), native);
    step({ name: "download native (HTTP)", ok: sha(native) === conv.hash, sha256: sha(native).slice(0, 16), version: Number(/\(version (\d+)\)/.exec(native.subarray(0, 200).toString())?.[1]) });

    await writeFile(statePath, JSON.stringify({ id, page, seq: conv.seq, hash: conv.hash, moved: { ref: moveRef, kiid: F.kiid, x: after.x, y: after.y }, value: { ref: valueRef, kiid: G.kiid, value: newValue }, download: dl, board: basename(board) }, null, 2));
  } else {
    const state = JSON.parse(await readFile(statePath, "utf8"));
    const meta = await (await get(`/api/boards/${state.id}`)).json();
    step({ name: "board still at the same seq after the restart", ok: meta.seq === state.seq, seq: meta.seq, expected: state.seq });
    const C = await openClient("Carol", state.page);
    await shot(C, "reopened");
    const conv = await converged([C], "fresh client after the restart");
    step({ name: "same content as before the restart", ok: conv.hash === state.hash, hash: conv.hash.slice(0, 16), expected: state.hash.slice(0, 16) });
    const moved = await info(C, state.moved.kiid);
    const valued = await info(C, state.value.kiid);
    step({ name: "the edits are there", ok: moved.x === state.moved.x && moved.y === state.moved.y && valued.value === state.value.value });
    const dl = await uiDownload(C, "download-2.kicad_pcb");
    step({ name: "KiCad 10.0 download identical to the one before the restart", ok: dl.sha256 === state.download.sha256, sha256: dl.sha256.slice(0, 16) });

    // One more edit for the crash test: the script SIGKILLs the container and compares
    const r = await ev(C, (k) => window.sharedcopper.collab.moveBy([k], 635000, 0), state.moved.kiid);
    const conv2 = await converged([C], "after one more edit");
    state.crash = { seq: conv2.seq, hash: conv2.hash, move: r?.ok ?? r };
    await writeFile(statePath, JSON.stringify(state, null, 2));
  }
} catch (e) {
  failed = true;
  step({ name: "exception", ok: false, note: String(e?.stack ?? e) });
  for (const c of clients) await shot(c, "failure").catch(() => {});
}

result.logs = Object.fromEntries(clients.map((c) => [c.name, c.logs.slice(-30)]));
result.ok = !failed && result.steps.every((s) => passed(s));
await writeFile(join(out, `result-${phase}.json`), JSON.stringify(result, null, 2));
await browser.close();
console.log(JSON.stringify({ phase, ok: result.ok, steps: result.steps.map((s) => `${s.ok === false ? "FAIL" : "ok"} ${s.name}`) }));
process.exit(result.ok ? 0 : 1);
