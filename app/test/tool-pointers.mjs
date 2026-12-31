// SPDX-License-Identifier: AGPL-3.0-or-later
// Tool pointers end to end (app/src/pointers/, plans/tool-pointers.md), on a project (pic_programmer) in Split mode.
// Every check reads the computed `cursor` of the element under the mouse: that is the pointer on screen, whole.
//   P1  On by default: both canvases, each with its own theme's images, fetched once, nothing else in the page.
//   P2  Turned off in the settings popover: the crosshair on both canvases whatever the tool, `move` over a handle.
//   P3  Shift, Ctrl and both with the mouse still: the arrow's badge changes in the key's own task.
//   P4  The board's tools, and back to the arrow with Esc.
//   P5  The board's gestures: selection boxes, a move by M and by the mouse, a handle, a pan.
//   P6  The schematic's tools and gestures.
//   P7  A theme change takes the other images at once.
//   P8  On after a reload; /settings turns it off, live in the open editor; off, a reload fetches no image.
//   P9  A touch-only page isn't offered it (Chromium).
//
//   node tool-pointers.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist>
//                          --demos <kicad demos dir> --out <dir> [--engine chromium|firefox|webkit] [--port 8785]
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { createRequire } from "node:module";
import { TEST_ORG, signedIn, withTestAccount } from "../../server/test/test-org.ts";

const playwright = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const engine = opt("engine", "chromium");
const port = Number(opt("port", "8785"));
const serverPath = opt("server");
const { zipSync } = createRequire(serverPath)("fflate");

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const files = {};
const project = join(opt("demos"), "pic_programmer");
for (const name of await readdir(project, { recursive: true })) {
  const p = join(project, name);
  if (!(await stat(p)).isDirectory()) files[`pic_programmer/${relative(project, p).split("\\").join("/")}`] = await readFile(p);
}
const zipPath = join(out, "pic_programmer.zip");
await writeFile(zipPath, zipSync(files));

const serverLog = [];
const server = spawn(
  process.execPath,
  withTestAccount([serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", join(out, "data")]),
  { stdio: ["ignore", "pipe", "pipe"] },
);
await new Promise((resolve, reject) => {
  const log = (d) => {
    serverLog.push(String(d));
    if (serverLog.join("").includes("listening on")) resolve();
  };
  server.stdout.on("data", log);
  server.stderr.on("data", log);
  server.on("exit", (code) => reject(new Error(`server exited ${code}: ${serverLog.join("")}`)));
  setTimeout(() => reject(new Error(`server did not start: ${serverLog.join("")}`)), 60000);
});

const base = `http://127.0.0.1:${port}`;
const browser = await playwright[engine].launch({ headless: true });
const result = { browser: `${engine} ${browser.version()}`, steps: [] };
const step = (name, checks, more = {}) => {
  const failed = Object.entries(checks).filter(([, v]) => v !== true);
  const ok = !failed.length;
  result.steps.push({ name, ok, failed: failed.map(([k]) => k), checks, ...more });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify({ failed, more }).slice(0, 1500)}`}`);
};

const PROJECT_READY = () => window.sharedcopper?.collab?.display && window.sharedcopper?.project;

