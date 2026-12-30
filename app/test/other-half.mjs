// SPDX-License-Identifier: AGPL-3.0-or-later
// The half a design is missing, end to end (P6 d; app/src/new-board.ts), with the document server (data dir) and headless
// Chromium pages, on KiCad's complex_hierarchy demo uploaded without its board, and its board uploaded alone. Alice is an
// owner, Olga another, Vera a viewer of an organization of its own.
//   H1  a project without a board: a Board view that says so, next to the schematic; no Split, nothing remembered
//   H2  Create Board: every open page reloads with an empty board beside the schematic, and Update PCB from Schematic opens
//       for whoever made it, and puts the parts on it
//   H3  a viewer isn't offered a board, and the API refuses them; a second board is refused
//   H4  a .kicad_pcb dropped there, whatever its name, is the project's board, after Update Files says so
//   H5  git: the board is in the commits from when it was added; a push can add one
//   H6  a board alone: Add a Schematic makes it a project at the same address, with its edits, its history, and its rules
//   H7  a board uploaded without a project file gets one with its schematic, and Board Setup can change it
//   H8  viewers aren't offered a schematic, and the API refuses them; a second schematic is refused
//
//   node other-half.mjs <library-editor.mjs's arguments>
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { testAccount, testSession } from "../../server/test/test-org.ts";
import { base, context, crashed, dataDir, demo, ev, finish, git, out, pageErrors, PROJECT, renderer, runs, step, until, viewer, watch, zipSync } from "./library-harness.mjs";

