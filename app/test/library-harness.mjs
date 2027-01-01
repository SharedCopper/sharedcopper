// SPDX-License-Identifier: AGPL-3.0-or-later
// What the library editors' browser tests share (library-editor.mjs, footprint-editor.mjs): the document server (data dir)
// with a project of KiCad's complex_hierarchy demo, headless Chromium pages of the people in one library, and what they do
// in the page. The arguments are the tests' own (library-editor.mjs).
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { createRequire } from "node:module";
import { fakeCatalog } from "./fake-catalog.mjs";
import { WEBGPU_CHANNEL, WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { TEST_ORG, signedIn, testSession, withTestAccount } from "../../server/test/test-org.ts";

const playwright = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
export const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
export const out = opt("out");
export const renderer = opt("renderer", "cairo");
/** chromium, firefox, or webkit. */
export const engine = opt("browser", "chromium");
const port = Number(opt("port", "8778"));
const only = opt("only", "") && new RegExp(`^(T1|T2|${opt("only")})$`);
export const runs = (id) => !only || only.test(id);
const serverPath = opt("server");
export const { zipSync, unzipSync } = createRequire(serverPath)("fflate");
export const PROJECT = "complex_hierarchy";
/** A library is written this long after its last edit (server/src/library-docs.ts WRITE_AFTER_MS). */
export const WRITE_AFTER_MS = 20_000;

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
export const dataDir = join(out, "data");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

/** What is in the server's stand-in for KiCad's catalog (fake-catalog.mjs). */
export const packages = [];
const catalog = await fakeCatalog(packages);

// ---- The server, which this test also kills and starts again
const serverArgs = withTestAccount([
  serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--fplib", opt("fplib"), "--symlib", opt("symlib"), "--app", opt("app"), "--port", String(port), "--data", dataDir, "--catalog", catalog.url,
]);
const serverLog = [];
let server = null;
export async function start() {
  const s = spawn(process.execPath, serverArgs, { stdio: ["ignore", "pipe", "pipe"] });
  let mine = "";
  for (const stream of [s.stdout, s.stderr])
    stream.on("data", (d) => {
      mine += d;
      serverLog.push(String(d));
    });
  await new Promise((resolve, reject) => {
    const late = setTimeout(() => done(new Error(`server did not start: ${mine}`)), 60000);
    const t = setInterval(() => mine.includes("listening on") && done(), 50);
    const exited = (code) => done(new Error(`server exited ${code}: ${mine}`));
    const done = (e) => {
      clearInterval(t);
      clearTimeout(late);
      s.off("exit", exited);
      if (e) reject(e);
      else resolve();
    };
    s.on("exit", exited);
  });
  server = s;
}
export const stop = (signal) => new Promise((resolve) => (server.once("exit", resolve), server.kill(signal)));
await start();
export const base = `http://127.0.0.1:${port}`;

export const result = { renderer, steps: [] };
export const browser = await playwright[engine].launch({
  headless: true,
  ...(renderer === "webgpu" && engine === "chromium" ? { args: WEBGPU_FLAGS, channel: WEBGPU_CHANNEL } : {}),
  // (Playwright grants Chromium the clipboard for each page)
  firefoxUserPrefs: { "dom.events.testing.asyncClipboard": true },
});
result.browser = `${engine} ${browser.version()}`;
/** A step passes when every named check is exactly true. */
export const step = (name, checks, info = {}) => {
  const failed = Object.entries(checks).filter(([, v]) => v !== true).map(([k]) => k);
  result.steps.push({ name, ok: !failed.length, failed, ...info });
  console.error(`${failed.length ? "FAIL" : "ok  "} ${name}${failed.length ? ` [${failed.join(", ")}] ${JSON.stringify(info).slice(0, 2500)}` : ""}`);
};
const logs = [];
export const pageErrors = [];
/** Where things are: the project, and the library the test is about (its path in the project, and its page). */
export const site = { projectId: "", projectUrl: "", library: "", libraryUrl: "" };
/** The core's requests of the library's kind: "sharedcopper.symlibdoc.v1". */
let requests = "";

/** Without what @a o asks that the browser doesn't have. */
function supported({ permissions, isMobile, ...o }) {
  return { ...o, ...(permissions && engine === "chromium" ? { permissions } : {}), ...(isMobile && engine !== "firefox" ? { isMobile } : {}) };
}
/** What is on the clipboard, and putting @a text there, for @a p's page. Outside Chromium a page may only do it as a key is
 *  pressed: a text box for a moment, with the browser's own Copy and Paste. */
export async function clipboardText(p) {
  if (engine === "chromium") return ev(p, () => navigator.clipboard.readText());
  await textBox(p, "");
  await p.page.keyboard.press("ControlOrMeta+v");
  return ev(p, () => window.testBox.done());
}
export async function putOnClipboard(p, text) {
  if (engine === "chromium") return ev(p, (t) => navigator.clipboard.writeText(t), text);
  await textBox(p, text);
  await p.page.keyboard.press("ControlOrMeta+c");
  await ev(p, () => window.testBox.done());
}
const textBox = (p, text) => ev(p, (t) => {
  const was = document.activeElement;
  const box = Object.assign(document.createElement("textarea"), { value: t });
  document.body.append(box);
  box.focus();
  box.select();
  window.testBox = { done: () => (was?.focus?.({ preventScroll: true }), box.remove(), box.value) };
}, text);
/** Let @a ctx's pages read and write the clipboard, where that's a permission (Firefox's is a setting, above). */
export const allowClipboard = async (ctx) => {
  if (engine === "chromium") await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
};
export const context = async (name, o = {}) => {
  const ctx = await browser.newContext(signedIn(supported({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1, ...o }), name));
  await ctx.addInitScript(namesResizeLoops);
  return ctx;
};
/** In the page: "ResizeObserver loop completed…" doesn't say of what, so the console has what changed its size again. */
function namesResizeLoops() {
  const seen = new Map();
  const of = (el) => `${el.tagName?.toLowerCase()}${el.id ? `#${el.id}` : ""}${typeof el.className === "string" && el.className ? `.${el.className.trim().replace(/\s+/g, ".")}` : ""}`;
  const size = (el) => `${el.clientWidth}x${el.clientHeight}`;
  const Native = window.ResizeObserver;
  window.ResizeObserver = class extends Native {
    constructor(f) {
      super((entries, me) => {
        for (const { target } of entries) seen.set(target, size(target));
        f(entries, me);
      });
    }
    unobserve(el) {
      super.unobserve(el);
      seen.delete(el);
    }
  };
  addEventListener("error", (e) => {
    if (!/^ResizeObserver loop/.test(e.message)) return;
    const again = [...seen].filter(([el, was]) => el.isConnected && size(el) !== was).map(([el, was]) => `${of(el)} ${was} -> ${size(el)}`);
    console.error(`ResizeObserver loop: ${again.join(", ") || "nothing that is still another size"}`);
  });
}
export function watch(name, page) {
  page.on("pageerror", (e) => {
    pageErrors.push(`${name}: ${e.message}`);
    logs.push(`${name} uncaught: ${e.stack}`);
  });
  page.on("console", (m) => /error|warn/i.test(m.type()) && logs.push(`${name} ${m.type()}: ${m.text()}`));
  return { ctx: page.context(), page, name };
}
/** The library page is up: the symbol drawn, with the renderer asked for. */
export async function ready(p) {
  await p.page.waitForFunction(() => window.sharedcopperLibrary || document.body.classList.contains("lib-failed"), null, { timeout: 180000 });
  const failed = await p.page.evaluate(() => (window.sharedcopperLibrary ? "" : document.querySelector("#placeholder").textContent));
  if (failed) throw new Error(`${p.name}: the page says "${failed}"`);
  const drawn = await p.page.textContent("#renderer-status");
  if (drawn.toLowerCase() !== renderer) throw new Error(`${p.name}: asked for ${renderer}, drawn with ${drawn}`);
  await p.page.evaluate(() => (window.__same = true)); // (gone after a reload)
  return p;
}
export async function openLibrary(name, o = {}) {
  const p = watch(name, await (o.ctx ?? (await context(name, o.context))).newPage());
  await p.page.goto(`${base}${o.url ?? site.libraryUrl}${(o.url ?? site.libraryUrl).includes("?") ? "&" : "?"}name=${name}&renderer=${renderer}`);
  return ready(p);
}
export const ev = (p, fn, arg) => p.page.evaluate(fn, arg);

// ---- The page, as a user has it
export const listed = (p) => ev(p, () => [...document.querySelectorAll("#parts [role=option] .lib-part-name")].map((e) => e.textContent));
export const has = (p, name, there = true) =>
  p.page.waitForFunction(([n, t]) => [...document.querySelectorAll("#parts [role=option] .lib-part-name")].some((e) => e.textContent === n) === t, [name, there], { timeout: 30000 });
export const shown = (p) => ev(p, () => window.sharedcopperLibrary.editor.current?.name ?? null);
export const row = (p, name) => p.page.locator("#parts [role=option]", { has: p.page.locator(`.lib-part-name:text-is("${name}")`) });
export async function pick(p, name) {
  await row(p, name).click();
  await p.page.waitForFunction((n) => window.sharedcopperLibrary.editor.current?.name === n && document.querySelector(".lib-info-name")?.textContent === n, name, { timeout: 15000 });
  await ev(p, () => window.sharedcopperLibrary.view.drawn());
}
/** The canvas as pixels (no cursor or peers over it): what is drawn differs when these do. */
export async function picture(p) {
  await p.page.mouse.move(5, 5);
  await ev(p, () => window.sharedcopperLibrary.view.drawn());
  await sleep(200);
  return (await p.page.locator("#canvas").screenshot()).toString("base64");
}
export const action = (p, name) => p.page.click(`#part-info .lib-actions button:text-is("${name}")`);
export const dialog = "#lib-part-dialog";
export async function fill(p, label, value) {
  await p.page.locator(`${dialog} label.field`, { hasText: label }).locator("input").fill(value);
}
export const submit = (p) => p.page.click(`${dialog} button[type=submit]`);
export const closed = (p) => p.page.waitForSelector(dialog, { state: "detached", timeout: 30000 });
export const status = (p) => p.page.textContent("#status");
export const settled = (p) => ev(p, () => window.sharedcopperLibrary.session.settled(20000));

export const MM = 1e6;
/** Where a point of the symbol (mm, y down) is on the page. */
export async function at(p, x, y) {
  const css = await ev(p, ([wx, wy]) => {
    const box = document.getElementById("canvas").getBoundingClientRect();
    const c = window.sharedcopperLibrary.view.worldToCss(wx, wy);
    return { x: box.left + c.x, y: box.top + c.y, there: c.x > 0 && c.y > 0 && c.x < box.width && c.y < box.height };
  }, [x * MM, y * MM]);
  if (!css.there) throw new Error(`${p.name}: (${x}, ${y}) mm isn't on the canvas`);
  return css;
}
export const moveTo = async (p, x, y) => {
  const c = await at(p, x, y);
  await p.page.mouse.move(c.x, c.y, { steps: 5 });
};
/** The pointer over @a p's canvas becomes @a name, and is drawn (app/src/pointers/); else what it is instead. */
export async function pointerIs(p, name) {
  const now = () =>
    ev(p, () => {
      const css = getComputedStyle(document.querySelector("#canvas .board-canvas")).cursor;
      return { shown: window.sharedcopperLibrary.tools.toolPointer.shown, css: css.startsWith("image-set(") ? "drawn" : css };
    });
  const right = (s) => s.shown === name && s.css === (name === "grabbing" ? "grabbing" : "drawn");
  await until(async () => right(await now()), 5000);
  const s = await now();
  return right(s) || `${s.shown}, ${s.css}`;
}
export const clickAt = async (p, x, y) => {
  await moveTo(p, x, y);
  await p.page.mouse.down();
  await p.page.mouse.up();
};
/** A box around everything the canvas shows. */
export async function boxAll(p) {
  const box = await p.page.locator("#canvas").boundingBox();
  await p.page.mouse.move(box.x + 6, box.y + 6);
  await p.page.mouse.down();
  await p.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 });
  await p.page.mouse.move(box.x + box.width - 6, box.y + box.height - 6, { steps: 5 });
  await p.page.mouse.up();
}
/** A left drag between two points (mm); @a midway runs before the button goes up. */
/** (@a hold: how long the press stays still first. KiCad's long click comes after 500 ms) */
export async function dragBetween(p, [x0, y0], [x1, y1], midway = async () => {}, hold = 0) {
  await moveTo(p, x0, y0);
  await p.page.mouse.down();
  await sleep(hold);
  await moveTo(p, (x0 + x1) / 2, (y0 + y1) / 2);
  await moveTo(p, x1, y1);
  await midway();
  await p.page.mouse.up();
}
export const api = async (path) => (await fetch(`${base}/api/projects/${site.projectId}${path}`)).json();
export const fileOf = async (path = site.library) => (await fetch(`${base}/api/projects/${site.projectId}/files/${path}`)).text();
export const importLog = () => api("/imports");
export const written = async () => (await importLog()).filter((i) => i.source === "Library edits");
/** Wait until @a fn, async or not, gives something true, which is returned; false after @a ms. */
export async function until(fn, ms = 30000) {
  for (const t = Date.now(); Date.now() - t < ms; await sleep(200)) {
    const v = await Promise.resolve().then(fn).catch(() => false);
    if (v) return v;
  }
  return false;
}
/** Every page's document is the same, and what a page that opens it now would get from the server. */
export async function converge(pages) {
  for (const t = Date.now(); Date.now() - t < 30000; await sleep(150)) {
    await Promise.all(pages.map(settled));
    const at = await Promise.all(
      pages.map((p) =>
        ev(p, (save) => {
          const { session, client } = window.sharedcopperLibrary;
          return session.exclusive(async () => ({ seq: session.serverSeq, save: (await client.request(save, {})).save }));
        }, `${requests}.Save`),
      ),
    );
    if (at.some((a) => a.seq !== at[0].seq)) continue;
    const { versions } = await api(`/library/history?path=${encodeURIComponent(site.library)}`);
    if (Math.max(0, ...versions.map((v) => v.seq)) === at[0].seq) {
      if (at.every((a) => a.save === at[0].save)) return true;
      result.diverged = { seq: at[0].seq, saves: at.map((a) => a.save.slice(0, 4000)) };
      return false;
    }
  }
  return false;
}
/** A new version of project files, as "Add files" sends them. */
export async function upload(files, remove = [], who = {}) {
  const form = new FormData();
  for (const [path, text] of Object.entries(files)) form.append("files", new Blob([text]), path.split("/").pop());
  form.append("paths", JSON.stringify(Object.keys(files)));
  if (remove.length) form.append("remove", JSON.stringify(remove));
  form.append("force", "1");
  const res = await fetch(`${base}/api/projects/${site.projectId}/files`, { method: "POST", body: form, ...who });
  return { status: res.status, body: await res.json().catch(() => null) };
}

