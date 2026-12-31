// SPDX-License-Identifier: AGPL-3.0-or-later
// Two-browser live-editing test (M2). Runs in the Playwright image on the build host, headless;
// nothing opens on any screen. Starts the document server (server/src/main.ts) on one board, opens
// two browser contexts ("Alice" and "Bob") on it and:
//   - the demo: Alice drags a footprint, deletes a track, edits a reference (real mouse and
//     keyboard), Bob sees each; cursors both ways; Alice undoes; Bob runs DRC on the server, both
//     get the markers, which go stale after the next edit
//   - conflicts: both move the same footprint; move vs rename of the same footprint; delete vs
//     edit; undo after the other user changed the same item (other property / same property)
//   - convergence: Alice's, Bob's and the server's saved boards are byte-identical after each step
//   - latency: commit on one client -> applied in the other's core
//   - with --renderer webgpu, both clients draw with KiCad's GPU canvas on WebGPU (headless
//     Chromium's SwiftShader); the run fails if either fell back to Cairo
// Writes results.json, screenshots and the final board to --out.
//
//   node collab.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --board <pcb>
//                   --out <dir> [--renderer cairo|webgpu]
import { spawn } from "node:child_process";
import { mkdir, writeFile, copyFile } from "node:fs/promises";
import { join, dirname, basename } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS, LOG_FLAGS } from "./webgpu-flags.mjs";
import { passed } from "./step-passed.mjs";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const board = opt("board");
const port = Number(opt("port", "8765"));
const renderer = opt("renderer", "cairo");
await mkdir(out, { recursive: true });

// A copy of the board (and project) the server owns; its journal goes next to the results
const docDir = join(out, "doc");
await mkdir(docDir, { recursive: true });
const stem = basename(board, ".kicad_pcb");
await copyFile(board, join(docDir, `${stem}.kicad_pcb`));
await copyFile(board.replace(/\.kicad_pcb$/, ".kicad_pro"), join(docDir, `${stem}.kicad_pro`)).catch(() => {});

const t0 = Date.now();
const serverLog = [];
/** Start the server; @a resume replays the journal (a restart), @a revision is what it reports as its build. */
async function startServer({ resume = false, revision = "test-rev-1" } = {}) {
  const proc = spawn(
    process.execPath,
    [opt("server"), "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port),
      "--journal", join(out, "journal"), "--doc", `demo=${join(docDir, `${stem}.kicad_pcb`)}`, ...(resume ? ["--resume"] : [])],
    { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SHAREDCOPPER_REVISION: revision } },
  );
  const from = serverLog.length;
  proc.stdout.on("data", (d) => serverLog.push(String(d)));
  proc.stderr.on("data", (d) => serverLog.push(String(d)));
  await new Promise((resolve, reject) => {
    const check = setInterval(() => {
      if (serverLog.slice(from).join("").includes("listening on")) {
        clearInterval(check);
        resolve();
      }
    }, 50);
    proc.on("exit", (code) => reject(new Error(`server exited ${code}: ${serverLog.slice(from).join("")}`)));
    setTimeout(() => reject(new Error(`server did not start: ${serverLog.slice(from).join("")}`)), 60000);
  });
  return proc;
}
/** Stop the server as a deploy does (SIGTERM) and wait for it to exit. */
const stopServer = (proc) =>
  new Promise((resolve) => {
    proc.once("exit", resolve);
    proc.kill("SIGTERM");
  });
let server = await startServer();
const base = `http://127.0.0.1:${port}`;

const result = { board: stem, renderer, steps: [], conflicts: [], latency: {}, serverStartMs: Date.now() - t0 };
// WebGPU in headless Chromium: SwiftShader (webgpu-flags.mjs)
const browser = await chromium.launch({ headless: true, args: [...(renderer === "webgpu" ? WEBGPU_FLAGS : []), ...LOG_FLAGS] });
result.browser = `chromium ${browser.version()}`;

