// SPDX-License-Identifier: AGPL-3.0-or-later
// KiCad's jobsets (app/src/jobsets/, server/src/jobsets.ts) end to end, on KiCad's complex_hierarchy demo with a
// .kicad_jobset as desktop KiCad writes one. KiCad's code is tested in core-harness/test/jobsets-smoke.mjs.
//   R1  Run: each job once and in order, all on the same versions of the project though Bob edits meanwhile; what each said
//   R2  the downloads: a folder's and an archive's files, the same as the exports make alone; Execute Command left out
//   R3  a job that fails takes the files of its download, and only its; a check that finds something doesn't
//   R4  Copy Files and Archive Project: the project's files, by their paths
//   R5  Stop ends it after the job that runs; one download's Run saves its file by itself
//   A1  a project without a jobset: New Jobset, and jobs from Add to Jobset in the export dialogs, with their options
//   A2  a job without a dialog of its own, from Add Job
//   E1  a rename, another file name, another order, a job taken out and put back, a download for some of the jobs: in the file
//   E2  somebody else's change to the jobset isn't lost to one of ours, and shows by itself
//   V1  someone who can only view the project runs it, and can't change it
//   P1  phone width (390 px): the dialog fits
//   D1  the board's 3D model and a rendering (a server whose core has OpenCASCADE and the models module)
// Usage: as library-editor.mjs; --only takes the first step of each part (R1, E1, V1, P1, D1, A1)
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { testAccount } from "../../server/test/test-org.ts";
import { base, context, crashed, createDemo, dataDir, ev, fileOf, finish, out, pageErrors, PROJECT, renderer, runs, site, step, unzipSync, until, viewer, watch } from "./library-harness.mjs";

const JOBSET = "outputs.kicad_jobset";
const job = (id, type, settings = {}, description = "") => ({ id, type, description, settings });
const SET = {
  jobs: [
    job("drc", "pcb_drc", { format: "json", severity: 48, fail_on_error: true, parity: true, output_filename: "checks/drc.json" }),
    job("gerbers", "pcb_export_gerbers", { layers: ["F.Cu", "B.Cu", "Edge.Cuts"], precision: 6, use_x2_format: true, include_netlist_attributes: true, plot_drawing_sheet: false, output_filename: "gerbers/" }, "Copper for the fab"),
    job("drill", "pcb_export_drill", { output_dir: "gerbers/" }),
    job("pdf", "sch_export_plot_pdf", { output_filename: "${PROJECTNAME}-sheets.pdf" }),
    job("bom", "sch_export_bom", { fields_ordered: ["Reference", "Value"], fields_labels: ["Refs", "Value"], field_delimiter: ",", string_delimiter: "\"", output_filename: "parts.csv" }),
    job("copy", "special_copyfiles", { source: "*.kicad_sym", dest: "libraries" }),
    job("zip", "special_archive", {}),
    job("run", "special_execute", { command: "echo hello" }),
    job("future", "sch_from_the_future", { some_option: true }),
  ],
  meta: { version: 1 },
  outputs: [
    { id: "fab", type: "archive", description: "For the fab", only: ["gerbers", "drill", "drc", "run"], settings: { format: "zip", output_path: "out/${PROJECTNAME}-fab.zip" } },
    { id: "docs", type: "folder", description: "", only: ["pdf"], settings: { output_path: "out/docs/" } },
    { id: "all", type: "folder", description: "Everything", only: [], settings: { output_path: "out/" } },
    { id: "files", type: "folder", description: "", only: ["copy", "zip", "bom"], settings: { output_path: "files" } },
  ],
};

