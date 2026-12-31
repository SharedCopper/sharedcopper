// SPDX-License-Identifier: AGPL-3.0-or-later
// A copy's changes brought back into the project it was made from, and the other way (app/src/collab/merge-copy.ts,
// server/src/merge.ts), with Alice in a copy of KiCad's complex_hierarchy demo and Bob in the original.
//   C1  "Merge into Original…" in the copy's menu opens the original with what would change: side by side as the
//       schematic and the board both have changes, one conflict where both set the same value, and nothing is anybody's yet
//   C2  merged: what each side did to the same symbol is both there, the conflict keeps the original's, and Bob has it all
//   C3  sent again: no changes to merge; a change made in the copy since is the only one the next time
//   C4  "Merge from Original…": the copy gets what the original had more, and the two are the same after it
//   C5  a conflict taken: "Use copy"
//   C7  Update Files…: a sheet downloaded, changed on disk, and brought back while Bob edited it: "Based on" starts at the
//       download, Bob's newer edits stay, one value both set is a conflict with a choice; "Current version" undoes them
//   C6  who can only view the original isn't offered to change it, and only a copy and its original merge
// Usage: as library-editor.mjs
import { join } from "node:path";
import { testAccount } from "../../server/test/test-org.ts";
import { base, context, crashed, createProject, dataDir, ev, finish, out, pageErrors, renderer, runs, site, sleep, step, until, viewer, watch } from "./library-harness.mjs";

const MM = 1e6;
const opened = (page) =>
  page.waitForFunction(() => window.sharedcopper?.project?.session?.connected && window.sharedcopper.collab?.session?.connected && window.sharedcopper.project.history, null, { timeout: 180000 });
async function open(name, url, ctx) {
  const p = watch(name, await (ctx ?? (await context(name))).newPage());
  await p.page.goto(`${base}${url}?name=${name}&renderer=${renderer}&view=sch`);
  await opened(p.page);
  return p;
}
const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });
const settled = (p) => ev(p, () => Promise.all([window.sharedcopper.project.session.settled(20000), window.sharedcopper.collab.session.settled(20000)]).then(() => undefined));

/** What the page shows of a merge, and the seqs. */
const state = (p) =>
  ev(p, () => {
    const { project, collab, views } = window.sharedcopper;
    const text = (el) => el.textContent.replaceAll("\u00a0", " ");
    const of = (history, stage, body) => {
      const bar = document.querySelector(`${stage} .history-bar`);
      const plan = history.planView?.board ? history.planView.plan : null;
      return {
        seq: history.deps.session.serverSeq,
        active: history.active,
        bar: bar && !bar.hidden ? text(bar) : "",
        diff: plan?.diff.filter((d) => !d.follows).map((d) => `${d.change} ${d.label}`).sort() ?? null,
        conflicts: plan?.conflicts.map((c) => [c.label, c.kiid, c.reason, c.taken]) ?? null,
        said: [...document.querySelectorAll(`${body} .history-conflicts li`)].map(text),
        rows: history.versions.slice(0, 3).map((v) => v.summary),
        rejected: history.deps.session.rejected.map((r) => r.error ?? String(r)),
      };
    };
    return {
      mode: views.mode,
      search: location.search,
      status: document.getElementById("status")?.textContent ?? "",
      sch: of(project.history, "#sch-canvas", "#sch-history-body"),
      board: of(collab.history, "#stage", "#history-body"),
    };
  });
const shown = (p, which) =>
  until(async () => {
    const s = await state(p);
    // (The panel lists a conflict a moment after the view has it)
    return which.every((w) => s[w].diff && s[w].said.length === (s[w].conflicts?.length ?? 0)) && s;
  }, 40000);
const says = (p, text) => until(async () => (await state(p)).status.includes(text), 30000);

/** The symbols @a refs, their values as the server has them: { ref: { kiid, x, y, value } }. */
const symbols = (p, refs) =>
  ev(
    p,
    async (refs) => {
      const { project } = window.sharedcopper;
      const [found, items] = [await project.findSymbols(refs), await project.items()];
      const { projects } = await (await fetch(`/api/repos${location.pathname}`)).json();
      const files = await (await fetch(`/api/projects/${projects[0].id}/schematic/history/${project.session.serverSeq}/document`)).json();
      const text = Object.entries(files).filter(([path]) => path.endsWith(".kicad_sch")).map(([, t]) => t).join("");
      const value = (kiid) => new RegExp(`\\(uuid "${kiid}"\\)[^]*?\\(property\\s+"Value" "([^"]*)"`).exec(text)?.[1];
      return Object.fromEntries(
        found.map((f) => {
          const i = items.find((x) => x.kiid === f.uuid);
          return [f.ref, { kiid: f.uuid, x: i?.x, y: i?.y, value: value(f.uuid) }];
        }),
      );
    },
    refs,
  );