/** @a proxied: the client's WebSockets go through Playwright, so a test can blackhole one (sockets[i].dead). */
async function openClient(name, { proxied = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const sockets = [];
  if (proxied)
    await page.routeWebSocket(/\/collab$/, (ws) => {
      const server = ws.connectToServer();
      const link = { dead: false };
      sockets.push(link);
      ws.onMessage((m) => !link.dead && server.send(m));
      server.onMessage((m) => !link.dead && ws.send(m));
    });
  const logs = [];
  page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  const t = Date.now();
  await page.goto(`${base}/?doc=demo&name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.collab, null, { timeout: 120000 });
  const drawnWith = await page.evaluate(() => window.sharedcopper.rendererInfo());
  if (drawnWith?.renderer !== renderer)
    throw new Error(`${name}: asked for ${renderer}, drawn with ${JSON.stringify(drawnWith)}`);
  return { name, page, logs, sockets, openMs: Date.now() - t, renderer: drawnWith };
}
let C = null; // Carol: joins for the reconnect tests

const A = await openClient("Alice");
const B = await openClient("Bob");
result.openMs = { Alice: A.openMs, Bob: B.openMs };
result.drawnWith = { Alice: A.renderer, Bob: B.renderer };

const ev = (c, fn, arg) => c.page.evaluate(fn, arg);
const settle = async () => {
  for (const c of [A, B]) await ev(c, () => window.sharedcopper.collab.session.settled());
  // Both have applied everything the server sequenced
  const seq = (await ev(A, () => window.sharedcopper.collab.serverHash())).seq;
  for (const c of [A, B])
    await c.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq >= s, seq, { timeout: 20000 });
  for (const c of [A, B]) await ev(c, () => window.sharedcopper.collab.session.settled());
};
async function converged(label) {
  await settle();
  const a = await ev(A, () => window.sharedcopper.collab.boardHash());
  const b = await ev(B, () => window.sharedcopper.collab.boardHash());
  const s = await ev(A, () => window.sharedcopper.collab.serverHash());
  const ok = a === b && b === s.hash;
  return { label, ok, seq: s.seq, alice: a.slice(0, 16), bob: b.slice(0, 16), server: s.hash.slice(0, 16) };
}
const info = (c, kiid) => ev(c, (k) => window.sharedcopper.collab.info(k), kiid);
const shot = (c, name) => c.page.screenshot({ path: join(out, `${name}-${c.name}.png`) });
const step = (s) => {
  result.steps.push(s);
  console.error(`${s.ok === false ? "FAIL" : "ok  "} ${s.name}${s.note ? ` (${s.note})` : ""}`);
};
/** A point on the page where a hit test returns the top-level item kiid (scans its bounding box). */
async function grabPoint(c, kiid, body = false) {
  return ev(c, async ([k, body]) => {
    const api = window.sharedcopper.collab;
    const i = await api.info(k);
    const st = document.getElementById("stage").getBoundingClientRect();
    const cands = [[i.x, i.y]];
    for (let gy = 1; gy < 6; gy++) for (let gx = 1; gx < 6; gx++) cands.push([i.bbox[0] + (i.bbox[2] * gx) / 6, i.bbox[1] + (i.bbox[3] * gy) / 6]);
    for (const [x, y] of cands) {
      const p = api.toClient(x, y);
      const h = await api.view.hitTest(p.x - st.left, p.y - st.top);
      // body: the footprint itself and nothing else (a click there selects the footprint, not a
      // pad or a text, and needs no clarification menu)
      if (body ? h && h.uuid === k && (await api.candidates(x, y)).length === 1 : h && h.top === k) return p;
    }
    return null;
  }, [kiid, body]);
}

/**
 * Wait in client c until fn(arg) (evaluated in the page, may be async) is truthy; returns the
 * wait in ms. Polls from here: page.waitForFunction does not wait for a returned promise.
 */
async function waitIn(c, fn, arg, timeout = 15000) {
  const t = Date.now();
  while (!(await c.page.evaluate(fn, arg))) {
    if (Date.now() - t > timeout) throw new Error(`timed out in ${c.name} waiting for ${String(fn).slice(0, 120)}`);
    await new Promise((r) => setTimeout(r, 2));
  }
  return Date.now() - t;
}

try {
  // ---- pick test items (on Alice; both have the same board)
  const fps = await ev(A, () => window.sharedcopper.collab.list("FOOTPRINT"));
  const tracks = await ev(A, () => window.sharedcopper.collab.list("PCB_TRACK"));
  const unlocked = fps.filter((f) => !f.locked && f.bbox[2] > 2e6 && f.bbox[3] > 2e6).sort((p, q) => p.x - q.x || p.y - q.y);
  if (unlocked.length < 8) throw new Error(`need 8 unlocked footprints, have ${unlocked.length}`);
  const [F1, F2, F3, F4, F5, F6, F7, F8] = unlocked.slice(0, 8).map((f) => f.kiid);
  const center = (bb) => ({ x: bb[0] + bb[2] / 2, y: bb[1] + bb[3] / 2 });

  // A track to delete by clicking it: the longest track whose midpoint hits the track itself
  const longest = [...tracks].sort((p, q) => Math.max(q.bbox[2], q.bbox[3]) - Math.max(p.bbox[2], p.bbox[3])).slice(0, 40);
  let T1 = null;
  const hits = [];
  for (const t of longest) {
    const c = await ev(A, (p) => window.sharedcopper.collab.toClient(p.x, p.y), center(t.bbox));
    const r = await A.page.evaluate(async (p) => {
      const st = document.getElementById("stage").getBoundingClientRect();
      return window.sharedcopper.collab.view.hitTest(p.x - st.left, p.y - st.top);
    }, c);
    hits.push({ track: t.kiid, at: c, hit: r });
    if (r && r.top === t.kiid) {
      T1 = { ...t, client: c };
      break;
    }
  }
  if (!T1) throw new Error(`no clickable track found: ${JSON.stringify(hits.slice(0, 3))}`);
  result.items = { F1, F2, F3, F4, F5, F6, F7, F8, T1: T1.kiid };
  await shot(A, "00-start");

  // ---- demo 1: Alice drags F1 with the mouse
  {
    const before = await info(B, F1);
    const from = await grabPoint(A, F1);
    if (!from) throw new Error("cannot grab F1");
    // pcbnew's default left drag ("drag selected"): click it first, then drag (a pad drags its footprint)
    await A.page.mouse.click(from.x, from.y);
    await waitIn(A, () => window.sharedcopper.collab.tool.selection.length > 0);
    await A.page.mouse.move(from.x, from.y);
    await A.page.mouse.down();
    for (let i = 1; i <= 10; i++) await A.page.mouse.move(from.x + i * 6, from.y + i * 3);
    await A.page.waitForTimeout(250); // let the live preview frame land for the screenshots
    await shot(A, "01-dragging");
    await shot(B, "01-dragging");
    const t = Date.now();
    await A.page.mouse.up();
    const seen = await waitIn(B, ([k, x]) => window.sharedcopper.collab.info(k).then((i) => i && i.x !== x), [F1, before.x]);
    const after = await info(B, F1);
    const atAlice = await info(A, F1);
    step({ name: "Alice drags a footprint, Bob sees it", ok: after.x !== before.x, mouseUpToBobMs: Date.now() - t, waitMs: seen,
      from: [before.x, before.y], to: [after.x, after.y], atAlice: [atAlice.x, atAlice.y],
      aliceLog: (await ev(A, () => window.sharedcopper.collab.session.log)).slice(-4) });
  }

  // ---- demo 2: Alice clicks a track and presses Delete
  {
    await A.page.mouse.click(T1.client.x, T1.client.y);
    await waitIn(A, (k) => window.sharedcopper.collab.tool.selection.includes(k), T1.kiid);
    const t = Date.now();
    await A.page.keyboard.press("Delete");
    await waitIn(B, (k) => window.sharedcopper.collab.info(k).then((i) => i === null), T1.kiid);
    step({ name: "Alice deletes a track, Bob sees it", ok: true, keyToBobMs: Date.now() - t });
  }

  // ---- demo 3: Alice edits F2's reference in the properties panel
  const ref2 = (await info(A, F2)).reference;
  {
    const c = await grabPoint(A, F2, true);
    if (!c) throw new Error("cannot grab F2");
    await A.page.mouse.click(c.x, c.y);
    await waitIn(A, () => !document.getElementById("props").hidden);
    await A.page.fill("#prop-reference", "EDIT1");
    const t = Date.now();
    await A.page.press("#prop-reference", "Enter");
    await waitIn(B, (k) => window.sharedcopper.collab.info(k).then((i) => i.reference === "EDIT1"), F2);
    step({ name: "Alice edits a reference, Bob sees it", ok: true, enterToBobMs: Date.now() - t, was: ref2 });
    await A.page.fill("#prop-value", "4k7-edited");
    await A.page.press("#prop-value", "Enter");
    await waitIn(B, (k) => window.sharedcopper.collab.info(k).then((i) => i.value === "4k7-edited"), F2);
    step({ name: "Alice edits a value, Bob sees it", ok: true });
  }

  // ---- cursors both ways
  {
    const box = await A.page.evaluate(() => document.getElementById("stage").getBoundingClientRect().toJSON());
    await A.page.mouse.move(box.left + 300, box.top + 250);
    await B.page.mouse.move(box.left + 500, box.top + 350);
    const aSeen = await waitIn(B, () => [...window.sharedcopper.collab.session.peers.values()].some((p) => p.name === "Alice" && p.presence.cursor));
    const bSeen = await waitIn(A, () => [...window.sharedcopper.collab.session.peers.values()].some((p) => p.name === "Bob" && p.presence.cursor));
    await B.page.waitForTimeout(100);
    await shot(B, "02-cursors");
    await shot(A, "02-cursors");
    step({ name: "cursors both ways", ok: true, aliceCursorAtBobMs: aSeen, bobCursorAtAliceMs: bSeen });
  }
  step({ name: "converged after the demo edits", ...(await converged("demo")) });

  // ---- undo (Alice): the value edit, then the reference edit
  {
    await A.page.mouse.click(10, 10); // focus the page, not the input
    await A.page.keyboard.press("Control+z");
    await waitIn(B, (k) => window.sharedcopper.collab.info(k).then((i) => i.value !== "4k7-edited"), F2);
    await A.page.keyboard.press("Control+z");
    await waitIn(B, ([k, r]) => window.sharedcopper.collab.info(k).then((i) => i.reference === r), [F2, ref2]);
    step({ name: "Alice undoes her two property edits, Bob sees it", ok: true });
    await A.page.keyboard.press("Control+Shift+z");
    await waitIn(B, (k) => window.sharedcopper.collab.info(k).then((i) => i.reference === "EDIT1"), F2);
    step({ name: "Alice redoes the reference edit", ok: true });
    step({ name: "converged after undo/redo", ...(await converged("undo")) });
  }

  // ---- DRC on the server (Bob runs it; both get the markers, tagged with the seq)
  {
    const seq = await ev(B, () => window.sharedcopper.collab.session.serverSeq);
    const t = Date.now();
    // The DRC button opens the Design Rules Checker; Run on Server starts the job
    await B.page.click("#drc");
    await B.page.click('#drc-panel button:text-is("Run on Server")');
    await waitIn(A, (s) => window.sharedcopper.collab.session.drc?.seq === s, seq, 120000);
    await waitIn(B, (s) => window.sharedcopper.collab.session.drc?.seq === s, seq, 120000);
    const drc = await ev(A, () => { const d = window.sharedcopper.collab.session.drc; return { seq: d.seq, violations: d.violations, unconnected: d.unconnected, markers: d.markers.length, ms: d.ms }; });
    await B.page.waitForTimeout(100);
    await shot(A, "03-drc");
    step({ name: "DRC job on the server, markers for both", ok: drc.markers > 0, clickToResultMs: Date.now() - t, ...drc });
    // Alice moves something: the markers are now stale on both
    // (watched for: the check that follows an edit soon makes them current again)
    const seen = [A, B].map((c) => ev(c, async () => {
      const s = window.sharedcopper.collab.session;
      for (const t = performance.now(); performance.now() - t < 20000; await new Promise((r) => setTimeout(r, 20)))
        if (s.drc.seq < s.serverSeq && document.getElementById("drc-summary").textContent.includes("stale")) return true;
      return false;
    }));
    await ev(A, ([k]) => window.sharedcopper.collab.moveBy([k], 1000000, 0), [F7]);
    const stale = await Promise.all(seen);
    await settle();
    await B.page.waitForTimeout(100);
    await shot(B, "04-drc-stale");
    step({ name: "DRC markers marked stale after an edit", ok: stale.every(Boolean) });
  }

  // ---- conflicts (edits made concurrent on purpose: both clients hold their sends, then release)
  const concurrent = async (fa, fb) => {
    await settle();
    for (const c of [A, B]) await ev(c, () => window.sharedcopper.collab.session.hold(true));
    await fa();
    await fb();
    await ev(A, () => window.sharedcopper.collab.session.hold(false));
    await A.page.waitForTimeout(50); // Alice's group reaches the server first
    await ev(B, () => window.sharedcopper.collab.session.hold(false));
  };
  const conflict = async (name, expect) => {
    const c = await converged(name);
    const e = await expect();
    const r = { name, ...c, ...e, ok: c.ok && e.ok };
    result.conflicts.push(r);
    console.error(`${r.ok ? "ok  " : "FAIL"} conflict: ${name}`);
  };

  // C1: both move the same footprint (same properties) -> last writer (Bob) wins, per property
  {
    const p0 = await info(A, F3);
    await concurrent(
      () => ev(A, ([k]) => window.sharedcopper.collab.moveBy([k], 2000000, 2000000), [F3]),
      () => ev(B, ([k]) => window.sharedcopper.collab.moveBy([k], 1000000, 3000000), [F3]),
    );
    await conflict("both move the same footprint", async () => {
      const p = await info(A, F3);
      return { ok: p.x === p0.x + 1000000 && p.y === p0.y + 3000000, start: [p0.x, p0.y], end: [p.x, p.y], rule: "Bob's position (later seq) wins" };
    });
  }

  // C1b: both move the same footprint along different axes -> the properties merge
  {
    const p0 = await info(A, F3);
    await concurrent(
      () => ev(A, ([k]) => window.sharedcopper.collab.moveBy([k], 2000000, 0), [F3]),
      () => ev(B, ([k]) => window.sharedcopper.collab.moveBy([k], 0, 1000000), [F3]),
    );
    await conflict("both move the same footprint, different axes", async () => {
      const p = await info(A, F3);
      return { ok: p.x === p0.x + 2000000 && p.y === p0.y + 1000000, moved: [p.x - p0.x, p.y - p0.y], rule: "Position X from Alice, Position Y from Bob" };
    });
  }

  // C2: Alice moves F4 while Bob renames it -> both changes kept (per-property merge)
  {
    const p0 = await info(A, F4);
    await concurrent(
      () => ev(A, ([k]) => window.sharedcopper.collab.moveBy([k], 1500000, 1500000), [F4]),
      () => ev(B, ([k]) => window.sharedcopper.collab.setProps(k, { Reference: "MERGED" }), [F4]),
    );
    await conflict("move and rename the same footprint", async () => {
      const p = await info(B, F4);
      return { ok: p.reference === "MERGED" && p.x === p0.x + 1500000 && p.y === p0.y + 1500000, reference: p.reference, moved: [p.x - p0.x, p.y - p0.y] };
    });
  }

  // C3: Alice deletes F5 while Bob moves it -> Bob's edit rejected, F5 stays deleted everywhere
  {
    await concurrent(
      () => ev(A, ([k]) => window.sharedcopper.collab.remove([k]), [F5]),
      () => ev(B, ([k]) => window.sharedcopper.collab.moveBy([k], 0, 1000000), [F5]),
    );
    await conflict("delete vs move of the same footprint", async () => {
      const gone = (await info(A, F5)) === null && (await info(B, F5)) === null;
      const rejected = await ev(B, () => window.sharedcopper.collab.session.rejected.map((r) => r.error));
      return { ok: gone && rejected.length === 1, rejected };
    });
  }

  // C3b: Alice deletes F8 while Bob moves F8 and F2 together, then F2 again -> F2 still moves, and one undo each takes
  // Bob's moves back
  {
    const p0 = await info(A, F2);
    const before = await ev(B, () => window.sharedcopper.collab.session.rejected.length);
    await concurrent(
      () => ev(A, ([k]) => window.sharedcopper.collab.remove([k]), [F8]),
      async () => {
        await ev(B, (ks) => window.sharedcopper.collab.moveBy(ks, 0, 1000000), [F8, F2]);
        await ev(B, ([k]) => window.sharedcopper.collab.setProps(k, { Value: "BOB-F2" }), [F2]);
      },
    );
    await conflict("delete of one of two footprints moved together", async () => {
      const gone = (await info(A, F8)) === null && (await info(B, F8)) === null;
      const p = await info(A, F2);
      const rejected = (await ev(B, () => window.sharedcopper.collab.session.rejected.length)) - before;
      return { ok: gone && p.x === p0.x && p.y === p0.y + 1000000 && p.value === "BOB-F2" && !rejected, position: [p.x, p.y], start: [p0.x, p0.y], value: p.value, rejected };
    });
    for (let i = 0; i < 2; i++) await ev(B, () => window.sharedcopper.collab.session.undo());
    await conflict("and undo of what was left", async () => {
      const p = await info(A, F2);
      return { ok: p.x === p0.x && p.y === p0.y && p.value === p0.value && (await info(A, F8)) === null, position: [p.x, p.y], value: p.value };
    });
  }

  // C4: undo after the other user changed another property of the same item
  {
    const p0 = await info(A, F6);
    await ev(A, ([k]) => window.sharedcopper.collab.moveBy([k], 2500000, 0), [F6]);
    await settle();
    await ev(B, ([k]) => window.sharedcopper.collab.setProps(k, { Value: "BOB-VALUE" }), [F6]);
    await settle();
    await ev(A, () => window.sharedcopper.collab.session.undo());
    await conflict("undo of a move after the other user changed the value", async () => {
      const p = await info(A, F6);
      return { ok: p.x === p0.x && p.y === p0.y && p.value === "BOB-VALUE", position: [p.x, p.y], value: p.value,
        rule: "undo restores only the properties the undone op changed" };
    });
  }

  // C5: undo after the other user changed the same property
  {
    const p0 = await info(A, F7);
    await ev(A, ([k]) => window.sharedcopper.collab.moveBy([k], 0, 2000000), [F7]);
    await settle();
    await ev(B, ([k]) => window.sharedcopper.collab.moveBy([k], 0, 1000000), [F7]);
    await settle();
    await ev(A, () => window.sharedcopper.collab.session.undo());
    await conflict("undo of a move after the other user moved it again", async () => {
      const p = await info(A, F7);
      return { ok: p.x === p0.x && p.y === p0.y, position: [p.x, p.y], start: [p0.x, p0.y],
        rule: "undo writes back the undone op's old values (Bob's later move of the same properties is overwritten)" };
    });
  }

  step({ name: "final convergence", ...(await converged("final")) });

  // ---- latency: commit on the sender -> applied in the other client's core
  const lat = [];
  for (const c of [A, B]) lat.push(...(await ev(c, () => window.sharedcopper.collab.session.latencies)).map((l) => ({ ...l, at: c.name })));
  const stats = (xs) => {
    const s = [...xs].sort((p, q) => p - q);
    return s.length ? { n: s.length, median: s[Math.floor(s.length / 2)], p90: s[Math.floor(s.length * 0.9)], max: s[s.length - 1] } : null;
  };
  result.latency = {
    peerApplied: stats(lat.filter((l) => l.kind === "peer").map((l) => l.ms)),
    ownAck: stats(lat.filter((l) => l.kind === "ack").map((l) => l.ms)),
    serverApply: stats(lat.filter((l) => l.kind === "peer").map((l) => l.serverMs)),
    clientApply: stats(lat.filter((l) => l.kind === "peer").map((l) => l.applyMs)),
  };
  result.server = await (await fetch(`${base}/api/doc/demo/info`)).json();

  // ---- the server can rebuild any past seq: the board at the demo checkpoint must hash as it did then
  {
    const demo = result.steps.find((s) => s.label === "demo");
    const r = await fetch(`${base}/api/doc/demo/save?seq=${demo.seq}`);
    const { createHash } = await import("node:crypto");
    const hash = createHash("sha256").update(Buffer.from(await r.arrayBuffer())).digest("hex").slice(0, 16);
    step({ name: `server rebuilds the board at seq ${demo.seq}`, ok: hash === demo.server, hash, expected: demo.server });
  }

  // ---- reconnects: a window left open must never need a manual refresh (plans/collab-reconnect.md)
  {
    C = await openClient("Carol", { proxied: true });
    const all = [A, B, C];
    /** Poll fn in c's page until truthy; survives the page reloading meanwhile. */
    const until = async (c, fn, timeout, arg) => {
      const t = Date.now();
      for (;;) {
        try {
          if (await c.page.evaluate(fn, arg)) return Date.now() - t;
        } catch {} // the page is reloading
        if (Date.now() - t > timeout) throw new Error(`timed out in ${c.name} waiting for ${String(fn).slice(0, 120)}`);
        await new Promise((r) => setTimeout(r, 100));
      }
    };
    const connected = (c, timeout = 30000) => until(c, () => window.sharedcopper?.collab?.session.connected, timeout);
    const convergedAll = async (label) => {
      for (const c of all) await connected(c);
      for (const c of all) await ev(c, () => window.sharedcopper.collab.session.settled());
      const s = await ev(B, () => window.sharedcopper.collab.serverHash());
      for (const c of all) await c.page.waitForFunction((q) => window.sharedcopper.collab.session.serverSeq >= q, s.seq, { timeout: 20000 });
      for (const c of all) await ev(c, () => window.sharedcopper.collab.session.settled());
      const hashes = await Promise.all(all.map((c) => ev(c, () => window.sharedcopper.collab.boardHash())));
      const now = await ev(B, () => window.sharedcopper.collab.serverHash());
      return { label, ok: hashes.every((h) => h === now.hash), seq: now.seq, hashes: hashes.map((h) => h.slice(0, 16)), server: now.hash.slice(0, 16) };
    };
    const move = (c, k, dx, dy) => ev(c, ([k, dx, dy]) => window.sharedcopper.collab.moveBy([k], dx, dy), [k, dx, dy]);
    const setValue = (c, k, v) => ev(c, ([k, v]) => window.sharedcopper.collab.setProps(k, { Value: v }), [k, v]);
    const log = (c) => ev(c, () => window.sharedcopper.collab.session.log.slice(-6));

    // R1: Alice goes offline; both edit meanwhile (one footprint by both, different properties)
    {
      const [p1, p2, p3] = await Promise.all([F1, F2, F3].map((k) => info(B, k)));
      await ev(A, () => window.sharedcopper.collab.session.setOffline(true));
      await move(A, F1, 1000000, 0);
      await setValue(A, F2, "OFFLINE-A");
      await move(B, F2, 0, 1000000);
      await move(B, F3, 1000000, 1000000);
      await ev(B, () => window.sharedcopper.collab.session.settled());
      const waiting = await ev(A, () => window.sharedcopper.collab.session.pendingCount);
      const t = Date.now();
      await ev(A, () => window.sharedcopper.collab.session.setOffline(false));
      await connected(A);
      const resumeMs = Date.now() - t;
      const c = await convergedAll("offline edits on both sides");
      const [q1, q2, q3] = await Promise.all([info(C, F1), info(C, F2), info(A, F3)]);
      step({ name: "offline edits on both sides merge after a reconnect", ...c, resumeMs, waiting, aliceLog: await log(A),
        ok: c.ok && waiting === 2 && q1.x === p1.x + 1000000 && q2.value === "OFFLINE-A" && q2.y === p2.y + 1000000 && q3.x === p3.x + 1000000 });
    }

    // R2: Carol's connection dies silently (no close: a proxy or NAT drops it); her heartbeat notices
    {
      const p6 = await info(B, F6);
      const t = Date.now();
      C.sockets.at(-1).dead = true;
      await move(C, F6, 0, -1000000); // sent into the void
      await setValue(B, F6, "WHILE-CAROL-AWAY");
      await until(C, () => window.sharedcopper.collab.session.log.some((l) => l.includes("no reply to ping")), 45000);
      const detectMs = Date.now() - t;
      await connected(C);
      const c = await convergedAll("silent drop");
      const q6 = await info(A, F6);
      step({ name: "a silently dead connection is found and resumed", ...c, detectMs, healedMs: Date.now() - t, carolLog: await log(C),
        ok: c.ok && q6.y === p6.y - 1000000 && q6.value === "WHILE-CAROL-AWAY" });
    }

    // R3: the server restarts (same build); Alice edits while it is down
    {
      for (const c of all) await ev(c, () => (window.__samePage = true));
      const p4 = await info(B, F4);
      await stopServer(server);
      for (const c of all) await until(c, () => !window.sharedcopper.collab.session.connected, 10000);
      await move(A, F4, 1000000, 0);
      const t = Date.now();
      server = await startServer({ resume: true });
      for (const c of all) await connected(c, 60000);
      const backMs = Date.now() - t;
      const c = await convergedAll("server restart");
      const q4 = await info(B, F4);
      const kept = await Promise.all(all.map((c) => ev(c, () => window.__samePage === true)));
      step({ name: "a server restart: everyone resumes, no reload, offline edit kept", ...c, backMs, kept,
        ok: c.ok && kept.every(Boolean) && q4.x === p4.x + 1000000 });
    }

    // R4: a deploy (the server's build changes); Bob edits while it is down. Pages reload by
    // themselves once Bob's edit is on the server.
    {
      await stopServer(server);
      for (const c of all) await until(c, () => !window.sharedcopper.collab.session.connected, 10000);
      await setValue(B, F4, "BEFORE-UPDATE");
      const t = Date.now();
      server = await startServer({ resume: true, revision: "test-rev-2" });
      for (const c of all) await until(c, () => window.__samePage === undefined && window.sharedcopper?.collab?.session.connected, 120000);
      const reloadedMs = Date.now() - t;
      const c = await convergedAll("deploy");
      const q4 = await info(A, F4);
      step({ name: "a deploy: pages reload by themselves, the edit made meanwhile kept", ...c, reloadedMs,
        ok: c.ok && q4.value === "BEFORE-UPDATE" });
    }
  }

  // ---- the final board as the server saves it, for the kicad-cli check
  const res = await fetch(`${base}/api/doc/demo/save`);
  await writeFile(join(out, "final.kicad_pcb"), Buffer.from(await res.arrayBuffer()));
  result.finalSeq = Number(res.headers.get("x-sharedcopper-seq"));
  await shot(A, "05-final");
  await shot(B, "05-final");
} catch (e) {
  result.error = String(e.stack || e);
  console.error(result.error);
  for (const c of [A, B, C].filter(Boolean)) await shot(c, "error").catch(() => {});
}

for (const c of [A, B, C].filter(Boolean)) {
  result[`log${c.name}`] = await ev(c, () => window.sharedcopper.collab?.session.log ?? []).catch(() => []);
  result[`console${c.name}`] = c.logs.filter((l) => /error|warn/i.test(l)).slice(-20);
  // Still drawing with the renderer asked for: a WebGPU failure mid-run falls back to Cairo
  result[`drawnWithAtEnd${c.name}`] = await ev(c, () => window.sharedcopper.rendererInfo()).catch(() => null);
}
result.serverLog = serverLog.join("").split("\n").slice(-20);
const kept = [A, B, C].filter(Boolean).every((c) => result[`drawnWithAtEnd${c.name}`]?.renderer === renderer);
if (!kept && !result.error) result.error = `a client stopped drawing with ${renderer}`;
result.ok = !result.error && result.steps.every((s) => passed(s)) && result.conflicts.every((c) => c.ok);
await writeFile(join(out, "results.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ok: result.ok, error: result.error, latency: result.latency, steps: result.steps.length, conflicts: result.conflicts.map((c) => [c.name, c.ok]) }));
await browser.close();
server.kill("SIGTERM");
process.exit(result.ok ? 0 : 1);
