// SPDX-License-Identifier: AGPL-3.0-or-later
// Getting plugins (app/src/plugins/list.ts, manage.ts, package.ts, server/src/project-plugins.ts), with one of its own
// (plugins/api/test/list-plugin.ts), on two people's pages of one project.
//   I1  "Plugins…" in More actions: the calculator is on; off, it's out of the menu, and still is after a reload
//   I2  a zip: the row says what it may do and asks; Cancel leaves it off, Turn on puts it in the menu, and it runs, also
//       after a reload
//   I3  a newer one takes its place and stays on when it asks for no more (what ran of the old one ends), and is off when it
//       asks for more; a folder does as well as a zip
//   I4  what isn't a plugin, or can't be taken, says why, and nothing changes
//   I5  the project: added to it, others are offered it, off; each turns it on alone; changed by somebody, it's off again;
//       who may only view can turn it on and not take it away; taken away, it's gone for everyone
//   I6  files and the clipboard: only right after a press; a request to a host that it may send to
//   I7  the page ended while it ran: it's off, and both the page and its row say so
//   I8  the account's settings have the same view, and a change there is on the editor's page at once; a phone's width
//   I9  removed, with what it kept
//   I10 KiCad's catalog (a stand-in): only what runs here is offered; one is installed, asks as any other does, and runs;
//       a newer one is offered as an update; removed, it's offered again; the catalog out of reach
// Usage: as library-editor.mjs
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { testAccount } from "../../server/test/test-org.ts";
import { allowClipboard, api, base, clipboardText, context, crashed, createProject, dataDir, ev, finish, out, packages, pageErrors, renderer, runs, site, sleep, start, step, stop, until, viewer, watch, zipSync } from "./library-harness.mjs";

const root = resolve(fileURLToPath(import.meta.url), "../../..");
const PANEL = ".plugin-panel";
const DIALOG = ".plugins-dialog";
const ID = "com.example.hello";

async function bundle() {
  const { rolldown } = createRequire(join(root, "app/package.json"))("rolldown");
  const made = await rolldown({ input: join(root, "plugins/api/test/list-plugin.ts"), platform: "browser", resolve: { alias: { "@sharedcopper/plugin": join(root, "plugins/api/src/index.ts") } } });
  const { output } = await made.generate({ format: "iife", codeSplitting: false });
  await made.close();
  return output[0].code;
}
const script = await bundle();
const manifest = (permissions, o = {}) =>
  JSON.stringify({
    identifier: ID,
    name: "Hello Plugin",
    description: "Says hello.",
    runtime: { type: "web" },
    actions: [{ identifier: "hello", name: "Say Hello", description: "Say it.", scopes: ["pcb"] }],
    sharedcopper: { main: "main.js", permissions },
    ...o,
  });
const bytes = (files) => Object.fromEntries(Object.entries(files).map(([path, t]) => [path, typeof t === "string" ? new TextEncoder().encode(t) : t]));
const files = (about, permissions, o) => bytes({ "plugin.json": manifest(permissions, o), "main.js": script, "about.txt": about });
const zip = (f, name = "hello.zip") => ({ name, mimeType: "application/zip", buffer: Buffer.from(zipSync(bytes(f))) });