const ORG = "bench";
const some = (...ids) => ids.some(runs);
const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });
const cookie = (account) => ({ cookie: account.cookie });
const get = async (path) => (await fetch(`${base}${path}`)).json();
const post = async (path, body, headers = {}) => {
  const res = await fetch(`${base}${path}`, { method: "POST", body, headers });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const footprints = (text) => (text.match(/^\t\(footprint "/gm) ?? []).length;
const boardFile = async (id, seq) => (await fetch(`${base}/api/boards/${id}/download?format=native${seq === undefined ? "" : `&seq=${seq}`}`)).text();

// ---- Uploads
const all = await demo();
const PCB = `${PROJECT}.kicad_pcb`;
async function uploadSchematic() {
  const form = new FormData();
  form.append("zip", new Blob([zipSync(Object.fromEntries(Object.entries(all).filter(([p]) => p !== PCB).map(([p, d]) => [`${PROJECT}/${p}`, new Uint8Array(d)])))]), `${PROJECT}.zip`);
  form.set("org", ORG);
  const up = await post("/api/projects", form);
  if (up.status !== 201) throw new Error(`upload: ${JSON.stringify(up)}`);
  return up.body;
}
async function uploadBoard(withPro, dru) {
  const form = new FormData();
  form.append("pcb", new Blob([all[PCB]]), PCB);
  if (withPro) form.append("pro", new Blob([all[`${PROJECT}.kicad_pro`]]), `${PROJECT}.kicad_pro`);
  if (dru) form.append("dru", new Blob([dru]), `${PROJECT}.kicad_dru`);
  form.set("org", ORG);
  const up = await post("/api/boards", form);
  if (up.status !== 201) throw new Error(`upload: ${JSON.stringify(up)}`);
  return up.body;
}

// ---- Pages
const at = (url) => `${base}${url}${url.includes("?") ? "&" : "?"}renderer=${renderer}`;
const schematicUp = (p) => p.page.waitForFunction(() => window.sharedcopper?.project?.session?.connected, null, { timeout: 180000 });
const boardUp = (p) => p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected, null, { timeout: 180000 });
const bothUp = (p) => p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.project?.session?.connected, null, { timeout: 180000 });
async function open(ctx, name, url, up) {
  const p = watch(name, await ctx.newPage());
  await p.page.goto(at(url));
  await up(p);
  return p;
}
const modes = (p) => ev(p, () => [...document.querySelectorAll("#view-switch [role=radio]")].filter((b) => b.offsetParent).map((b) => b.dataset.mode).join());
const mode = (p) => ev(p, () => document.getElementById("stages").dataset.mode);
const chooseMode = (p, m) => p.page.click(`#view-switch [data-mode="${m}"]`);
async function menu(p) {
  await p.page.click("#doc-menu-btn");
  const labels = await ev(p, () => [...document.querySelectorAll(".popup-menu [role=menuitem]")].map((m) => m.dataset.label));
  return labels;
}

try {
  const { cookie: admin } = testSession();
  const made = await fetch(`${base}/api/auth/organization/create`, { method: "POST", headers: { cookie: admin, origin: base, "content-type": "application/json" }, body: JSON.stringify({ name: "Bench", slug: ORG }) });
  if (!made.ok) throw new Error(`the organization: HTTP ${made.status} ${await made.text()}`);
  testSession("Alice");
  testAccount(dataDir, { login: "alice", name: "Alice", role: "owner", in: ORG });
  const olga = testAccount(dataDir, { login: "olga", name: "Olga", role: "owner", in: ORG });
  const vera = testAccount(dataDir, { login: "vera", name: "Vera", role: "viewer", in: ORG });
  const alice = await context("Alice");

  if (some("H1", "H2", "H3")) {
    const project = await uploadSchematic();
    const p = await open(alice, "Alice", project.url, schematicUp);
    await p.page.waitForSelector("#view-switch:not([hidden])", { timeout: 60000 });
    const first = { mode: await mode(p), modes: await modes(p) };
    await chooseMode(p, "board");
    const pane = await p.page.innerText(".no-board");
    await shot(p, "h1-no-board");
    await p.page.reload();
    await schematicUp(p);
    await p.page.waitForSelector("#view-switch:not([hidden])", { timeout: 60000 });
    step("H1 a project without a board: a Board view that says so, next to the schematic", {
      schematicFirst: first.mode === "sch" && first.modes.split(",").sort().join() === "board,sch",
      says: /^This project doesn't have a board yet\.\s+Create Board\s+Already have one\?/.test(pane),
      notRemembered: (await mode(p)) === "sch",
    }, { first, pane });

    const veraCtx = await viewer(vera);
    const v = await open(veraCtx, "Vera", project.url, schematicUp);
    await until(async () => !(await v.page.$(".loading")), 10000);
    const refused = await post(`/api/projects/${project.id}/board`, undefined, cookie(vera));
    const viewed = { modes: await modes(v), refused: refused.status };

    const o = await open(await viewer(olga), "Olga", project.url, schematicUp);
    await chooseMode(p, "board");
    await p.page.click(".no-board button");
    await Promise.all([bothUp(p), bothUp(o), bothUp(v)]);
    await p.page.waitForSelector("#sch-update-pcb:not([hidden])", { timeout: 60000 });
    const after = await get(`/api/projects/${project.id}`);
    const update = p.page.locator("#sch-update-pcb button", { hasText: /^Update PCB$/ });
    const enabled = await until(() => update.isEnabled(), 60000);
    await shot(p, "h2-created");
    await update.click();
    const placed = await until(async () => footprints(await boardFile(after.board)) > 40, 60000);
    // (The new parts are brought into view)
    const seen = await until(
      () =>
        ev(p, () => {
          const { collab } = window.sharedcopper;
          const r = document.getElementById("stage").getBoundingClientRect();
          const items = collab.tool.selectedItems;
          return items.length > 40 && items.every((i) => {
            const c = collab.view.worldToCss(i.bbox[0], i.bbox[1]);
            return c.x >= 0 && c.y >= 0 && c.x <= r.width && c.y <= r.height;
          });
        }),
      15000,
    );
    const olgas = await until(async () => (await ev(o, () => window.sharedcopper.collab.session.serverSeq)) > 0, 30000);
    await shot(p, "h2-updated");
    step("H2 Create Board: every page has both, and Update PCB from Schematic puts the parts on it", {
      split: (await mode(p)) === "split" && (await mode(o)) === "split",
      hash: !new URL(p.page.url()).hash,
      others: !(await o.page.isVisible("#sch-update-pcb")),
      enabled, placed, seen, olgas,
      file: after.files.some((f) => f.path === PCB && f.kind === "board"),
    }, { url: p.page.url(), board: after.board });

    const second = await post(`/api/projects/${project.id}/board`);
    step("H3 a viewer isn't offered a board, and is refused; so is a second board", {
      offered: viewed.modes === "",
      refused: viewed.refused === 403,
      second: second.status === 409 && second.body.error === "This project already has a board.",
    }, { viewed, second });
    for (const x of [p, o, v]) await x.page.close();
  }

  if (runs("H4")) {
    const project = await uploadSchematic();
    const p = await open(alice, "Alice", project.url, schematicUp);
    await p.page.waitForSelector("#view-switch:not([hidden])", { timeout: 60000 });
    await chooseMode(p, "board");
    const preview = () => p.page.innerText("#update-files-dialog .update-preview");
    const plans = async () => (await until(async () => /Add complex_hierarchy\.kicad_pcb/.test(await preview()), 60000)) && (await preview());
    // Chosen with the button, then not
    const [picker] = await Promise.all([p.page.waitForEvent("filechooser"), p.page.click('.no-board button:text-is("Choose Board File…")')]);
    await picker.setFiles({ name: "rev-b.kicad_pcb", mimeType: "application/octet-stream", buffer: all[PCB] });
    const chosen = await plans();
    await p.page.click('#update-files-dialog button:text-is("Cancel")');
    await p.page.locator(".no-board").evaluate((el, text) => {
      const data = new DataTransfer();
      data.items.add(new File([text], "rev-b.kicad_pcb"));
      el.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: data }));
      el.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }));
    }, all[PCB].toString("utf8"));
    const plan = await plans();
    await shot(p, "h4-plan");
    await p.page.click('#update-files-dialog button[type=submit]:text-is("Update Files")');
    await bothUp(p);
    const said = await until(async () => /has a board now/.test(await preview()), 60000);
    await shot(p, "h4-added");
    const after = await get(`/api/projects/${project.id}`);
    const focus = await ev(p, () => document.activeElement?.textContent);
    step("H4 a .kicad_pcb dropped or chosen, whatever its name, is the project's board", {
      chosen: !!chosen && chosen === plan,
      planned: /^PCB\s+Add complex_hierarchy\.kicad_pcb \(renamed from rev-b\.kicad_pcb to match the project\)\s+Adding a board will reload/.test(plan),
      said,
      focus: focus === "Close",
      parts: footprints(await boardFile(after.board)) === footprints(all[PCB].toString("utf8")) || footprints(await boardFile(after.board)) > 40,
      shown: (await mode(p)) === "split",
    }, { chosen, plan, focus, now: await preview() });
    await p.page.close();
  }

  if (runs("H5")) {
    const clone = async (project, name) => {
      await git(out, "clone", "-q", `${base}${project.url}.git`, join(out, name));
      return join(out, name);
    };
    // Added on the page: a clone from before pulls it
    const a = await uploadSchematic();
    const dirA = await clone(a, "clone-a");
    const before = (await readdir(dirA)).includes(PCB);
    const added = await post(`/api/projects/${a.id}/board`);
    await git(dirA, "pull", "-q");
    const pulled = await readFile(join(dirA, PCB), "utf8");
    const logA = await git(dirA, "log", "--format=%s", "--", PCB);
    // A clone made only now has the same commits
    const again = await clone(a, "clone-a2");
    const same = (await git(again, "rev-parse", "HEAD")) === (await git(dirA, "rev-parse", "HEAD"));
    // Pushed
    const b = await uploadSchematic();
    const dirB = await clone(b, "clone-b");
    await writeFile(join(dirB, PCB), all[PCB]);
    await git(dirB, "add", PCB);
    await git(dirB, "commit", "-q", "-m", "The board");
    await git(dirB, "push", "-q", "origin", "HEAD:master");
    const afterB = await get(`/api/projects/${b.id}`);
    await git(dirB, "pull", "-q", "--no-rebase");
    step("H5 git: the board is there from the commit that added it, and a push can add one", {
      before: !before,
      added: added.status === 201 && !!added.body.board,
      pulled: pulled.startsWith("(kicad_pcb") && footprints(pulled) === 0,
      commit: logA.trim() === "Update files (New board)",
      same,
      pushed: !!afterB.board && footprints(await boardFile(afterB.board)) > 40,
    }, { logA, added, board: afterB.board });
  }

  const RULES = '(version 1)\n(rule "Wide gaps"\n  (constraint clearance (min 0.3mm))\n)\n';
  if (runs("H6")) {
    const b = await uploadBoard(true, RULES);
    const p = await open(alice, "Alice", b.url, boardUp);
    const o = await open(await viewer(olga), "Olga", b.url, boardUp);
    // An edit before, for the history
    const uploaded = await boardFile(b.id);
    const unlocked = uploaded.split(/^\t\(footprint /m).slice(1).filter((f) => !/^\t\t\(locked yes\)/m.test(f)).map((f) => /^\t\t\(uuid "([^"]+)"/m.exec(f)[1]);
    await ev(p, (kiids) => window.sharedcopper.collab.select(kiids), unlocked.slice(0, 5));
    await p.page.keyboard.press("Delete");
    const seq = await until(async () => ev(p, () => window.sharedcopper.collab.session.settled(20000).then(() => window.sharedcopper.collab.session.serverSeq)), 30000);
    const edited = await boardFile(b.id);
    const items = await menu(p);
    await p.page.click('.popup-menu [role=menuitem][data-label="Add a Schematic…"]');
    await shot(p, "h6-dialog");
    const focused = await ev(p, () => document.activeElement?.textContent);
    await p.page.click('#add-schematic button[type=submit]:text-is("Add Schematic")');
    await Promise.all([bothUp(p), bothUp(o)]);
    await shot(p, "h6-added");
    const board = await get(`/api/boards/${b.id}`);
    const project = board.project && (await get(`/api/projects/${board.project}`));
    const files = Object.fromEntries((project?.files ?? []).map((f) => [f.path, f.kind]));
    const history = await get(`/api/boards/${b.id}/history`);
    const rules = await (await fetch(`${base}/api/projects/${board.project}/files/${PROJECT}.kicad_dru`)).text();
    const dir = join(out, "clone-c");
    await git(out, "clone", "-q", `${base}${project.url}.git`, dir);
    const log = await git(dir, "log", "--format=%s", "--", PCB);
    const undone = await boardFile(b.id, 0);
    step("H6 Add a Schematic: the board is a project at the same address, with its edits, its history, and its rules", {
      focused: focused === "Add Schematic",
      offered: items.includes("Add a Schematic…") && items.includes("Delete board…"),
      address: new URL(p.page.url()).pathname === b.url && project?.url === b.url,
      board: project?.board === b.id && board.seq === seq && seq > 0,
      edits: (await boardFile(b.id)) === edited && footprints(edited) === footprints(uploaded) - 5,
      history: history.versions.some((x) => x.seq === seq) && footprints(undone) === footprints(uploaded),
      files: files[`${PROJECT}.kicad_sch`] === "schematic" && files[PCB] === "board" && files[`${PROJECT}.kicad_pro`] === "project",
      rules: rules.includes("Wide gaps"),
      sheets: project?.sheets.length === 1,
      split: (await mode(p)) === "split" && (await mode(o)) === "split",
      git: log.trim().split("\n").length >= 2,
      menu: (await menu(p)).includes("Delete project…"),
    }, { items, seq, url: p.page.url(), files, log });
    await p.page.keyboard.press("Escape");
    for (const x of [p, o]) await x.page.close();
  }

  if (some("H7", "H8")) {
    const b = await uploadBoard(false);
    const veraCtx = await viewer(vera);
    const v = await open(veraCtx, "Vera", b.url, boardUp);
    // (A viewer's ⋯ menu has what they can do)
    const items = (await v.page.isVisible("#doc-menu-btn")) ? await menu(v) : [];
    const refused = await post(`/api/boards/${b.id}/schematic`, undefined, cookie(vera));
    const p = await open(alice, "Alice", b.url, boardUp);
    const added = await post(`/api/boards/${b.id}/schematic`);
    await Promise.all([bothUp(p), bothUp(v)]);
    const info = await get(`/api/boards/${b.id}`);
    const setup = await ev(p, async () => {
      const s = window.sharedcopper.collab.session;
      return { pro: s.connected, readOnly: s.readOnly };
    });
    await menu(p);
    await p.page.click('.popup-menu [role=menuitem][data-label="Board Setup…"]');
    const opened = await until(() => p.page.isVisible("#board-setup"), 30000);
    await shot(p, "h7-setup");
    step("H7 a board without a project file has one with its schematic", {
      added: added.status === 201 && added.body.board === b.id,
      projectFile: info.projectFile === true && info.hasPro === true,
      parts: footprints(await boardFile(b.id)) > 40,
      opened,
    }, { added: added.status, setup, info });
    const second = await post(`/api/boards/${b.id}/schematic`);
    step("H8 a viewer isn't offered a schematic, and is refused; so is a second one", {
      offered: !items.includes("Add a Schematic…"),
      refused: refused.status === 403,
      second: second.status === 409 && second.body.error === "This board already has a schematic.",
    }, { items, refused, second });
    for (const x of [p, v]) await x.page.close();
  }

  step("no page error", { none: pageErrors.length === 0 }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