async function open(name, o = {}, ctx) {
  const p = watch(name, await (ctx ?? (await context(name, { acceptDownloads: true, ...o }))).newPage());
  p.jobs = [];
  p.page.on("request", (r) => /\/job$/.test(r.url()) && p.jobs.push(r.postDataJSON()));
  await p.page.goto(`${base}${site.projectUrl}?name=${name}&renderer=${renderer}&view=board`);
  await p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.project?.session?.connected, null, { timeout: 180000 });
  return p;
}
const dialog = (p) => p.page.locator("#jobsets");
const menu = async (p, name) => {
  await p.page.locator("#doc-menu-btn").click();
  await p.page.getByRole("menuitem", { name, exact: true }).click();
};
const showJobsets = async (p) => {
  await menu(p, "Jobsets…");
  await dialog(p).locator(".jobsets-pick, .jobsets-none, section").first().waitFor({ timeout: 30000 });
};
const note = (p) => dialog(p).locator('.jobsets-foot [role="status"]').textContent();
const press = (p, name, within = dialog(p)) => within.getByRole("button", { name, exact: true }).click();
const ran = (p) => until(async () => /jobs? of|All jobs|Stopped|Downloaded/.test(await note(p)), 240000);
/** The dialog's rows of @a section: title and note. */
const rows = (p, section) =>
  dialog(p).locator(`section[aria-label="${section}"] li`).evaluateAll((all) =>
    Object.fromEntries(all.map((li) => [li.dataset.id, { title: li.querySelector("b").textContent, note: li.querySelector(".jobsets-note")?.textContent ?? "", mark: li.querySelector(".jobsets-mark")?.className.replace("jobsets-mark is-", "") ?? "" }])),
  );