/** git, as a user runs it with Alice's token. (Not a blocking call: this process also answers the pages.) */
export async function git(cwd, ...argv) {
  const auth = `http.extraHeader=Authorization: Basic ${Buffer.from(`git:${testSession("Alice").token}`).toString("base64")}`;
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(out, "gitconfig"), GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", GIT_CEILING_DIRECTORIES: dirname(out) };
  const p = spawn("git", ["-c", "user.name=Alice", "-c", "user.email=alice@example.com", "-c", auth, ...argv], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  let text = "", err = "";
  p.stdout.on("data", (d) => (text += d));
  p.stderr.on("data", (d) => (err += d));
  const code = await new Promise((resolve, reject) => (p.on("close", resolve), p.on("error", reject)));
  if (code) throw new Error(`git ${argv.join(" ")} failed (${code}): ${err}${text}`);
  return text;
}

/** A browser context signed in as @a account (a role signedIn() doesn't make). */
export function viewer(account) {
  const cookies = account.cookie.split(/;\s*/).map((c) => {
    const eq = c.indexOf("=");
    return { name: c.slice(0, eq), value: c.slice(eq + 1), domain: "127.0.0.1", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" };
  });
  return browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1, storageState: { cookies, origins: [] } });
}

/** The project, in @a org, with @a files (path -> text) in place of the demo's, and the library at @a library in it. */
export async function createProject(library, files, kind, org = TEST_ORG) {
  site.library = library;
  requests = kind;
  await uploaded(PROJECT, { ...(await demo()), ...Object.fromEntries(Object.entries(files).map(([p, text]) => [p, Buffer.from(text)])) }, org);
}
/** A new project of the demo in @a path, with @a files over its own (null: without that one). */
export async function createDemo(path, files = {}) {
  const own = await walk(join(opt("demos"), path));
  const all = Object.entries({ ...own, ...files }).filter(([, d]) => d !== null);
  await uploaded(path.split("/").pop(), Object.fromEntries(all.map(([p, d]) => [p, Buffer.from(d)])), TEST_ORG);
}
async function uploaded(name, all, org) {
  const form = new FormData();
  form.append("zip", new Blob([zipSync(Object.fromEntries(Object.entries(all).map(([p, d]) => [`${name}/${p}`, new Uint8Array(d)])))]), `${name}.zip`);
  form.append("by", "Alice");
  form.set("org", org);
  const up = await fetch(`${base}/api/projects`, { method: "POST", body: form });
  const meta = await up.json();
  if (!up.ok) throw new Error(`upload failed: ${JSON.stringify(meta)}`);
  site.projectId = meta.id;
  site.projectUrl = meta.url;
}
/** The demo's files. */
export const demo = () => walk(join(opt("demos"), PROJECT));

/** What went wrong outside a step: with a picture of every page. */
export async function crashed(e) {
  step("exception", { none: false }, { error: String(e?.stack || e), pageErrors });
  for (const [i, p] of browser.contexts().flatMap((c) => c.pages()).entries()) await p.screenshot({ path: join(out, `error-${i}.png`) }).catch(() => {});
}
/** The results written, and everything stopped: the test's end. */
export async function finish() {
  result.logs = logs.slice(0, 200);
  result.serverLog = serverLog.join("").split("\n").slice(-120);
  await writeFile(join(out, `results-${renderer}.json`), JSON.stringify(result, null, 2));
  await browser.close();
  server.kill("SIGTERM");
  const failed = result.steps.filter((s) => !s.ok);
  console.error(`${result.steps.length - failed.length}/${result.steps.length} steps passed (${renderer})`);
  process.exit(failed.length ? 1 : 0);
}
