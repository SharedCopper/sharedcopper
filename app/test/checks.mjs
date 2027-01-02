// SPDX-License-Identifier: AGPL-3.0-or-later
// Continuous checks (plans/b6-continuous-checks.md; server/src/checks.ts, app/src/collab/auto-check.ts): the server runs
// DRC and ERC by itself while people work, with Alice and Bob on KiCad's complex_hierarchy demo.
//   K1  opened: the DRC button gets its count on both pages, and nothing else happens: no panel, no markers
//   K2  the panel shows the result and says that it's automatic; after an edit it's outdated, and then up to date by itself,
//       on both pages, with the focus and the scrolling where they were
//   K3  while Alice writes an exclusion's comment, her list stays; it catches up once she's done
//   K4  a page's own run finds what the server's did, the differences from the schematic too; what it found stays until
//       the board changes
//   K5  Delete All Markers: they stay away until the panel is opened again
//   K6  Run on Server still answers the person who asked
//   K7  the schematic: its ERC, the same way; and the board is compared with the changed schematic
//   K8  a viewer alone doesn't make the server work, but sees what editors' checks find
//   K9  Repository settings turn it off, and on
//   K10 F4 and Shift+F4 go through the violations of the check looked at last, in Split too
//   K11 what puts a violation right is on its row: Update PCB, a text's dialog, a symbol's footprint, Update Symbol
// And what the server makes by itself for a version that gets a name (server/src/fabrication.ts):
//   F1  the version's fabrication files are there: Gerbers, drill files, placement, and BOM, from History's menu too; the
//       holes and the parts are inside the board's outline (this board plots from its own drill/place file origin)
//   F2  the board changes, and they stay that version's; the Gerber viewer opens them
//   F3  without its name they're gone; one without a name has none
// Usage: as library-editor.mjs
import { testAccount } from "../../server/test/test-org.ts";
import { base, context, crashed, createProject, dataDir, ev, finish, opt, out, pageErrors, renderer, runs, site, sleep, step, until, viewer, watch } from "./library-harness.mjs";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const { unzipSync } = createRequire(resolve(opt("server")))("fflate");

async function open(name, o = {}) {
  const ctx = o.ctx ?? (await context(name, o));
  const p = watch(name, await ctx.newPage());
  await p.page.goto(`${base}${site.projectUrl}?name=${name}&renderer=${renderer}&view=${o.view ?? "board"}`);
  await p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.drcPanel && window.sharedcopper.project?.session?.connected, null, { timeout: 180000 });
  return p;
}

/** The board's (or the schematic's) check as @a p's page has it. */
const checkOf = (p, which = "drc") =>
  ev(
    p,
    (which) => {
      const { collab, project } = window.sharedcopper;
      const { session } = which === "drc" ? collab : project;
      const panel = which === "drc" ? collab.drcPanel : project.ercPanel;
      const r = session[which];
      return {
        seq: session.serverSeq,
        of: r?.seq ?? null,
        auto: r?.auto ?? false,
        checking: session.checking,
        count: r ? (r.violations.length ?? r.violations) : null,
        source: panel.source,
        visible: panel.visible,
        shown: panel.report?.violations.length ?? null,
        differences: panel.report?.footprints?.length ?? null,
        schematic: r?.schematic,
        errors: panel.report?.errors ?? null,
        warnings: panel.report?.warnings ?? null,
        status: document.querySelector(which === "drc" ? "#drc-panel .erc-status" : "#sch-erc .erc-status")?.textContent ?? "",
        badge: which === "drc" ? { hidden: document.getElementById("drc-badge").hidden, text: document.getElementById("drc-badge").textContent, stale: document.getElementById("drc-badge").classList.contains("stale") } : null,
      };
    },
    which,
  );
/** The board's seq after the last change. */
let latest = 0;
/** Until @a p's page has a check of the document as it is now; what it has then. */
async function upToDate(p, which = "drc", ms = 40000) {
  await until(async () => {
    const c = await checkOf(p, which);
    return c.of === c.seq && (which !== "drc" || c.seq >= latest);
  }, ms);
  await sleep(300);
  return checkOf(p, which);
}
const severity = async (p, code, to) => {
  const before = (await checkOf(p)).seq;
  const ok = await ev(
    p,
    async ([code, to]) => {
      const { collab, client } = window.sharedcopper;
      return (await collab.session.edit(() => client.request("sharedcopper.boardsetup.v1.Set", { kiid: "board-severities", changes: { [`/rule_severities/${code}`]: to } }))).ok;
    },
    [code, to],
  );
  await until(async () => (latest = (await checkOf(p)).seq) > before, 10000);
  return ok;
};
const toggle = (p) => p.page.click("#drc");
const markers = (p) => ev(p, async () => (await window.sharedcopper.collab.list("PCB_MARKER").catch(() => [])).length);
const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });

