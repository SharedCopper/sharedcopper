// SPDX-License-Identifier: AGPL-3.0-or-later
// Order Boards (app/src/collab/order-dialog.ts, server/src/ordering.ts) on KiCad's complex_hierarchy demo as a board of its
// own, with stand-ins for PCBWay and AISLER in this process. Nothing goes to a real board house:
//   A1  the dialog says what is ordered, which files, and where they go; nothing has been sent by then
//   A2  Send uploads them, and the house's page opens in a new tab, which can't reach the editor's
//   A3  a house that fails: its tab closes, the dialog says what to do, and the next try works
//   A4  AISLER: its project page, once it has read the files
//   A5  JLCPCB: its three files are downloaded and its page opens; it is remembered; a part without a number is named
//   A6  DRC that never ran, or found errors, is said, and one click away
//   A7  who can only view the board can't send it, but download the files
//   A8  on a phone's width the dialog fits
// Usage: as library-editor.mjs
import { createServer } from "node:http";
import { join } from "node:path";
import { TEST_ORG, testAccount } from "../../server/test/test-org.ts";

const seen = [];
const answer = { status: 200 };
const house = createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const type = req.headers["content-type"];
  const form = type?.startsWith("multipart/") ? await new Response(Buffer.concat(chunks), { headers: { "content-type": type } }).formData() : null;
  const json = (body, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (req.method === "GET" && /^\/(quote|p\/ABCDEFGH)$/.test(req.url)) return res.writeHead(200, { "content-type": "text/html" }).end(`<title>House</title><script>document.title += window.opener ? " reaches back" : " alone"</script>`);
  if (req.url.startsWith("/favicon")) return res.writeHead(404).end();
  seen.push({ url: req.url, form });
  if (req.url === "/Common/KiCadUpFile/") return json({ redirect: `${origin}/quote` }, answer.status);
  if (req.url === "/p/new.json?ref=KiCadPush") return json({ upload_url: `${origin}/p/ABCDEFGH/uploads.json` }, 201);
  if (req.url === "/p/ABCDEFGH/uploads.json") return json({ callback: `${origin}/status`, redirect: `${origin}/p/ABCDEFGH` });
  if (req.url === "/status") return json({ progress: 100, message: "" });
  json({}, 404);
});
await new Promise((done) => house.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${house.address().port}`;
// (The harness starts the server when it is imported)
process.env.BOARD_HOUSES = `pcbway=${origin},aisler=${origin}`;
const { base, context, crashed, dataDir, demo, ev, finish, out, pageErrors, PROJECT, renderer, runs, step, until, unzipSync, viewer, watch } = await import("./library-harness.mjs");

const dialog = (p) => p.page.locator("#order");
const send = (p) => dialog(p).locator("button[type=submit]");
const error = (p) => dialog(p).locator(".dlg-error").textContent();
const said = (p) => dialog(p).locator(".order-found").innerText();
const made = (p) => p.page.waitForFunction(() => window.sharedcopper.collab.order.order, null, { timeout: 120000 });
const choose = async (p, name) => {
  await dialog(p).getByRole("radio", { name, exact: true }).click();
  await made(p);
};
async function openPage(name, id, ctx) {
  const p = watch(name, await (ctx ?? (await context(name))).newPage());
  await p.page.goto(`${base}/?doc=${id}&name=${name}&renderer=${renderer}`);
  await p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.order, null, { timeout: 180000 });
  return p;
}
async function openDialog(p) {
  await p.page.locator("#doc-menu-btn").click();
  await p.page.getByRole("menuitem", { name: "Order Boards…", exact: true }).click();
  await made(p);
}
/** What @a act opens: its page, loaded. */
async function tabOf(p, act) {
  const [tab] = await Promise.all([p.ctx.waitForEvent("page"), act()]);
  return tab;
}

try {
  const files = await demo();
  const body = new FormData();
  body.append("pcb", new Blob([files[`${PROJECT}.kicad_pcb`]]), `${PROJECT}.kicad_pcb`);
  body.append("pro", new Blob([files[`${PROJECT}.kicad_pro`]]), `${PROJECT}.kicad_pro`);
  body.append("title", "To order");
  body.set("org", TEST_ORG);
  const { id } = await (await fetch(`${base}/api/boards`, { method: "POST", body })).json();
  const alice = await openPage("Alice", id);
  // JLCPCB's page is never the real one here
  await alice.ctx.route("https://cart.jlcpcb.com/**", (r) => r.fulfill({ contentType: "text/html", body: "<title>JLCPCB stand-in</title>" }));

  await openDialog(alice);
  const order = await ev(alice, () => window.sharedcopper.collab.order.order);
  const text = await said(alice);
  await alice.page.screenshot({ path: join(out, "a1.png") });
  step(
    "A1 what is ordered, and where it goes",
    {
      facts: text.includes(`${Number(order.width.toFixed(2))} × ${Number(order.height.toFixed(2))} mm`) && order.width > 10 && text.includes(`${order.copperLayers} copper layers`) && text.includes(`${order.parts} parts`),
      files: order.files.some((f) => f.name === "PCBWay_bom.csv") && order.files.some((f) => f.name.endsWith(".drl")) && text.includes(`${order.files.length} files for PCBWay`),
      where: text.includes("The files go to PCBWay when you click Send"),
      button: (await send(alice).textContent()) === "Send to PCBWay",
      nothingSent: !seen.length,
    },
    { text, files: order.files.map((f) => f.name) },
  );

  if (runs("A2")) {
    const tab = await tabOf(alice, () => send(alice).click());
    await tab.waitForURL(`${origin}/quote`, { timeout: 30000 });
    const up = seen.find((s) => s.url === "/Common/KiCadUpFile/");
    const names = Object.keys(unzipSync(new Uint8Array(await up.form.get("upload[file]").arrayBuffer())));
    const done = await until(async () => (await said(alice)).includes("PCBWay has your board."));
    step(
      "A2 sent, and the page opened",
      { files: names.sort().join() === order.files.map((f) => f.name).sort().join(), size: Number(up.form.get("boardWidth")) === order.width, done, alone: (await tab.title()) === "House alone", again: (await dialog(alice).getByRole("link", { name: "Open its page again" }).getAttribute("href")) === `${origin}/quote` },
      { names, title: await tab.title() },
    );
    await tab.close();
  }

  if (runs("A3")) {
    answer.status = 500;
    const tab = await tabOf(alice, () => send(alice).click());
    const closed = await until(() => tab.isClosed());
    const message = await error(alice);
    answer.status = 200;
    const next = await tabOf(alice, () => send(alice).click());
    await next.waitForURL(`${origin}/quote`, { timeout: 30000 });
    step("A3 a house that fails", { closed, said: message.includes("PCBWay didn't take the files") && message.includes("download them"), again: (await until(async () => (await said(alice)).includes("PCBWay has your board."))) }, { message });
    await next.close();
  }

  if (runs("A4")) {
    await choose(alice, "AISLER");
    const names = await ev(alice, () => window.sharedcopper.collab.order.order.files.map((f) => f.name));
    const before = seen.length;
    const tab = await tabOf(alice, () => send(alice).click());
    await tab.waitForURL(`${origin}/p/ABCDEFGH`, { timeout: 30000 });
    step("A4 AISLER", { files: names.includes("components.json") && names.includes("odb.zip"), calls: seen.slice(before).map((s) => s.url).join() === "/p/new.json?ref=KiCadPush,/p/ABCDEFGH/uploads.json,/status" }, { names, calls: seen.slice(before).map((s) => s.url) });
    await tab.close();
  }

  if (runs("A5")) {
    await choose(alice, "JLCPCB");
    const before = seen.length;
    const downloads = [];
    const on = (d) => downloads.push(d.suggestedFilename());
    alice.page.on("download", on);
    const jlc = await said(alice);
    await alice.page.screenshot({ path: join(out, "a5.png") });
    const tab = await tabOf(alice, () => send(alice).click());
    await tab.waitForURL("https://cart.jlcpcb.com/quote", { timeout: 30000 });
    const all = await until(() => downloads.length === 3);
    alice.page.off("download", on);
    await tab.close();
    await alice.page.keyboard.press("Escape");
    await openDialog(alice);
    const remembered = await ev(alice, () => window.sharedcopper.collab.order.order.house);
    step("A5 JLCPCB", { all, names: downloads.sort().join() === "To order-bom.csv,To order-gerbers.zip,To order-positions.csv", nothingSent: seen.length === before, remembered: remembered === "jlcpcb", numbers: /For assembly, you'll choose \d+ parts on JLCPCB's page: .+, and \d+ more\./.test(jlc) }, { downloads, jlc });
  }

  if (runs("A6")) {
    const never = (await said(alice)).includes("DRC hasn't checked this board yet.") || /DRC found \d+ errors?/.test(await said(alice));
    await dialog(alice).getByRole("button", { name: "Open DRC" }).click();
    const shown = await until(() => ev(alice, () => window.sharedcopper.collab.drcPanel.visible));
    const errors = await ev(alice, async () => {
      await window.sharedcopper.collab.drcPanel.run();
      return window.sharedcopper.collab.drcPanel.report.errors;
    });
    await openDialog(alice);
    const now = await said(alice);
    step("A6 DRC is said", { never, shown, now: errors ? now.includes(`DRC found ${errors} error`) : !now.includes("DRC") }, { errors, now });
  }

  if (runs("A7")) {
    const vera = await openPage("Vera", id, await viewer(testAccount(dataDir, { login: "vera", name: "Vera", role: "viewer" })));
    await openDialog(vera);
    const oid = await ev(vera, () => window.sharedcopper.collab.order.order.id);
    const refused = await ev(vera, ([doc, oid]) => fetch(`/api/boards/${doc}/order/${oid}/send`, { method: "POST" }).then((r) => r.status), [id, oid]);
    const before = seen.length;
    await dialog(vera).locator("summary").click();
    const [d] = await Promise.all([vera.page.waitForEvent("download"), dialog(vera).getByRole("link", { name: "Download All" }).click()]);
    step("A7 who can only view it", { noButton: !(await send(vera).isVisible()), why: (await said(vera)).includes("Only people who can change this board can send it"), refused: refused === 403, nothingSent: seen.length === before, download: d.suggestedFilename() === "To order-pcbway.zip" }, { refused, name: d.suggestedFilename() });
    await vera.ctx.close();
  }

  if (runs("A8")) {
    await alice.page.keyboard.press("Escape");
    await alice.page.setViewportSize({ width: 390, height: 760 });
    await ev(alice, () => window.sharedcopper.collab.order.open());
    await made(alice);
    await alice.page.screenshot({ path: join(out, "a8.png") });
    const fits = await ev(alice, () => {
      const d = document.querySelector("#order");
      const b = d.getBoundingClientRect();
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, over: [...d.querySelectorAll("*")].filter((e) => e.getBoundingClientRect().right > b.right + 0.5).map((e) => e.className || e.tagName) };
    });
    step("A8 on a phone", { fits: fits.left >= 0 && fits.right <= 390 && fits.top >= 0 && fits.bottom <= 760 && !fits.over.length }, fits);
  }
  step("no page errors", { none: !pageErrors.length }, { pageErrors });
} catch (e) {
  await crashed(e);
}
house.close();
await finish();
