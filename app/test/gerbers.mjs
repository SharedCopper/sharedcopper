// SPDX-License-Identifier: AGPL-3.0-or-later
// M14 end to end: the Gerber viewer (/gerbers, app/src/gerber/, core-harness/src/gerber_*.cpp) with the document server
// (data dir) and headless Chromium pages, on the Gerber files of KiCad's tiny_tapeout demo and on its pic_programmer board.
//   O1  without an account, and with nothing open: only the place to drop files
//   O2  a set of files: the layers from the top down, the board as the job file has it, all of it in view; and nothing
//       of it is sent to the server
//   O3  a zip of a folder of files, and the same files again, which take the place of the ones open
//   O4  what isn't a Gerber file is told of, and nothing else changes; a file with problems has a flag, and says which
//   P1  a click on a track: its layer, net, part, and size, and the others at that point; the next of them by the list
//   P2  its net highlighted, on the canvas and in the list; Esc takes back one thing at a time
//   P3  the lists: find a net, a part, an aperture; a click highlights
//   L1  a layer's eye, the presets, and only one (Alt+Click)
//   L2  the active layer: on top, its file's facts; the others dimmed or hidden; PageDown goes on to the next
//   L3  another order: Alt+Up and by dragging; sorted again as on the board
//   L4  another color, and the layer's own again
//   L5  moved and rotated, and back
//   M1  the ruler snaps to the centers of holes: the distance the board's own dimension states; in mil; copied
//   V1  from the back: mirrored, and a click finds the same track
//   V2  the light canvas; the options stay after a reload
//   C1  two versions of a layer: what was added and what was removed; Esc ends it
//   D1  a drill file read with other numbers, and back
//   E1  a layer as an image of the size it says
//   E2  a board from the layers, which KiCad's reader takes
//   B1  a board's own files, from Fabrication Outputs; and again after it changed
//   F1  phone width (390 px): nothing is wider than the screen, the dialogs fit, and there's one panel under the canvas,
//       which is the one that something is said in
//
//   node gerbers.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --demos <kicad demos>
//                    --out <dir> [--renderer cairo|webgpu] [--port n] [--only O1,O2] [--channel chrome]
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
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
const channel = opt("channel");
const only = opt("only")?.split(",").filter(Boolean);
const serverPath = opt("server");
const { zipSync } = createRequire(serverPath)("fflate");
const BOARD = "pic_programmer";
const GERBERS = join(demos, "tiny_tapeout/pcba/gerber/v0p9p4");
const NAME = "tinytapeout-demo";

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const port = Number(opt("port", "8786"));
const server = spawn(
  process.execPath,
  withTestAccount([serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", join(out, "data")]),
  { stdio: ["ignore", "pipe", "pipe"] },
);
const serverLog = [];
for (const s of [server.stdout, server.stderr]) s.on("data", (d) => serverLog.push(String(d)));
await new Promise((resolve, reject) => {
  const t = setInterval(() => {
    if (!serverLog.join("").includes("listening on")) return;
    clearInterval(t);
    resolve();
  }, 50);
  server.on("exit", (code) => reject(new Error(`server exited ${code}: ${serverLog.join("")}`)));
  setTimeout(() => reject(new Error(`server did not start: ${serverLog.join("")}`)), 60000);
});
const base = `http://127.0.0.1:${port}`;

const result = { renderer, steps: [] };
// (A browser installed on this machine has WebGPU on its own GPU: none of the flags for SwiftShader)
const flags = renderer !== "webgpu" ? [] : channel ? ["--enable-unsafe-webgpu"] : WEBGPU_FLAGS;
const browser = await chromium.launch({ headless: true, channel, args: flags });
result.browser = `chromium ${browser.version()}`;
const logs = [];
const step = (name, checks, more = {}) => {
  const failed = Object.keys(checks).filter((k) => checks[k] !== true); // (one that came out undefined or null fails)
  const s = { name, ok: !failed.length, failed, ...more };
  result.steps.push(s);
  console.error(`${s.ok ? "ok  " : "FAIL"} ${name}${s.ok ? "" : ` ${JSON.stringify(s).slice(0, 2400)}`}`);
};
/** A step of its own: it can fail without the ones after it. */
async function part(id, fn) {
  if (only && !only.includes(id)) return;
  try {
    await fn();
  } catch (e) {
    step(`${id} (stopped)`, { finished: false }, { error: String(e.message).slice(0, 1500) });
    await p.screenshot({ path: join(out, `failed-${id}.png`) }).catch(() => {});
  }
}

// ---- The page
/** What the page asked of the server. */
const requests = [];
async function open(query = "", options = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1, acceptDownloads: true, ...options });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  const page = await ctx.newPage();
  watch(page);
  await page.goto(`${base}/gerbers?renderer=${renderer}${query}`);
  return page;
}
function watch(page) {
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message} ${e.stack?.slice(0, 400)}`));
  page.on("request", (r) => requests.push({ method: r.method(), url: r.url(), size: r.postDataBuffer()?.length ?? 0 }));
}
const settled = async (page = p) => {
  await page.waitForTimeout(80);
  await page.evaluate(async () => {
    const g = window.sharedcopperGerbers;
    await g.ready;
    await g.settled();
    await g.view.drawn();
  });
};
const put = async (files, page = p) => {
  await page.setInputFiles("#files", files);
  await settled(page);
};
const asFile = (name, data) => ({ name, mimeType: "application/octet-stream", buffer: Buffer.from(data) });
const words = (selector, page = p) => page.evaluate((s) => document.querySelector(s)?.innerText.replace(/\s+/g, " ").trim() ?? null, selector);
const layers = (page = p) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".gv-layer")].map((el) => ({
      title: el.querySelector(".gv-layer-title").textContent,
      file: el.querySelector(".gv-layer-file").textContent,
      on: el.querySelector(".gv-eye").getAttribute("aria-pressed") === "true",
      active: el.querySelector(".gv-layer-name").getAttribute("aria-pressed") === "true",
      flag: !el.querySelector(".gv-flag").hidden,
      color: getComputedStyle(el.querySelector(".gv-swatch .swatch")).backgroundColor,
    })),
  );
const titles = async () => (await layers()).map((l) => l.title).join(",");
const row = (title) => p.locator(".gv-layer", { has: p.locator(".gv-layer-title", { hasText: new RegExp(`^${title}$`) }) }).first();
const rowMenu = async (title, item) => {
  await row(title).click({ button: "right" });
  await p.locator(".popup-menu [role=menuitem]", { hasText: item }).click();
};
/** Accept the open dialog, and wait for what it does. */
const accept = async () => {
  await p.click("dialog[open] .primary-btn");
  await p.waitForSelector("dialog[open]", { state: "detached", timeout: 30000 });
  await settled();
};
const more = async (item, page = p) => {
  await page.click("#more");
  await page.locator(".popup-menu [role=menuitem]", { hasText: item }).click();
};
const state = (page = p) =>
  page.evaluate(() => {
    const { doc, view, measure } = window.sharedcopperGerbers;
    return { item: doc.item, picked: doc.picked.length, at: doc.at, active: doc.active?.name ?? null, highlight: doc.options.highlight ?? null, camera: view.camera, measured: measure.measured, measuring: view.tool === measure };
  });
/** Where a place in the files (mm, Y up) is on the page. */
const client = (x, y, page = p) =>
  page.evaluate(
    ([x, y]) => {
      const { view } = window.sharedcopperGerbers;
      const r = document.querySelector("#canvas").getBoundingClientRect();
      const c = view.worldToCss(x * 1e6, -y * 1e6);
      return [r.left + c.x, r.top + c.y];
    },
    [x, y],
  );
const clickAt = async (x, y) => {
  await p.mouse.click(...(await client(x, y)));
  await settled();
};
/** The color on screen at a place in the files. */
async function pixel(x, y) {
  await settled();
  const [cx, cy] = await client(x, y);
  const png = await p.screenshot({ clip: { x: Math.round(cx), y: Math.round(cy), width: 1, height: 1 } });
  return p.evaluate(async (b64) => {
    const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const c = new OffscreenCanvas(1, 1).getContext("2d");
    c.drawImage(bmp, 0, 0);
    return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3);
  }, png.toString("base64"));
}
const near = (a, b, by) => a.every((v, i) => Math.abs(v - b[i]) <= by);
const light = ([r, g, b]) => r + g + b;
const shot = (name, page = p) => page.screenshot({ path: join(out, `${name}.png`) });

const files = (await readdir(GERBERS)).sort().map((n) => join(GERBERS, n));
const frontCopper = await readFile(join(GERBERS, `${NAME}-F_Cu.gbr`), "utf8");
/** A track of the front copper, of the net Caravel_D1 (mm). */
const TRACK = { x: 55.3, y: 52.51, net: "Caravel_D1" };
const ORDER = "Non-plated holes,Plated holes,Board outline,Front solder paste,Front silkscreen,Front solder mask,Front copper,Inner copper 1,Inner copper 2,Back copper,Back solder mask,Back silkscreen,Back solder paste";

let p = await open();
try {
  await part("O1", async () => {
    const r = await fetch(`${base}/gerbers`);
    step("O1 nothing open", {
      served: r.status === 200,
      welcome: await p.isVisible("#welcome"),
      noPanels: !(await p.isVisible("#layers")) && !(await p.isVisible("#inspector")) && !(await p.isVisible("#tool-measure")),
      title: (await p.title()) === "Gerber Viewer · SharedCopper",
    });
    await shot("O1");
  });

  // (Every part after it needs the files)
  requests.length = 0;
  await put(files);
  await part("O2", async () => {
    const shown = await layers();
    const { camera } = await state();
    const [[x0, y0], [x1, y1]] = [await client(0, 0), await client(104.6, 81.1)];
    const board = await words('[aria-label="Board"]');
    const canvas = await p.locator("#canvas").boundingBox();
    const sent = requests.filter((q) => q.method !== "GET");
    step("O2 a set of files", {
      order: (await titles()).startsWith(ORDER),
      all: shown.length === files.length - 1 && shown.every((l) => l.on && !l.flag),
      board: /Copper layers 4/.test(board) && /104\.6 × 81\.1 mm/.test(board),
      title: (await words("#files-title")) === NAME && (await p.title()).startsWith(NAME),
      inView: Math.min(x0, x1) > canvas.x && Math.max(x0, x1) < canvas.x + canvas.width && Math.min(y0, y1) > canvas.y && Math.max(y0, y1) < canvas.y + canvas.height,
      drawnForItsSize: camera.width === Math.round(canvas.width) && camera.height === Math.round(canvas.height),
      nothingSent: !sent.length && !requests.some((q) => /\.(gbr|drl)/.test(q.url)),
      noNotes: !(await p.isVisible("#notes")),
    }, { board, sent, titles: await titles() });
    await shot("O2");
  });

  await part("O3", async () => {
    const before = await layers();
    const zip = zipSync(Object.fromEntries(await Promise.all(files.map(async (f) => [`fab/${f.replace(/^.*[\\/]/, "")}`, await readFile(f)]))));
    await put(files.slice(0, 3));
    const again = await layers();
    await more("Close All Files");
    await settled();
    const closed = await p.waitForSelector("#welcome", { state: "visible", timeout: 5000 }).then(() => true, () => false);
    await put([asFile("fab.zip", zip)]);
    const zipped = await layers();
    await more("Close All Files");
    await settled();
    await put(files);
    step("O3 a zip, and the same files again", {
      again: again.length === before.length,
      closed,
      zipped: zipped.length === before.length && zipped.map((l) => l.title).join() === before.map((l) => l.title).join(),
    }, { again: again.length, zipped: zipped.map((l) => l.title) });
  });

  await part("O4", async () => {
    const count = (await layers()).length;
    await put([asFile("notes.txt", "Not a Gerber file\n")]);
    const notes = await words("#notes");
    const same = (await layers()).length === count;
    await p.click("#notes button");
    const dismissed = !(await p.isVisible("#notes"));
    // An aperture that's used but not defined
    await put([asFile("broken.gbr", "%FSLAX46Y46*%\n%MOMM*%\n%ADD10C,0.5*%\nD10*\nX0Y0D03*\nD11*\nX2000000Y0D03*\nM02*\n")]);
    const broken = (await layers()).find((l) => l.title === "broken.gbr");
    await row("broken.gbr").locator(".gv-layer-name").click();
    await settled();
    const problems = await words(".gv-troubles");
    await rowMenu("broken.gbr", "Close File");
    await p.waitForFunction((n) => document.querySelectorAll(".gv-layer").length === n, count, { timeout: 10000 }).catch(() => {});
    step("O4 what isn't a Gerber file, and one with problems", {
      told: /notes\.txt/.test(notes),
      same,
      dismissed,
      flagged: broken?.flag === true,
      problems: /aperture/i.test(problems ?? ""),
      closed: (await layers()).length === count,
    }, { notes, broken, problems });
  });

  await part("P1", async () => {
    await clickAt(TRACK.x, TRACK.y);
    const s = await state();
    const panel = await words(".gv-item");
    await shot("P1");
    await p.locator(".gv-stack .gv-row", { hasText: "Inner copper 1" }).click();
    await settled();
    const next = await state();
    const title = await words(".gv-item h2");
    step("P1 a track picked, and what else is there", {
      track: /^Track/i.test(panel) && panel.includes("Front copper") && panel.includes(TRACK.net) && panel.includes("Width 0.2 mm"),
      others: s.picked > 1 && s.at === 0,
      next: next.at > 0 && next.item.layer !== s.item.layer && !/^Track$/i.test(title),
    }, { panel, title });
    await p.keyboard.press("Escape");
  });

  await part("P2", async () => {
    const elsewhere = [20, 60];
    const [track0, other0] = [await pixel(TRACK.x, TRACK.y), await pixel(...elsewhere)];
    await clickAt(TRACK.x, TRACK.y);
    await p.locator(".gv-item .gv-mark", { hasText: TRACK.net }).click();
    const on = await state();
    const listed = await p.locator('.gv-list .gv-row[aria-pressed="true"]').textContent();
    const pill = await words("#highlight");
    const other1 = await pixel(...elsewhere);
    await shot("P2");
    await p.keyboard.press("Escape");
    const first = await state();
    const track1 = await pixel(TRACK.x, TRACK.y);
    await p.keyboard.press("Escape");
    const second = await state();
    const pillGone = !(await p.isVisible("#highlight"));
    const [track2, other2] = [await pixel(TRACK.x, TRACK.y), await pixel(...elsewhere)];
    step("P2 a net highlighted, and Esc", {
      on: on.highlight?.net === TRACK.net && !!on.item,
      listed: listed.startsWith(TRACK.net),
      pill: pill === `Highlighting net ${TRACK.net} Clear` && pillGone,
      dimmed: light(other1) < light(other0) * 0.8,
      escItem: !first.item && first.highlight?.net === TRACK.net,
      kept: near(track1, track0, 12),
      escNet: !second.highlight,
      back: near(track2, track0, 6) && near(other2, other0, 6),
    }, { pill, track0, track1, track2, other0, other1, other2 });
  });

  await part("P3", async () => {
    const find = p.locator(".gv-lists input");
    await p.keyboard.press("Control+f");
    const focused = await find.evaluate((e) => e === document.activeElement);
    await find.fill("caravel d1");
    const nets = await p.locator(".gv-list .gv-row-title").allTextContents();
    await p.locator(".gv-list .gv-row").first().click();
    const net = (await state()).highlight;
    await p.locator(".gv-lists [role=radio]", { hasText: "Parts" }).click();
    await find.fill("U6");
    await p.locator(".gv-list .gv-row", { hasText: /^U6/ }).first().click();
    const part = (await state()).highlight;
    await p.locator(".gv-lists [role=radio]", { hasText: "Apertures" }).click();
    await find.fill("nothing like this");
    const none = await words('.gv-lists [role="status"]');
    await find.fill("front copper circle");
    const apertures = await p.locator(".gv-list .gv-row").count();
    await p.locator(".gv-list .gv-row").first().click();
    const aperture = (await state()).highlight;
    const pill = await words("#highlight");
    await p.click("#highlight button");
    const off = (await state()).highlight;
    await p.locator(".gv-lists [role=radio]", { hasText: "Nets" }).click();
    step("P3 the lists", {
      focused,
      nets: nets.includes(TRACK.net) && nets.every((n) => /d1/i.test(n)),
      net: net?.net === TRACK.net,
      part: part?.component === "U6",
      none: /^No apertures match/.test(none),
      apertures: apertures > 0 && aperture?.dcode > 0,
      pill: new RegExp(`^Highlighting aperture D${aperture?.dcode} Clear$`).test(pill),
      off: off === null,
    }, { nets, net, part, none, aperture, pill, off });
  });

  await part("L1", async () => {
    const eye = row("Front copper").locator(".gv-eye");
    const before = await pixel(TRACK.x, TRACK.y);
    await eye.click();
    const hidden = await pixel(TRACK.x, TRACK.y);
    await eye.click();
    const shown = await pixel(TRACK.x, TRACK.y);
    await eye.click({ modifiers: ["Alt"] });
    const single = (await layers()).filter((l) => l.on).map((l) => l.title);
    await p.locator(".layer-presets button", { hasText: "Back" }).click();
    const back = (await layers()).filter((l) => l.on).map((l) => l.title);
    await p.locator(".layer-presets button", { hasText: "None" }).click();
    const none = (await layers()).filter((l) => l.on).length;
    await p.locator(".layer-presets button", { hasText: "All" }).click();
    step("L1 which layers are shown", {
      hidden: !near(before, hidden, 20),
      shown: near(before, shown, 4),
      single: single.join() === "Front copper",
      back: back.includes("Back copper") && back.includes("Plated holes") && !back.some((t) => /^(Front|Inner)/.test(t)),
      none: none === 0,
      all: (await layers()).every((l) => l.on),
    }, { before, hidden, shown, single, back });
  });

  await part("L2", async () => {
    await row("Back copper").locator(".gv-layer-name").click();
    const on = await state();
    const facts = await words('[aria-label="Active layer"]');
    const color = (await layers()).find((l) => l.title === "Back copper").color.match(/\d+/g).map(Number);
    // (A back track, under all of the front copper)
    const top = await pixel(60, 40);
    await shot("L2");
    await p.locator("#display [role=radio]", { hasText: "Hide" }).click();
    const alone = await pixel(TRACK.x, TRACK.y);
    await p.locator("#display [role=radio]", { hasText: "Dim" }).click();
    await p.keyboard.press("PageDown");
    const next = await state();
    await p.keyboard.press("PageUp");
    await p.keyboard.press("Escape");
    step("L2 the active layer", {
      active: on.active === `${NAME}-B_Cu.gbr`,
      facts: /Format Gerber X2, mm, 4\.6 format/.test(facts) && /Items [\d,]+/.test(facts),
      onTop: near(top, color, 40) || near(alone, color, 40),
      next: next.active === `${NAME}-B_Mask.gbr`,
      none: (await state()).active === null,
    }, { facts, color, top, alone, next: next.active });
  });

  await part("L3", async () => {
    const before = await titles();
    await row("Front copper").locator(".gv-layer-name").focus();
    await p.keyboard.press("Alt+ArrowUp");
    const up = await titles();
    const from = await row("Back copper").boundingBox();
    await p.mouse.move(from.x + 100, from.y + from.height / 2);
    await p.mouse.down();
    await p.mouse.move(from.x + 100, from.y - 20, { steps: 4 });
    // (Where it is now: near the list's ends, dragging scrolls it)
    for (let i = 0; i < 3; i++) {
      const to = await row("Plated holes").boundingBox();
      await p.mouse.move(to.x + 100, to.y + 3, { steps: 6 });
    }
    const line = await p.isVisible(".gv-drop-line");
    await p.mouse.up();
    await settled();
    const dragged = await titles();
    const { active } = await state();
    await more("Sort Layers by Board Order");
    await settled();
    step("L3 another order", {
      up: up.includes("Front copper,Front solder mask,Inner copper 1"),
      line,
      dragged: dragged.startsWith("Non-plated holes,Back copper,Plated holes"),
      notActive: active === null,
      sorted: (await titles()) === before,
    }, { up, dragged });
  });

  await part("L4", async () => {
    const own = (await layers()).find((l) => l.title === "Front copper").color;
    await row("Front copper").locator(".gv-swatch").click();
    await p.fill("dialog[open] input[type=text]", "#00ff00");
    await accept();
    const green = (await layers()).find((l) => l.title === "Front copper").color;
    const drawn = await pixel(TRACK.x, TRACK.y);
    await row("Front copper").locator(".gv-swatch").click();
    await p.locator("dialog[open] button", { hasText: /default color/i }).click();
    await p.waitForSelector("dialog[open]", { state: "detached" });
    await settled();
    step("L4 a layer's color", { green: green === "rgb(0, 255, 0)", drawn: near(drawn, [0, 255, 0], 30), own: (await layers()).find((l) => l.title === "Front copper").color === own }, { own, green, drawn });
  });

  await part("L5", async () => {
    const place = async (x, y, r) => {
      await rowMenu("Front copper", "Position…");
      const fields = p.locator("dialog[open] input");
      for (const [i, v] of [x, y, r].entries()) await fields.nth(i).fill(String(v));
      await accept();
    };
    await place(5, 2, 0);
    await clickAt(TRACK.x + 5, TRACK.y + 2);
    const moved = (await state()).item;
    await p.keyboard.press("Escape");
    await place(0, 0, 90);
    // (A quarter turn, counterclockwise, about the origin)
    await p.evaluate(() => window.sharedcopperGerbers.view.setViewport(-90e6, -80e6, 1.4e5));
    await clickAt(-TRACK.y, TRACK.x);
    const turned = (await state()).item;
    await p.keyboard.press("Escape");
    await place(0, 0, 0);
    await p.keyboard.press("Home");
    await settled();
    await clickAt(TRACK.x, TRACK.y);
    const back = (await state()).item;
    await p.keyboard.press("Escape");
    step("L5 a layer moved and rotated", { moved: moved?.net === TRACK.net, turned: turned?.net === TRACK.net, back: back?.net === TRACK.net }, { moved, turned });
  });

  await part("M1", async () => {
    // The mounting holes' centers: 97 mm apart, as the board's dimension says
    const holes = [[3.75, 77.25], [100.75, 77.25]];
    await p.keyboard.press("Control+Shift+M");
    const on = (await state()).measuring;
    for (const [x, y] of holes) {
      const [cx, cy] = await client(x, y);
      await p.mouse.move(cx + 1, cy - 1);
      await p.waitForTimeout(150);
      await p.mouse.click(cx + 1, cy - 1);
      await settled();
    }
    const mm = await words('[aria-label="Measurement"]');
    await shot("M1");
    await p.locator("#display [role=radio]", { hasText: /^mil$/ }).click();
    await settled();
    const mil = await words('[aria-label="Measurement"]');
    await p.keyboard.press("Control+c");
    await p.waitForTimeout(100);
    const copied = await p.evaluate(() => navigator.clipboard.readText());
    await p.locator("#display [role=radio]", { hasText: /^mm$/ }).click();
    await p.keyboard.press("Escape");
    await settled();
    const cleared = await state();
    await p.keyboard.press("Escape");
    await settled();
    step("M1 the ruler", {
      on,
      snapped: /Distance 97\.0000 mm X 97\.0000 mm Y 0\.0000 mm Angle 0/.test(mm),
      mil: /Distance 3,?818\.9/.test(mil),
      copied: /^Distance 3,?818\.9\d* mil\r?\nX /.test(copied),
      cleared: cleared.measuring && !cleared.measured,
      left: !(await state()).measuring && !(await p.isVisible('[aria-label="Measurement"]')),
    }, { mm, mil, copied });
  });

  await part("V1", async () => {
    const [x0] = await client(0, 0);
    await p.keyboard.press("Shift+Z");
    await settled();
    const mirrored = (await state()).camera.mirrored;
    const [x1] = await client(0, 0);
    await row("Back copper").locator(".gv-eye").click({ modifiers: ["Alt"] });
    await row("Front copper").locator(".gv-eye").click();
    await clickAt(TRACK.x, TRACK.y);
    const item = (await state()).item;
    await shot("V1");
    await p.keyboard.press("Escape");
    await p.locator(".layer-presets button", { hasText: "All" }).click();
    await p.click("#flip");
    await settled();
    step("V1 from the back", { mirrored: mirrored === true, right: x1 > x0 + 200, item: item?.net === TRACK.net, front: (await state()).camera.mirrored === false }, { x0, x1 });
  });

  await part("V2", async () => {
    const dark = await pixel(-1, 40);
    await p.locator("#display [role=radio]", { hasText: "Light" }).click();
    await settled();
    const bright = await pixel(-1, 40);
    await p.locator('#display [data-option="fillRegions"]').click();
    await p.locator("#display [role=radio]", { hasText: "Hide" }).click();
    await p.locator("#display [role=radio]", { hasText: /^in$/ }).click();
    await settled();
    await shot("V2");
    await p.reload();
    await put(files);
    const kept = await p.evaluate(() => ({ ...window.sharedcopperGerbers.doc.options, units: window.sharedcopperGerbers.doc.units }));
    const outlined = await p.locator('#display [data-option="fillRegions"]').getAttribute("aria-checked");
    await p.locator('#display [data-option="fillRegions"]').click();
    await p.locator("#display [role=radio]", { hasText: "Dim" }).click();
    await p.locator("#display [role=radio]", { hasText: /^mm$/ }).click();
    await p.locator("#display [role=radio]", { hasText: "Dark" }).click();
    await settled();
    step("V2 the light canvas, and options kept", { dark: light(dark) < 150, bright: light(bright) > 650, kept: kept.fillRegions === false && kept.inactive === "hidden" && kept.units === "in", outlined: outlined === "false" }, { dark, bright, kept });
  });

  await part("C1", async () => {
    // A newer version, with some of the tracks left out
    let n = 0;
    const newer = frontCopper.split("\n").filter((l) => !(/D01\*/.test(l) && ++n % 40 === 0)).join("\n");
    await put([asFile("newer-F_Cu.gbr", newer)]);
    await more("Compare Two Layers…");
    const chosen = await p.locator("dialog[open] .gv-choice").allTextContents();
    await p.click("dialog[open] .primary-btn");
    await p.waitForSelector("#banner:not([hidden])", { timeout: 60000 });
    await settled();
    const banner = await words("#banner");
    await shot("C1");
    await p.keyboard.press("Escape");
    await settled();
    const ended = !(await p.isVisible("#banner"));
    await p.locator(".gv-layer", { hasText: "newer-F_Cu.gbr" }).click({ button: "right" });
    await p.locator(".popup-menu [role=menuitem]", { hasText: "Close File" }).click();
    await settled();
    step("C1 two versions compared", {
      chosen: chosen.length === 2 && chosen.every((c) => c.includes("Front copper")),
      banner: banner.includes(`Front copper: ${NAME}-F_Cu.gbr → newer-F_Cu.gbr`) && /Removed (?!<)[\d.]+ mm²/.test(banner),
      ended,
    }, { chosen, banner });
  });

  await part("D1", async () => {
    // (KiCad's files say how their numbers are written)
    await row("Plated holes").click({ button: "right" });
    const offered = await p.locator(".popup-menu [role=menuitem]", { hasText: "Drill File Format…" }).count();
    await p.keyboard.press("Escape");
    await put([asFile("bare.drl", "M48\nT01C0.8\nT02C1.0\n%\nT01\nX010000Y020000\nX030000Y020000\nT02\nX020000Y010000\nM30\n")]);
    const size = () => p.evaluate(() => window.sharedcopperGerbers.doc.layers.find((l) => l.name === "bare.drl")?.bbox);
    const title = (await layers()).find((l) => `${l.title} ${l.file}`.includes("bare.drl")).title;
    const before = await size();
    await rowMenu(title, "Drill File Format…");
    await p.locator("dialog[open] [role=radio]", { hasText: "Millimeters" }).click();
    await accept();
    await settled();
    const mm = await size();
    await rowMenu(title, "Drill File Format…");
    await p.locator("dialog[open] [role=radio]", { hasText: "Inches" }).click();
    await accept();
    await settled();
    const after = await size();
    await rowMenu(title, "Close File");
    await p.waitForFunction(() => !document.querySelector(".gv-layers").textContent.includes("bare.drl"));
    step("D1 a drill file's numbers", { notOffered: offered === 0, smaller: mm[2] < before[2] / 2, back: Math.abs(after[2] - before[2]) < 1000 }, { before, mm, after });
  });

  await part("E1", async () => {
    await rowMenu("Front copper", "Save as Image…");
    await p.waitForFunction(() => /pixels/.test(document.querySelector("dialog[open]").textContent));
    const says = /([\d,]+) × ([\d,]+) pixels/.exec(await words("dialog[open]"));
    const [d] = await Promise.all([p.waitForEvent("download", { timeout: 120000 }), p.click("dialog[open] .primary-btn")]);
    const png = await readFile(await d.path());
    const [w, h] = [png.readUInt32BE(16), png.readUInt32BE(20)];
    const num = (s) => Number(s.replace(/,/g, ""));
    step("E1 a layer as an image", { png: png.subarray(1, 4).toString() === "PNG", size: w === num(says[1]) && h === num(says[2]), name: /F_Cu.*\.png$/.test(d.suggestedFilename()) }, { says: says?.[0], w, h, name: d.suggestedFilename() });
  });

  await part("E2", async () => {
    await more("Make a Board…");
    const chosen = await p.locator("dialog[open] .gv-choice").allTextContents();
    const [d] = await Promise.all([p.waitForEvent("download", { timeout: 120000 }), p.click("dialog[open] .primary-btn")]);
    const pcb = await readFile(await d.path());
    const text = pcb.toString();
    const form = new FormData();
    form.append("pcb", new Blob([pcb]), "from-gerbers.kicad_pcb");
    form.append("by", "Ann");
    form.append("org", TEST_ORG);
    const r = await fetch(`${base}/api/boards`, { method: "POST", body: form });
    step("E2 a board from the layers", {
      chosen: chosen[2] === "Board outline" && chosen[6] === "Front copper",
      name: d.suggestedFilename() === `${NAME}.kicad_pcb`,
      copper: /\(segment|\(gr_line|\(gr_poly/.test(text) && /\(layer "?In2\.Cu"?\)/.test(text),
      read: r.ok,
    }, { chosen, name: d.suggestedFilename(), status: r.status, answer: (await r.text()).slice(0, 300) });
  });

  await part("B1", async () => {
    const form = new FormData();
    form.append("pcb", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pcb`))]), `${BOARD}.kicad_pcb`);
    form.append("pro", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pro`))]), `${BOARD}.kicad_pro`);
    form.append("title", "Gerbers");
    form.append("org", TEST_ORG);
    const made = await (await fetch(`${base}/api/boards`, { method: "POST", body: form })).json();
    const ctx = await browser.newContext(signedIn({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 }, "Ann"));
    const board = await ctx.newPage();
    board.on("pageerror", (e) => logs.push(`board pageerror: ${e.message}`));
    await board.goto(`${base}/?doc=${made.id}&name=Ann&renderer=${renderer}`);
    await board.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.fabOutputs, null, { timeout: 180000 });
    await board.evaluate(() => window.sharedcopper.collab.fabOutputs.open("gerbers"));
    const offered = await board.isVisible("#fab-look");
    const [tab] = await Promise.all([ctx.waitForEvent("page"), board.click("#fab-look")]);
    watch(tab);
    await tab.waitForFunction(() => window.sharedcopperGerbers?.doc.layers.length > 0 && !document.querySelector(".loading"), null, { timeout: 180000 });
    await settled(tab);
    const shown = await layers(tab);
    await shot("B1", tab);
    const itemsOf = (ref) => tab.evaluate((r) => window.sharedcopperGerbers.doc.lists.components.find((c) => c.name === r)?.items ?? null, ref);
    const parts = await itemsOf("R1");
    // The footprint R1 is deleted, and the files are made anew
    const id = await board.evaluate(async () => {
      const { collab } = window.sharedcopper;
      const r1 = (await collab.list("FOOTPRINT")).find((f) => f.ref === "R1");
      await collab.remove([r1.kiid]);
      await collab.session.settled();
      return r1.kiid;
    });
    await tab.click("#more");
    await tab.locator(".popup-menu [role=menuitem]", { hasText: "Reload From Board" }).click();
    await tab.waitForFunction(() => /files reloaded/i.test(document.querySelector("#status").textContent), null, { timeout: 180000 });
    await settled(tab);
    const after = await layers(tab);
    step("B1 a board's own files", {
      offered,
      layers: shown.some((l) => l.title === "Front copper") && shown.some((l) => /holes/i.test(l.title)) && shown.some((l) => l.title === "Back copper"),
      part: parts > 0,
      deleted: !!id && (await itemsOf("R1")) === null,
      same: after.length === shown.length,
    }, { shown: shown.map((l) => `${l.title} (${l.file})`), parts, id, after: after.length });
    await ctx.close();
  });

  await part("F1", async () => {
    const phone = await open("", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await put(files, phone);
    const wide = () => phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll(".toolbar button:not([hidden]), .gv-layer, .gv-row")].every((e) => { const r = e.getBoundingClientRect(); return !r.width || r.right <= innerWidth + 1; }));
    const canvas = await phone.locator("#canvas").boundingBox();
    const panels = async () => {
      const [layers, inspect, display] = await Promise.all([".gv-layers", "#inspector", "#display"].map((s) => phone.locator(s).first().isVisible()));
      const tab = await phone.locator('.pane-tabs [aria-expanded="true"]').textContent();
      return { layers, inspect, display, tab };
    };
    const first = await panels();
    const fits = await wide();
    await shot("F1", phone);
    await phone.locator(".pane-tabs button", { hasText: "Display" }).click();
    const display = await panels();
    const fitsDisplay = await wide();
    await phone.waitForTimeout(300); // (the tabs' colors fade)
    await shot("F1-display", phone);
    await phone.locator(".pane-tabs button", { hasText: "Layers" }).click();
    const dialogs = {};
    for (const t of ["Compare Two Layers…", "Make a Board…"]) {
      await more(t, phone);
      const b = await phone.locator("dialog[open]").boundingBox();
      dialogs[t] = b.x >= 0 && b.x + b.width <= 390 && b.y >= 0 && b.y + b.height <= 844;
      await shot(`F1-${t.split(" ")[0]}`, phone);
      await phone.locator("dialog[open] button", { hasText: "Cancel" }).click();
    }
    const c = [canvas.x + canvas.width / 2, canvas.y + canvas.height / 2];
    await phone.touchscreen.tap(...c);
    await settled(phone);
    const tapped = (await state(phone)).item;
    const told = await panels();
    const fitsItem = await wide();
    await shot("F1-item", phone);
    const only1 = ({ tab, ...now }, id) => tab.toLowerCase() === id && Object.keys(now).every((k) => now[k] === (k === id));
    step("F1 phone width", { fits, fitsDisplay, fitsItem, layersFirst: only1(first, "layers"), display: only1(display, "display"), told: only1(told, "inspect"), canvas: canvas.height > 260, dialogs: Object.values(dialogs).every(Boolean), tapped: !!tapped }, { canvas, dialogs, first, display, told });
    await phone.context().close();
  });
} finally {
  step("no errors on the pages", { none: !logs.length }, { logs: logs.slice(0, 10) });
  result.ok = result.steps.every((s) => s.ok);
  result.serverLog = serverLog.join("").split("\n").filter((l) => !/assert|schema file|Fork failed/.test(l)).slice(-30);
  await writeFile(join(out, `results-${renderer}.json`), JSON.stringify(result, null, 1));
  await browser.close();
  server.kill("SIGTERM");
}
console.error(result.ok ? "all ok" : "FAILED");
setTimeout(() => process.exit(result.ok ? 0 : 1), 500);
