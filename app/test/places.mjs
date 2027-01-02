// SPDX-License-Identifier: AGPL-3.0-or-later
// Links to a place (/go/<place>: app/src/places/), end to end, with the document server (data dir), its app, and headless
// Chromium pages. Nothing opens on any screen.
//   L1 every place opens in a project with a schematic and a board, by its link: something on the page changed, the
//      document didn't (not one op group), and nothing threw. --places a,b: only those
//   L2 the same for someone signed out on the sample project: what they can't do says so, with Make a Copy
//   L3 a link opens the project used last, and one with a board if the place needs it; a reload doesn't open it again
//   L4 no project: the page says how to get one, and the sample opens if the server has one
//   L5 a copy made on the way comes back to the place
//   L6 a place there isn't: 404, and a page that says so
//   L7 a project opened for the first time, without a link: the board fits its half of the page, and where it is left is
//      where it opens the next time
//
//   node places.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --symlib <dir> --fplib <dir> --app <dist>
//                   --demo <KiCad's pic_programmer demo> --out <dir> [--places id,id] [--shots] [--at-once 6]
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { PAGES, PLACES } from "../src/places/places.ts";
import { testAccount } from "../../server/test/test-org.ts";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const port = Number(opt("port", "8803"));
const only = opt("places", "").split(",").filter(Boolean);
const shots = args.includes("--shots");
const atOnce = Number(opt("at-once", "6"));
const serverPath = opt("server");
const { zipSync } = createRequire(serverPath)("fflate");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await rm(out, { recursive: true, force: true });
await mkdir(join(out, "shots"), { recursive: true });
const dataDir = join(out, "data");
const alex = testAccount(dataDir, { login: "alex", name: "Alex" });
const sam = testAccount(dataDir, { login: "sam", name: "Sam" });
const SAMPLE = `${alex.org}/pic-programmer`; // (named after the project file)

// The Assistant's panel shows, but nothing can be asked: nobody listens there
const AI = { AI: "provider=anthropic,model=claude-opus-5-5,pool=$1,credit=$0.02", ANTHROPIC_API_KEY: "sk-ant-test", ANTHROPIC_BASE_URL: "http://127.0.0.1:9" };

const serverLog = [];
const server = spawn(
  process.execPath,
  [serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--symlib", opt("symlib"), "--fplib", opt("fplib"), "--app", opt("app"), "--port", String(port), "--data", dataDir, "--public-repos", "allow"],
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SAMPLE_PROJECT: SAMPLE, CACHE_PURGE: "none", QUOTAS: "off", ...AI } },
);
for (const s of [server.stdout, server.stderr]) s.on("data", (d) => serverLog.push(String(d)));
for (const t = Date.now(); !serverLog.join("").includes("listening on"); await sleep(50))
  if (server.exitCode !== null || Date.now() - t > 60000) throw new Error(`the server did not start: ${serverLog.join("")}`);
const base = `http://127.0.0.1:${port}`;
const browser = await chromium.launch({ headless: true });

const result = { steps: [], places: {} };
const step = (name, checks, more = {}) => {
  const failedChecks = Object.keys(checks).filter((k) => checks[k] !== true);
  const ok = !failedChecks.length;
  result.steps.push({ name, ok, failedChecks, ...more });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${failedChecks.join(", ")} ${JSON.stringify(more).slice(0, 3000)}`}`);
};

// ---- People and projects
const as = (who, o = {}) => ({ ...o, headers: { ...o.headers, ...(who ? { cookie: who.cookie } : {}) } });
const json = async (res) => {
  const body = await res.json();
  if (!res.ok) throw new Error(`${res.url}: HTTP ${res.status} ${JSON.stringify(body)}`);
  return body;
};
const demo = {};
for (const e of await readdir(opt("demo"), { recursive: true, withFileTypes: true }))
  if (e.isFile()) {
    const file = join(e.parentPath, e.name);
    demo[file.slice(opt("demo").length + 1)] = new Uint8Array(await readFile(file));
  }
async function upload(who, name, board = true) {
  const files = Object.entries(demo).filter(([p]) => board || !p.endsWith(".kicad_pcb"));
  const form = new FormData();
  form.append("zip", new Blob([zipSync(Object.fromEntries(files.map(([p, d]) => [`${name}/${p}`, d])))]), `${name}.zip`);
  form.set("org", who.org);
  return json(await fetch(`${base}/api/projects`, as(who, { method: "POST", body: form })));
}
const main = await upload(alex, "sample");
const other = await upload(alex, "no-board", false);
const repoOf = (p) => p.url.replace(/^\//, "");
await json(
  await fetch(`${base}/api/repos/${repoOf(main)}`, as(alex, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ visibility: "public" }) })),
);

