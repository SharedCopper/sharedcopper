// SPDX-License-Identifier: AGPL-3.0-or-later
// The loading screen (app/src/loading.ts, plans/loading-page.md): the document server with a data dir + headless
// Chromium (Playwright image), over a connection slowed so the core's download takes a few seconds:
//   L1  a project's page: its name, sheets, symbols, KiCad release and when it was added; its thumbnail; the bar goes up
//       with the download's bytes and never back, then the other steps; gone at the board's first frame
//   L2  the same project after an edit: "Changed …" in place of "Added …"
//   L3  a project without a board: gone once its schematic is drawn
//   L4  a board uploaded alone: no picture
//   L5  phone width (390×700): the bar and its text are on screen
//   L6  the core's download fails: the reason in place of the loading screen
//
//   node loading.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --project <a project's
//                    folder, with a board> --out <dir> [--port 8791]
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import net from "node:net";
import { join, resolve } from "node:path";
import { Transform } from "node:stream";
import { gzipSync } from "node:zlib";
import { signedIn, TEST_ORG, withTestAccount } from "../../server/test/test-org.ts";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = resolve(opt("out"));
const port = Number(opt("port", "8791"));
const slowPort = port + 1;
const { zipSync } = createRequire(opt("server"))("fflate");
await rm(out, { recursive: true, force: true });
await mkdir(join(out, "core"), { recursive: true });

// The core as it's deployed, precompressed (a build has only the .wasm: gzip stands in for the image's brotli)
const coreDir = resolve(opt("core"));
for (const f of await readdir(coreDir)) await symlink(join(coreDir, f), join(out, "core", f));
let sent = 0;
for (const m of ["kicad-web-core", "kicad-web-board"]) {
  const file = join(out, "core", `${m}.wasm`);
  if (!existsSync(`${file}.br`) && !existsSync(`${file}.gz`)) await writeFile(`${file}.gz`, gzipSync(await readFile(file), { level: 1 }));
  if (m === "kicad-web-core") sent = (await readFile(existsSync(`${file}.br`) ? `${file}.br` : `${file}.gz`)).length;
}

const log = [];
const server = spawn(
  process.execPath,
  withTestAccount([opt("server"), "--core", join(out, "core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", join(out, "data")]),
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, THUMBNAIL_QUIET_S: "1" } },
);
server.stdout.on("data", (d) => log.push(String(d)));
server.stderr.on("data", (d) => log.push(String(d)));
await new Promise((ok, fail) => {
  const t = setInterval(() => log.join("").includes("listening on") && (clearInterval(t), ok()), 50);
  server.on("exit", (code) => fail(new Error(`server exited ${code}: ${log.join("")}`)));
  setTimeout(() => fail(new Error(`server did not start: ${log.join("")}`)), 60000).unref();
});
const base = `http://127.0.0.1:${port}`;

// The slowed connection: each one gets the core in about 4 s
const PER_TICK = Math.ceil(sent / 4 / 50);
const throttle = () =>
  new Transform({
    async transform(chunk, _enc, done) {
      for (let i = 0; i < chunk.length; i += PER_TICK) {
        this.push(chunk.subarray(i, i + PER_TICK));
        await new Promise((r) => setTimeout(r, (20 * Math.min(PER_TICK, chunk.length - i)) / PER_TICK));
      }
      done();
    },
  });
const proxy = net.createServer((c) => {
  const s = net.connect(port, "127.0.0.1");
  c.pipe(s);
  s.pipe(throttle()).pipe(c);
  c.on("error", () => s.destroy());
  s.on("error", () => c.destroy());
});
await new Promise((r) => proxy.listen(slowPort, "127.0.0.1", r));

const checks = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok, detail });
  console.error(`${ok ? "ok  " : "FAIL"} ${name} ${JSON.stringify(detail).slice(0, ok ? 400 : 2500)}`);
};