try {
  await createProject("libs/None.kicad_sym", { "libs/None.kicad_sym": '(kicad_symbol_lib (version 20251024) (generator "kicad_symbol_editor") (generator_version "10.0"))\n' }, "");
  const [alice, bob] = await Promise.all([open("Alice"), open("Bob")]);

  {
    const [a, b] = await Promise.all([upToDate(alice), upToDate(bob)]);
    step(
      "K1 opened: a count, and nothing else",
      {
        "the server checked it": a.auto === true && b.auto === true && a.of === a.seq,
        "on both buttons": !a.badge.hidden && a.badge.text === String(a.count) && b.badge.text === a.badge.text && !a.badge.stale,
        "no panel": !a.visible && !b.visible,
        "no markers": a.shown === null && (await markers(alice)) === 0,
      },
      { a, b },
    );
    await shot(alice, "k1");
  }

  // What Bob changes: a check's severity, there and back, so its violations are of the other kind
  await toggle(alice);
  await until(async () => (await checkOf(alice)).shown !== null, 10000);
  const { code: most, severity: was } = await ev(alice, () => window.sharedcopper.collab.drcPanel.report.violations[0]);
  const other = was === "error" ? "warning" : "error";
  /** How many violations are of the kind they weren't. */
  const turned = (c) => c[`${other}s`];

  if (runs("K2")) {
    const first = await checkOf(alice);
    // (The focus is on a row that stays)
    const key = await ev(alice, () => {
      const row = [...document.querySelectorAll("#drc-panel .erc-row")].at(-1);
      row.querySelector(".erc-go").focus();
      return row.dataset.key;
    });
    const edited = await severity(bob, most, other);
    const between = await until(async () => {
      const c = await checkOf(alice);
      return c.of < c.seq && c;
    }, 5000);
    const after = await upToDate(alice);
    const theirs = await upToDate(bob);
    const focus = await ev(alice, () => document.activeElement?.closest("[data-key]")?.dataset.key);
    await shot(alice, "k2");
    step(
      "K2 up to date by itself",
      {
        "says it's automatic": /checked automatically, version \d+/.test(first.status) && first.source.auto === true,
        "outdated in between": edited && !!between && /outdated \(board changed\)|checking…/.test(between.status),
        "then the new list": turned(after) > turned(first) && !/outdated|checking/.test(after.status),
        "for both, his panel closed": theirs.badge.text === after.badge.text && !theirs.visible,
        "the focus stays": focus === key,
      },
      { most, first, between, after, theirs, focus, key },
    );
    await severity(bob, most, was);
    await upToDate(alice);
  }

  if (runs("K3")) {
    const row = alice.page.locator("#drc-panel .erc-row").first();
    await row.locator(".drc-more").click();
    await alice.page.locator('.popup-menu [data-label="Exclude with comment…"]').click();
    const input = alice.page.locator("#drc-panel .erc-comment-input");
    await input.fill("Fine as it");
    const before = await checkOf(alice);
    await severity(bob, most, other);
    await until(async () => {
      const c = await checkOf(alice);
      return c.of === c.seq && c.of > before.of;
    }, 40000);
    await sleep(1000);
    const during = { ...(await checkOf(alice)), text: await input.inputValue().catch(() => null), focus: await ev(alice, () => document.activeElement?.className) };
    await alice.page.locator("#drc-panel .erc-row-actions button", { hasText: "Cancel" }).click();
    const after = await until(async () => {
      const c = await checkOf(alice);
      return c.source.seq === c.seq && c;
    }, 10000);
    step(
      "K3 a comment being written",
      { "stays as it is": during.text === "Fine as it" && during.focus === "erc-comment-input" && during.source.seq === before.source.seq, "then the new list": !!after && turned(after) > turned(before) },
      { before, during, after },
    );
    await severity(bob, most, was);
    await upToDate(alice);
  }

  if (runs("K4")) {
    const servers = await upToDate(alice);
    await alice.page.click('#drc-panel button:text-is("Run DRC")');
    const own = await until(async () => {
      const c = await checkOf(alice);
      return c.source?.where === "page" && c;
    }, 60000);
    await severity(bob, most, other);
    const after = await until(async () => {
      const c = await checkOf(alice);
      return c.source.auto && c.source.seq === c.seq && c;
    }, 40000);
    const found = (c) => [c.errors, c.warnings, c.differences].join();
    step("K4 a run of one's own", { "finds the same": found(own) === found(servers) && own.differences > 0, "says where": !!own && /run in the browser/.test(own.status), "the next change's check comes in": !!after && turned(after) > turned(own) }, { servers, own, after });
    await severity(bob, most, was);
    await upToDate(alice);
  }

  if (runs("K10")) {
    const shown = () => ev(alice, () => [...document.querySelectorAll("#drc-panel .erc-row")].findIndex((r) => r.getAttribute("aria-current") === "true"));
    const rows = await alice.page.locator("#drc-panel .erc-row").count();
    const said = [];
    const at = [];
    for (const key of ["F4", "F4", "Shift+F4", "Shift+F4"]) {
      await ev(alice, () => document.activeElement?.blur());
      await alice.page.keyboard.press(key);
      await sleep(250);
      at.push(await shown());
      said.push(await alice.page.locator("#status").textContent());
    }
    await shot(alice, "k10");
    step("K10 F4 and Shift+F4 go through the violations", { there: rows > 1, order: at.join() === [0, 1, 0, rows - 1].join(), says: said[1].startsWith(`2 of ${rows}: `) }, { rows, at, said });
  }

  if (runs("K5")) {
    await alice.page.click('#drc-panel button:text-is("Delete All Markers")');
    const gone = await until(async () => (await checkOf(alice)).shown === null, 5000);
    await severity(bob, most, other);
    await upToDate(alice);
    await sleep(700);
    const away = await checkOf(alice);
    await toggle(alice);
    await toggle(alice);
    const back = await until(async () => {
      const c = await checkOf(alice);
      return c.shown !== null && c;
    }, 10000);
    step("K5 deleted markers", { gone: !!gone, "stay away": away.shown === null && away.visible, "the count goes on": away.of === away.seq && !away.badge.hidden, "back with the panel": !!back }, { away, back });
    await severity(bob, most, was);
    await upToDate(alice);
  }

  if (runs("K6")) {
    await alice.page.click('#drc-panel button:text-is("Run on Server")');
    const asked = await until(async () => {
      const c = await checkOf(alice);
      return c.source?.where === "server" && !c.source.auto && c;
    }, 60000);
    await sleep(3000);
    const later = await checkOf(alice);
    step("K6 Run on Server", { "its result": !!asked && /run on the server/.test(asked.status), "nothing checks it over": later.source.auto !== true && !later.checking }, { asked, later });
  }

  if (runs("K7")) {
    await toggle(alice);
    await alice.page.click('#view-switch [data-mode="sch"]');
    const first = await upToDate(alice, "erc");
    await ev(alice, () => window.sharedcopper.project.ercPanel.show());
    const shown = await until(async () => {
      const c = await checkOf(alice, "erc");
      return c.source && c;
    }, 10000);
    const r = await ev(bob, async () => {
      const { project, client } = window.sharedcopper;
      const { severities } = await client.request("sharedcopper.schsetup.v1.Get", {});
      const code = severities.find((s) => !s.heading && !s.pinMap).key;
      return { ...(await project.session.edit(() => client.request("sharedcopper.schsetup.v1.Set", { kiid: "erc-severities", changes: { [`/rule_severities/${code}`]: "ignore" } }))), code };
    });
    const after = await until(async () => {
      const c = await checkOf(alice, "erc");
      return c.of > first.of && c.source.seq === c.of && c;
    }, 40000);
    const board = await until(async () => {
      const c = await checkOf(bob);
      return c.schematic === after.seq && c;
    }, 40000);
    await shot(alice, "k7");
    // The page's own ERC, which brings the libraries it names itself, finds the same, with a part gone from its wires
    await ev(bob, async () => {
      const { project } = window.sharedcopper;
      const [c201] = await project.findSymbols(["C201"]);
      await project.remove([c201.uuid]);
    });
    await until(async () => (await checkOf(alice, "erc")).seq > after.seq, 10000);
    await upToDate(alice, "erc");
    const same = await ev(alice, async () => {
      const { ercPanel, session } = window.sharedcopper.project;
      const kinds = (list) => list.map((v) => `${v.code}: ${v.description}`).sort();
      const server = kinds(session.erc.violations);
      const page = kinds((await ercPanel.run()).violations);
      return { page: page.length, server: server.length, only: [page.filter((k) => !server.includes(k)), server.filter((k) => !page.includes(k))], served: server.filter((k) => /library '(Device|Resistor_THT)'/.test(k)) };
    });
    const button = await alice.page.locator('.edit-actions [data-action="erc"]').evaluate((b) => ({ badge: b.querySelector(".drc-badge")?.textContent, says: b.getAttribute("aria-description") }));
    step(
      "K7 the schematic's ERC",
      { "its count on the button": button.badge === (same.page > 99 ? "99+" : String(same.page)) && button.says === `${same.page} violation${same.page === 1 ? "" : "s"}`, "checked when opened": first.of === first.seq && first.auto === true, "nothing shown until asked": first.source === null, "says it's automatic": /checked automatically/.test(shown?.status ?? ""), "after an edit": r.ok === true && !!after && after.source.auto === true, "the board against it": !!board && board.of === board.seq, "the page's own run finds the same": same.page > 0 && !same.only[0].length && !same.only[1].length, "KiCad's libraries are known": !same.served.length },
      { first, shown, r: r.ok, after, board, button, same },
    );
    await alice.page.click('#view-switch [data-mode="board"]');
    // As it was before
    await ev(alice, () => window.sharedcopper.project.ercPanel.toggle());
    await alice.page.click('#view-switch [data-mode="board"]');
    await toggle(alice);
  }

  if (runs("K11")) {
    // The board: a text under the smallest height allowed, and a part that isn't as on its sheet
    const minHeight = (to) =>
      ev(
        alice,
        async (to) => {
          const { collab, client } = window.sharedcopper;
          const { pages } = await client.request("sharedcopper.boardsetup.v1.Get", {});
          const kiid = Object.keys(pages).find((k) => pages[k].rules?.min_text_height !== undefined);
          const was = pages[kiid].rules.min_text_height;
          return { was, set: (await collab.session.edit(() => client.request("sharedcopper.boardsetup.v1.Set", { kiid, changes: { "/rules/min_text_height": to } }))).ok };
        },
        to,
      );
    const choose = async (code, label) => {
      const row = alice.page.locator(`#drc-panel .erc-row[data-code="${code}"]`).first();
      await row.locator(".drc-row-top button").last().click();
      const first = await alice.page.locator('[role="menuitem"]').first().textContent();
      await alice.page.locator('[role="menuitem"]', { hasText: label }).click();
      return first;
    };
    await alice.page.click('#drc-panel [role="tab"]:has-text("Schematic Parity")');
    const parity = await choose("footprint_symbol_mismatch", "Update PCB from Schematic…");
    const update = await until(() => alice.page.locator("#sch-update-pcb").isVisible(), 10000);
    // (On a phone it's the panel that shows, and gone when it closes)
    const size = alice.page.viewportSize();
    await alice.page.setViewportSize({ width: 390, height: 844 });
    await ev(alice, () => window.sharedcopper.project.updatePcb.show());
    const onPhone = await until(() => alice.page.locator('.pane-tabs [data-pane="properties"][aria-expanded="true"]').count(), 5000);
    await shot(alice, "k11-phone");
    await ev(alice, () => window.sharedcopper.project.updatePcb.toggle());
    const closed = await until(async () => !(await alice.page.locator('.pane-tabs [data-pane="properties"]').count()), 5000);
    await alice.page.setViewportSize(size);
    await alice.page.click('#drc-panel [role="tab"]:has-text("Violations")');
    const height = await minHeight(5);
    await alice.page.click('#drc-panel button:text-is("Run DRC")');
    await until(async () => (await alice.page.locator('#drc-panel .erc-row[data-code="text_height"]').count()) > 0, 30000);
    const small = await choose("text_height", "Edit Properties…");
    const dialog = await until(() => alice.page.locator("dialog[open], [role=dialog]:visible").first().textContent(), 10000);
    await shot(alice, "k11-board");
    await alice.page.keyboard.press("Escape");
    await minHeight(height.was);

    // The sheet: a symbol's footprint that no library has
    await alice.page.click('#view-switch [data-mode="sch"]');
    const part = await ev(alice, async () => {
      const { project, client } = window.sharedcopper;
      let part = null;
      const fields = async (kiid) => (await client.request("sharedcopper.schprops.v1.Get", { kiid })).fields ?? [];
      const text = (list, name) => list.find((f) => f.name === name)?.text ?? "";
      for (const i of await project.items(project.current()?.file)) {
        const list = i.class === "SCH_SYMBOL" ? await fields(i.kiid) : [];
        if (!/^[CRU]\d/.test(text(list, "Reference"))) continue;
        part = i;
        window.had = text(list, "Footprint");
        break;
      }
      const set = (text) => project.session.edit(() => client.request("sharedcopper.schedit.v1.SetField", { kiid: part.kiid, field: { name: "Footprint", text } }));
      window.putBack = () => set(window.had);
      return part && { kiid: part.kiid, ok: (await set("Resistor_SMD:Nope")).ok };
    });
    if (!(await alice.page.locator("#sch-erc").isVisible())) await ev(alice, () => window.sharedcopper.project.ercPanel.toggle());
    await alice.page.locator("#sch-erc button.primary-btn", { hasText: "Run ERC" }).click();
    const fix = alice.page.locator("#sch-erc .erc-row button", { hasText: "Edit Footprint…" }).first();
    await fix.waitFor({ timeout: 60000 }).catch(() => {});
    await shot(alice, "k11-sheet");
    await fix.click({ timeout: 2000 }).catch(() => {});
    const field = await until(() => ev(alice, () => document.activeElement?.closest(".props-field") && document.activeElement.value), 5000);
    const update2 = await ev(alice, async (kiid) => {
      const { project } = window.sharedcopper;
      await project.ercPanel.ui.fix("updateSymbol", { x: 0, y: 0, items: [{ kiid }] });
      return { mode: project.changeSymbols.mode, of: project.changeSymbols.symbol };
    }, part?.kiid);
    step(
      "K11 a violation's fix is on its row, and opens what puts it right",
      {
        "the board isn't its sheet: first in the menu": parity === "Update PCB from Schematic…" && !!update,
        "on a phone too": !!onPhone && !!closed,
        "a small text: its dialog": small === "Edit Properties…" && !!dialog,
        "a footprint nobody has: its field, ready to type": field === "Resistor_SMD:Nope",
        "Update Symbol is on that symbol": update2.mode === "update" && update2.of === part?.kiid,
      },
      { parity, update, onPhone, closed, height, small, dialog, part, field, update2 },
    );
    await ev(alice, async () => {
      await window.putBack();
      window.sharedcopper.project.changeSymbols.toggle();
      window.sharedcopper.project.ercPanel.toggle();
    });
    await alice.page.click('#view-switch [data-mode="board"]');
    await upToDate(alice);
  }

  if (runs("K8")) {
    const vera = await open("Vera", { ctx: await viewer(testAccount(dataDir, { login: "vera", name: "Vera", role: "viewer" })) });
    const sees = await checkOf(vera);
    await severity(bob, most, other);
    const with_ = await upToDate(vera);
    await severity(bob, most, was);
    // (Before the check of that one begins)
    await Promise.all([alice.page.close(), bob.page.close()]);
    await sleep(5000);
    const alone = await checkOf(vera);
    step("K8 a viewer", { "sees what there is": sees.of !== null, "and what comes": with_.of === with_.seq, "alone: no check": alone.of < alone.seq && !alone.checking }, { sees, with_, alone });
    await vera.page.close();
  }

  if (runs("K9")) {
    const olga = watch("Olga", await (await viewer(testAccount(dataDir, { login: "olga", name: "Olga", role: "owner" }))).newPage());
    const settings = async (on) => {
      await olga.page.goto(`${base}${site.projectUrl}/-/settings#checks`);
      await olga.page.locator("#checks [role=switch]").click();
      return until(() => olga.page.locator("#checks").innerText().then((t) => /Saved\./.test(t)), 5000).then((ok) => !!ok && on);
    };
    const saved = await settings(true);
    await shot(olga, "k9");
    const carol = await open("Carol");
    await severity(carol, most, other);
    await sleep(5000);
    const off = await checkOf(carol);
    await settings(true);
    await severity(carol, most, was);
    const on = await upToDate(carol);
    step("K9 the repository's setting", { saved: saved === true, "off: no check": off.of !== off.seq && !off.checking, "on again": on.of === on.seq && on.auto === true }, { off, on });
    await carol.page.close();
  }

  if (runs("F")) {
    const dora = await open("Dora");
    const { doc, seq } = await ev(dora, () => ({ doc: window.sharedcopper.collab.session.doc, seq: window.sharedcopper.collab.session.serverSeq }));
    const api = `${base}/api/boards/${doc}/history`;
    const kept = join(dataDir, "boards", doc, "fabrication", `${seq}.zip`);
    const name = (method, name) => fetch(`${api}/names/${seq}`, { method, headers: { "Content-Type": "application/json" }, ...(name ? { body: JSON.stringify({ name, by: "Dora" }) } : {}) });
    const none = await fetch(`${api}/${seq}/fabrication`);
    const named = await name("PUT", "Rev A: to fab");
    const there = await until(async () => existsSync(kept), 60000);
    await dora.page.click("#history-panel .panel-toggle");
    const more = dora.page.locator("#history-body .history-row-line", { has: dora.page.locator(`[data-seq="${seq}"]`) }).locator("[aria-haspopup]");
    const choose = async (label) => {
      await more.click();
      await dora.page.getByRole("menuitem", { name: label, exact: true }).click();
    };
    const [download] = await Promise.all([dora.page.waitForEvent("download", { timeout: 60000 }), choose("Download fabrication files")]);
    await shot(dora, "f1");
    const files = there ? unzipSync(readFileSync(kept)) : {};
    const names = Object.keys(files);
    const points = (file, re, per) => [...String.fromCharCode(...(files[names.find((n) => file.test(n))] ?? [])).matchAll(re)].map(([, x, y]) => [x / per, y / per]);
    const outline = points(/-edge_cuts\.g\w+$/i, /^X(-?\d+)Y(-?\d+)D0[12]\*/gm, 1e6);
    const [xs, ys] = [0, 1].map((i) => outline.map((p) => p[i]));
    const inside = (all) => all.length > 0 && all.every(([x, y]) => x > Math.min(...xs) && x < Math.max(...xs) && y > Math.min(...ys) && y < Math.max(...ys));
    const holes = points(/\.drl$/, /^X(-?[\d.]+)Y(-?[\d.]+)/gm, 1);
    const parts = points(/-positions\.csv$/, /^"?[A-Z]+\d+"?,.*?,(-?\d[\d.]*),(-?\d[\d.]*),/gm, 1);
    step(
      "F1 a named version's fabrication files",
      {
        "none before": none.status === 404,
        "made with the name": named.ok && !!there,
        gerbers: names.some((n) => /^gerbers\/.+-top_copper\.gbr$/.test(n)) && names.some((n) => /^gerbers\/.+\.drl$/.test(n)),
        assembly: ["positions", "bom"].every((n) => /[RC]\d+/.test(String.fromCharCode(...(files[`assembly/complex_hierarchy-${n}.csv`] ?? [])))),
        "the holes are in the board": inside(holes),
        "and the parts": inside(parts),
        "from the menu": /Rev A- to fab\.zip$/.test(download.suggestedFilename()) && readFileSync(await download.path()).equals(readFileSync(kept)),
      },
      { none: none.status, names, file: download.suggestedFilename(), outline: outline.slice(0, 5), holes: holes.slice(0, 3), parts: parts.slice(0, 3) },
    );

    const before = readFileSync(kept);
    await severity(dora, most, other);
    const again = Buffer.from(await (await fetch(`${api}/${seq}/fabrication`)).arrayBuffer());
    const [viewer] = await Promise.all([dora.page.context().waitForEvent("page"), choose("Open in Gerber viewer")]);
    const v = watch("Gerbers", viewer);
    const layers = await until(async () => {
      const n = await v.page.locator(".gv-layer-title").count().catch(() => 0);
      return n > 3 && n;
    }, 60000);
    await sleep(500);
    await v.page.screenshot({ path: join(out, "f2.png") });
    const gerbers = names.filter((n) => /^gerbers\//.test(n) && !/\.gbrjob$/.test(n)).length;
    step("F2 they stay that version's", { "the same files": again.equals(before), "in the Gerber viewer": layers === gerbers }, { layers, gerbers, title: await v.page.title() });
    await v.page.close();

    const gone = await name("DELETE");
    step("F3 without its name", { "gone with it": gone.ok && !existsSync(kept), "none any more": (await fetch(`${api}/${seq}/fabrication`)).status === 404 }, {});
    await dora.page.close();
  }

  step("no page errors", { none: !pageErrors.length }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