async function pageOf(who, o = {}) {
  const cookies = who
    ? who.cookie.split(/;\s*/).map((c) => {
        const eq = c.indexOf("=");
        return { name: c.slice(0, eq), value: c.slice(eq + 1), domain: "127.0.0.1", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" };
      })
    : [];
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: "en-US", ...o, storageState: { cookies, origins: o.origins ?? [] } });
  const page = await ctx.newPage();
  // (What was lit up: on a slow machine that's over before anyone looks)
  await page.addInitScript(() => {
    window.placesLit = [];
    new MutationObserver((all) => {
      for (const { target: e } of all) if (e.classList.contains("place-lit") && e.checkVisibility()) window.placesLit.push(e.id || e.getAttribute("aria-label") || e.className);
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ["class"] });
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // (A file chooser that opens is what a tool for files does: nothing is chosen)
  page.on("filechooser", () => {});
  return { ctx, page, errors };
}
const lastIs = (p) => [{ origin: base, localStorage: [{ name: "sharedcopper.last-project", value: JSON.stringify({ path: repoOf(p), url: p.url }) }] }];

/** What there is to see on the page: what is open, pressed, or said. */
const look = () => {
  const seen = (e) => e.checkVisibility() && e.getBoundingClientRect().width > 0;
  const name = (e) => e.id || e.getAttribute("aria-label") || e.className || e.tagName;
  return {
    open: [...document.querySelectorAll("dialog[open], [role=dialog], .popup-menu, .sch-panel, .settings-popover, .plugin-panel, .place-note, #shortcuts-dialog[open], aside section, .dock-section, .panel-card")].filter(seen).map(name),
    pressed: [...document.querySelectorAll("[aria-pressed=true], [aria-expanded=true]")].filter(seen).map(name),
    lit: window.placesLit,
    hint: [...document.querySelectorAll("#tool-hints, #sch-draw-hint, .canvas-hint, .step-hint")].filter(seen).map((e) => e.textContent).join(" "),
    mode: document.getElementById("stages")?.dataset.mode,
    note: document.querySelector(".place-note span")?.textContent ?? null,
    copy: document.querySelector(".place-note a")?.getAttribute("href") ?? null,
  };
};
const CAME = () => document.documentElement.dataset.place;

/** Open a place by its link; what came of it, against the same page without one. */
async function go(who, id, plain) {
  const p = await pageOf(who, { origins: lastIs(main) });
  try {
    await p.page.goto(`${base}/go/${id}`);
    // (Over the canvas, where a tool that starts at the pointer would)
    await p.page.mouse.move(690, 430);
    await p.page.waitForFunction(CAME, null, { timeout: 120000 });
    await sleep(700);
    const came = (await p.page.evaluate(CAME)).slice(id.length + 1);
    const now = await p.page.evaluate(look);
    const seqs = await p.page.evaluate(() => [window.sharedcopper.collab?.session, window.sharedcopper.project?.session].map((s) => s && [s.serverSeq, s.pendingCount]));
    if (shots) await p.page.screenshot({ path: join(out, "shots", `${who ? "" : "signed-out-"}${id.replaceAll("/", "_")}.png`) });
    const fresh = (k) => now[k].filter((x) => !plain[now.mode]?.[k].includes(x));
    return { id, came, url: new URL(p.page.url()).pathname + new URL(p.page.url()).search, mode: now.mode, opened: fresh("open"), pressed: fresh("pressed"), lit: now.lit, hint: now.hint, note: now.note, copy: now.copy, seqs, errors: p.errors };
  } catch (e) {
    if (shots) await p.page.screenshot({ path: join(out, "shots", `error-${id.replaceAll("/", "_")}.png`) }).catch(() => {});
    return { id, came: `error: ${e.message.split("\n")[0]}`, errors: p.errors, opened: [], pressed: [], lit: [] };
  } finally {
    await p.ctx.close();
  }
}
async function all(items, run) {
  const left = [...items];
  const done = [];
  await Promise.all(Array.from({ length: atOnce }, async () => {
    for (let next; (next = left.shift()) !== undefined; ) done.push(await run(next));
  }));
  return done;
}
/** The editors as they are without a link. */
async function plainOf(who) {
  const p = await pageOf(who);
  await p.page.goto(`${base}${main.url}`);
  const ready = () => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.project?.session?.connected;
  await p.page.waitForFunction(ready, null, { timeout: 60000 }).catch(async (e) => {
    await p.page.screenshot({ path: join(out, "shots", `error-plain-${who?.login ?? "signed-out"}.png`) });
    const there = await p.page.evaluate(() => ({ url: location.href, board: window.sharedcopper?.collab?.session?.connected, sch: window.sharedcopper?.project?.session?.connected, text: document.body.innerText.slice(0, 400) }));
    throw new Error(`${e.message.split("\n")[0]} ${JSON.stringify(there)} ${p.errors.join("; ")}`);
  });
  const plain = {};
  for (const mode of ["board", "sch", "3d", "split"]) {
    await p.page.evaluate((m) => window.sharedcopper.views.set(m, false), mode);
    await sleep(mode === "3d" ? 2500 : 500);
    plain[mode] = await p.page.evaluate(look);
  }
  const seqs = await p.page.evaluate(() => [window.sharedcopper.collab.session, window.sharedcopper.project.session].map((s) => [s.serverSeq, s.pendingCount]));
  await p.ctx.close();
  return { plain, seqs };
}

/** One of the parts: the others still run if it fails. */
const part = (name, run) => run().catch((e) => step(`${name} ran`, { ok: false }, { error: String(e?.stack ?? e) }));

try {
  const places = PLACES.filter((p) => !only.length || only.includes(p.id));
  const wantMode = (p) => (p.id === "split" ? "split" : p.view === "any" ? null : p.view);
  // L1
  await part("L1", async () => {
    const { plain, seqs } = await plainOf(alex);
    const came = await all(places, (p) => go(alex, p.id, plain));
    const bad = came.filter((c) => {
      const p = PLACES.find((x) => x.id === c.id);
      const shown = p.id === "pointers" ? true : "show" in p.open || "press" in p.open ? c.lit.length > 0 || c.opened.length > 0 : c.opened.length > 0 || c.pressed.length > 0 || c.hint !== plain[c.mode]?.hint;
      c.problems = [
        // (A browser without a mouse has no tool pointers)
        ...(c.came === "opened" || (p.id === "pointers" && c.came === "missing") ? [] : [c.came]),
        ...(shown ? [] : ["nothing on the page changed"]),
        ...(wantMode(p) && wantMode(p) !== c.mode ? [`in ${c.mode}`] : []),
        ...(JSON.stringify(c.seqs) === JSON.stringify(seqs) ? [] : [`the design changed: ${JSON.stringify(c.seqs)}, was ${JSON.stringify(seqs)}`]),
        ...(c.url?.includes("go=") ? ["?go= is still there"] : []),
        ...c.errors,
      ];
      return c.problems.length;
    });
    result.places.editor = came;
    step(`L1 ${came.length} places open`, { all: !bad.length }, { bad: bad.map((b) => `${b.id}: ${b.problems.join("; ")}`) });
  });
  // L2
  await part("L2", async () => {
    const { plain } = await plainOf(null);
    const came = await all(places, (p) => go(null, p.id, plain));
    const bad = came.filter((c) => {
      const p = PLACES.find((x) => x.id === c.id);
      c.problems = [
        // (A browser without a mouse has no tool pointers)
        ...(c.came === (p.account ? "signed-out" : p.edit ? "view-only" : "opened") || (p.id === "pointers" && c.came === "missing") ? [] : [c.came]),
        ...(!p.account || c.copy === `/login?next=${encodeURIComponent(`${main.url}?go=${encodeURIComponent(p.id)}`)}` ? [] : [`says ${c.note}, ${c.copy}`]),
        ...(!p.edit || (c.note && c.copy === `/login?next=${encodeURIComponent(`/new?copy=${encodeURIComponent(SAMPLE)}&go=${encodeURIComponent(p.id)}`)}`) ? [] : [`says ${c.note}, ${c.copy}`]),
        ...c.errors,
      ];
      return c.problems.length;
    });
    result.places.signedOut = came;
    step(`L2 ${came.length} places, signed out`, { all: !bad.length }, { bad: bad.map((b) => `${b.id}: ${b.problems.join("; ")}`) });
  });
  // L3
  await part("L3", async () => {
    const { ctx, page } = await pageOf(alex);
    const at = async (path, ready = CAME) => {
      await page.goto(`${base}${path}`);
      await page.waitForFunction(ready, null, { timeout: 120000 });
      return new URL(page.url()).pathname;
    };
    await at(other.url, () => localStorage.getItem("sharedcopper.last-project"));
    const schematic = await at("/go/sch/annotate");
    const board = await at("/go/net-inspector");
    await page.waitForSelector("dialog[open], .net-inspector, .sch-panel", { timeout: 10000 }).catch(() => {});
    await page.reload();
    await page.waitForFunction(() => window.sharedcopper?.project?.session?.connected, null, { timeout: 120000 });
    await sleep(500);
    const again = await page.evaluate(CAME);
    step("L3 the project used last", { schematic: schematic === other.url, board: board === main.url, once: again === undefined }, { schematic, board, again });
    await ctx.close();
  });
  // L4
  await part("L4", async () => {
    const { ctx, page } = await pageOf(sam);
    await page.goto(`${base}/go/net-inspector`);
    await page.waitForFunction(CAME, null, { timeout: 120000 });
    const sample = new URL(page.url()).pathname;
    // (Without a sample: as the server says who they are)
    await page.route("**/api/me", async (r) => {
      const res = await r.fetch();
      await r.fulfill({ response: res, json: { ...(await res.json()), sample: null } });
    });
    await page.evaluate(() => localStorage.clear());
    await page.goto(`${base}/go/net-inspector`);
    await page.waitForSelector("main[aria-busy=false]");
    const none = await page.evaluate(() => [document.querySelector("main h1")?.textContent, document.querySelector("main .btn.primary")?.getAttribute("href"), document.documentElement.scrollWidth <= innerWidth]);
    await page.screenshot({ path: join(out, "l4-no-project.png") });
    step("L4 no project", { sample: sample === main.url, none: none[0] === "Net Inspector needs a project" && none[1] === "/new" && none[2] }, { sample, none });
    await ctx.close();
  });
  // L5
  await part("L5", async () => {
    const { ctx, page, errors } = await pageOf(sam);
    await page.goto(`${base}/go/zone-manager`);
    await page.waitForFunction(CAME, null, { timeout: 120000 });
    await page.goto(`${base}/go/sch/annotate`);
    await page.waitForSelector(".place-note a", { timeout: 120000 });
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(300);
    const fits = await page.evaluate(() => { const r = document.querySelector(".place-note").getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; });
    await page.screenshot({ path: join(out, "l5-note-phone.png") });
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.screenshot({ path: join(out, "l5-note.png") });
    await page.click(".place-note a");
    await page.waitForSelector("#submit:not([disabled])", { timeout: 30000 });
    await page.click("#submit");
    await page.waitForURL((u) => u.pathname.startsWith(`/${sam.org}/`), { timeout: 60000 });
    await page.waitForFunction(CAME, null, { timeout: 120000 });
    const came = await page.evaluate(CAME);
    step("L5 a copy goes on to the place", { fits, came: came === "sch/annotate opened", quiet: !errors.length }, { came, errors });
    await ctx.close();
  });
  // L6
  await part("L6", async () => {
    const statuses = {};
    for (const id of ["net-inspector", "board-setup/stackup", "gerbers", "no-such-tool", "board.delete"]) statuses[id] = (await fetch(`${base}/go/${id}`)).status;
    const { ctx, page } = await pageOf(null);
    await page.goto(`${base}/go/no-such-tool`);
    await page.waitForSelector("main[aria-busy=false]");
    const h1 = await page.textContent("main h1");
    await page.goto(`${base}/go/${PAGES[0].id}`);
    await page.waitForURL((u) => u.pathname === PAGES[0].page, { timeout: 30000 });
    step("L6 no such place", { statuses: JSON.stringify(Object.values(statuses)) === "[200,200,200,404,404]", h1: h1 === "This link doesn't open anything" }, { statuses, h1 });
    await ctx.close();
  });
  // L7
  await part("L7", async () => {
    const { ctx, page } = await pageOf(null);
    const open = async () => {
      await page.goto(`${base}${main.url}`);
      await page.waitForFunction(() => window.sharedcopper?.project?.session?.connected, null, { timeout: 120000 });
      await sleep(1000);
      return page.evaluate(() => ({ mode: document.getElementById("stages").dataset.mode, at: window.sharedcopper.collab.view.viewport(), sch: window.sharedcopper.project.pane.viewport() }));
    };
    const same = (a, b) => Math.abs(a.nmPerCssPixel / b.nmPerCssPixel - 1) < 0.001 && Math.hypot(a.cx - b.cx, a.cy - b.cy) < 2 * b.nmPerCssPixel;
    const first = await open();
    await page.screenshot({ path: join(out, "l7-first.png") });
    const fit = await page.evaluate(async () => {
      const { view } = window.sharedcopper.collab, { pane } = window.sharedcopper.project;
      view.fit();
      pane.fit();
      await new Promise((ok) => setTimeout(ok, 500));
      return { board: view.viewport(), sch: pane.viewport() };
    });
    // (Where they leave it is where it opens the next time)
    const left = await page.evaluate(async () => {
      const { view } = window.sharedcopper.collab;
      view.zoomAt(1.7, 60, 90);
      await new Promise((ok) => setTimeout(ok, 1500));
      return view.viewport();
    });
    const second = await open();
    step("L7 a project opened for the first time", { split: first.mode === "split", fitted: same(first.at, fit.board), sheet: same(first.sch, fit.sch), moved: !same(left, fit.board), kept: same(second.at, left) }, { first, fit, left, second });
    await ctx.close();
  });
} catch (e) {
  step("error", { ok: false }, { error: String(e?.stack ?? e) });
} finally {
  await browser.close();
  server.kill();
  result.ok = result.steps.every((s) => s.ok);
  await writeFile(join(out, "results.json"), JSON.stringify(result, null, 1));
  await writeFile(join(out, "server.log"), serverLog.join(""));
  process.exit(result.ok ? 0 : 1);
}
