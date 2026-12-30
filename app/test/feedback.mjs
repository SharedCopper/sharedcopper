// SPDX-License-Identifier: AGPL-3.0-or-later
// Send feedback (plans/app-feedback.md; app/src/feedback/, server/src/feedback.ts): the server with a data dir,
// PUBLIC_URL, and FEEDBACK_UPSTREAM_URL pointing at a mock receiver in this process; headless Chromium contexts.
//   F1  signed out: no Feedback button; signed in: one in the header
//   F2  the home page: kind chips, the message, details (each shows what it sends; one turned off), pointing at the
//       header's Guide link (the click doesn't navigate), a screenshot with a black-out box, sent: the stored
//       screenshot is black under the box and not elsewhere
//   F3  a board's page: the toolbar's button, the live session and file details, pointing at a pad on the canvas
//       (the editor's hit-test), a screenshot whose canvas part has the board in it (the renderer's read-back),
//       the file, and a copy for the developers with the sender's email: the mock receiver gets it
//   F4  /admin/feedback: a server admin's list and detail (opening marks it read; status; the screenshot loads; a
//       board pick links to the board); a non-admin gets Not found; the admin's account menu links it
//   F5  a board pick's link opens the board zoomed to the item
//   F6  the dialog and the admin page: no title= tooltips, native selects, radios or checkboxes
//
//   node feedback.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --board <pcb> --out <dir>
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { createRequire } from "node:module";
import { TEST_ORG, signedIn, testAccount, withTestAccount } from "../../server/test/test-org.ts";
import { passed } from "./step-passed.mjs";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const board = opt("board");
const port = Number(opt("port", "8791"));
await mkdir(out, { recursive: true });
const dataDir = join(out, "data");
await mkdir(dataDir, { recursive: true });

// The developers' receiver, as sharedcopper.com's POST /api/app-feedback answers (plans/app-feedback.md)
const received = [];
const receiver = createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const form = await new Request("http://r/", { method: "POST", headers: { "content-type": req.headers["content-type"] }, body: Buffer.concat(chunks) }).formData();
  const files = {};
  for (const [k, v] of form.entries()) if (typeof v !== "string") files[k] = { name: v.name, type: v.type, size: v.size };
  received.push({ path: req.url, feedback: JSON.parse(form.get("feedback")), files });
  res.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify({ id: `r-${received.length}` }));
});
await new Promise((r) => receiver.listen(0, "127.0.0.1", r));
const receiverUrl = `http://127.0.0.1:${receiver.address().port}/api/app-feedback`;

const base = `http://localhost:${port}`;
const server = spawn(
  process.execPath,
  withTestAccount([opt("server"), "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", dataDir]),
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PUBLIC_URL: base, FEEDBACK_UPSTREAM_URL: receiverUrl } },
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