try {
  const ctx = await browser.newContext(signedIn({ viewport: { width: 1440, height: 900 } }));
  const uploader = await ctx.newPage();
  await uploader.goto(`${base}/new`);
  await uploader.click(`#into [data-org="${TEST_ORG}"]`);
  await uploader.setInputFiles("#files", zipPath);
  await Promise.all([uploader.waitForURL((u) => u.pathname.startsWith(`/${TEST_ORG}/`), { timeout: 120000 }), uploader.click("#submit")]);
  const url = `${base}${new URL(uploader.url()).pathname}?renderer=cairo`;
  await uploader.close();

  const page = await ctx.newPage();
  const errors = [];
  const fetched = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => /tool-pointers/.test(r.url()) && fetched.push(r.url()));
  await page.goto(url);
  await page.waitForFunction(PROJECT_READY, null, { timeout: 120000 });
  await page.click('#view-switch button[data-mode="split"]');
  await page.evaluate(async () => {
    const { collab, project } = window.sharedcopper;
    await Promise.all([collab.view.fit(), project.pane.view.fit()]);
  });
  await page.waitForTimeout(500);

  const boxes = async () => ({ board: await page.locator("#stage").boundingBox(), sch: await page.locator("#sch-canvas").boundingBox() });
  const { board, sch } = await boxes();
  /** An empty corner of each canvas (the board's above the tools' notes), and the board's middle. */
  const BOARD = { x: board.x + 30, y: board.y + board.height - 110 };
  const SCH = { x: sch.x + 30, y: sch.y + sch.height - 30 };
  /** Ctrl, or Cmd where the page takes the browser for a Mac's (Playwright's WebKit says so everywhere). */
  const CTRL = (await page.evaluate(() => /mac/i.test(navigator.platform + navigator.userAgent))) ? "Meta" : "Control";
  let mouse = BOARD;
  const to = async (p, steps = 3) => {
    mouse = p;
    await page.mouse.move(p.x, p.y, { steps });
  };
  /** What is on screen at the mouse: the computed cursor, and the name the page gives it. */
  const seen = () =>
    page.evaluate(({ x, y }) => {
      const el = document.elementFromPoint(x, y);
      const css = getComputedStyle(el).cursor;
      const { collab, project } = window.sharedcopper;
      const host = el.closest("#stage, #sch-canvas");
      const name = host?.id === "stage" ? collab.toolPointer.shown : host ? project.pane.pointer.shown : undefined;
      const drawn = /^(-webkit-)?image-set\(/.test(css);
      return { name, drawn, hotspot: drawn ? (/\) (\d+) (\d+), [a-z]+$/.exec(css)?.slice(1).join(",") ?? css.slice(-40)) : null, css: drawn ? css : css.slice(0, 60) };
    }, mouse);
  /** The pointer of the canvas in @a host whatever is over it now (a tool's hint or dialog). */
  const canvasIs = async (host, name) => {
    let shown, css;
    for (let i = 0; i < 25; i++) {
      [shown, css] = await page.evaluate((h) => {
        const { collab, project } = window.sharedcopper;
        return [(h === "#stage" ? collab.toolPointer : project.pane.pointer).shown, getComputedStyle(document.querySelector(`${h} .board-canvas`)).cursor];
      }, host);
      if (shown === name && css.includes("image-set(")) return true;
      await page.waitForTimeout(100);
    }
    return shown;
  };
  const boardIs = (name) => canvasIs("#stage", name);
  const schIs = (name) => canvasIs("#sch-canvas", name);
  /** Wait until the pointer is @a name (the core answers some keys), and check that it is drawn. */
  const is = async (name) => {
    let s;
    for (let i = 0; i < 25; i++) {
      s = await seen();
      if (s.name === name) break;
      await page.waitForTimeout(100);
    }
    const right = name === "grabbing" ? s.css === "grabbing" : s.drawn && s.hotspot === (ARROWS.includes(name) ? "4,3" : "11,11");
    return (s.name === name && right) || { wanted: name, got: s.name, hotspot: s.hotspot, css: s.css.slice(0, 80) };
  };
  const ARROWS = ["select", "add", "remove", "toggle", "move"];
  const cursorNow = async () => (await seen()).css;

  /** The board's outline: a segment with handles, and where they are on screen. */
  const selectSegment = async () => {
    await page.evaluate(async () => {
      const { collab } = window.sharedcopper;
      const { client } = window.sharedcopper;
      const { items } = await client.request("sharedcopper.select.v1.Candidates", { x: 100e6, y: 40.64e6 });
      await collab.tool.select([items.find((i) => i.class === "PCB_SHAPE").uuid]);
      await collab.pointEditor.idle();
    });
    await page.waitForFunction(() => window.sharedcopper.collab.pointEditor.state.active, null, { timeout: 15000 });
    return page.evaluate(() => {
      const { collab } = window.sharedcopper;
      const c = collab.view.worldToCss(...collab.pointEditor.state.points[0]);
      const r = document.getElementById("stage").getBoundingClientRect();
      return { x: r.left + c.x, y: r.top + c.y };
    });
  };
  /** A footprint's place on screen. */
  const footprintAt = () =>
    page.evaluate(async () => {
      const { collab } = window.sharedcopper;
      const info = await collab.footprintInfo("U1");
      const c = collab.view.worldToCss(info.x, info.y);
      const r = document.getElementById("stage").getBoundingClientRect();
      return { x: r.left + c.x, y: r.top + c.y };
    });

  // P1
  {
    await to(BOARD);
    const onBoard = await is("select");
    const boardCss = await cursorNow();
    await to(SCH);
    const onSch = await is("select");
    step("P1 on by default: both canvases show the drawn arrow, each its theme's", {
      on: await page.evaluate(() => window.sharedcopper.themes.current.toolPointers === true),
      onBoard, onSch,
      themes: boardCss !== (await cursorNow()),
      fetchedOnce: fetched.length === 1,
    });
  }

  // P2
  {
    const nodes = () => page.evaluate(() => [...document.querySelectorAll("#stages *:not(.drc-badge)")].map((e) => `${e.localName}.${e.getAttribute("class") ?? e.id}`));
    const more = (was, now) => now.filter((n) => now.filter((x) => x === n).length > was.filter((x) => x === n).length);
    const flip = async () => {
      await page.click("#settings-btn");
      const sw = page.locator("#settings-popover").getByRole("switch", { name: "Tool pointers" });
      const was = await sw.getAttribute("aria-checked");
      await sw.click();
      await page.screenshot({ path: join(out, `p2-setting-${was}.png`) });
      await page.keyboard.press("Escape");
      return was;
    };
    const before = await nodes();
    const wasOn = (await flip()) === "true";
    await to(BOARD);
    const select = await cursorNow();
    await page.keyboard.down("Shift");
    const shift = await cursorNow();
    await page.keyboard.up("Shift");
    await page.click("#tool-route");
    await to(BOARD);
    const route = await cursorNow();
    await page.keyboard.press("Escape");
    await to(SCH);
    const schematic = await cursorNow();
    const handle = await selectSegment();
    await to(handle);
    await page.waitForFunction(() => window.sharedcopper.collab.pointEditor.hovered, null, { timeout: 10000 });
    const onHandle = await cursorNow();
    await to(BOARD);
    await page.waitForFunction(() => !window.sharedcopper.collab.pointEditor.hovered, null, { timeout: 10000 });
    const after = await cursorNow();
    await page.evaluate(() => window.sharedcopper.collab.tool.select([]));
    const off = await nodes();
    const wasOff = (await flip()) === "false";
    await to(BOARD);
    const added = [...more(before, off), ...more(before, await nodes())];
    step("P2 off in the popover: the system's pointers; on again: the drawn ones, and none of the page's own", {
      wasOn, wasOff,
      crosshair: [select, shift, route, schematic, after].every((c) => c === "crosshair"),
      handle: onHandle === "move",
      onAgain: await is("select"),
      nothingAdded: !added.length,
      fetchedOnce: fetched.length === 1,
    }, { select, shift, route, schematic, onHandle, after, added });
  }

  // P3: read straight after each key, with no mouse move and no waiting
  for (const [where, at] of [["board", BOARD], ["schematic", SCH]]) {
    await to(at);
    const got = [];
    const key = async (action, k) => {
      await page.keyboard[action](k);
      got.push((await seen()).name);
    };
    await key("down", "Shift");
    await key("down", CTRL);
    await key("up", "Shift");
    await key("up", CTRL);
    await key("down", "Shift");
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    got.push((await seen()).name);
    await page.keyboard.up("Shift");
    step(`P3 the keys change the arrow at once with the mouse still (${where})`, { got: got.join() === "add,remove,toggle,select,add,select" }, { got });
  }

  // P4
  {
    const checks = {};
    await to(BOARD);
    for (const [button, name] of [["route", "route"], ["zone", "zone"]]) {
      await page.click(`#tool-${button}`);
      await to(BOARD);
      checks[button] = await is(name);
      await page.keyboard.press("Escape");
      checks[`${button} esc`] = await is("select");
    }
    for (const [tool, name] of [["line", "draw"], ["polygon", "draw"], ["text", "text"], ["textBox", "text"], ["alignedDimension", "measure"], ["via", "cross"], ["point", "cross"]]) {
      // (no `at`: as from the Draw menu, nothing is begun)
      await page.evaluate((t) => window.sharedcopper.collab.startDrawing(t), tool);
      checks[tool] = await boardIs(name);
      await page.keyboard.press("Escape");
      await page.evaluate(() => window.sharedcopper.collab.setTool("select"));
      checks[`${tool} end`] = await boardIs("select");
      // (the core ends the tool before the next one starts)
      await page.waitForFunction(() => !window.sharedcopper.collab.drawing.state.tool, null, { timeout: 10000 });
      await page.waitForTimeout(200);
    }
    await to(BOARD);
    await page.keyboard.press(`${CTRL}+Shift+M`);
    checks.measure = await is("measure");
    await page.evaluate(() => window.sharedcopper.collab.setTool("select"));
    // With the tool's own key (the keys go to the canvas last clicked)
    await page.mouse.click(BOARD.x, BOARD.y);
    await page.keyboard.press("x");
    checks["x routes"] = await is("route");
    // (it began a track under the pointer: Esc drops that, then leaves the tool)
    await page.waitForTimeout(300);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    await page.keyboard.press("Escape");
    checks.end = await is("select");
    step("P4 the board's tools", checks);
  }

  // P5
  {
    const checks = {};
    await to(BOARD);
    await page.keyboard.down("Shift");
    await page.mouse.down();
    await to({ x: BOARD.x + 40, y: BOARD.y - 20 });
    checks["Shift box"] = await is("add");
    await page.keyboard.up("Shift");
    checks["keeps its start's"] = await is("add");
    await page.mouse.up();
    checks["box over"] = await is("select");
    await page.mouse.down({ button: "middle" });
    await to({ x: BOARD.x + 60, y: BOARD.y - 40 });
    checks.pan = await is("grabbing");
    await page.mouse.up({ button: "middle" });
    checks["pan over"] = await is("select");
    await to(await footprintAt());
    await page.keyboard.press("m");
    checks["M"] = await is("move");
    await to({ x: mouse.x + 30, y: mouse.y });
    checks["M, on its way"] = await is("move");
    await page.keyboard.press("Escape");
    checks["M, Esc"] = await is("select");
    // (a drag moves what is selected)
    await to(await footprintAt());
    await page.mouse.click(mouse.x, mouse.y);
    await page.waitForFunction(() => window.sharedcopper.collab.tool.selection.length, null, { timeout: 10000 });
    await page.mouse.down();
    await to({ x: mouse.x + 40, y: mouse.y + 10 }, 6);
    checks.drag = await is("move");
    await page.mouse.up();
    checks["drag over"] = await is("select");
    await page.keyboard.press(`${CTRL}+z`);
    await page.evaluate(() => window.sharedcopper.collab.tool.select([]));
    await to(await selectSegment());
    checks.handle = await is("move");
    await to(BOARD);
    checks["off the handle"] = await is("select");
    await page.evaluate(() => window.sharedcopper.collab.tool.select([]));
    step("P5 the board's gestures", checks);
  }

  // P6
  {
    const checks = {};
    await to(SCH);
    await page.mouse.click(SCH.x, SCH.y);
    for (const [key, name] of [["w", "wire"], ["b", "bus"], ["i", "draw"], ["q", "cross"]]) {
      await page.keyboard.press(key);
      checks[key] = await schIs(name);
      // (Esc ends the line these keys began under the pointer, then the tool)
      for (let i = 0; i < 3 && (await page.evaluate(() => window.sharedcopper.project.pane.pointer.shown)) !== "select"; i++) {
        await page.keyboard.press("Escape");
        await page.waitForTimeout(200);
      }
      checks[`${key} esc`] = await schIs("select");
    }
    await page.keyboard.down(CTRL);
    await page.mouse.down();
    await to({ x: SCH.x + 40, y: SCH.y - 20 });
    checks["Ctrl box"] = await is("add");
    await page.mouse.up();
    checks["box over, Ctrl held"] = await is("toggle");
    await page.keyboard.up(CTRL);
    await page.mouse.down({ button: "middle" });
    await to({ x: SCH.x + 60, y: SCH.y - 40 });
    checks.pan = await is("grabbing");
    await page.mouse.up({ button: "middle" });
    // Over nothing M does nothing, and says nothing; over a symbol it takes it up
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    await page.keyboard.press("m");
    await page.waitForTimeout(300);
    checks["M over nothing"] = await is("select");
    const symbol = await page.evaluate(async () => {
      const { project } = window.sharedcopper;
      const r = document.getElementById("sch-canvas").getBoundingClientRect();
      for (const it of await project.items()) {
        const c = it.class === "SCH_SYMBOL" && project.pane.view.worldToCss(it.bbox[0] + it.bbox[2] / 2, it.bbox[1] + it.bbox[3] / 2);
        if (c && c.x > 40 && c.y > 40 && c.x < r.width - 80 && c.y < r.height - 40 && (await project.pane.hitTest(c))?.symbol?.uuid === it.kiid) return { x: r.left + c.x, y: r.top + c.y };
      }
      return null;
    });
    await to(symbol);
    await page.keyboard.press("m");
    checks["M over a symbol"] = await is("move");
    await page.keyboard.press("Escape");
    checks["M, Esc"] = await is("select");
    await page.mouse.click(symbol.x, symbol.y);
    await page.waitForFunction(() => window.sharedcopper.project.tools.selection.length, null, { timeout: 10000 });
    await page.mouse.down();
    await to({ x: symbol.x + 40, y: symbol.y + 10 }, 6);
    checks.drag = await is("move");
    await page.mouse.up();
    checks["drag over"] = await is("select");
    await page.keyboard.press(`${CTRL}+z`);
    step("P6 the schematic's tools and gestures", checks, { symbol });
  }

  // P7
  {
    await to(BOARD);
    await is("select");
    const dark = await cursorNow();
    await page.evaluate(() => void window.sharedcopper.themes.set({ pcb: "light" }));
    const light = await cursorNow();
    await page.evaluate(() => void window.sharedcopper.themes.set({ pcb: "dark" }));
    step("P7 a theme change takes the other images at once", { changed: light !== dark, back: (await cursorNow()) === dark });
  }

  // P8
  {
    await page.waitForTimeout(500);
    await page.reload();
    await page.waitForFunction(PROJECT_READY, null, { timeout: 120000 });
    await to(BOARD);
    const reloaded = await is("select");
    const settings = await ctx.newPage();
    await settings.goto(`${base}/settings`);
    const sw = settings.getByRole("switch", { name: /^Tool pointers/ });
    await sw.waitFor({ timeout: 30000 });
    const on = (await sw.getAttribute("aria-checked")) === "true";
    await sw.scrollIntoViewIfNeeded();
    await settings.screenshot({ path: join(out, "p8-settings.png") });
    // The other appearance switch leaves it alone
    const sync = settings.getByRole("switch", { name: "Sync both editors to system light/dark mode" });
    await sync.click();
    await sync.click();
    const kept = (await sw.getAttribute("aria-checked")) === "true";
    await sw.click();
    await settings.waitForTimeout(500);
    await settings.close();
    const off = await cursorNow();
    const before = fetched.length;
    await page.reload();
    await page.waitForFunction(PROJECT_READY, null, { timeout: 120000 });
    await to(BOARD);
    step("P8 on after a reload; turned off in /settings, live in the open editor, and kept over a reload that fetches none", {
      reloaded, on, kept,
      off: off === "crosshair",
      still: (await cursorNow()) === "crosshair",
      notFetched: fetched.length === before,
    }, { off });
  }

  // P9
  if (engine === "chromium") {
    const phone = await browser.newContext(signedIn({ viewport: { width: 1000, height: 800 }, hasTouch: true, isMobile: true }));
    const p = await phone.newPage();
    await p.goto(`${base}/settings`);
    await p.getByRole("switch", { name: "Sync both editors to system light/dark mode" }).waitFor({ timeout: 30000 });
    step("P9 not offered with touch alone", { hidden: (await p.getByRole("switch", { name: /^Tool pointers/ }).count()) === 0 });
    await phone.close();
  }

  // P10 (P8 left the page without tool pointers)
  {
    const lines = (stage) =>
      page.evaluate((s) => {
        const el = document.querySelector(`${s} .crosshair`);
        if (!el || el.hidden) return null;
        const [a, b] = [...el.children].map((i) => i.getBoundingClientRect());
        const at = el.getBoundingClientRect();
        return { style: el.dataset.style, theme: el.dataset.theme, x: at.left, y: at.top, wide: a.width > innerWidth, tall: b.height > innerHeight, thin: a.height };
      }, stage);
    const choose = async (name) => {
      await page.click("#settings-btn");
      await page.locator("#settings-popover").getByRole("radiogroup", { name: "Crosshair" }).getByRole("radio", { name, exact: true }).click();
      await page.keyboard.press("Escape");
    };
    const near = (l, at) => !!l && Math.abs(l.x - at.x) <= 1 && Math.abs(l.y - at.y) <= 1 && l.wide && l.tall;
    await to(BOARD);
    const none = await page.evaluate(() => document.querySelectorAll(".crosshair").length);
    await choose("Full");
    await to(BOARD);
    const board = await lines("#stage");
    await page.screenshot({ path: join(out, "p10-full.png") });
    const under = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y).className, BOARD);
    await to(SCH);
    const sch = await lines("#sch-stage");
    const left = await lines("#stage");
    await choose("45°");
    await to(BOARD);
    const diagonal = await lines("#stage");
    await page.screenshot({ path: join(out, "p10-diagonal.png") });
    await page.hover("#settings-btn");
    const outside = await lines("#stage");
    await choose("Off");
    await to(BOARD);
    step("P10 a crosshair: through the pointer and across the canvas, on the board and on the schematic, or diagonal", {
      none: none === 0,
      board: near(board, BOARD) && board.thin === 1 && board.theme === "dark",
      clickable: under === "board-canvas",
      sch: near(sch, SCH) && sch.theme === "light",
      left: left === null,
      diagonal: near(diagonal, BOARD) && diagonal.style === "diagonal" && diagonal.thin > 100,
      outside: outside === null,
      off: (await lines("#stage")) === null,
    }, { board, sch, diagonal, under });
  }

  step("no page errors", { none: errors.length === 0 }, { errors });
  await ctx.close();
} catch (e) {
  for (const [i, p] of browser.contexts()[0].pages().entries()) await p.screenshot({ path: join(out, `exception-${i}.png`) }).catch(() => {});
  step("exception", { none: false }, { error: String(e?.stack ?? e) });
}

result.ok = result.steps.every((s) => s.ok);
await writeFile(join(out, `results-${engine}.json`), JSON.stringify(result, null, 2));
await writeFile(join(out, `server-${engine}.log`), serverLog.join(""));
await browser.close();
server.kill();
console.error(`tool pointers test (${result.browser}): ${result.ok ? "all steps passed" : "FAILED"}`);
process.exit(result.ok ? 0 : 1);