const li = (p, id) => dialog(p).locator(`li[data-id="${id}"]`);
const download = async (p, id) => {
  const [d] = await Promise.all([p.page.waitForEvent("download"), li(p, id).getByRole("button", { name: /^Download / }).click()]);
  return { name: d.suggestedFilename(), data: new Uint8Array(await readFile(await d.path())) };
};
const text = (data) => Buffer.from(data ?? []).toString("latin1");
/** Without the dates that a file says it was made at. */
const undated = (data) => text(data).replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d([+-]\d\d:\d\d|Z)?/g, "").replace(/D:\d{14}[^)]*/g, "");
const setOf = async (path = JOBSET) => JSON.parse(await fileOf(path));
const inFile = (test, path = JOBSET) => until(async () => test(await setOf(path)), 15000);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  await createDemo(PROJECT, { [JOBSET]: JSON.stringify(SET, null, 2) });
  const alice = await open("Alice");

  if (runs("R1")) {
    const bob = await open("Bob");
    const alone = await fetch(`${base}/api/boards/${await ev(alice, () => window.sharedcopper.collab.session.doc)}/export/gerbers?layers=F.Cu,B.Cu,Edge.Cuts`);
    const gerbers = unzipSync(new Uint8Array(await alone.arrayBuffer()));
    await showJobsets(alice);
    const before = { jobs: await rows(alice, "Jobs"), downloads: await rows(alice, "Downloads") };
    await press(alice, "Run");
    // (Bob edits the board while it runs)
    await until(async () => alice.jobs.length > 1, 60000);
    const seq = await ev(bob, async () => {
      const { client, collab, views } = window.sharedcopper;
      views.use("board");
      const { hits } = await client.request("sharedcopper.pcbfind.v1.Find", { find: "R201", values: false, texts: false, markers: false, nets: false, wholeWord: true });
      await collab.tool.select([hits[0].kiid]);
      await collab.tool.settledSelection();
      return collab.session.serverSeq;
    });
    await bob.page.keyboard.press("r");
    const edited = await until(async () => (await ev(bob, () => window.sharedcopper.collab.session.serverSeq)) > seq, 30000);
    await ran(alice);
    const after = await rows(alice, "Jobs");
    const asked = alice.jobs.map((j) => j.type);
    const at = alice.jobs.slice(1).map((j) => JSON.stringify(j.at));
    step(
      "R1 Run: each job once, in order, on the same versions",
      {
        listed: before.jobs.gerbers.title === "Copper for the fab" && before.jobs.drill.title === "PCB: Export Drill Data" && before.downloads.fab.note === "4 jobs" && before.downloads.all.note === "All jobs",
        once: asked.join() === SET.jobs.filter((j) => j.id !== "run").map((j) => j.type).join(),
        versions: edited && at.length === 7 && new Set(at).size === 1 && /"schematic":\d+,"board":\d+/.test(at[0]),
        done: ["gerbers", "drill", "pdf", "bom", "copy", "zip"].every((id) => after[id].mark === "done"),
        leftOut: after.run.mark === "left-out" && /it's skipped here/.test(after.run.note),
        said: /^1 job of 9 failed\./.test(await note(alice)),
      },
      { asked, at, after, seq, edited, note: await note(alice) },
    );

    await bob.ctx.close();

    const fab = await download(alice, "fab");
    const files = unzipSync(fab.data);
    const names = Object.keys(files).sort();
    const same = Object.entries(gerbers).filter(([n, d]) => !n.endsWith(".gbrjob") && undated(d) === undated(files[`gerbers/${n}`])).map(([n]) => n);
    const differ = Object.entries(gerbers).flatMap(([n, d]) => {
      const [a, b] = [d, files[`gerbers/${n}`]].map((x) => undated(x).split("\n"));
      const at = a.findIndex((l, i) => l !== b[i]);
      return at < 0 ? [] : [[n, at, a[at], b[at]]];
    });
    const pdf = await download(alice, "docs");
    const downloads = await rows(alice, "Downloads");
    step(
      "R2 the downloads have the files of their jobs, as the exports make them",
      {
        name: fab.name === `${PROJECT}-fab.zip`,
        folders: names.filter((n) => n.startsWith("gerbers/")).length >= 5 && names.includes("checks/drc.json") && names.every((n) => /^(gerbers|checks)\//.test(n)),
        same: same.length === 3,
        single: pdf.name === `${PROJECT}-sheets.pdf` && text(pdf.data).startsWith("%PDF"),
        says: /^4 jobs: \d+ files, /.test(downloads.fab.note),
      },
      { names, same, differ, made: Object.keys(gerbers), pdf: pdf.name, downloads },
    );

    const drc = JSON.parse(text(files["checks/drc.json"]) || "{}");
    const found = (drc.violations?.length ?? 0) + (drc.unconnected_items?.length ?? 0) + (drc.schematic_parity?.length ?? 0);
    step(
      "R3 a failed job takes its download's files; a check that found something doesn't",
      {
        future: after.future.mark === "failed" && /isn't known here/.test(after.future.note),
        everything: /No files: sch_from_the_future failed/.test(downloads.all.note) && !(await li(alice, "all").getByRole("button", { name: /^Download/ }).count()),
        drc: Array.isArray(drc.violations) && (found ? after.drc.mark === "violations" && after.drc.note.startsWith("Found violations") : after.drc.mark === "done"),
        report: /Found \d+ violations/.test(await li(alice, "drc").locator(".jobsets-report pre").textContent()),
      },
      { future: after.future, all: downloads.all, drc: after.drc, found },
    );

    const other = unzipSync((await download(alice, "files")).data);
    const project = unzipSync(other[`${PROJECT}.zip`] ?? new Uint8Array());
    step(
      "R4 Copy Files and Archive Project",
      {
        copied: text(other[`libraries/${PROJECT}.kicad_sym`]).startsWith("(kicad_symbol_lib"),
        archived: [`${PROJECT}.kicad_pro`, `${PROJECT}.kicad_pcb`, `${PROJECT}.kicad_sch`, "ampli_ht.kicad_sch", "sym-lib-table", JOBSET].every((n) => n in project),
        bom: /^"Refs","Value"/.test(text(other["parts.csv"]).replace(/^\xef\xbb\xbf/, "")),
      },
      { other: Object.keys(other), project: Object.keys(project), bom: text(other["parts.csv"]).slice(0, 80) },
    );

    alice.jobs.length = 0;
    await press(alice, "Run");
    await until(async () => alice.jobs.length === 1);
    await press(alice, "Stop");
    await ran(alice);
    const stopped = await rows(alice, "Jobs");
    const asks = alice.jobs.length;
    const [saved] = await Promise.all([alice.page.waitForEvent("download", { timeout: 60000 }), li(alice, "docs").getByRole("button", { name: /^Run / }).click()]);
    step(
      "R5 Stop ends it after a job; one download's Run saves it",
      { one: asks <= 2, rest: stopped.bom.mark === "stopped" && stopped.zip.mark === "stopped", saved: saved.suggestedFilename() === `${PROJECT}-sheets.pdf`, asked: alice.jobs.length === asks + 1 },
      { asks, stopped, name: saved.suggestedFilename() },
    );
  }

  if (runs("E1")) {
    if (!(await dialog(alice).isVisible())) await showJobsets(alice);
    const edit = async (id) => press(alice, `Edit ${(await rows(alice, "Jobs"))[id]?.title ?? (await rows(alice, "Downloads"))[id].title}`, li(alice, id));
    const fill = async (id, label, value) => {
      await li(alice, id).getByLabel(label, { exact: true }).fill(value);
      await li(alice, id).getByLabel(label, { exact: true }).press("Enter");
    };
    await edit("drill");
    await fill("drill", "Name", "Holes");
    await fill("drill", "Save as", "holes/");
    await press(alice, "Move Up", li(alice, "drill"));
    await press(alice, "Close", li(alice, "drill"));
    await edit("bom");
    await press(alice, "Remove", li(alice, "bom"));
    const removed = !(await li(alice, "bom").count());
    await press(alice, "Undo");
    const back = !!(await li(alice, "bom").count());
    await edit("future");
    await press(alice, "Remove", li(alice, "future"));
    await edit("docs");
    await li(alice, "docs").getByRole("switch", { name: "Holes" }).click();
    await inFile((s) => s.outputs[1].only.length === 2);
    const now = await setOf();
    step(
      "E1 what is changed is in the file, and nothing else",
      {
        rename: now.jobs[1].id === "drill" && now.jobs[1].description === "Holes" && now.jobs[1].settings.output_dir === "holes/",
        order: now.jobs.map((j) => j.id).join() === "drc,drill,gerbers,pdf,bom,copy,zip,run",
        undone: removed && back,
        only: now.outputs[1].only.join() === "drill,pdf",
        kept: JSON.stringify(now.jobs[0].settings) === JSON.stringify(Object.fromEntries(Object.entries(SET.jobs[0].settings).sort())) && now.outputs.length === 4 && now.meta.version === 1,
      },
      { now },
    );

    // (As the page writes it: a file like any other, so nobody's page loads anew)
    const write = async (set) => {
      const form = new FormData();
      form.append("files", new Blob([JSON.stringify(set)]), JOBSET);
      for (const [k, v] of [["paths", JSON.stringify([JOBSET])], ["exact", "1"]]) form.append(k, v);
      return (await fetch(`${base}/api/projects/${site.projectId}/files`, { method: "POST", body: form })).status;
    };
    await edit("gerbers");
    const name = li(alice, "gerbers").getByLabel("Name", { exact: true });
    await name.fill("Mine");
    const status = await write({ ...now, jobs: now.jobs.slice(0, 5) });
    await sleep(1500);
    const typed = await name.inputValue();
    await name.press("Enter");
    const told = await until(async () => /Somebody else changed this jobset/.test(await dialog(alice).locator(".dlg-error").textContent()), 15000);
    const shown = Object.keys(await rows(alice, "Jobs")).length;
    const kept = await setOf();
    await write(SET);
    const followed = await until(async () => Object.keys(await rows(alice, "Jobs")).length === SET.jobs.length, 15000);
    step("E2 somebody else's change isn't lost, and is shown", { typed: typed === "Mine", told, file: kept.jobs.length === 5, shown: shown === 5, followed }, { status, typed, shown, error: await dialog(alice).locator(".dlg-error").textContent() });
  }
  if (await dialog(alice).isVisible()) await press(alice, "Close", dialog(alice).locator(".dlg-actions"));

  if (runs("V1")) {
    const vera = await open("Vera", {}, await viewer(testAccount(dataDir, { login: "vera", name: "Vera", role: "viewer" })));
    await showJobsets(vera);
    await until(async () => (await rows(vera, "Downloads")).docs);
    const buttons = await dialog(vera).getByRole("button").evaluateAll((all) => all.filter((b) => b.getClientRects().length).map((b) => b.getAttribute("aria-label") ?? b.textContent));
    await li(vera, "docs").getByRole("button", { name: /^Run / }).click();
    await ran(vera);
    step("V1 a viewer runs it, and can't change it", { ran: (await rows(vera, "Jobs")).pdf.mark === "done", nothing: !buttons.some((b) => /Edit|Add|New/.test(b)) }, { buttons, note: await note(vera) });
    await vera.ctx.close();
  }

  if (runs("P1")) {
    const phone = await open("Phone", { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
    await showJobsets(phone);
    await until(async () => (await rows(phone, "Downloads")).docs);
    await press(phone, "Edit For the fab", li(phone, "fab"));
    const box = await dialog(phone).boundingBox();
    const wide = await ev(phone, () => document.querySelector("#jobsets").scrollWidth - document.querySelector("#jobsets").clientWidth);
    await phone.page.screenshot({ path: join(out, "p1-phone.png") });
    step("P1 the dialog fits a phone", { inside: box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 780, wide: wide <= 0 }, { box, wide });
    await phone.ctx.close();
  }

  if (runs("D1")) {
    const run = async (type, settings) => (await fetch(`${base}/api/projects/${site.projectId}/job`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type, settings }) })).json();
    const model = await run("pcb_export_3d", { format: "step", output_filename: "model/board.step" });
    const picture = await run("pcb_render", { format: "png", output_filename: "top.png", width: 320, height: 240 });
    const bytes = (r) => text(Buffer.from(r.files?.[0]?.data ?? "", "base64"));
    step(
      "D1 a 3D model and a rendering",
      { model: model.files?.[0]?.name === "model/board.step" && bytes(model).startsWith("ISO-10303-21"), picture: picture.files?.[0]?.name === "top.png" && bytes(picture).slice(1, 4) === "PNG" },
      { model: { ...model, files: model.files?.map((f) => f.name) }, picture: { ...picture, files: picture.files?.map((f) => f.name) } },
    );
  }

  if (runs("A1")) {
    await createDemo(PROJECT);
    const bob = await open("Bob2");
    await showJobsets(bob);
    const none = await dialog(bob).locator(".jobsets-none").textContent();
    await press(bob, "Close", dialog(bob).locator(".dlg-actions"));

    await menu(bob, "Fabrication Outputs…");
    const fab = bob.page.locator("#fab-outputs");
    const added = async (where) => until(async () => /Added to jobset /.test(await where.locator('[role="status"]').first().textContent()), 60000);
    await press(bob, "Add to Jobset", fab);
    const first = await added(fab);
    await bob.page.screenshot({ path: join(out, "a1.png") });
    await fab.getByRole("radio", { name: "Drill Files", exact: true }).click({ timeout: 5000 });
    await press(bob, "Add to Jobset", fab);
    await until(async () => (await setOf(`${PROJECT}.kicad_jobset`)).jobs.length === 2, 30000);
    await press(bob, "Cancel", fab);
    await ev(bob, () => window.sharedcopper.project.plotPanel.show());
    const plot = bob.page.locator("#sch-plot");
    await ev(bob, () => window.sharedcopper.views?.set?.("split"));
    await plot.locator('[data-option="drawingSheet"]').click();
    await press(bob, "Add to Jobset", plot);
    await until(async () => (await setOf(`${PROJECT}.kicad_jobset`)).jobs.length === 3, 30000);
    await press(bob, "Open Jobsets", plot);
    await dialog(bob).waitFor();
    const listed = await rows(bob, "Jobs");
    const set = await setOf(`${PROJECT}.kicad_jobset`);
    step(
      "A1 New Jobset by adding exports, with their options",
      {
        none: /exports and checks .* in one go/.test(none),
        first,
        types: set.jobs.map((j) => j.type).join() === "pcb_export_gerbers,pcb_export_drill,sch_export_plot_pdf",
        options: set.jobs[2].settings.plot_drawing_sheet === false,
        download: set.outputs.length === 1 && set.outputs[0].settings.output_path === "${PROJECTNAME}.zip",
        listed: Object.values(listed).map((r) => r.title).join() === "PCB: Export Gerbers,PCB: Export Drill Data,Schematic: Export PDF",
      },
      { none, listed, jobs: set.jobs.map((j) => [j.type, j.settings]), outputs: set.outputs },
    );

    await press(bob, "Add Job");
    const offered = await dialog(bob).getByRole("menuitem").allTextContents();
    await dialog(bob).getByRole("menuitem", { name: "Perform ERC", exact: true }).click();
    await bob.page.screenshot({ path: join(out, "a2.png") });
    const [saved] = await Promise.all([bob.page.waitForEvent("download", { timeout: 120000 }), press(bob, "Run", dialog(bob).locator(".dlg-actions"))]);
    const files = Object.keys(unzipSync(new Uint8Array(await readFile(await saved.path()))));
    await bob.page.screenshot({ path: join(out, "a2-ran.png") });
    step(
      "A2 a check from Add Job; the one download is saved by itself",
      { offered: ["Perform DRC", "Perform ERC", "Archive Project"].every((n) => offered.includes(n)), name: saved.suggestedFilename() === `${PROJECT}.zip`, files: files.some((f) => /erc/.test(f)) && files.some((f) => f.endsWith(".pdf")) && files.some((f) => f.endsWith(".drl")) && files.some((f) => f.endsWith("-top_copper.gbr")) },
      { offered, files },
    );
  }
  step("no page errors", { none: !pageErrors.length }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