// A server admin made by admin.ts (Test, the first account, is one too; Bob, made later, isn't)
const root = testAccount(dataDir, { login: "root", name: "Root", admin: true });
const contextAs = (cookie, options = {}) => ({
  ...options,
  storageState: {
    cookies: cookie.split(/;\s*/).map((c) => {
      const eq = c.indexOf("=");
      return { name: c.slice(0, eq), value: c.slice(eq + 1), domain: "localhost", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" };
    }),
    origins: [],
  },
});
const asRoot = (path, init = {}) => fetch(`${base}${path}`, { ...init, headers: { cookie: root.cookie, ...(init.headers ?? {}) } });

const result = { steps: [], screenshots: [] };
const browser = await chromium.launch({ headless: true, args: ["--enable-unsafe-webgpu"] });
result.browser = `chromium ${browser.version()}`;
let failed = 0;
const step = (s) => {
  const ok = passed(s);
  if (!ok) failed++;
  result.steps.push({ ...s, ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${s.name}${ok ? "" : " " + JSON.stringify(s).slice(0, 1500)}`);
};
const logs = [];
const watch = (page, who) => {
  page.on("console", (m) => (m.type() === "error" || m.type() === "warning") && logs.push(`${who} ${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => logs.push(`${who} pageerror: ${e.message}`));
};
const shot = async (page, name) => {
  const file = join(out, `${name}.png`);
  await page.screenshot({ path: file });
  result.screenshots.push(file);
};

/** In @a page: decode screenshot @a url and give the colour at fractions (fx, fy) and how many distinct colours a box has. */
const imageProbe = (page, url, points, box) =>
  page.evaluate(
    async ({ url, points, box }) => {
      const blob = await (await fetch(url)).blob();
      const bmp = await createImageBitmap(blob);
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const ctx = c.getContext("2d");
      ctx.drawImage(bmp, 0, 0);
      const px = (fx, fy) => [...ctx.getImageData(Math.floor(fx * bmp.width), Math.floor(fy * bmp.height), 1, 1).data];
      let colours = 0;
      if (box) {
        const x = Math.floor(box.x * bmp.width), y = Math.floor(box.y * bmp.height);
        const w = Math.max(1, Math.floor(box.w * bmp.width)), h = Math.max(1, Math.floor(box.h * bmp.height));
        const d = ctx.getImageData(x, y, w, h).data;
        const seen = new Set();
        for (let i = 0; i < d.length; i += 4 * 7) seen.add((d[i] >> 3) * 1024 + (d[i + 1] >> 3) * 32 + (d[i + 2] >> 3));
        colours = seen.size;
      }
      return { width: bmp.width, height: bmp.height, type: blob.type, at: points.map(([fx, fy]) => px(fx, fy)), colours };
    },
    { url, points, box },
  );

/** The dialog's controls that the house rules forbid, and title= anywhere under @a sel. */
const forbidden = (page, sel) =>
  page.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (!root) return { missing: sel };
    return {
      titles: [...root.querySelectorAll("[title]")].map((e) => e.outerHTML.slice(0, 80)),
      native: [...root.querySelectorAll("select, input[type=radio], input[type=checkbox], input[type=password]")].map((e) => e.outerHTML.slice(0, 80)),
    };
  }, sel);

/** Draw a box on the mark-up canvas from (fx0, fy0) to (fx1, fy1), as fractions of it. */
async function drag(page, fx0, fy0, fx1, fy1) {
  const r = await page.locator(".fb-annotate-canvas").boundingBox();
  await page.mouse.move(r.x + fx0 * r.width, r.y + fy0 * r.height);
  await page.mouse.down();
  await page.mouse.move(r.x + ((fx0 + fx1) / 2) * r.width, r.y + ((fy0 + fy1) / 2) * r.height, { steps: 4 });
  await page.mouse.move(r.x + fx1 * r.width, r.y + fy1 * r.height, { steps: 4 });
  await page.mouse.up();
}

const detail = async (id) => (await asRoot(`/api/admin/feedback/${id}`)).json();

try {
  // A board in Test's org
  const form = new FormData();
  form.set("pcb", new Blob([await readFile(board)]), "feedback-demo.kicad_pcb");
  form.set("org", TEST_ORG);
  form.set("title", "Feedback demo");
  const up = await fetch(`${base}/api/boards`, { method: "POST", body: form });
  const { id: boardId, url: boardUrl } = await up.json();
  step({ name: "setup: a board", ok: up.status === 201 && !!boardUrl, status: up.status, boardUrl });

  // ---- F1
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const p = await ctx.newPage();
    watch(p, "signed-out");
    await p.goto(`${base}/`);
    await p.waitForSelector("header .account");
    const outButton = await p.locator("#feedback-btn").count();
    await ctx.close();
    step({ name: "F1 signed out: no Feedback button", ok: outButton === 0, outButton });
  }

  const ctx = await browser.newContext(signedIn({ viewport: { width: 1280, height: 860 } }));
  const page = await ctx.newPage();
  watch(page, "test");
  let homeId = "";
  // ---- F1, F2: the home page
  {
    await page.goto(`${base}/`);
    await page.waitForSelector("#feedback-btn");
    await page.click("#feedback-btn");
    await page.waitForSelector("#feedback-dialog[open]");
    await page.locator("#fb-kind [role=radio]", { hasText: "Idea" }).click();
    await page.fill("#fb-text", "The guide link could say what's in it.\nSecond line.");
    const s = await page.evaluate(() => ({
      kinds: [...document.querySelectorAll("#fb-kind [role=radio]")].map((b) => b.textContent),
      checked: document.querySelector("#fb-kind [aria-checked=true]")?.textContent,
      switches: [...document.querySelectorAll("#feedback-dialog [role=switch]")].map((b) => [b.id, b.getAttribute("aria-checked")]),
      counter: document.querySelector(".fb-counter")?.textContent,
      note: document.querySelector(".fb-note")?.textContent,
      replyHidden: !document.querySelector("#fb-reply")?.checkVisibility(),
    }));
    await page.locator("#fb-detail-app ~ *").first().waitFor({ state: "attached" });
    await page.locator(".fb-detail", { has: page.locator("#fb-detail-app") }).locator(".fb-link").click();
    const appJson = await page.textContent("#fb-show-app");
    await page.click("#fb-detail-browser");
    await shot(page, "f2-dialog");
    step({
      name: "F2 the dialog: kinds, message, details with what each sends, the upstream switch",
      ok:
        s.kinds.join() === "Bug,Idea,Question,Other" &&
        s.checked === "Idea" &&
        JSON.stringify(s.switches.map(([id]) => id)) === JSON.stringify(["fb-detail-app", "fb-detail-browser", "fb-detail-graphics", "fb-detail-errors", "fb-upstream", "fb-reply"]) &&
        s.switches.slice(0, 4).every(([, on]) => on === "true") &&
        s.switches[4][1] === "false" &&
        s.replyHidden &&
        JSON.parse(appJson).page === "/" &&
        /^[\d,]+ \/ 5,000 characters$/.test(s.counter),
      ...s,
      appJson,
    });

    // Point at the header's Guide link: picked, not followed
    await page.click("#fb-point");
    await page.waitForSelector(".fb-pick-banner");
    await page.click('.top-nav a[data-section="docs"]');
    await page.waitForFunction(() => document.querySelector(".fb-pick-status")?.textContent === "1 of 10 picked");
    await shot(page, "f2-picking");
    await page.click("#fb-pick-done");
    await page.waitForSelector("#feedback-dialog[open] .fb-chip");
    const pick = await page.evaluate(() => ({ chips: [...document.querySelectorAll(".fb-chip")].map((c) => c.textContent), path: location.pathname, banner: !!document.querySelector(".fb-pick-banner") }));
    step({ name: "F2 point at the Guide link: a chip, no navigation", ok: pick.chips.length === 1 && /link “Guide”/.test(pick.chips[0]) && pick.path === "/" && !pick.banner, ...pick });

    // A screenshot with a black-out box over its top left
    await page.click("#fb-add-shot");
    await page.waitForSelector(".fb-annotate[open]", { timeout: 30000 });
    await page.locator("#fb-annotate-mode [role=radio]", { hasText: "Black out" }).click();
    await drag(page, 0.05, 0.05, 0.3, 0.3);
    await page.waitForFunction(() => document.querySelector(".fb-annotate-count")?.textContent === "0 highlighted, 1 blacked out");
    await shot(page, "f2-markup");
    await page.click("#fb-annotate-done");
    await page.waitForSelector("#feedback-dialog[open] .fb-shot img");
    await page.click("#fb-send");
    await page.waitForSelector("#fb-thanks-id");
    homeId = await page.textContent("#fb-thanks-id");
    await shot(page, "f2-thanks");
    await page.click("#fb-thanks-close");
    const d = await detail(homeId);
    const img = await imageProbe(page, `${base}/api/admin/feedback/${homeId}/screenshot/0`, [[0.15, 0.15], [0.17, 0.25]], { x: 0.35, y: 0, w: 0.65, h: 0.4 }).catch((e) => ({ error: String(e) }));
    step({
      name: "F2 sent: kind, text, the pick, details without the browser, the screenshot black under its box",
      ok:
        d.kind === "idea" &&
        d.text.startsWith("The guide link") &&
        d.pickList[0]?.kind === "ui" &&
        d.pickList[0].name === "Guide" &&
        d.pickList[0].role === "link" &&
        !("browser" in d.metadata) &&
        "app" in d.metadata &&
        Array.isArray(d.metadata.errors) &&
        d.screenshots === 1 &&
        d.upstream === "none" &&
        img.width > 1000 &&
        img.at?.every(([r, g, b]) => r === 0 && g === 0 && b === 0) &&
        img.colours > 3,
      detail: { ...d, metadata: Object.keys(d.metadata) },
      img,
    });
  }

  // ---- F3: a board's page
  let boardFeedback = "";
  {
    await page.goto(`${base}${boardUrl}`);
    await page.waitForFunction(() => window.sharedcopper?.collab?.display, null, { timeout: 120000 });
    await page.waitForSelector("#feedback-btn:not([hidden])");
    await page.waitForTimeout(500);
    await page.click("#feedback-btn");
    await page.waitForSelector("#feedback-dialog[open]");
    await page.fill("#fb-text", "This pad's clearance looks wrong.");
    const switches = await page.evaluate(() => [...document.querySelectorAll("#feedback-dialog [role=switch]")].map((b) => [b.id, b.getAttribute("aria-checked")]));
    await page.click("#fb-detail-file");
    await page.click("#fb-upstream");
    await page.click("#fb-reply");
    step({
      name: "F3 the board's dialog: live session and file details (the file off)",
      ok: switches.some(([id, on]) => id === "fb-detail-collab" && on === "true") && switches.some(([id, on]) => id === "fb-detail-file" && on === "false"),
      switches,
    });

    // A pad on the canvas, through the editor's hit-test
    const target = await page.evaluate(async () => {
      const api = window.sharedcopper.collab;
      const c = document.querySelector("#stage canvas.board-canvas").getBoundingClientRect();
      for (const pad of await api.list("PAD", 400)) {
        const q = api.toClient(pad.x, pad.y);
        if (q && q.x > c.left + 40 && q.x < c.right - 40 && q.y > c.top + 40 && q.y < c.bottom - 40) return { x: q.x, y: q.y, kiid: pad.kiid, canvas: { x: c.left, y: c.top, w: c.width, h: c.height } };
      }
      return null;
    });
    await page.click("#fb-point");
    await page.waitForSelector(".fb-pick-banner");
    await page.mouse.move(target.x, target.y);
    await page.waitForFunction(() => !document.querySelector(".fb-pick-outline")?.hidden, null, { timeout: 10000 }).catch(() => {});
    await shot(page, "f3-picking");
    await page.mouse.click(target.x, target.y);
    await page.waitForFunction(() => document.querySelector(".fb-pick-status")?.textContent === "1 of 10 picked", null, { timeout: 10000 });
    await page.keyboard.press("Escape");
    await page.waitForSelector("#feedback-dialog[open] .fb-chip");
    const chip = await page.textContent(".fb-chip");

    await page.click("#fb-add-shot");
    await page.waitForSelector(".fb-annotate[open]", { timeout: 30000 });
    await page.click("#fb-annotate-done");
    await page.waitForSelector("#feedback-dialog[open] .fb-shot img");
    await page.click("#fb-send");
    await page.waitForSelector("#fb-thanks-id", { timeout: 60000 });
    boardFeedback = await page.textContent("#fb-thanks-id");
    await page.click("#fb-thanks-close");
    const d = await detail(boardFeedback);
    const vw = 1280, vh = 860;
    const cv = target.canvas;
    const img = await imageProbe(page, `${base}/api/admin/feedback/${boardFeedback}/screenshot/0`, [], { x: (cv.x + 20) / vw, y: (cv.y + 20) / vh, w: (cv.w - 40) / vw, h: (cv.h - 40) / vh }).catch((e) => ({ error: String(e) }));
    const p0 = d.pickList[0];
    step({
      name: "F3 sent: the pad (board pick), the session, the renderer, the file, a screenshot with the board in it",
      ok:
        p0?.kind === "board" &&
        p0.doc === boardId &&
        p0.bboxMm?.length === 4 &&
        typeof p0.uuid === "string" &&
        d.metadata.collab?.board?.connected === true &&
        !!d.metadata.graphics?.board?.renderer &&
        d.file?.name.endsWith(".kicad_pcb") &&
        d.file.size > 1000 &&
        d.screenshots === 1 &&
        img.colours > 6,
      chip,
      pick: p0,
      collab: d.metadata.collab?.board,
      graphics: d.metadata.graphics,
      file: d.file,
      img,
    });

    // The copy for the developers
    const start = Date.now();
    while (!received.some((r) => r.feedback.id === boardFeedback) && Date.now() - start < 20000) await new Promise((r) => setTimeout(r, 250));
    const copy = received.find((r) => r.feedback.id === boardFeedback);
    const after = await detail(boardFeedback);
    step({
      name: "F3 the copy reached the developers' receiver, with the email, screenshot and file; the home one didn't go",
      ok:
        !!copy &&
        copy.feedback.instance === base &&
        copy.feedback.kind === "bug" &&
        copy.feedback.text === "This pad's clearance looks wrong." &&
        copy.feedback.email === "test@example.com" &&
        copy.feedback.picks?.[0]?.kind === "board" &&
        copy.files["screenshot-0"]?.size > 0 &&
        copy.files.file?.name?.endsWith(".kicad_pcb") &&
        !received.some((r) => r.feedback.id === homeId) &&
        after.upstream === "sent" &&
        after.upstreamId === `r-${received.indexOf(copy) + 1}`,
      copy: copy && { ...copy, feedback: { ...copy.feedback, metadata: Object.keys(copy.feedback.metadata ?? {}) } },
      upstream: { state: after.upstream, id: after.upstreamId, error: after.upstreamError },
    });
  }

  // ---- F4: the admins' page
  let focusHref = "";
  {
    // (Test is the server's first account, so its admin: Bob, an editor of "test", is not one)
    const bctx = await browser.newContext(signedIn({ viewport: { width: 1280, height: 900 } }, "Bob"));
    const bp = await bctx.newPage();
    await bp.goto(`${base}/admin/feedback`);
    await bp.waitForSelector("main h1");
    const not = await bp.textContent("main h1");
    const bobMenu = await bp.evaluate(() => [...document.querySelectorAll("#account-menu a")].map((a) => a.textContent));
    await bctx.close();
    const actx = await browser.newContext(contextAs(root.cookie, { viewport: { width: 1280, height: 900 } }));
    const ap = await actx.newPage();
    watch(ap, "root");
    await ap.goto(`${base}/`);
    await ap.click("#account-button");
    const menuLink = await ap.locator("#account-menu a", { hasText: "Feedback received" }).getAttribute("href");
    await ap.goto(`${base}/admin/feedback`);
    await ap.waitForSelector("#feedback-list li[data-feedback]");
    const list = await ap.evaluate(() => ({
      rows: [...document.querySelectorAll("#feedback-list li[data-feedback]")].map((li) => li.dataset.feedback),
      filter: [...document.querySelectorAll("#feedback-filter [role=radio]")].map((b) => b.textContent),
    }));
    await shot(ap, "f4-list");
    await ap.locator(`#feedback-list li[data-feedback="${boardFeedback}"] a`).click();
    await ap.waitForSelector("#feedback-detail");
    await ap.waitForFunction(() => [...document.querySelectorAll(".feedback-shots img")].every((i) => i.complete && i.naturalWidth > 0));
    const view = await ap.evaluate(() => ({
      text: document.querySelector("#feedback-text")?.textContent,
      status: document.querySelector("#feedback-status [aria-checked=true]")?.textContent,
      shots: [...document.querySelectorAll(".feedback-shots img")].map((i) => i.naturalWidth),
      focus: document.querySelector(".feedback-picks a")?.getAttribute("href"),
      upstream: document.querySelector("#feedback-upstream")?.textContent,
      file: document.querySelector('#feedback-detail a[download]')?.textContent,
    }));
    focusHref = view.focus ?? "";
    await shot(ap, "f4-detail");
    const rules = { dialogFree: await forbidden(ap, "main") };
    await ap.locator("#feedback-status [role=radio]", { hasText: "Done" }).click();
    await ap.waitForFunction(() => /Marked done/.test(document.querySelector(".form-status")?.textContent ?? ""));
    const done = await detail(boardFeedback);
    step({
      name: "F4 admins: the list, the detail (read on opening), status, the screenshot, a link to the pad; others get Not found",
      ok:
        not === "Not found" &&
        !bobMenu.includes("Feedback received") &&
        menuLink === "/admin/feedback" &&
        list.rows.includes(boardFeedback) &&
        list.rows.includes(homeId) &&
        list.filter[0] === "New (2)" &&
        view.text === "This pad's clearance looks wrong." &&
        view.status === "Read" &&
        view.shots.length === 1 &&
        view.shots[0] > 0 &&
        /^\/\?doc=.*&focus=.*&item=/.test(view.focus ?? "") &&
        /went to the SharedCopper developers, with the sender's email/.test(view.upstream ?? "") &&
        view.file?.endsWith(".kicad_pcb") &&
        done.status === "done" &&
        rules.dialogFree.titles.length === 0 &&
        rules.dialogFree.native.length === 0,
      not,
      bobMenu,
      menuLink,
      list,
      view,
      rules,
    });

    // ---- F5: the pick's link
    await ap.goto(`${base}${focusHref}`);
    await ap.waitForFunction(() => window.sharedcopper?.collab?.display, null, { timeout: 120000 });
    await ap.waitForTimeout(1500);
    const pick = (await detail(boardFeedback)).pickList[0];
    const centred = await ap.evaluate((b) => {
      const api = window.sharedcopper.collab;
      const q = api.toClient((b[0] + b[2] / 2) * 1e6, (b[1] + b[3] / 2) * 1e6);
      const c = document.querySelector("#stage canvas.board-canvas").getBoundingClientRect();
      return q && { dx: q.x - (c.left + c.width / 2), dy: q.y - (c.top + c.height / 2) };
    }, pick.bboxMm);
    await shot(ap, "f5-focus");
    step({ name: "F5 a board pick's link: the board zoomed to it", ok: !!centred && Math.abs(centred.dx) < 30 && Math.abs(centred.dy) < 30, centred, focusHref });
    await actx.close();
  }

  // ---- F6: the house rules in the dialog
  {
    await page.goto(`${base}/`);
    await page.click("#feedback-btn");
    await page.waitForSelector("#feedback-dialog[open]");
    const rules = await forbidden(page, "#feedback-dialog");
    // A phone: the dialog fits
    await page.setViewportSize({ width: 390, height: 780 });
    await page.waitForTimeout(200);
    const fit = await page.evaluate(() => {
      const r = document.querySelector("#feedback-dialog").getBoundingClientRect();
      return { left: r.left, right: r.right, width: innerWidth, scrollW: document.querySelector("#feedback-dialog .fb-body").scrollWidth, clientW: document.querySelector("#feedback-dialog .fb-body").clientWidth };
    });
    await shot(page, "f6-phone");
    step({ name: "F6 the dialog: no title=, no native selects, radios or checkboxes; fits a phone", ok: rules.titles.length === 0 && rules.native.length === 0 && fit.left >= 0 && fit.right <= fit.width && fit.scrollW <= fit.clientW, rules, fit });
  }
  await ctx.close();
} catch (e) {
  step({ name: "test crashed", ok: false, error: String(e?.stack ?? e) });
} finally {
  result.logs = logs.slice(0, 200);
  result.serverLog = serverLog.join("").split("\n").filter((l) => /feedback|error/i.test(l)).slice(0, 80);
  result.failed = failed;
  await writeFile(join(out, "results.json"), JSON.stringify(result, null, 2));
  await browser.close();
  server.kill("SIGTERM");
  receiver.close();
}
console.error(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