async function load(p, url = `${site.projectUrl}?name=${p.name}&renderer=${renderer}&view=board`) {
  await p.page.goto(base + url);
  await ready(p);
}
const ready = (p) => p.page.waitForFunction(() => window.sharedcopper?.plugins && window.sharedcopper.collab?.session?.connected && window.sharedcopper.project?.session?.connected, null, { timeout: 180000 });
async function open(name, o = {}) {
  const p = watch(name, await (o.ctx ?? (await context(name, o))).newPage());
  await load({ page: p.page, name });
  p.name = name;
  return p;
}
const entries = (p) => p.page.locator(".popup-menu [role=menuitem]");
/** (Its button closes it when it's open, and a page that another one covers can be late with either) */
const openMenu = async (p) => {
  const up = async () => (await entries(p).count()) > 0;
  if (!(await until(async () => (await up()) || (await p.page.click("#doc-menu-btn"), up()), 10000))) throw new Error(`${p.name}: no menu`);
};
const menu = async (p) => {
  await openMenu(p);
  const labels = await entries(p).evaluateAll((l) => l.map((e) => e.dataset.label ?? e.textContent));
  await until(async () => (await p.page.keyboard.press("Escape"), (await entries(p).count()) === 0), 10000);
  return labels;
};
const has = (labels, label) => labels.some((l) => l.includes(label));
const pickMenu = async (p, label) => {
  await openMenu(p);
  await entries(p).filter({ hasText: label }).click();
};
const dialog = async (p) => {
  await pickMenu(p, "Plugins…");
  await p.page.waitForSelector(DIALOG);
  // (What the project offers is asked for again)
  await p.page.waitForLoadState("networkidle").catch(() => {});
};
const shut = (p) => p.page.locator(`${DIALOG} .dialog-head button`).click();
const row = (p, name, section) => (section ? p.page.locator(".plugins-rows section", { has: p.page.locator(`h4:text-is("${section}")`) }) : p.page.locator(".plugins-rows")).locator(".plugin-row", { has: p.page.locator(`b:text-is("${name}")`) });
const on = (p, name, section) => row(p, name, section).locator("[role=switch]").getAttribute("aria-checked").then((v) => v === "true");
const flip = (p, name, section) => row(p, name, section).locator("[role=switch]").click();
const status = (p) => p.page.locator(".plugins-status").innerText();
const says = (p, re, ms = 10000) => until(async () => re.test(await status(p)) && status(p), ms);
const choose = (p, ...f) => p.page.locator('.plugins-install input[accept=".zip"]').setInputFiles(f);
const press = (p, name, button) => row(p, name).locator("button", { hasText: button }).click();
const text = (p, nth = 0) => p.page.locator(`${PANEL} .pv-text`).nth(nth).innerText({ timeout: 20000 });
const close = async (p) => {
  while (await p.page.locator(PANEL).count()) await p.page.locator(`${PANEL} > header button`).last().click();
};
const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });

try {
  await createProject("libs/None.kicad_sym", { "libs/None.kicad_sym": '(kicad_symbol_lib (version 20251024) (generator "kicad_symbol_editor") (generator_version "10.0"))\n' }, "");
  const ctx = await context("Alice");
  await allowClipboard(ctx);
  const [alice, bob] = await Promise.all([open("Alice", { ctx }), open("Bob")]);

  if (runs("I1")) {
    const first = await menu(alice);
    await dialog(alice);
    const was = await on(alice, "PCB Calculator", "Built in");
    const may = await row(alice, "PCB Calculator").innerText();
    await flip(alice, "PCB Calculator");
    const said = await says(alice, /turned off/);
    const kept = await ev(alice, () => document.activeElement?.getAttribute("aria-label"));
    await alice.page.keyboard.press("Escape");
    const without = await menu(alice);
    await alice.page.reload();
    await ready(alice);
    await until(async () => !has(await menu(alice), "PCB Calculator"), 5000);
    const still = await menu(alice);
    await dialog(alice);
    await flip(alice, "PCB Calculator");
    await says(alice, /turned on/);
    await shut(alice);
    const back = await menu(alice);
    step(
      "I1 the calculator, on and off",
      {
        "it is on": has(first, "PCB Calculator") && was,
        "needs nothing": /can't access your designs/.test(may),
        off: !!said && !has(without, "PCB Calculator") && has(without, "Plugins…"),
        "the focus stays": kept === "PCB Calculator",
        "after a reload": !has(still, "PCB Calculator"),
        "on again": has(back, "PCB Calculator"),
      },
      { first, may, said, kept, still },
    );
  }

  if (["I2", "I3", "I4", "I5", "I6", "I7", "I8", "I9"].some(runs)) {
    await dialog(alice);
    await choose(alice, zip({ "hello/plugin.json": manifest(["design:write", "net:parts.example.com", "files", "clipboard"]), "hello/main.js": script, "hello/about.txt": "first", "__MACOSX/hello/._main.js": "x" }));
    const said = await says(alice, /Hello Plugin installed/);
    const asks = await row(alice, "Hello Plugin", "Installed by you").innerText();
    const focus = await ev(alice, () => document.activeElement?.textContent);
    await shot(alice, "asks");
    await press(alice, "Hello Plugin", "Cancel");
    const cancelled = !(await on(alice, "Hello Plugin"));
    await flip(alice, "Hello Plugin");
    await press(alice, "Hello Plugin", "Turn on");
    await says(alice, /turned on/);
    const isOn = await on(alice, "Hello Plugin");
    await shot(alice, "installed");
    await shut(alice);
    await pickMenu(alice, "Say Hello");
    const ran = await text(alice);
    await close(alice);
    await alice.page.reload();
    await ready(alice);
    await until(async () => has(await menu(alice), "Say Hello"), 5000);
    await pickMenu(alice, "Say Hello");
    const again = await text(alice);
    const bobs = await menu(bob);
    step(
      "I2 a zip",
      {
        installed: !!said,
        "what it may do": /Read and change the project/.test(asks) && /Send data to parts\.example\.com/.test(asks) && /Open files you choose/.test(asks) && /Copy to your clipboard/.test(asks),
        "what that means": /can send your design and the files you open with it to parts\.example\.com/.test(asks) && /SharedCopper hasn't reviewed this plugin/.test(asks),
        "the safe answer first": focus === "Cancel",
        cancelled,
        on: isOn,
        runs: ran === "first" && again === ran,
        "hers alone": !has(bobs, "Say Hello"),
      },
      { said, asks, focus, ran, again },
    );
    if (!runs("I3")) await close(alice);
  }

  if (runs("I3")) {
    // (The old one runs)
    await dialog(alice);
    await choose(alice, zip(files("second", ["design:write", "files", "clipboard"])));
    const said = await says(alice, /updated/);
    const stays = await on(alice, "Hello Plugin");
    const ended = await until(async () => !(await alice.page.locator(PANEL).count()), 5000);
    await shut(alice);
    await pickMenu(alice, "Say Hello");
    const second = await text(alice);
    await close(alice);
    await dialog(alice);
    // The same as a folder, and it wants more
    const folder = join(out, "hello-folder");
    for (const [path, data] of Object.entries(files("third", ["design:write", "files", "clipboard", "net:other.example.com"]))) {
      await mkdir(dirname(join(folder, path)), { recursive: true });
      await writeFile(join(folder, path), data);
    }
    await alice.page.locator(".plugins-install input[webkitdirectory]").setInputFiles(folder);
    const more = await says(alice, /turn it on again/);
    const off = !(await on(alice, "Hello Plugin"));
    await press(alice, "Hello Plugin", "Turn on");
    await says(alice, /turned on/);
    await shut(alice);
    await pickMenu(alice, "Say Hello");
    const third = await text(alice);
    await close(alice);
    step("I3 a newer one", { updated: !!said && stays, "the old one ends": !!ended, runs: second.startsWith("second"), "asks for more": !!more && off, "a folder": third.startsWith("third") }, { said, second, more, third });
  }

  if (runs("I4")) {
    await dialog(alice);
    const why = {};
    const refuses = async (name, f) => {
      await ev(alice, () => (document.querySelector(".plugins-status").textContent = ""));
      await choose(alice, f);
      why[name] = await says(alice, /./, 20000);
    };
    await refuses("nothing", zip({ "readme.txt": "x" }));
    await refuses("notZip", { name: "a.zip", mimeType: "application/zip", buffer: Buffer.from("not a zip, though its name says so") });
    const damaged = zip(files("x", []));
    damaged.buffer[60] ^= 0xff;
    await refuses("damaged", damaged);
    await refuses("python", zip(files("x", [], { runtime: { type: "exec" } })));
    await refuses("noScript", zip({ "plugin.json": manifest([]) }));
    await refuses("ours", zip(files("x", [], { identifier: "com.sharedcopper.calculator" })));
    // (61 MB of nothing, in a zip of 60 KB)
    await refuses("large", zip({ "plugin.json": manifest([]), "main.js": "", "big.bin": new Uint8Array(61 * 1024 * 1024) }));
    const rows = await alice.page.locator(".plugin-row").count();
    await shut(alice);
    step(
      "I4 what can't be taken",
      {
        "not a plugin": /no plugin\.json/.test(why.nothing),
        "not a zip": /isn't a zip/.test(why.notZip),
        damaged: /damaged/.test(why.damaged),
        "another kind": /"runtime\.type" must be "web" or "python"/.test(why.python),
        "no script": /"main\.js", the script that plugin\.json names, isn't in the package/.test(why.noScript),
        "one of ours": /comes with SharedCopper/.test(why.ours),
        "too large": /at most 60 MB/.test(why.large),
        "nothing changed": rows === 3,
      },
      { why, rows },
    );
  }

  if (runs("I5")) {
    await dialog(alice);
    await press(alice, "Hello Plugin", "Add to this project…");
    const asks = await row(alice, "Hello Plugin", "Installed by you").locator(".confirm-text").innerText();
    await row(alice, "Hello Plugin", "Installed by you").locator(".danger-btn").click();
    const added = await says(alice, /added to this project/, 30000);
    const offered = await until(async () => (await row(alice, "Hello Plugin", "From this project").count()) === 1, 10000);
    await shot(alice, "in-project");
    await shut(alice);
    const paths = (await api("/files")).files.map((f) => f.path).filter((p) => p.startsWith("plugins/"));
    await dialog(bob);
    const hisOff = !(await on(bob, "Hello Plugin", "From this project"));
    await flip(bob, "Hello Plugin");
    const hisAsks = await row(bob, "Hello Plugin").innerText();
    await press(bob, "Hello Plugin", "Turn on");
    await says(bob, /turned on/);
    await shut(bob);
    await pickMenu(bob, "Say Hello");
    const ran = await text(bob);
    await close(bob);
    // Somebody changes its script in the repository
    const { cookie } = testAccount(dataDir, { login: "olga", name: "Olga", role: "owner" });
    const form = new FormData();
    form.append("files", new Blob(["changed"]), "about.txt");
    form.append("paths", JSON.stringify([`plugins/${ID}/about.txt`]));
    form.append("exact", "1");
    const changed = await fetch(`${base}/api/projects/${site.projectId}/files`, { method: "POST", headers: { cookie, origin: base }, body: form });
    // (His page has not heard of it: the one he turned on is what would run, or nothing)
    await pickMenu(bob, "Say Hello");
    await sleep(1500);
    const stale = (await bob.page.locator(PANEL).count()) ? await text(bob).catch(() => "") : "";
    await close(bob);
    await bob.page.reload();
    await ready(bob);
    await dialog(bob);
    const offAgain = await until(async () => !(await on(bob, "Hello Plugin")), 5000);
    const note = await row(bob, "Hello Plugin").innerText();
    await shot(bob, "changed");
    await shut(bob);
    const vera = await open("Vera", { ctx: await viewer(testAccount(dataDir, { login: "vera", name: "Vera", role: "viewer" })) });
    await dialog(vera);
    const hers = { off: !(await on(vera, "Hello Plugin")), buttons: await row(vera, "Hello Plugin").locator("button").count() };
    await vera.ctx?.close();
    await vera.page.close();
    await dialog(bob);
    await press(bob, "Hello Plugin", "Remove from this project…");
    await row(bob, "Hello Plugin").locator(".danger-btn").click();
    const removed = await says(bob, /removed from this project/, 30000);
    await shut(bob);
    const left = (await api("/files")).files.map((f) => f.path).filter((p) => p.startsWith("plugins/"));
    step(
      "I5 a project's plugins",
      {
        asks: /Everyone in the project will see it/.test(asks),
        added: !!added && !!offered && paths.length === 3,
        "offered to others, off": hisOff && /trust it and the people who edit this project/.test(hisAsks),
        "on for him": ran.startsWith("third"),
        "changed, only the one he agreed to runs": changed.status === 200 && !stale.startsWith("changed"),
        "off until he agrees again": !!offAgain && /Updated in this project since you turned it on/.test(note),
        "a viewer is offered it, and can't take it away": hers.off && hers.buttons === 1,
        "taken away": !!removed && left.length === 0,
      },
      { asks, added, paths, ran, stale, note, hers, left },
    );
  }

  if (runs("I6")) {
    await pickMenu(alice, "Say Hello");
    await text(alice);
    const press = (label) => alice.page.locator(`${PANEL} button`, { hasText: label }).click();
    const says = (re) => until(async () => re.test(await text(alice, 1)) && text(alice, 1), 8000);
    const [chooser] = await Promise.all([alice.page.waitForEvent("filechooser"), press("Open")]);
    await chooser.setFiles({ name: "data.csv", mimeType: "text/csv", buffer: Buffer.from("3,4") });
    const opened = await says(/data\.csv/);
    const [download] = await Promise.all([alice.page.waitForEvent("download"), press("Save")]);
    const saved = await says(/saved/);
    await press("Later");
    // (Asking the page anything meanwhile would count as a press in Chromium)
    await sleep(7500);
    const late = await text(alice, 1);
    await press("Bad name");
    const bad = await says(/bad-request/);
    await press("Copy");
    const copied = await says(/copied/);
    const clip = await clipboardText(alice);
    await alice.page.route("https://other.example.com/**", (r) => r.fulfill({ headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" }, json: { of: r.request().postData() } }));
    await press("Price");
    const price = await says(/json|not-allowed/);
    await close(alice);
    step("I6 files and the clipboard", { opened: opened === "data.csv: 3,4", saved: !!saved && download.suggestedFilename() === "result.csv", "not on its own": /not-allowed/.test(late), "a name, not a path": !!bad, copied: !!copied && clip === "copied by a plugin", "asks a host": price === "true 200 application/json: 4.7k" || !runs("I3") }, { opened, late, bad, clip, price });
  }

  if (runs("I7")) {
    await pickMenu(alice, "Say Hello");
    await text(alice);
    // (A page that ends by itself has no time to write anything)
    await ev(alice, () => ["setItem", "removeItem"].forEach((what) => (Storage.prototype[what] = () => {})));
    await alice.page.reload();
    await ready(alice);
    const said = await until(() => ev(alice, () => /This tab closed unexpectedly while Hello Plugin was running.*/.exec(document.getElementById("status").textContent)?.[0]), 8000);
    const gone = !has(await menu(alice), "Say Hello");
    await dialog(alice);
    const off = !(await on(alice, "Hello Plugin"));
    const note = await row(alice, "Hello Plugin").innerText();
    await flip(alice, "Hello Plugin");
    await press(alice, "Hello Plugin", "Turn on");
    await says(alice, /turned on/);
    await shut(alice);
    // One that ends as it should says nothing
    await pickMenu(alice, "Say Hello");
    await text(alice);
    await alice.page.reload();
    await ready(alice);
    await sleep(1000);
    const fine = has(await menu(alice), "Say Hello");
    step("I7 the page ended while it ran", { said: !!said, off: gone && off, "its row says why": /closed unexpectedly while it was running/.test(note), "not after a reload": fine }, { said, note });
  }

  if (runs("I8")) {
    const settings = watch("Alice's settings", await ctx.newPage());
    await settings.page.goto(`${base}/settings`);
    await settings.page.waitForSelector("#plugins .plugin-row");
    await until(async () => (await settings.page.locator(".plugin-row").count()) === 2, 5000);
    const names = await settings.page.locator(".plugin-row b").allInnerTexts();
    await settings.page.locator("#plugins").screenshot({ path: join(out, "settings.png") });
    const before = has(await menu(alice), "Say Hello");
    await flip(settings, "Hello Plugin");
    const heard = await until(async () => !has(await menu(alice), "Say Hello"), 5000);
    await settings.page.setViewportSize({ width: 390, height: 800 });
    const wide = await ev(settings, () => document.documentElement.scrollWidth);
    await flip(settings, "Hello Plugin");
    await settings.page.locator("#plugins").screenshot({ path: join(out, "settings-phone.png") });
    await press(settings, "Hello Plugin", "Turn on");
    await says(settings, /turned on/);
    await settings.page.close();
    const phone = await open("Alice", { ctx: await context("Alice", { viewport: { width: 390, height: 800 }, hasTouch: true }) });
    await dialog(phone);
    await sleep(300);
    const fits = await ev(phone, () => {
      const d = document.querySelector(".plugins-dialog");
      const r = d.getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth && d.scrollWidth <= d.clientWidth;
    });
    await shot(phone, "phone");
    await phone.page.close();
    step("I8 the settings, and a phone", { "the same there": names.join() === "Hello Plugin,PCB Calculator,Simulator", "the editor hears of it": before && !!heard, "as wide as a phone": wide <= 390, "the dialog too": fits }, { names, wide });
  }

  if (runs("I9")) {
    await dialog(alice);
    await press(alice, "Hello Plugin", "Remove…");
    // (The list is read again when somebody changes something, and that leaves the question)
    await ev(alice, () => window.sharedcopper.plugins.list.load());
    const asks = await row(alice, "Hello Plugin").locator(".confirm-text").innerText();
    await alice.page.keyboard.press("Escape");
    const open = await alice.page.locator(DIALOG).count();
    await press(alice, "Hello Plugin", "Remove…");
    await row(alice, "Hello Plugin").locator(".danger-btn").click();
    const removed = await says(alice, /removed\./);
    const rows = await alice.page.locator(".plugin-row").count();
    await shut(alice);
    const left = await ev(alice, async () => {
      const db = await new Promise((resolve) => (indexedDB.open("sharedcopper-plugins").onsuccess = (e) => resolve(e.target.result)));
      const all = await Promise.all(["packages", "files", "kept"].map((s) => new Promise((resolve) => (db.transaction(s).objectStore(s).getAllKeys().onsuccess = (e) => resolve(e.target.result)))));
      db.close();
      return all.flat().filter((id) => id[1] === "com.example.hello").length;
    });
    step("I9 removed", { asks: /its saved data/.test(asks), "Escape keeps it, and the dialog": open === 1, removed: !!removed && rows === 2 && !has(await menu(alice), "Say Hello"), "nothing is left": left === 0 }, { asks, open, rows, left });
  }

  if (runs("I10")) {
    const offer = (p) => p.page.locator(".plugins-catalog .plugin-row");
    const entry = (identifier, version, permissions, about) => ({
      identifier,
      type: "plugin",
      name: identifier.endsWith("tracklayer") ? "Hello from the Catalog" : "Never Tried",
      description: "Says hello from a package.",
      version,
      zip: zipSync(bytes({ "metadata.json": "{}", "plugins/plugin.json": manifest(permissions, { identifier: "com.example.packaged", name: "Packaged Hello" }), "plugins/main.js": script, "plugins/about.txt": about })),
    });
    /** The server's list as it is now, and Alice's page open on it. */
    const listed = async (...all) => {
      await stop("SIGTERM");
      packages.splice(0, packages.length, ...all);
      await start();
      await alice.page.reload();
      await ready(alice);
    };
    await listed(entry("com.github.michaelgaylor.tracklayer", "1.0", ["design:read"], "first"), entry("com.example.never", "1.0", [], "x"));
    await dialog(alice);
    await offer(alice).first().waitFor({ timeout: 20000 });
    const offers = await offer(alice).allInnerTexts();
    await shot(alice, "catalog");
    await offer(alice).locator("button").click();
    const said = await says(alice, /Packaged Hello installed/);
    const gone = await offer(alice).count();
    await press(alice, "Packaged Hello", "Turn on");
    await says(alice, /turned on/);
    await shut(alice);
    await pickMenu(alice, "Say Hello");
    const ran = await text(alice);
    await close(alice);
    await listed(entry("com.github.michaelgaylor.tracklayer", "1.1", ["design:read"], "second"));
    await dialog(alice);
    await row(alice, "Packaged Hello", "Installed by you").locator('[data-control="update"]').waitFor({ timeout: 20000 });
    await shot(alice, "catalog-update");
    await press(alice, "Packaged Hello", "Update to 1.1");
    const updated = await says(alice, /Packaged Hello updated/);
    const stays = await on(alice, "Packaged Hello");
    const again = await row(alice, "Packaged Hello").locator('[data-control="update"]').count();
    await press(alice, "Packaged Hello", "Remove…");
    await row(alice, "Packaged Hello").locator(".danger-btn").click();
    await says(alice, /removed\./);
    const back = await offer(alice).count();
    await shut(alice);
    await alice.page.route("**/api/catalog/plugins", (r) => r.fulfill({ status: 502, contentType: "application/json", body: '{"error":"KiCad\'s catalog can\'t be reached. Try again in a few minutes."}' }));
    await dialog(alice);
    const down = await until(async () => /can't be reached/.test(await alice.page.locator(".plugins-catalog").innerText()), 10000);
    await alice.page.unroute("**/api/catalog/plugins");
    await alice.page.locator(".plugins-catalog button", { hasText: "Try again" }).click();
    const retried = await until(async () => (await offer(alice).count()) === 1, 10000);
    await shut(alice);
    step(
      "I10 KiCad's catalog",
      { "only what runs here": offers.length === 1 && /Hello from the Catalog[^]*Ada Example · MIT · 1\.0/.test(offers[0]), installed: !!said && gone === 0, runs: /first/.test(ran), updated: !!updated && stays && again === 0, "offered again": back === 1, down: !!down, retried: !!retried },
      { offers, said, gone, ran, updated, stays, again, back },
    );
  }

  step("no page errors", { none: !pageErrors.length }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
