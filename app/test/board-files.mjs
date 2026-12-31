// SPDX-License-Identifier: AGPL-3.0-or-later
// The files a board exchanges with other programs, on KiCad's complex_hierarchy demo with Alice and Bob: Import Netlist…
// and Import Specctra Session… (app/src/collab/board-imports.ts), and the exports that go with them
// (app/src/collab/fab-outputs.ts). KiCad's code is tested in core-harness/test/board-files-smoke.mjs.
//   N1  the schematic's netlist, with another value and a new part: the dialog counts its parts, matches them by ID, and
//       lists the changes; nothing changes until Import, which is one group that Bob has too, with the new part selected;
//       an undo takes it back
//   N2  another program's netlist (no IDs) is matched by reference; an option turned on lists its changes as well
//   N3  what isn't a netlist, or is only part of one, is refused with a reason, and no dialog
//   X1  Specctra DSN, Footprint Report, and Footprint Associations download under the board's name
//   S1  an autorouter's session: its track takes the place of the board's, a part goes where it has it, as one group,
//       and the status line says what happened; an undo takes it back
//   S2  what isn't a session changes nothing, and says so
//   V1  someone who can only view the board is told so
//   P1  phone width (390 px): the dialog fits
// Usage: as library-editor.mjs
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { testAccount } from "../../server/test/test-org.ts";
import { base, context, crashed, createDemo, dataDir, ev, finish, out, pageErrors, PROJECT, renderer, runs, site, step, until, viewer, watch } from "./library-harness.mjs";

async function open(name, o = {}, ctx) {
  const p = watch(name, await (ctx ?? (await context(name, o))).newPage());
  await p.page.goto(`${base}${site.projectUrl}?name=${name}&renderer=${renderer}&view=board`);
  await p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.project?.session?.connected, null, { timeout: 180000 });
  return p;
}
const seqOf = (p) =>
  ev(p, async () => {
    const { session } = window.sharedcopper.collab;
    await session.settled(20000);
    return session.serverSeq;
  });
const same = async (...pages) => {
  await until(async () => new Set(await Promise.all(pages.map(seqOf))).size === 1);
  return new Set(await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.collab.boardHash())))).size === 1;
};
const hash = (p) => ev(p, () => window.sharedcopper.collab.boardHash());
const undo = (p) => ev(p, () => window.sharedcopper.collab.session.undo());
const status = (p) => ev(p, () => document.querySelector("#status").textContent);
const menu = async (p, name) => {
  await p.page.locator("#doc-menu-btn").click();
  await p.page.getByRole("menuitem", { name, exact: true }).click();
};
/** Choose a file as from the ⋯ menu. */
async function choose(p, command, name, data) {
  await p.page.locator("#doc-menu-btn").click();
  const [chooser] = await Promise.all([p.page.waitForEvent("filechooser"), p.page.getByRole("menuitem", { name: command, exact: true }).click()]);
  await chooser.setFiles([{ name, mimeType: "application/octet-stream", buffer: Buffer.from(data) }]);
}
const dialog = (p) => p.page.locator("#import-netlist");
/** What the dialog shows once it has checked. */
async function previewed(p) {
  await dialog(p).waitFor({ timeout: 30000 });
  await until(async () => !/…$/.test(await dialog(p).locator('[role="status"]').textContent()), 60000);
  return {
    file: await dialog(p).locator(".dlg-note").first().textContent(),
    match: await dialog(p).locator('[role="radio"][aria-checked="true"]').textContent(),
    lines: await dialog(p).locator(".report-lines li").allTextContents(),
    ready: await dialog(p).getByRole("button", { name: "Import", exact: true }).isEnabled(),
  };
}
const sub = (p, name) => dialog(p).getByRole("switch", { name });
const partsOf = (p, ref) =>
  ev(
    p,
    async (ref) => {
      const { hits } = await window.sharedcopper.client.request("sharedcopper.pcbfind.v1.Find", { find: ref, values: false, texts: false, markers: false, nets: false, wholeWord: true });
      return Promise.all(hits.map(async (h) => window.sharedcopper.collab.info(h.kiid)));
    },
    ref,
  );
const said = async (p, pattern) => {
  await until(async () => pattern.test(await status(p)), 30000);
  return status(p);
};