const move = (p, kiid, dx, dy) => ev(p, ([kiid, dx, dy]) => window.sharedcopper.project.move([kiid], dx, dy).then((r) => r.ok), [kiid, dx, dy]);
const setValue = (p, kiid, value) =>
  ev(
    p,
    ([kiid, value]) => window.sharedcopper.project.session.edit(() => window.sharedcopper.client.request("sharedcopper.schedit.v1.SetProps", { kiid, values: { Value: value } })).then((r) => r.ok),
    [kiid, value],
  );
const footprints = (p) => ev(p, async () => (await window.sharedcopper.collab.list("FOOTPRINT")).filter((f) => f.ref).map((f) => ({ kiid: f.kiid, ref: f.ref })));
const partValue = (p, ref) => ev(p, async (ref) => (await window.sharedcopper.collab.footprintInfo(ref))?.value, ref);
const setPart = (p, kiid, values) =>
  ev(p, ([kiid, values]) => window.sharedcopper.collab.session.edit(() => window.sharedcopper.client.request("sharedcopper.edit.v1.SetProps", { kiid, values })).then((r) => r.ok), [kiid, values]);

const ITEMS = ".popup-menu [role=menuitem]";
/** Choose @a label in the document's menu; without one, which of its entries are about the original. */
const menu = async (p, label) => {
  await p.page.click("#doc-menu-btn");
  await p.page.waitForSelector(ITEMS);
  if (label) return p.page.click(`${ITEMS}:has-text("${label}")`);
  const all = await p.page.locator(ITEMS).allTextContents();
  await p.page.keyboard.press("Escape");
  return all.filter((t) => t.includes("Original"));
};
const goTo = async (p, url) => {
  await p.page.goto(`${base}${url}?name=Alice&renderer=${renderer}&view=sch`);
  await opened(p.page);
  await until(async () => (await menu(p)).length > 0, 10000);
};
const press = (p, stage, label) => p.page.click(`${stage} .history-bar button:text-is("${label}")`);
/** Merge what the page shows of the documents @a which, one after the other. */
const merge = async (p, which) => {
  for (const w of which) {
    await press(p, w === "sch" ? "#sch-canvas" : "#stage", "Merge for everyone");
    if (!(await until(async () => !(await state(p))[w].active, 30000))) throw new Error(`the merge of ${w} didn't end: ${JSON.stringify((await state(p))[w])}`);
  }
  await settled(p);
};