const dir = resolve(opt("project"));
const files = {};
for (const e of await readdir(dir, { recursive: true, withFileTypes: true }))
  if (e.isFile()) {
    const p = join(e.parentPath, e.name);
    files[p.slice(dir.length + 1)] = new Uint8Array(await readFile(p));
  }
const boardFile = Object.keys(files).find((f) => f.endsWith(".kicad_pcb"));
async function post(path, parts) {
  const form = new FormData();
  for (const [k, v] of Object.entries(parts)) form.set(k, ...[v].flat());
  const r = await fetch(`${base}${path}`, { method: "POST", body: form });
  const body = await r.json();
  if (r.status !== 201) throw new Error(`${path}: ${r.status} ${JSON.stringify(body)}`);
  return body;
}
const upload = (title, keep) =>
  post("/api/projects", {
    org: TEST_ORG,
    title,
    zip: [new Blob([zipSync(Object.fromEntries(Object.entries(files).filter(([f]) => keep(f)).map(([f, d]) => [`p/${f}`, d])))]), `${title}.zip`],
  });

/** Kept by the page from its first script on: every state the loading screen went through. */
const record = () => {
  window.seen = [];
  const look = () => {
    const bar = document.querySelector(".loading-bar");
    const s = bar && {
      percent: Number(bar.getAttribute("aria-valuenow")),
      text: document.querySelector(".loading-step").textContent,
      label: bar.getAttribute("aria-label"),
      about: [...document.querySelectorAll(".loading-about p")].map((p) => p.textContent).join(" "),
      picture: !!document.querySelector(".loading-picture img"),
    };
    const last = window.seen.at(-1);
    if (s && JSON.stringify(s) !== JSON.stringify(last)) window.seen.push(s);
  };
  new MutationObserver(look).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
};

const browser = await chromium.launch({ headless: true });
const errors = [];
async function open(url, { viewport = { width: 1500, height: 950 }, before, shot, picture, ready, slow = true } = {}) {
  const ctx = await browser.newContext(signedIn({ viewport }));
  const page = await ctx.newPage();
  // (L6 breaks the download)
  page.on("pageerror", (e) => !/\.wasm: HTTP 500/.test(e.message) && errors.push(e.message));
  await page.addInitScript(record);
  await before?.(page);
  await page.goto(`http://127.0.0.1:${slow ? slowPort : port}${url}`);
  if (shot) {
    await page.waitForFunction(() => window.seen.some((s) => s.percent >= 25), null, { timeout: 60000 });
    if (picture) await page.waitForSelector(".loading-picture img", { timeout: 20000 });
    await page.screenshot({ path: join(out, `${shot}.png`) });
  }
  await ready?.(page);
  return { ctx, page, seen: () => page.evaluate(() => window.seen) };
}
const gone = (page) => page.waitForFunction(() => window.seen.length && !document.querySelector(".loading"), null, { timeout: 120000 });
const rises = (seen) => seen.every((s, i) => !i || s.percent >= seen[i - 1].percent);
const counted = (seen) => new Set(seen.filter((s) => /^Downloading KiCad: [\d.]+ \w+ of [\d.]+ MB$/.test(s.text)).map((s) => s.percent)).size;