let alice, bob;
try {
  await createDemo(PROJECT);
  alice = await open("Alice");
  bob = await open("Bob");
  const net = await ev(alice, async (id) => {
    const r = await fetch(`/api/projects/${id}/export/netlist`);
    if (!r.ok) throw new Error(`netlist: HTTP ${r.status}`);
    return r.text();
  }, site.projectId);
  await writeFile(join(out, "design.net"), net);
  const parts = [...net.matchAll(/\(comp\s+\(ref "([^"]+)"\)/g)].length;

  if (runs("N1")) {
    const comp = /\n\t\t\(comp\s+\(ref "C101"\)[\s\S]*?(?=\n\t\t\(comp\b)/.exec(net)[0];
    const added = comp.replace('(ref "C101")', '(ref "C999")').replace(/\(tstamps "[0-9a-f-]{36}"\)/, '(tstamps "11111111-2222-4333-8444-555555555555")')
      .replaceAll("Capacitor_THT:CP_Axial_L11.0mm_D6.0mm_P18.00mm_Horizontal", "complex_hierarchy:CP_Axial_L10.0mm_D4.5mm_P15.00mm_Horizontal");
    // (and one whose footprint isn't in any library, for an error to read)
    const missing = added.replace('(ref "C999")', '(ref "C998")').replace("11111111-", "22222222-").replaceAll("complex_hierarchy:CP_Axial_L10.0mm_D4.5mm_P15.00mm_Horizontal", "no-such-library:C_Nowhere");
    const text = net.replace(comp, comp.replace(/\(value "[^"]+"\)/, '(value "33uF")') + added + missing);
    const [s0, h0] = [await seqOf(alice), await hash(alice)];
    await choose(alice, "Import Netlist…", "design.net", text);
    const shown = await previewed(alice);
    await alice.page.screenshot({ path: join(out, "n1-preview.png") });
    const before = { seq: await seqOf(alice), hash: await hash(alice) };
    await dialog(alice).getByRole("button", { name: "Import", exact: true }).click();
    await until(async () => (await seqOf(alice)) > s0);
    const line = await said(alice, /Netlist imported/);
    // What went wrong stays to be read
    await until(async () => /Imported, with \d+ errors?/.test(await dialog(alice).locator('[role="status"]').textContent()));
    const results = await dialog(alice).locator('[role="status"]').textContent();
    const errors = await dialog(alice).locator(".report-lines li").allTextContents();
    await dialog(alice).getByRole("button", { name: "Close", exact: true }).click();
    const converged = await same(alice, bob);
    const [there] = await partsOf(bob, "C999");
    const selection = await ev(alice, async () => {
      await window.sharedcopper.collab.tool.settledSelection();
      return window.sharedcopper.collab.tool.selection;
    });
    await alice.page.screenshot({ path: join(out, "n1-imported.png") });
    const s1 = await seqOf(alice);
    await undo(alice);
    await same(alice, bob);
    step("N1 the netlist's changes are listed, and imported as one group, with the new part selected", {
      counted: shown.file === `design.net: ${parts + 2} parts`,
      byId: shown.match === "Unique ID",
      listed: shown.lines.some((l) => l.includes("33uF")) && shown.lines.some((l) => /Add/.test(l) && l.includes("C999")) && shown.ready,
      "nothing yet": before.seq === s0 && before.hash === h0,
      one: s1 === s0 + 1,
      "its errors are shown": /^Imported, with \d+ errors?\. See the list below\.$/.test(results) && errors.some((l) => /C998/.test(l) && /no-such-library/.test(l)),
      converged,
      selected: !!there && selection.length === 1 && selection[0] === there.kiid,
      undone: (await hash(alice)) === h0,
    }, { shown: { ...shown, lines: shown.lines.slice(0, 12) }, line, s0, s1, there, selection });
  }

  if (runs("N2")) {
    const old = `# EESchema Netlist Version 1.1 created  2026-12-30\n(\n ( /00000000-0000-0000-0000-000000000001 $noname C101 47uF\n  ( 1 GND )\n )\n)\n*\n`;
    const [s0, h0] = [await seqOf(alice), await hash(alice)];
    await choose(alice, "Import Netlist…", "other.net", old);
    const shown = await previewed(alice);
    await sub(alice, "Delete footprints that aren't in the netlist").click();
    await until(async () => (await dialog(alice).locator(".report-lines li").count()) > shown.lines.length + 10, 20000);
    const more = await previewed(alice);
    await dialog(alice).getByRole("button", { name: "Cancel" }).click();
    step("N2 another program's netlist is matched by reference, and an option's changes are listed", {
      reference: shown.match === "Reference",
      one: shown.file === "other.net: 1 part",
      value: shown.lines.some((l) => l.includes("47uF")),
      deletes: more.lines.some((l) => /C104/.test(l)) && !shown.lines.some((l) => /C104/.test(l)),
      "nothing changed": (await seqOf(alice)) === s0 && (await hash(alice)) === h0,
    }, { shown: { ...shown, lines: shown.lines.slice(0, 8) }, more: more.lines.slice(0, 8) });
  }

  if (runs("N3")) {
    const h0 = await hash(alice);
    await choose(alice, "Import Netlist…", "pads.asc", "*PADS-PCB*\n*PART*\nU1 SO8\n");
    const pads = await said(alice, /pads\.asc can't be imported/);
    await choose(alice, "Import Netlist…", "half.net", net.slice(0, net.length / 2));
    const half = await said(alice, /half\.net can't be imported/);
    step("N3 what isn't a netlist is refused with a reason", { pads: /isn't a KiCad or OrCAD PCB2 netlist/.test(pads), half: half.length > 40, closed: !(await dialog(alice).isVisible()), same: (await hash(alice)) === h0 }, { pads, half });
  }

  const exported = async (p, output) => {
    await menu(p, "Fabrication Outputs…");
    await p.page.locator("#fab-outputs .fab-outputs [role=radio]", { hasText: new RegExp(`^${output}$`) }).click();
    await p.page.screenshot({ path: join(out, `x1-${output}.png`) });
    const [d] = await Promise.all([p.page.waitForEvent("download", { timeout: 120000 }), p.page.locator("#fab-outputs button[type=submit]").click()]);
    return { name: d.suggestedFilename(), text: await readFile(await d.path(), "utf8") };
  };
  if (runs("X1")) {
    const dsn = await exported(alice, "Specctra DSN");
    const rpt = await exported(alice, "Footprint Report");
    const cmp = await exported(alice, "Footprint Associations");
    step("X1 the DSN, the footprint report, and the footprint associations download", {
      dsn: dsn.name === `${PROJECT}.dsn` && dsn.text.startsWith("(pcb") && /\(place C104 /.test(dsn.text),
      rpt: rpt.name === `${PROJECT}.rpt` && /\$MODULE/.test(rpt.text),
      cmp: cmp.name === `${PROJECT}.cmp` && /Reference = C101;/.test(cmp.text),
    }, { names: [dsn.name, rpt.name, cmp.name] });
  }

  if (runs("S1")) {
    // C104 5 mm to the right, and one track (a session is in tenths of a µm, with y up)
    const [s0, h0, [was]] = [await seqOf(alice), await hash(alice), await partsOf(alice, "C104")];
    const [x, y] = [was.x / 100, -was.y / 100].map(Math.round);
    const ses = `(session routed.ses
  (base_design ${PROJECT}.dsn)
  (placement
    (resolution um 10)
    (component C
      (place C104 ${x + 50000} ${y} front 0)
    )
  )
  (was_is
  )
  (routes
    (resolution um 10)
    (parser
      (host_cad "KiCad's Pcbnew")
      (host_version "test")
    )
    (library_out
    )
    (network_out
      (net GND
        (wire
          (path top_copper 2500
            ${x} ${y}
            ${x + 50000} ${y}
          )
        )
      )
    )
  )
)
`;
    await choose(alice, "Import Specctra Session…", "routed.ses", ses);
    await until(async () => (await seqOf(alice)) > s0);
    const line = await said(alice, /routed\.ses imported/);
    const converged = await same(alice, bob);
    const [[now], s1] = [await partsOf(bob, "C104"), await seqOf(alice)];
    await alice.page.screenshot({ path: join(out, "s1-session.png") });
    await undo(alice);
    await same(alice, bob);
    step("S1 an autorouter's session is one group, and is undone as one", {
      said: /^routed\.ses imported: 1 track or via added, [\d,]+ removed, and 1 part moved\.$/.test(line),
      one: s1 === s0 + 1,
      moved: Math.abs(now.x - was.x - 5e6) < 200 && Math.abs(now.y - was.y) < 200,
      converged,
      undone: (await hash(alice)) === h0,
    }, { line, was: [was.x, was.y], now: [now.x, now.y], s0, s1 });
  }

  if (runs("S2")) {
    const h0 = await hash(alice);
    await choose(alice, "Import Specctra Session…", "wrong.ses", "(pcb board.dsn\n  (parser\n  )\n)\n");
    const line = await said(alice, /wrong\.ses can't be imported/);
    step("S2 what isn't a session changes nothing, and says so", { said: line.length > 32, same: (await hash(alice)) === h0 }, { line });
  }

  if (runs("V1")) {
    const vera = await open("Vera", {}, await viewer(testAccount(dataDir, { login: "vera", name: "Vera", role: "viewer" })));
    const lines = [];
    for (const name of ["Import Netlist…", "Import Specctra Session…"]) {
      const item = vera.page.getByRole("menuitem", { name, exact: true });
      await vera.page.locator("#doc-menu-btn").click();
      const offered = await item.isVisible();
      if (offered) await item.click();
      else await vera.page.keyboard.press("Escape");
      lines.push(offered ? await said(vera, /view this board/) : "not offered");
    }
    step("V1 someone who can only view the board is told so", { both: lines.every((l) => /view this board|not offered/.test(l)) }, { lines });
  }

  if (runs("P1")) {
    const phone = await open("Phone", { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
    await choose(phone, "Import Netlist…", "design.net", net.replace(/\(ref "C101"\)(\s+)\(value "[^"]+"\)/, '(ref "C101")$1(value "33uF")'));
    const shown = await previewed(phone);
    const box = await dialog(phone).boundingBox();
    const wide = await ev(phone, () => {
      const d = document.querySelector("#import-netlist");
      return d.scrollWidth - d.clientWidth;
    });
    await phone.page.screenshot({ path: join(out, "p1-phone.png") });
    step("P1 the dialog fits a phone", { inside: box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 780, wide: wide <= 0, listed: shown.lines.some((l) => l.includes("33uF")) }, { box, wide });
  }
  step("no page errors", { none: !pageErrors.length }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
