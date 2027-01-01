// SPDX-License-Identifier: AGPL-3.0-or-later
// Track Skew (app/src/collab/track-skew.ts, core-harness/src/pcb_skew.h) on two pages of one board, made for it
// (core-harness/test/skew-board.mjs): a pair whose N track has a detour of a known length, and two tracks that aren't a pair.
//
//   K1  the ⋯ menu's Track Skew: the hint, a click beside any track, then on the pair's: the card with the scale, and the tracks
//       tinted from the detour on, for this person alone
//   K2  the value at the pointer, and none away from the tracks
//   K3  Swap Ends: the signal from the other end, and back
//   K4  Pick Tracks…: one track and then another; Esc before the second leaves what was shown
//   K5  it follows edits: a colleague cuts the track, which the card says, and undoes it
//   K6  Show Skew in a track's menu; closing the card ends it; nothing of this was an edit
//   K7  someone who can only watch has it too, and Esc; on a phone (390 px) the card and the hint fit, and taps pick
//
//   node track-skew.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --out <dir>
//                       [--renderer cairo|webgpu] [--only K1,K2]
import { spawn } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { DETOUR, skewBoard } from "../../core-harness/test/skew-board.mjs";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { TEST_ORG, signedIn, testAccount, withTestAccount } from "../../server/test/test-org.ts";

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const playwright = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");
const engine = opt("browser", "chromium");
const out = opt("out");
const renderer = opt("renderer", "cairo");
const only = opt("only", "");
const port = Number(opt("port", "8806"));
const wanted = (id) => !only || only.split(",").includes(id);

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
const browser = await playwright[engine].launch({ headless: true, args: engine === "chromium" && renderer === "webgpu" ? WEBGPU_FLAGS : [] });

const steps = [];
const pageErrors = [];
const step = (name, checks, details = {}) => {
  const failed = Object.keys(checks).filter((k) => checks[k] !== true);
  steps.push({ name, ok: !failed.length, failed, details });
  console.error(`${failed.length ? "FAIL" : "ok  "} ${name}${failed.length ? ` ${failed.join(", ")} ${JSON.stringify(details).slice(0, 1500)}` : ""}`);
};
const until = async (fn, ms = 8000) => {
  for (const end = Date.now() + ms; ; ) {
    const v = await fn().catch(() => false);
    if (v || Date.now() > end) return v || false;
    await new Promise((r) => setTimeout(r, 60));
  }
};

