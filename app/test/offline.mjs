// SPDX-License-Identifier: AGPL-3.0-or-later
// Edits made offline outlive their tab (B8 b; app/src/collab/unsent.ts), with the document server (data dir) and people's
// headless pages on KiCad's complex_hierarchy demo.
//   O1  a tab closed offline: the next one on the project has the edits, on the board and the schematic, says so, and
//       sends them; one undo takes one back
//   O2  a tab that crashes offline
//   O3  others went on meanwhile: another property of the same footprint keeps their change, and an edit of one that is
//       gone can't be added, which the page says. The same when the page stayed open
//   O4  edits the server has, though the page never heard so, aren't made twice
//   O5  an open tab's edits stay its own
//   O6  the home page lists what waits: open it, or discard it (asked inline)
//   O7  a symbol library and a drawing sheet
//   O8  somebody else on this browser never sends them, and whoever may only watch by now is told
//   O9  the document's history began anew: they can't be added
//   O11 every track changed and changed again before the server has the first, by two people at once: quick, and the same
//   O10 where nothing can be kept, leaving asks first
//
//   node offline.mjs <library-editor.mjs's arguments>
import { join } from "node:path";
import { action, base, context, crashed, createProject, dataDir, ev, finish, openLibrary, out, pageErrors, renderer, runs, site, sleep, status, step, until, viewer, watch } from "./library-harness.mjs";
import { testAccount } from "../../server/test/test-org.ts";

const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });
const connected = (p) =>
  p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.project?.session?.connected, null, { timeout: 180000 });
/** @a name's page on the project, in their browser @a ctx. */
async function open(name, ctx) {
  const p = watch(name, await ctx.newPage());
  p.said = [];
  await p.page.exposeFunction("said", (t) => p.said.push(t));
  await p.page.addInitScript(() =>
    addEventListener("DOMContentLoaded", () => {
      const el = document.getElementById("status");
      if (el) new MutationObserver(() => window.said(el.textContent)).observe(el, { childList: true, characterData: true, subtree: true });
      // (What is lost is on a card over the canvas)
      const cards = (list) => list.flatMap((m) => [...m.addedNodes]).flatMap((n) => (n instanceof Element ? [...(n.matches(".loss-card") ? [n] : n.querySelectorAll(".loss-card"))] : []));
      new MutationObserver((list) => cards(list).forEach((c) => window.said(c.textContent))).observe(document.body, { childList: true, subtree: true });
    }),
  );
  await p.page.goto(`${base}${site.projectUrl}?name=${name}&renderer=${renderer}&view=board`);
  await connected(p);
  return p;
}
const offline = (p, on = true) =>
  ev(p, (on) => {
    window.sharedcopper.collab.session.setOffline(on);
    window.sharedcopper.project.session.setOffline(on);
  }, on);