try {
  await createProject("libs/None.kicad_sym", { "libs/None.kicad_sym": '(kicad_symbol_lib (version 20251024) (generator "kicad_symbol_editor") (generator_version "10.0"))\n' }, "");
  const original = site.projectUrl;
  const bob = await open("Bob", original);
  const post = (url, body) =>
    ev(
      bob,
      async ([url, body]) => {
        const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        const { error, url: at } = await res.json();
        return { status: res.status, error, url: at };
      },
      [url, body],
    );
  const made = await post("/api/projects", { copy: original.slice(1), name: "Branch", org: "test" });
  if (made.status !== 201) throw new Error(`the copy: ${JSON.stringify(made)}`);
  const copy = new URL(made.url, base).pathname;
  const alice = await open("Alice", copy);
  await until(async () => (await menu(alice)).length > 0, 10000);
  const offered = await menu(alice);
  const send = async () => {
    await Promise.all([alice.page.waitForURL((u) => u.pathname === original, { timeout: 60000 }), menu(alice, "Merge into Original")]);
    await opened(alice.page);
  };

  const refs = await ev(bob, async () => {
    const { project } = window.sharedcopper;
    const all = await project.findSymbols(["C", "R", "Q", "D", "U", "P", "J"].flatMap((l) => Array.from({ length: 30 }, (_, i) => [`${l}${i + 1}`, `${l}${i + 101}`]).flat()));
    const here = project.pane.current.path;
    return [...new Set(all.filter((s) => s.path === here).map((s) => s.ref))];
  });
  const [A, B, C, D] = refs;
  if (!D) throw new Error(`too few symbols on the root sheet: ${refs}`);
  const was = await symbols(bob, [A, B, C, D]);
  const parts = (await footprints(bob)).slice(0, 2);
  // In the copy: A moved, B given a value, C too; a part's value. In the original: B moved, C given another value
  await move(alice, was[A].kiid, 5.08 * MM, 0);
  await setValue(alice, was[B].kiid, "B copy");
  await setValue(alice, was[C].kiid, "C copy");
  await setPart(alice, parts[0].kiid, { Value: "part copy" });
  await move(bob, was[B].kiid, 0, 5.08 * MM);
  await setValue(bob, was[C].kiid, "C original");
  await setPart(bob, parts[1].kiid, { Value: "part original" });
  await Promise.all([settled(alice), settled(bob)]);
  const before = await state(bob);

  await send();
  const first = await shown(alice, ["sch", "board"]);
  await shot(alice, "c1");
  const bobs = await state(bob);
  step(
    "C1 what the copy would change, side by side",
    {
      "the menu": offered.length === 2,
      "both": first?.mode === "split" && first.sch.bar.includes("Merge changes from Branch into the live schematic?") && first.board.bar.includes("Merge changes from Branch into the live board?"),
      "the schematic's": [`changed ${A}`, `changed ${B}`].every((d) => first?.sch.diff.includes(d)) && !first.sch.diff.some((d) => d.includes(C)),
      "the board's": first?.board.diff.length === 1 && !first.board.conflicts.length,
      "one conflict": first?.sch.conflicts.length === 1 && first.sch.conflicts[0][1] === was[C].kiid && !first.sch.conflicts[0][3] && /Changed here in version \d+ by [^]*Use copy/.test(first.sch.said[0]),
      "only here": !bobs.sch.active && bobs.sch.seq === before.sch.seq && !first?.search.includes("merge"),
    },
    { offered, first, seqs: [before.sch.seq, bobs.sch.seq], refs: [A, B, C, D] },
  );

  await merge(alice, ["sch", "board"]);
  const merged = await until(async () => {
    const s = await state(bob);
    return s.sch.seq > before.sch.seq && s.board.seq > before.board.seq;
  }, 15000);
  const now = await symbols(bob, [A, B, C, D]);
  const values = [await partValue(bob, parts[0].ref), await partValue(bob, parts[1].ref)];
  await until(async () => (await state(alice)).sch.rows.length > 0, 5000);
  const after = await state(alice);
  await shot(alice, "c2");
  step(
    "C2 merged for everyone",
    {
      "moved in the copy": now[A].x === was[A].x + 5.08 * MM,
      "both sides of one symbol": now[B].y === was[B].y + 5.08 * MM && now[B].value === "B copy",
      "the conflict kept": now[C].value === "C original",
      "the board's": values.join() === "part copy,part original",
      "in the history": /^Merge from Branch: /.test(after.sch.rows[0] ?? ""),
    },
    { merged: !!merged, now, was, values, rows: [after.sch.rows, after.board.rows], rejected: [after.sch.rejected, after.board.rejected], status: after.status },
  );

  if (runs("C3|C4|C5")) {
    await goTo(alice, copy);
    await send();
    const none = await says(alice, "No changes to merge.");
    const quiet = await state(alice);
    await goTo(alice, copy);
    await setValue(alice, was[D].kiid, "D copy");
    await settled(alice);
    await send();
    const one = await shown(alice, ["sch"]);
    await shot(alice, "c3");
    await press(alice, "#sch-canvas", "Cancel");
    await until(async () => !(await state(alice)).sch.active, 20000);
    step(
      "C3 sent again",
      { "nothing": !!none && !quiet.sch.active && !quiet.board.active, "what's new": one?.sch.diff.length === 1 && !one.sch.conflicts.length && !one.board.active },
      { quiet, one },
    );

    await goTo(alice, copy);
    await menu(alice, "Merge from Original");
    const bring = await shown(alice, ["sch", "board"]);
    await shot(alice, "c4");
    await merge(alice, ["sch", "board"]);
    const mine = await symbols(alice, [A, B, C, D]);
    step(
      "C4 the other way",
      {
        "no conflict": bring?.sch.conflicts.length === 0 && bring.sch.diff.join() === [B, C].map((r) => `changed ${r}`).sort().join() && bring.board.diff.length === 1,
        "as the original": [A, B, C].every((r) => JSON.stringify(mine[r]) === JSON.stringify(now[r])),
        "its own stays": mine[D].value === "D copy",
      },
      { bring, mine, now },
    );

    // Both set D: the copy's is taken
    await setValue(bob, was[D].kiid, "D original");
    await settled(bob);
    await send();
    const both = await shown(alice, ["sch"]);
    await alice.page.click(`#sch-history-body .history-conflicts [data-value="take"]`);
    const taken = await until(async () => {
      const s = await state(alice);
      return s.sch.conflicts?.[0]?.[3] && s;
    }, 20000);
    await shot(alice, "c5");
    await merge(alice, ["sch"]);
    const end = await until(async () => (await symbols(bob, [D]))[D].value === "D copy", 10000);
    step(
      "C5 the copy's instead",
      { "a conflict": both?.sch.conflicts.length === 1 && /Use copy/.test(both.sch.said[0]) && both.sch.diff.length === 0, "taken": taken?.sch.diff.length === 1, "for everyone": !!end },
      { both: both?.sch, taken: taken?.sch },
    );
  }

  if (runs("C7")) {
    const alice = await open("Alice7", original);
    const [A, B, , D] = refs;
    const was = await symbols(alice, [A, B, D]);
    const sheet = await ev(
      alice,
      async (kiid) => {
        const { projects } = await (await fetch(`/api/repos${location.pathname}`)).json();
        const api = `/api/projects/${projects[0].id}`;
        for (const path of (await (await fetch(`${api}/files`)).json()).files.map((f) => f.path).filter((p) => p.endsWith(".kicad_sch"))) {
          const text = await (await fetch(`${api}/download?format=native&save=1&path=${encodeURIComponent(path)}`)).text();
          if (text.includes(`(uuid "${kiid}")`)) return { path, text };
        }
      },
      was[A].kiid,
    );
    const onDisk = (text, kiid, value) => text.replace(new RegExp(`(\\(uuid "${kiid}"\\)[^]*?\\(property\\s+"Value" ")[^"]*`), `$1${value}`);
    const buffer = Buffer.from(onDisk(onDisk(sheet.text, was[A].kiid, "A file"), was[D].kiid, "D file"));
    await setValue(bob, was[B].kiid, "B live");
    await setValue(bob, was[D].kiid, "D live");
    await settled(bob);
    await menu(alice, "Update Files");
    await alice.page.locator(".update-files-dialog input[type=file]:not([webkitdirectory])").setInputFiles({ name: sheet.path.split("/").at(-1), mimeType: "application/octet-stream", buffer });
    /** The dialog, once its check is done. */
    const dialog = () =>
      until(
        () =>
          ev(alice, () => {
            const d = document.querySelector(".update-files-dialog");
            const ok = d.querySelector('button[type="submit"]');
            return ok.textContent === "Update Files" && { from: d.querySelector(".update-from input")?.value, text: d.querySelector(".update-preview").textContent.replaceAll("\u00a0", " "), ready: !ok.disabled };
          }),
        30000,
      );
    const first = await dialog();
    await shot(alice, "c7");
    const choose = async (name) => {
      await alice.page.click(".update-from input");
      await alice.page.click(`.update-from [role=option]:has-text("${name}")`);
      await sleep(100);
      return dialog();
    };
    const current = await choose("Current version");
    const back = await choose("Downloaded");
    await alice.page.click('.update-conflicts [data-value="files"]');
    await sleep(100);
    const taken = await dialog();
    await alice.page.click('.update-conflicts [data-value="live"]');
    await sleep(100);
    await dialog();
    await alice.page.click('.update-files-dialog button[type="submit"]');
    const now = await until(async () => {
      const s = await symbols(bob, [A, B, D]);
      return s[A].value === "A file" && s;
    }, 30000);
    const list = (...r) => r.sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    step(
      "C7 files made from an older version",
      {
        "from the download": /^Downloaded /.test(first?.from ?? "") && first.ready,
        "only what the files changed": new RegExp(`Edits ${A}(?!\\d| and|,)`).test(first?.text ?? "") && /Keeps edits made here: versions? .* by Bob/.test(first.text),
        "one conflict": /1 conflict/.test(first?.text ?? "") && first.text.includes(`${D}Changed here in version`),
        "the current version: Bob's undone": list(A, B, D).every((r) => current?.text.includes(r)) && !/conflict/.test(current.text),
        "and back": back?.text === first?.text,
        "the files' instead": new RegExp(`Edits .*${D}`).test(taken?.text ?? ""),
        "updated": now?.[B].value === "B live" && now[D].value === "D live",
      },
      { first, current, taken, now },
    );
  }

  if (runs("C6")) {
    const account = testAccount(dataDir, { login: "vera", name: "Vera", role: "viewer" });
    const vera = await open("Vera", copy, await viewer(account));
    await sleep(1000);
    const views = await menu(vera);
    const from = await ev(vera, async () => (await (await fetch(`/api/repos${location.pathname}/-/access`)).json()).copiedFrom);
    const plan = (repo) => post(`/api/projects/${site.projectId}/schematic/history/plan`, { mode: "merge", repo });
    const [itself, gone] = [await plan(original.slice(1)), await plan("test/nothing-here")];
    step(
      "C6 who may",
      { "a viewer isn't offered it": !views.length && from?.write === false, "not itself": itself.status === 400, "not what isn't there": gone.status === 404 },
      { views, from, itself, gone },
    );
  }
  if (pageErrors.length) step("no page errors", { none: false }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