let path;
async function open(name, { context, viewport = { width: 1400, height: 900 }, touch = false } = {}) {
  const ctx = context ?? (await browser.newContext(signedIn({ viewport, deviceScaleFactor: 1, ...(touch ? { hasTouch: true, isMobile: engine === "chromium" } : {}) }, name)));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(`${name}: ${e.message}`));
  await page.goto(`${base}${path}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.trackSkew, null, { timeout: 180000 });
  return { ctx, page, name };
}
const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
/** Show @a across mm of the board from (x, y) mm on. */
const show = (p, x, y, across) =>
  ev(p, async ([x0, y0, a]) => {
    const { view } = window.sharedcopper.collab;
    await view.setViewport(x0 * 1e6, y0 * 1e6, (a * 1e6) / document.getElementById("stage").getBoundingClientRect().width);
    await view.drawn();
  }, [x, y, across]);
/** Where a point of the board (mm) is on the page, CSS pixels. */
const at = (p, x, y) =>
  ev(p, ([wx, wy]) => {
    const { view } = window.sharedcopper.collab;
    const c = view.worldToCss(wx * 1e6, wy * 1e6), r = view.canvas.getBoundingClientRect();
    return { x: Math.round(r.left + c.x), y: Math.round(r.top + c.y) };
  }, [x, y]);
const click = async (p, x, y, options) => {
  const q = await at(p, x, y);
  await p.page.mouse.click(q.x, q.y, options);
};
const move = async (p, x, y) => {
  const q = await at(p, x, y);
  await p.page.mouse.move(q.x, q.y, { steps: 3 });
};
const menu = async (p, label) => {
  await p.page.locator("#doc-menu-btn").click();
  await p.page.getByRole("menuitem", { name: label }).click();
};
const card = (p) => p.page.locator("#track-skew");
const text = (p) => card(p).innerText();
const hint = (p) => p.page.locator(".step-hint:not([hidden]) .draw-hint-text").textContent({ timeout: 500 }).catch(() => "");
const says = (p, re) => until(async () => re.test(await hint(p)));
const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });
/** What the pointer is at: its net and the value there. */
const valueAt = (p) => ev(p, () => { const a = window.sharedcopper.collab.trackSkew.at; return a && { net: a.track.net, value: a.value }; });
/** The overlay's color at a point of the board: the strongest of the pixels around it, as a thin track's edges are shaded. */
const tint = (p, x, y) =>
  ev(p, ([wx, wy]) => {
    const { view, overlay } = window.sharedcopper.collab;
    const c = view.worldToCss(wx * 1e6, wy * 1e6), k = Math.max(1, devicePixelRatio);
    const { data } = overlay.canvas.getContext("2d").getImageData(Math.round(c.x * k) - 1, Math.round(c.y * k) - 1, 3, 3);
    const pixels = Array.from({ length: 9 }, (_, i) => [...data.slice(i * 4, i * 4 + 4)]);
    return pixels.sort((p, q) => q[3] * Math.max(q[0], q[1], q[2]) - p[3] * Math.max(p[0], p[1], p[2]))[0];
  }, [x, y]);
const color = ([r, g, b, a]) => (a < 200 ? "none" : r > 190 && g > 190 && b > 190 ? "white" : b > 190 && r < 100 ? "blue" : r > 190 && b < 110 ? "red" : `${r},${g},${b}`);
const tints = async (p) => {
  await ev(p, () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  // (the N and the P track, before the detour and after it)
  const all = [await tint(p, 14, 10.3), await tint(p, 14, 10), await tint(p, 30, 10.3), await tint(p, 30, 10)];
  return all.map(color).join(" ");
};
const near = (v, w) => typeof v === "number" && Math.abs(v - w) < 100;

try {
  const f = new FormData();
  f.append("pcb", new Blob([skewBoard()]), "skew.kicad_pcb");
  f.append("title", "Skew");
  f.append("by", "Alice");
  f.set("org", TEST_ORG);
  const up = await fetch(`${base}/api/boards`, { method: "POST", body: f });
  const made = await up.json();
  if (!up.ok) throw new Error(`upload failed: ${JSON.stringify(made)}`);
  path = made.url;

  const alice = await open("Alice"), bob = await open("Bob");
  const seq = () => ev(alice, () => window.sharedcopper.collab.session.serverSeq);
  for (const p of [alice, bob]) await show(p, -4, 4, 48);
  const before = await seq();
  const pair = async (p) => {
    await menu(p, /^Track Skew/);
    await says(p, /differential pair/);
    await click(p, 15, 10.3);
    await until(async () => (await card(p).isVisible()) && !(await hint(p)));
  };

  if (wanted("K1")) {
    await menu(alice, /^Track Skew/);
    const asked = await says(alice, /^Click a track of a differential pair, or the first of two tracks$/);
    await click(alice, 15, 13);
    const missed = await says(alice, /^No track there\./);
    await move(alice, 15, 10.3);
    await shot(alice, "picking");
    await click(alice, 15, 10.3);
    const shown = await until(() => card(alice).isVisible());
    const over = !(await hint(alice));
    const words = await text(alice);
    const colors = await tints(alice);
    await shot(alice, "skew");
    step(
      "K1 a click on a pair's track: the card with the scale, and the tracks tinted from the detour on, for this person alone",
      {
        asked,
        missed,
        shown,
        over,
        nets: /D_N and D_P/.test(words) && /From J1 to U1/.test(words),
        scale: words.includes("−0.828 mm") && words.includes("+0.828 mm") && /Shorter so far[\s\S]*Longer so far/.test(words),
        end: words.includes("At U1, D_N is 0.828 mm longer"),
        colors: colors === "white white blue red",
        alone: !(await card(bob).isVisible()) && (await tints(bob)) === "none none none none",
      },
      { words, colors },
    );
  }

  if (wanted("K2")) {
    if (!(await card(alice).isVisible())) await pair(alice);
    await move(alice, 30, 10.32);
    const n = await until(() => valueAt(alice));
    await shot(alice, "value");
    await move(alice, 30, 9.98);
    const p = await until(async () => { const v = await valueAt(alice); return v?.net === "/D_P" && v; });
    await move(alice, 14, 9.98);
    const even = await until(async () => { const v = await valueAt(alice); return v?.net === "/D_P" && near(v.value, 0) && v; });
    await move(alice, 30, 13);
    const gone = await until(async () => (await valueAt(alice)) === null);
    step("K2 the value at the pointer, and none away from the tracks", { n: n?.net === "/D_N" && near(n.value, DETOUR), p: near(p?.value, -DETOUR), even: !!even, gone }, { n, p, even });
  }

  if (wanted("K3")) {
    if (!(await card(alice).isVisible())) await pair(alice);
    const turn = card(alice).getByRole("button", { name: "Swap Ends" });
    await turn.click();
    const other = await until(async () => /From U1 to J1/.test(await text(alice)));
    const colors = await tints(alice);
    const words = await text(alice);
    await turn.click();
    const back = await until(async () => /From J1 to U1/.test(await text(alice)));
    const again = await tints(alice);
    step("K3 Swap Ends: the signal from the other end, and back", { other, colors: colors === "blue red white white", end: words.includes("At J1, D_N is 0.828 mm longer"), back, again: again === "white white blue red" }, { colors, again, words });
  }

  if (wanted("K4")) {
    if (!(await card(alice).isVisible())) await pair(alice);
    const others = card(alice).getByRole("button", { name: "Pick Tracks…" });
    await others.click();
    const aside = !(await card(alice).isVisible());
    await click(alice, 15, 15);
    const second = await says(alice, /^Click the track to compare with A$/);
    await alice.page.keyboard.press("Escape");
    const kept = (await until(async () => !(await hint(alice)))) && /D_N and D_P/.test(await text(alice));
    await others.click();
    await click(alice, 15, 15);
    await says(alice, /compare with A$/);
    await click(alice, 15, 10);
    const refused = await says(alice, /^No other track there\./);
    await click(alice, 15, 16);
    const two = await until(async () => /A and B/.test(await text(alice)));
    const words = await text(alice);
    await shot(alice, "two-tracks");
    step("K4 one track and then another; Esc before the second leaves what was shown", { aside, second, kept, refused, two, end: words.includes("At U1, B is 0.828 mm longer") }, { words });
  }

  if (wanted("K5")) {
    await pair(alice);
    const [track] = await ev(bob, () => window.sharedcopper.collab.candidates(30e6, 10.3e6));
    await ev(bob, (k) => window.sharedcopper.collab.remove([k]), track.uuid);
    const cut = await until(async () => /D_N has no complete track between two pads\./.test(await text(alice)));
    const plain = await tints(alice);
    await shot(alice, "cut");
    await bob.page.keyboard.press("Control+z");
    const back = await until(async () => /At U1, D_N is 0.828 mm longer/.test(await text(alice)));
    const colors = await tints(alice);
    step("K5 it follows edits: a colleague cuts the track, which the card says, and undoes it", { cut, plain: plain === "none none none none", back, colors: colors === "white white blue red" }, { plain, colors, words: await text(alice) });
  }

  if (wanted("K6")) {
    const now = await seq();
    await card(alice).getByRole("button", { name: "Close Track Skew" }).click().catch(() => {});
    const closed = !(await card(alice).isVisible()) && (await tints(alice)) === "none none none none";
    await click(alice, 30, 10);
    await until(() => ev(alice, () => window.sharedcopper.collab.selectionKiids().length === 1));
    await click(alice, 30, 10, { button: "right" });
    await alice.page.getByRole("menuitem", { name: "Routing" }).hover();
    await alice.page.getByRole("menuitem", { name: "Show Skew" }).click();
    const shown = await until(async () => /D_P and D_N/.test(await text(alice)));
    const asks = !(await hint(alice));
    // (its net's highlight, for the pick, is gone with it)
    const lit = await ev(alice, () => window.sharedcopper.collab.view.highlightedNet);
    await shot(alice, "from-menu");
    step("K6 Show Skew in a track's menu; closing the card ends it; nothing of this was an edit", { closed, shown, asks, lit: lit === 0, noEdits: (await seq()) === now && (wanted("K5") || now === before) }, { lit, now, before });
  }

  if (wanted("K7")) {
    const vera = testAccount(join(out, "data"), { login: "vera", name: "Vera", role: "viewer" });
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
    await ctx.addCookies(vera.cookie.split(/;\s*/).map((c) => ({ name: c.slice(0, c.indexOf("=")), value: c.slice(c.indexOf("=") + 1), url: base })));
    const w = await open("Vera", { context: ctx });
    await show(w, -4, 4, 48);
    await menu(w, /^Track Skew/);
    const asked = await says(w, /differential pair/);
    await w.page.keyboard.press("Escape");
    const left = await until(async () => !(await hint(w)));
    await pair(w);
    const watches = /At U1, D_N is 0.828 mm longer/.test(await text(w));

    const phone = await open("Phoebe", { viewport: { width: 390, height: 844 }, touch: true });
    await phone.page.locator(".view-panes [role=radio], .phone-panes [role=radio]").first().tap({ timeout: 1000 }).catch(() => {});
    await show(phone, 12, 6, 12);
    await phone.page.locator("#doc-menu-btn").tap();
    await phone.page.getByRole("menuitem", { name: /^Track Skew/ }).tap();
    await says(phone, /differential pair/);
    const q = await at(phone, 18, 10.3);
    await shot(phone, "phone-picking");
    await phone.page.touchscreen.tap(q.x, q.y);
    const tapped = await until(async () => /D_N and D_P/.test(await text(phone)));
    const fits = await ev(phone, () => {
      const r = document.getElementById("track-skew").getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth && r.height < 300;
    });
    await shot(phone, "phone");
    step("K7 someone who can only watch has it too, and Esc; on a phone the card fits, and taps pick", { asked, left, watches, tapped, fits });
  }
  step("no page had an uncaught error", { none: !pageErrors.length }, { pageErrors });
} catch (e) {
  step("exception", { none: false }, { error: String(e?.stack || e), pageErrors });
  let i = 0;
  for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: join(out, `exception-${i++}.png`) }).catch(() => {});
}

await writeFile(join(out, `results-${renderer}.json`), JSON.stringify({ renderer, steps, serverLog: serverLog.join("").split("\n").slice(-60) }, null, 2));
await browser.close();
server.kill("SIGTERM");
const failed = steps.filter((s) => !s.ok).length;
console.error(`${steps.length - failed}/${steps.length} steps passed (${renderer})`);
process.exit(failed ? 1 : 0);