const info = (p, kiid) => ev(p, (k) => window.sharedcopper.collab.info(k), kiid);
const move = (p, kiid, dx, dy) => ev(p, ([k, dx, dy]) => window.sharedcopper.collab.moveBy([k], dx, dy), [kiid, dx, dy]);
const setValue = (p, kiid, v) => ev(p, ([k, v]) => window.sharedcopper.collab.setProps(k, { Value: v }), [kiid, v]);
const field = (p, kiid) => ev(p, (k) => window.sharedcopper.project.stateOf(k).then((r) => atob(r.state ?? "")), kiid);
const setField = (p, kiid, text) => ev(p, ([k, text]) => window.sharedcopper.project.setField(k, { name: "Value", text }), [kiid, text]);
const settled = (p) => ev(p, async () => (await window.sharedcopper.collab.session.settled(20000)) && window.sharedcopper.project.session.settled(20000));
/** The edits this browser keeps. */
const kept = (p) =>
  ev(p, async () => {
    const db = await new Promise((resolve, reject) => {
      const r = indexedDB.open("sharedcopper-unsent");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const n = await new Promise((resolve) => {
      const r = db.transaction("groups").objectStore("groups").count();
      r.onsuccess = () => resolve(r.result);
    });
    db.close();
    return n;
  });
const keeps = (p, n) => until(async () => (await kept(p)) === n, 8000);
const says = (p, text) => until(async () => p.said.some((t) => t.includes(text)), 20000);

const LIBRARY = "libs/Parts.kicad_sym";
const symbol = (name) =>
  `(symbol "${name}" (exclude_from_sim no) (in_bom yes) (on_board yes) (property "Reference" "U" (at 0 7.62 0)) (property "Value" "${name}" (at 0 -7.62 0)) (symbol "${name}_1_1" (rectangle (start -5.08 5.08) (end 5.08 -5.08) (stroke (width 0.254) (type default)) (fill (type background)))))`;
const SYMBOLS = `(kicad_symbol_lib (version 20251024) (generator "kicad_symbol_editor") (generator_version "10.0") ${symbol("One")} ${symbol("Two")})\n`;
const SHEET = "company.kicad_wks";
const WKS = `(kicad_wks (version 20231118) (generator "pl_editor") (generator_version "9.0")
  (setup (textsize 1.5 1.5) (linewidth 0.15) (textlinewidth 0.15) (left_margin 10) (right_margin 10) (top_margin 10) (bottom_margin 10))
  (rect (name "border") (start 0 0 ltcorner) (end 0 0) (comment "The border"))
  (tbtext "Title" (name "title") (pos 150 90) (font (size 8 8))))
`;

try {
  await createProject(LIBRARY, { [LIBRARY]: SYMBOLS, [SHEET]: WKS }, "");
  const [hers, his] = await Promise.all([context("Alice"), context("Bob")]);
  let [alice, bob] = await Promise.all([open("Alice", hers), open("Bob", his)]);
  /** Alice's tab is gone: closed, or crashed. */
  const closed = async () => alice.page.close();
  const back = async () => (alice = await open("Alice", hers));
  const parts = await ev(bob, async () => {
    const r = await window.sharedcopper.collab.client.request("sharedcopper.board.v1.List", { class: "FOOTPRINT" });
    return r.items.map((i) => i.kiid);
  });
  const symbols = await ev(bob, () => window.sharedcopper.project.items().then((all) => all.filter((i) => i.class === "SCH_SYMBOL").map((i) => i.kiid)));
  const [F1, F2, F3, F4, F5, F6, F7] = parts;
  const [S1] = symbols;

  if (runs("O1")) {
    const was = await info(bob, F1);
    await offline(alice);
    await move(alice, F1, 2e6, 0);
    await setValue(alice, F1, "OFFLINE");
    await setField(alice, S1, "ON-THE-PLANE");
    const three = await keeps(alice, 3);
    await closed();
    await sleep(300);
    const untouched = (await info(bob, F1)).x === was.x;
    await back();
    const told = [await says(alice, "Saved 2 edits from last time."), await says(alice, "Saved 1 edit from last time.")];
    const all = await settled(alice);
    const now = await info(alice, F1);
    const theirs = await until(async () => {
      const i = await info(bob, F1);
      return i.x === was.x + 2e6 && i.value === "OFFLINE" && (await field(bob, S1)).includes("ON-THE-PLANE");
    }, 10000);
    const gone = await keeps(alice, 0);
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    const undone = await until(async () => {
      const i = await info(bob, F1);
      return i.value === was.value && i.x === was.x + 2e6;
    }, 10000);
    await shot(alice, "back");
    step(
      "O1 a tab closed offline: the next one sends its edits",
      { "all three kept": three, untouched, board: told[0], schematic: told[1], all, "here too": now.x === was.x + 2e6 && now.value === "OFFLINE", theirs, "nothing kept any more": gone, undone },
      { said: alice.said.slice(-6), was, now },
    );
  }

  if (runs("O2")) {
    const was = await info(bob, F2);
    await offline(alice);
    await move(alice, F2, 0, 1e6);
    const one = await keeps(alice, 1);
    alice.page.goto("chrome://crash").catch(() => {});
    await sleep(1000);
    await closed();
    await back();
    const theirs = await until(async () => (await info(bob, F2)).y === was.y + 1e6, 15000);
    step("O2 a tab that crashed", { one, theirs, "nothing kept any more": await keeps(alice, 0) });
  }

  if (runs("O3")) {
    // (The file's own fills are of an older KiCad)
    await ev(bob, async () => {
      const { client, session } = window.sharedcopper.collab;
      const { zones } = await client.request("sharedcopper.zone.v1.List", {});
      await session.edit(() => client.request("sharedcopper.zone.v1.Fill", { kiids: zones.filter((z) => z.filled).map((z) => z.kiid) }));
      await session.settled();
    });
    for (const [how, part, doomed] of [["a closed tab", F3, F4], ["an open one", F6, F7]]) {
      const was = await info(bob, part);
      await offline(alice);
      await setValue(alice, part, "HERS");
      await ev(alice, (k) => window.sharedcopper.collab.moveBy([k], 1e6, 0), doomed);
      const two = how === "a closed tab" ? await keeps(alice, 2) : true;
      if (how === "a closed tab") await closed();
      await move(bob, part, 3e6, 0);
      await ev(bob, (k) => window.sharedcopper.collab.remove([k]), doomed);
      await settled(bob);
      if (how === "a closed tab") await back();
      else await offline(alice, false);
      const when = how === "a closed tab" ? "from last time" : "made offline";
      const told = (await says(alice, `Saved 1 edit ${when}.`)) && (await says(alice, `1 edit ${when} couldn't be saved: what it changed was deleted.`));
      const card = alice.page.locator(".loss-card");
      const shown = (await card.count()) === 1;
      await shot(alice, "loss");
      await card.getByRole("button", { name: "Close this message" }).click();
      const closes = (await card.count()) === 0;
      await settled(alice);
      const both = await until(async () => {
        const i = await info(bob, part);
        return i.value === "HERS" && i.x === was.x + 3e6;
      }, 10000);
      const same = () =>
        until(async () => {
          const [a, s] = await Promise.all([ev(alice, () => window.sharedcopper.collab.boardHash()), ev(bob, () => window.sharedcopper.collab.serverHash())]);
          return a === s.hash;
        }, 10000);
      const copies = await same();
      // Teardrops and fills are those of the board as it is: making them all again changes nothing
      const fresh = await ev(bob, async () => {
        const { client, session } = window.sharedcopper.collab;
        const { zones } = await client.request("sharedcopper.zone.v1.List", {});
        const fill = () => session.edit(() => client.request("sharedcopper.zone.v1.Fill", { kiids: zones.filter((z) => z.filled).map((z) => z.kiid) }), { refill: false });
        const r = await fill();
        return { ok: r.ok, changed: r.ops.filter((o) => o.before !== o.after).length };
      });
      await ev(alice, () => window.sharedcopper.collab.session.undo());
      const undone = await until(async () => {
        const i = await info(bob, part);
        return i.value === was.value && i.x === was.x + 3e6;
      }, 10000);
      step(
        `O3 what others did meanwhile stays, with ${how}`,
        { two, told, "a card says what is lost": shown, "until it is closed": closes, both, copies, "fills up to date": fresh.ok && fresh.changed === 0, undone, "still the same": await same(), "nothing kept any more": await keeps(alice, 0) },
        { said: alice.said.slice(-6), fresh },
      );
    }
  }

  if (runs("O11")) {
    const tracks = () => ev(alice, () => window.sharedcopper.collab.client.request("sharedcopper.board.v1.List", { class: "PCB_TRACK" }).then((r) => r.items.map((i) => i.kiid)));
    const all = await tracks();
    const was = await info(bob, all[0]);
    const began = Date.now();
    await Promise.all([
      ev(alice, async (all) => {
        const { collab } = window.sharedcopper;
        // (Each before the one ahead of it is back from the server)
        await collab.moveBy(all, 1e6, 0);
        await collab.moveBy(all, 0, 1e6);
        await collab.session.undo();
        await collab.session.undo();
        await collab.moveBy(all, 0, 2e6);
      }, all),
      ev(bob, async (some) => {
        const { collab } = window.sharedcopper;
        for (let i = 0; i < 3; i++) await collab.setProps(some[i], { Width: 500000 });
      }, all.slice(0, 3)),
    ]);
    const done = (await settled(alice)) && (await settled(bob));
    const ms = Date.now() - began;
    const at = await info(bob, all[0]);
    const same = await until(async () => {
      const [a, b, s] = await Promise.all([ev(alice, () => window.sharedcopper.collab.boardHash()), ev(bob, () => window.sharedcopper.collab.boardHash()), ev(bob, () => window.sharedcopper.collab.serverHash())]);
      return a === s.hash && b === s.hash;
    }, 10000);
    step("O11 many items changed again before the server has them", { many: all.length > 200, done, quick: ms < 15000, "wide too": at.width === 500000, moved: at.y - was.y === 2e6 && at.x === was.x, same }, { all: all.length, ms, was, at });
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    await settled(alice);
  }

  if (runs("O4")) {
    // Her page stops hearing the server, which has the edit
    const count = (p) => ev(p, () => window.sharedcopper.collab.client.request("sharedcopper.board.v1.List", { class: "FOOTPRINT" }).then((r) => r.items.length));
    const before = (await count(bob)) - 1;
    await ev(alice, (k) => window.sharedcopper.collab.remove([k]), F5);
    await settled(alice);
    await ev(alice, () => (window.sharedcopper.collab.session.ws.onmessage = null));
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    const made = await until(async () => (await count(bob)) === before + 1, 8000);
    const one = await keeps(alice, 1);
    await closed();
    await back();
    await settled(alice);
    const gone = await keeps(alice, 0);
    step("O4 what the server has already isn't made twice", { made, one, gone, once: (await count(bob)) === before + 1 && (await count(alice)) === before + 1, "nothing refused": !alice.said.some((t) => t.includes("couldn't")) }, { before, now: await count(bob) });
  }

  if (runs("O5")) {
    const was = await info(bob, F1);
    await offline(alice);
    await move(alice, F1, 0, 2e6);
    const one = await keeps(alice, 1);
    const first = alice;
    const second = await open("Alice", hers);
    await sleep(1500);
    const left = (await kept(second)) === 1 && (await info(second, F1)).y === was.y;
    await offline(first, false);
    await connected(first);
    const theirs = await until(async () => (await info(bob, F1)).y === was.y + 2e6 && (await info(second, F1)).y === was.y + 2e6, 10000);
    step("O5 an open tab's edits stay its own", { one, left, theirs, "nothing kept any more": await keeps(second, 0) });
    await second.page.close();
  }

  if (runs("O6")) {
    const was = await info(bob, F2);
    await offline(alice);
    await move(alice, F2, 1e6, 0);
    await setValue(alice, F2, "LATER");
    const url = await ev(alice, () => location.pathname);
    await keeps(alice, 2);
    const waits = await until(async () => (await alice.page.locator("#conn-text").textContent()) === "Offline · 2 edits waiting", 4000);
    await shot(alice, "waiting");
    const home = watch("Alice", await hers.newPage());
    await home.page.goto(base);
    await home.page.waitForSelector("#account-slot, .account-menu, header");
    await sleep(1000);
    const whileOpen = await home.page.locator("#waiting .notice").count();
    await closed();
    await home.page.reload();
    const row = home.page.locator("#waiting .notice");
    await row.waitFor({ timeout: 10000 });
    const text = await row.locator(".invitation-text").innerText();
    const href = await row.locator("a").getAttribute("href");
    await shot(home, "home");
    await row.getByRole("button", { name: "Discard", exact: true }).click();
    const asks = (await row.innerText()).includes("Discard 2 edits permanently? This can't be undone.") && (await row.getByRole("button", { name: "Keep" }).evaluate((b) => b === document.activeElement));
    await shot(home, "home-discard");
    await home.page.keyboard.press("Escape");
    const offers = (await row.locator("a").count()) === 1 && (await kept(home)) === 2;
    await row.getByRole("button", { name: "Discard", exact: true }).click();
    await row.getByRole("button", { name: "Discard 2 edits" }).click();
    const emptied = await until(async () => (await row.count()) === 0 && !(await home.page.locator("#waiting").isVisible()) && (await kept(home)) === 0, 5000);
    await home.page.close();
    await back();
    await sleep(500);
    step(
      "O6 the home page lists what waits",
      { "the page says so": waits, "not while its tab is open": whileOpen === 0, says: text.includes("complex_hierarchy has 2 edits that aren't saved yet."), href: href.startsWith(url), asks, offers, emptied, "nothing came": (await info(alice, F2)).x === was.x },
      { text, href, url },
    );
  }

  if (runs("O7")) {
    const lib = `${site.projectUrl}/-/symbols/${LIBRARY}?symbol=One`;
    const session = (p) => ev(p, () => void (window.sharedcopperLibrary ?? window.sharedcopperSheet).session.setOffline(true));
    let a = await openLibrary("Alice", { url: lib, ctx: hers });
    await session(a);
    await action(a, "Delete…");
    await action(a, "Delete");
    const one = await keeps(a, 1);
    await a.page.close();
    a = await openLibrary("Alice", { url: `${site.projectUrl}/-/symbols/${LIBRARY}`, ctx: hers });
    const listed = await until(() => ev(a, () => [...document.querySelectorAll("#parts [role=option] .lib-part-name")].map((e) => e.textContent).join() === "Two"), 10000);
    const libraryDone = await keeps(a, 0);
    const libraryTold = await status(a);
    await a.page.close();

    const sheet = async () => {
      const p = watch("Alice", await hers.newPage());
      await p.page.goto(`${base}${site.projectUrl}/-/drawing-sheets/${SHEET}?name=Alice`);
      await p.page.waitForFunction(() => window.sharedcopperSheet, null, { timeout: 120000 });
      return p;
    };
    const items = (p) => ev(p, () => window.sharedcopperSheet.painted().items?.length ?? -1);
    let s = await sheet();
    const had = await items(s);
    await session(s);
    await s.page.keyboard.press("Control+a");
    await s.page.keyboard.press("Delete");
    const sheetKept = await until(async () => (await kept(s)) >= 1, 8000);
    const left = await items(s);
    await s.page.close();
    s = await sheet();
    const drawn = await until(async () => (await items(s)) === left, 10000);
    const sheetDone = await keeps(s, 0);
    step("O7 a symbol library and a drawing sheet", { one, listed, libraryDone, sheetKept, fewer: left < had, drawn, sheetDone }, { libraryTold, sheetTold: await status(s), had, left });
    await s.page.close();
  }
  if (runs("O8")) {
    const account = (role) => testAccount(dataDir, { login: "ed", name: "Ed", role });
    const theirs = await viewer(account("editor"));
    const was = await info(bob, F1);
    let ed = await open("Ed", theirs);
    await offline(ed);
    await move(ed, F1, 1e6, 1e6);
    const one = await keeps(ed, 1);
    await ed.page.close();
    // Alice signs in on Ed's browser
    const eds = await theirs.cookies();
    await theirs.clearCookies();
    await theirs.addCookies(await hers.cookies());
    const other = await open("Alice", theirs);
    await sleep(1500);
    const notHers = (await info(other, F1)).x === was.x && (await kept(other)) === 1 && !other.said.some((t) => t.includes("last time"));
    await other.page.goto(base);
    await sleep(1500);
    const notListed = (await other.page.locator("#waiting .notice").count()) === 0;
    await other.page.close();
    // Ed may only watch now
    await theirs.clearCookies();
    await theirs.addCookies(eds);
    account("viewer");
    ed = await open("Ed", theirs);
    const told = await says(ed, "1 edit you made here couldn't be saved: you can only view this now.");
    await sleep(500);
    const stays = (await kept(ed)) === 1 && (await info(ed, F1)).x === was.x;
    await ed.page.close();
    // … and again edit it
    account("editor");
    ed = await open("Ed", theirs);
    const saved = await until(async () => (await info(bob, F1)).x === was.x + 1e6, 15000);
    step("O8 only their own maker sends them, once they may", { one, notHers, notListed, told, stays, saved, "nothing kept any more": await keeps(ed, 0) }, { said: ed.said.slice(-6) });
    await theirs.close();
  }

  if (runs("O9")) {
    const was = await info(bob, F2);
    await offline(alice);
    await move(alice, F2, 0, 2e6);
    await keeps(alice, 1);
    await ev(alice, async () => {
      const db = await new Promise((resolve) => (indexedDB.open("sharedcopper-unsent").onsuccess = (e) => resolve(e.target.result)));
      const store = db.transaction("groups", "readwrite").objectStore("groups");
      const [row] = await new Promise((resolve) => (store.getAll().onsuccess = (e) => resolve(e.target.result)));
      row.group.baseGid = "another";
      await new Promise((resolve) => (store.put(row).onsuccess = resolve));
      db.close();
    });
    await closed();
    await back();
    const told = await says(alice, "1 edit from last time couldn't be saved: the document was replaced on the server.");
    step("O9 edits of another history of the document", { told, dropped: await keeps(alice, 0), untouched: (await info(bob, F2)).y === was.y });
  }

  if (runs("O10")) {
    const asks = async (p) => {
      let asked = false;
      p.page.on("dialog", (d) => {
        asked = d.type() === "beforeunload";
        void d.accept();
      });
      await p.page.mouse.click(300, 300);
      await offline(p);
      await move(p, F2, 1e6, 0);
      await sleep(500);
      await p.page.close({ runBeforeUnload: true });
      await sleep(1500);
      return asked;
    };
    const plain = await context("Alice");
    await plain.addInitScript(() => Object.defineProperty(Navigator.prototype, "locks", { value: undefined }));
    const without = await asks(await open("Alice", plain));
    const withThem = await asks(await open("Alice", hers));
    step("O10 where nothing can be kept, leaving asks first", { asked: without, "not where they are kept": !withThem });
    await plain.close();
  }
  step("no errors on the pages", { none: pageErrors.length === 0 }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