try {
  const [whole, alone, board] = await Promise.all([
    upload("Programmer", () => true),
    upload("Schematic only", (f) => !f.endsWith(".kicad_pcb")),
    post("/api/boards", { org: TEST_ORG, title: "Just a board", pcb: [new Blob([files[boardFile]]), "just-a-board.kicad_pcb"] }),
  ]);
  // (The lists have asked for the pictures by the time someone opens a project)
  for (const p of [whole, alone]) {
    const until = Date.now() + 60000;
    while ((await fetch(`${base}/api/projects/${p.id}/thumbnail`)).status === 503 && Date.now() < until) await new Promise((r) => setTimeout(r, 500));
  }

  {
    const { ctx, page, seen } = await open(whole.url, { shot: "L1-project", picture: true, ready: gone });
    const s = await seen();
    const last = s.at(-1);
    check(
      "L1 a project's page",
      rises(s) &&
        counted(s) >= 5 &&
        last.picture &&
        last.label === "Loading Programmer" &&
        /\d+ sheets?\d+ symbolsPCBKiCad \d.*Added /.test(last.about) &&
        (await page.locator("#stage canvas").count()) > 0,
      { counted: counted(s), last, texts: [...new Set(s.map((x) => x.text.replace(/:.*/, "")))], states: s.length },
    );
    await ctx.close();
  }
  {
    // A value changed, by importing the root sheet
    const root = Object.keys(files).find((f) => f.endsWith(".kicad_pro")).replace(/\.kicad_pro$/, ".kicad_sch");
    const form = new FormData();
    form.set("files", new Blob([new TextDecoder().decode(files[root]).replace(/\(property "Value" "([^"]*)"/, '(property "Value" "$1-changed"')]), root);
    form.set("source", "loading-test");
    const r = await fetch(`${base}/api/projects/${whole.id}/files`, { method: "POST", body: form });
    const { ctx, seen } = await open(whole.url, { slow: false, ready: gone });
    const last = (await seen()).at(-1);
    check("L2 after an edit", r.status === 200 && /Changed /.test(last.about) && !/Added /.test(last.about), { import: r.status, last });
    await ctx.close();
  }
  await Promise.all([
    (async () => {
      const { ctx, page, seen } = await open(alone.url, { shot: "L3-schematic", picture: true, ready: gone });
      const s = await seen();
      const drawn = await page.evaluate(() => !!window.sharedcopper?.project?.pane?.view?.camera);
      check("L3 a project without a board", rises(s) && s.at(-1).picture && /69 symbolsKiCad/.test(s.at(-1).about) && drawn, { last: s.at(-1), drawn });
      await ctx.close();
    })(),
    (async () => {
      const { ctx, seen } = await open(board.url, { shot: "L4-board", ready: gone });
      const s = await seen();
      check("L4 a board alone", rises(s) && counted(s) >= 5 && !s.some((x) => x.picture) && s.at(-1).label === "Loading Just a board", { last: s.at(-1) });
      await ctx.close();
    })(),
    (async () => {
      const { ctx, page } = await open(whole.url, {
        viewport: { width: 390, height: 700 },
        shot: "L5-phone",
        picture: true,
      });
      const at = await page.evaluate(() => {
        const [stage, bar, step] = ["#stage", ".loading-bar", ".loading-step"].map((q) => document.querySelector(q).getBoundingClientRect());
        return { stage: [stage.top, stage.bottom], bar: [bar.left, bar.right, bar.top], step: step.bottom, height: innerHeight };
      });
      check("L5 phone width", at.bar[0] >= 0 && at.bar[1] <= 390 && at.step <= Math.min(at.height, at.stage[1]), at);
      await ctx.close();
    })(),
    (async () => {
      const { ctx, page } = await open(whole.url, {
        slow: false,
        before: (p) => p.context().route("**/core/*.wasm", (r) => r.fulfill({ status: 500, body: "no" })),
        ready: (p) => p.waitForFunction(() => document.querySelector("#placeholder").textContent, null, { timeout: 60000 }),
      });
      const text = await page.locator("#placeholder").innerText();
      check("L6 the core's download fails", /Core failed to start.*HTTP 500/.test(text) && !(await page.locator(".loading").count()), { text });
      await page.screenshot({ path: join(out, "L6-failed.png") });
      await ctx.close();
    })(),
  ]);
  check("no page errors", !errors.length, errors);
} catch (e) {
  check("the test ran to its end", false, String(e.stack ?? e));
} finally {
  await browser.close();
  proxy.close();
  server.kill("SIGTERM");
  await writeFile(join(out, "results.json"), JSON.stringify(checks, null, 1));
  await writeFile(join(out, "server.log"), log.join(""));
}
process.exit(checks.every((c) => c.ok) ? 0 : 1);
