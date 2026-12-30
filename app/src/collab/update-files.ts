// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The project page's Update Files… (B3a): files changed in desktop KiCad go into the live project.
// Drop the changed files or the project's folder, see what would change (the server's dry run: one
// version of the schematic, one of the PCB, the libraries and settings replaced), confirm, and then
// go on to Update PCB from Schematic, as in KiCad after editing the schematic. The API is
// POST /api/projects/<id>/files (server/src/projects.ts importFiles, docs/deploy.md).
//
// Open pages take replaced libraries in as they are (libraries.ts). They reload after an import that
// replaced settings (their cores read them when they opened); the URL's #after-import=<n> brings this dialog back on its last step after the reload,
// with import n from the project's import log.

import { inDesignBlock } from "../project-files";
import { Combo } from "./combo";
import { Segmented } from "./controls";
import { DialogShell } from "./dialog-shell";
import { localTime } from "./history-panel";
import { conflictText } from "./history-report";
import { addsBoard, planChanges, planNote, planReloads, planRows, readDrop, type Chosen, type ImportAnswer } from "./import-plan";

/** A line of the project's import log (server/src/import.ts ImportRecord), the parts used here. */
interface ImportRecord {
  n: number;
  files: { path: string; kind: string; action: string }[];
  versions: { schematic?: number; board?: number };
}

/** The versions a project's documents had at some time, and how many imports. */
interface ProjectState {
  schematic: number;
  board: number | null;
  imports: number;
}

/** GET /api/projects/<id>/bases: what the files may have been made from. */
interface Bases {
  now: ProjectState;
  /** What this browser downloaded, the newest first. */
  downloads: { state: ProjectState; at: number }[];
  names: { doc: "schematic" | "board"; seq: number; name: string; state: ProjectState; at: number }[];
}

const CURRENT = "Current version";
const sameState = (a: ProjectState, b: ProjectState) => a.schematic === b.schematic && a.board === b.board && a.imports === b.imports;

/** The marker in the URL that brings the dialog back after the reload an import causes. */
const AFTER_IMPORT = "#after-import=";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What the page gives the dialog. */
export interface UpdateFilesDeps {
  project: { id: string; name: string; hasBoard: boolean };
  /** The name this page goes by (the history's author). */
  user: () => string;
  /** Open Update PCB from Schematic (null: the project has no PCB, or the page cannot). */
  updatePcb: (() => void) | null;
}

/** What an import changed, for its last step: from the answer, or after a reload from the log. */
interface Outcome {
  versions: { schematic?: number; board?: number };
  /** Libraries or settings (the files outside the documents) were added, replaced or removed. */
  libraries: boolean;
  /** A board file was among the files. */
  board: boolean;
  /** The project had no board before. */
  newBoard: boolean;
  reloaded: boolean;
  /** Items someone changed after the check, which stayed as they are. */
  kept?: number;
}

/** What the files and the project both changed. */
const conflictIds = ({ conflicts: c }: ImportAnswer) => [...(c?.schematic ?? []), ...(c?.board ?? [])].map((x) => x.kiid).concat((c?.files ?? []).map((f) => f.path));

export class UpdateFilesDialog {
  private readonly shell: DialogShell;
  private readonly intro: HTMLParagraphElement;
  private readonly drop: HTMLDivElement;
  private readonly dropText: HTMLSpanElement;
  private readonly filesInput: HTMLInputElement;
  private readonly folderInput: HTMLInputElement;
  /** Which version the files were made from: what changed in the project since stays. */
  private readonly from: HTMLDivElement;
  private readonly preview: HTMLDivElement;
  private readonly next: HTMLDivElement;
  /** The versions to choose from, by what the list calls them (not the current one). */
  private bases = new Map<string, ProjectState>();
  private combo: Combo | null = null;
  /** The one chosen here (null: the newest download, or the current version). */
  private chosenBase: string | null = null;
  /** The version the plan compares the files with. */
  private base: ProjectState | null = null;
  /** The conflicts to take from the files. */
  private take = new Set<string>();
  private chosen: Chosen[] = [];
  private step: "pick" | "checking" | "preview" | "applying" | "done" = "pick";
  private checks = 0;
  /** The dry run the confirm stands for. */
  private plan: ImportAnswer | null = null;
  /** The last answer (tests). */
  last: ImportAnswer | null = null;

  constructor(private readonly deps: UpdateFilesDeps) {
    this.shell = new DialogShell("update-files-dialog", "Update Files", "Check Files", () => this.submit(), "update-files");
    this.shell.dialog.classList.add("update-files-dialog");

    const intro = (this.intro = document.createElement("p"));
    intro.className = "dlg-note";
    intro.textContent =
      "Bring in files you changed in desktop KiCad: schematic sheets, the PCB, libraries, 3D models, or the project file. " +
      "Schematic and PCB changes apply as one version each; the other files are replaced directly." +
      (deps.project.hasBoard ? " A PCB version can be restored from its History panel." : "");

    this.drop = document.createElement("div");
    this.drop.className = "drop update-drop";
    this.dropText = document.createElement("span");
    const buttons = document.createElement("div");
    buttons.className = "pick-buttons";
    const pickFiles = document.createElement("button");
    pickFiles.type = "button";
    pickFiles.textContent = "Choose Files…";
    const pickFolder = document.createElement("button");
    pickFolder.type = "button";
    pickFolder.textContent = "Choose Folder…";
    buttons.append(pickFiles, pickFolder);
    this.drop.append(this.dropText, buttons);
    this.filesInput = Object.assign(document.createElement("input"), { type: "file", multiple: true, hidden: true });
    this.folderInput = Object.assign(document.createElement("input"), { type: "file", multiple: true, hidden: true });
    this.folderInput.setAttribute("webkitdirectory", "");

    this.from = document.createElement("div");
    this.from.className = "update-from";
    this.from.hidden = true;
    this.preview = document.createElement("div");
    this.preview.className = "update-preview";
    this.preview.setAttribute("aria-live", "polite");
    this.next = document.createElement("div");
    this.next.className = "dlg-confirm update-next";
    this.next.hidden = true;
    this.shell.body.append(intro, this.drop, this.filesInput, this.folderInput, this.from, this.preview, this.next);

    pickFiles.addEventListener("click", () => this.filesInput.click());
    pickFolder.addEventListener("click", () => this.folderInput.click());
    this.filesInput.addEventListener("change", () => this.filesInput.files && this.choose([...this.filesInput.files].map((file) => ({ file, path: "" }))));
    this.folderInput.addEventListener("change", () => {
      if (this.folderInput.files) this.choose([...this.folderInput.files].map((file) => ({ file, path: file.webkitRelativePath || file.name })));
    });
    this.drop.addEventListener("dragover", (e) => {
      e.preventDefault();
      this.drop.classList.add("over");
    });
    this.drop.addEventListener("dragleave", () => this.drop.classList.remove("over"));
    this.drop.addEventListener("drop", (e) => {
      e.preventDefault();
      this.drop.classList.remove("over");
      if (e.dataTransfer)
        readDrop(e.dataTransfer)
          .then((files) => files.length && this.choose(files))
          .catch((err) => (this.shell.error.textContent = `Couldn't read the dropped files: ${(err as Error).message}`));
    });
  }

  /** The import this page reloaded after (#after-import=<n>; 0: the newest, when the reload came
   *  before the import's answer), or null. */
  static afterReload() {
    const m = new RegExp(`^${AFTER_IMPORT}(\\d*)$`).exec(location.hash);
    return m ? Number(m[1] || 0) : null;
  }

  /** @a files: chosen already (dropped on the page). */
  open(files: Chosen[] = []) {
    this.reset();
    this.shell.open();
    if (files.length) this.choose(files);
  }

  /** Back after the reload import @a n caused: what it made, and the next step. */
  async reopenAfterImport(n: number) {
    history.replaceState(null, "", location.pathname + location.search);
    this.reset();
    this.drop.hidden = true;
    this.shell.ok.disabled = false;
    this.shell.ok.textContent = "Close";
    this.step = "done";
    this.shell.open();
    let record: ImportRecord | undefined;
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(this.deps.project.id)}/imports`);
      const log = (await res.json()) as ImportRecord[];
      record = n ? log.find((r) => r.n === n) : log.at(-1);
    } catch {
      // shown without the versions below
    }
    this.done({
      versions: record?.versions ?? {},
      libraries: record ? record.files.some((f) => f.kind !== "schematic" && f.kind !== "board" && f.kind !== "project") : true,
      board: !!record?.files.some((f) => f.kind === "board"),
      newBoard: !!record && addsBoard(record.files),
      reloaded: true,
    });
  }

  private reset() {
    this.chosen = [];
    this.plan = null;
    this.step = "pick";
    this.drop.hidden = this.shell.cancel.hidden = this.intro.hidden = false;
    this.dropText.textContent = "Drop KiCad files or your project folder here";
    this.preview.replaceChildren();
    this.from.hidden = true;
    this.chosenBase = null;
    this.next.hidden = true;
    this.next.replaceChildren();
    this.shell.ok.hidden = false;
    this.shell.ok.disabled = true;
    this.shell.ok.textContent = "Check Files";
  }

  private choose(list: Chosen[]) {
    this.chosen = list;
    this.plan = null;
    this.preview.replaceChildren();
    this.shell.error.textContent = "";
    this.dropText.textContent =
      list.length === 1 ? `1 file chosen (${list[0].file.name})` : list.length ? `${list.length} files chosen` : "Drop KiCad files or your project folder here";
    this.shell.ok.disabled = !list.length;
    this.shell.ok.textContent = "Check Files";
    this.step = "pick";
    this.take.clear();
    // Check straight away: the summary is the next thing anyone wants
    if (list.length) void this.check();
  }

  private form(dryRun: boolean) {
    const form = new FormData();
    for (const c of this.chosen) form.append("files", c.file, c.file.name);
    form.append("paths", JSON.stringify(this.chosen.map((c) => c.path || c.file.name)));
    form.append("author", this.deps.user());
    const { schematic, board, imports } = this.base!;
    form.append("base", JSON.stringify({ schematic, ...(board !== null ? { board } : {}), imports }));
    if (this.take.size || !dryRun) form.append("take", JSON.stringify([...this.take]));
    if (dryRun) form.append("dryRun", "1");
    return form;
  }

  /** The server's answer; a network failure is a TypeError from fetch, told apart by the caller. */
  private async post(dryRun: boolean): Promise<ImportAnswer> {
    const res = await fetch(`/api/projects/${encodeURIComponent(this.deps.project.id)}/files`, { method: "POST", body: this.form(dryRun) });
    const body = (await res.json().catch(() => ({ error: `HTTP ${res.status}` }))) as ImportAnswer;
    if (!res.ok) throw Object.assign(new Error(body.error ?? `HTTP ${res.status}`), { status: res.status });
    return body;
  }

  /** What the files can be compared with, as the project is now; the choice shows when there is one. */
  private async loadBases() {
    const res = await fetch(`/api/projects/${encodeURIComponent(this.deps.project.id)}/bases`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { now, downloads, names } = (await res.json()) as Bases;
    const before = [...this.bases.keys()].join("\n");
    this.bases = new Map();
    // (Two downloads in one minute: the older one, which is never wrong: what both have changed alike is no conflict)
    for (const d of downloads) if (!sameState(d.state, now)) this.bases.set(`Downloaded ${localTime(d.at)}`, d.state);
    for (const n of names) if (!sameState(n.state, now)) this.bases.set(`${n.name} (${n.doc === "board" ? "PCB" : "schematic"} version ${n.seq})`, n.state);
    // The newest download, unless the project is still as it was then
    const newest = downloads.length && !sameState(downloads[0].state, now) ? [...this.bases.keys()][0] : CURRENT;
    const label = this.chosenBase !== null && (this.chosenBase === CURRENT || this.bases.has(this.chosenBase)) ? this.chosenBase : newest;
    this.base = this.bases.get(label) ?? now;
    this.from.hidden = !this.bases.size;
    if (!this.combo || before !== [...this.bases.keys()].join("\n")) {
      this.combo = new Combo("Based on", [CURRENT, ...this.bases.keys()], label, () => {
        const picked = this.combo!.get();
        if (!picked || picked === this.chosenBase) return;
        this.chosenBase = picked;
        this.take.clear();
        void this.check();
      });
      this.from.replaceChildren(this.combo.el, this.note("The version you started from in KiCad. Edits made here since then stay."));
    } else if (this.combo.get() !== label) this.combo.input.value = label;
  }

  /** The dry run: what would change, nothing changed. */
  /** @a conflict: the one whose choice just changed (the plan stays on screen until the new one is there). */
  private async check(conflict?: string) {
    if (!this.chosen.length) return;
    this.step = "checking";
    this.shell.error.textContent = "";
    this.shell.ok.disabled = true;
    this.shell.ok.textContent = "Checking…";
    if (conflict === undefined) this.preview.replaceChildren(this.note(`Checking ${plural(this.chosen.length, "file")}…`));
    const check = (this.checks += 1);
    try {
      await this.loadBases();
      const plan = await this.post(true);
      // (A newer check: that one shows)
      if (this.checks !== check) return;
      this.plan = this.last = plan;
      this.step = "preview";
      this.showPlan(plan);
      if (conflict !== undefined) this.preview.querySelector<HTMLElement>(`[data-conflict="${CSS.escape(conflict)}"] [aria-checked="true"]`)?.focus();
      this.shell.ok.disabled = !planChanges(plan);
      this.shell.ok.textContent = "Update Files";
    } catch (err) {
      if (this.checks !== check) return;
      this.step = "pick";
      this.preview.replaceChildren();
      this.shell.ok.disabled = false;
      this.shell.ok.textContent = "Check Files";
      const e = err as Error & { status?: number };
      if (e.status === 400 && /^nothing to import/.test(e.message)) {
        this.preview.replaceChildren(this.note("None of these files belong to this project. Nothing to update."));
        this.shell.ok.disabled = true;
      } else if (err instanceof TypeError) this.shell.error.textContent = `Couldn't reach the server to check files: ${e.message}`;
      else this.shell.error.textContent = `Couldn't check files: ${e.message}`;
    }
  }

  private chose(ext: RegExp) {
    return this.chosen.some((c) => ext.test(c.file.name) && !inDesignBlock(c.path));
  }

  private note(text: string, cls = "dlg-note") {
    const el = document.createElement("p");
    el.className = cls;
    el.textContent = text;
    return el;
  }

  private showPlan(p: ImportAnswer) {
    // (A board dropped where the project has none takes the project's name: new-board.ts asBoardOf)
    const renamed = this.chosen.find((c) => /\.kicad_pcb$/i.test(c.file.name) && c.path && c.path.split("/").at(-1) !== c.file.name);
    this.preview.replaceChildren(
      ...planRows(p, this.chosen.map((c) => c.path || c.file.name), "Libraries and settings", renamed?.file.name),
      ...this.conflictRows(p),
      ...(planChanges(p) ? [] : [planNote(p.conflicts ? "Every conflict is set to Keep live. Nothing to update." : "These files already match the project. Nothing to update.")]),
    );
  }

  /** What the files and the project both changed, each with its choice. */
  private conflictRows(p: ImportAnswer): HTMLElement[] {
    const { schematic = [], board = [], files = [] } = p.conflicts ?? {};
    const all = [
      ...[...schematic, ...board].map((c) => ({ id: c.kiid, label: c.label, said: conflictText(c, localTime, true), taken: c.taken })),
      ...files.map((f) => ({ id: f.path, label: f.path, said: `Changed here by ${f.by.author}, ${localTime(f.by.at)}`, taken: f.taken })),
    ];
    if (!all.length) return [];
    const box = document.createElement("div");
    box.className = "update-doc update-conflicts";
    const title = document.createElement("strong");
    title.textContent = plural(all.length, "conflict");
    const list = document.createElement("ul");
    for (const c of all) {
      const li = document.createElement("li");
      const name = document.createElement("strong");
      name.textContent = c.label;
      const said = document.createElement("span");
      said.textContent = c.said;
      const pick = new Segmented<"live" | "files">(`${c.label}: keep live or use the files`, [["live", "Keep live"], ["files", "Use files"]], c.taken ? "files" : "live", (v) => {
        if (v === "files") this.take.add(c.id);
        else this.take.delete(c.id);
        void this.check(c.id);
      });
      pick.el.classList.add("compact");
      pick.el.dataset.conflict = c.id;
      li.append(name, said, pick.el);
      list.append(li);
    }
    box.append(title, planNote("Changed in both your files and the live project."), list);
    return [box];
  }

  private async submit(): Promise<boolean> {
    if (this.step === "done") return true;
    if (this.step !== "preview" || !this.plan) {
      await this.check();
      return false;
    }
    const asked = new Set(conflictIds(this.plan));
    this.step = "applying";
    this.shell.ok.disabled = true;
    this.shell.ok.textContent = "Updating…";
    // An import that reloads this page: come back to the last step
    const reloads = planReloads(this.plan);
    if (reloads) history.replaceState(null, "", AFTER_IMPORT);
    try {
      const r = await this.post(false);
      this.last = r;
      if (reloads && r.import) history.replaceState(null, "", `${AFTER_IMPORT}${r.import}`);
      this.done({
        versions: r.versions,
        libraries: r.files.some((f) => f.action !== "unchanged"),
        board: this.chose(/\.kicad_pcb$/i),
        newBoard: addsBoard(r.files),
        reloaded: false,
        kept: conflictIds(r).length - conflictIds(r).filter((id) => asked.has(id)).length,
      });
    } catch (err) {
      if (reloads) history.replaceState(null, "", location.pathname + location.search);
      this.step = "preview";
      this.shell.ok.disabled = false;
      this.shell.ok.textContent = "Update Files";
      const e = err as Error;
      this.shell.error.textContent =
        err instanceof TypeError
          ? `Lost connection while updating: ${e.message}. Reload to verify whether the changes were applied.`
          : `Couldn't update files: ${e.message}`;
    }
    return false;
  }

  /** The last step: what the import made, then (if it can matter) Update PCB from Schematic. */
  private done(o: Outcome) {
    this.step = "done";
    this.drop.hidden = this.from.hidden = true;
    this.shell.ok.disabled = false;
    this.shell.ok.textContent = "Close";
    // (Nothing left to cancel, or to explain)
    this.shell.cancel.hidden = this.intro.hidden = true;
    const made = [o.versions.schematic !== undefined ? `schematic version ${o.versions.schematic}` : "", o.versions.board !== undefined ? `PCB version ${o.versions.board}` : ""].filter(Boolean);
    const what = o.newBoard ? "Files updated: the project has a board now." : made.length ? `Files updated: ${made.join(" and ")}.` : o.libraries ? "Files updated: libraries, 3D models, or settings replaced." : "Files updated.";
    this.preview.replaceChildren(this.note(o.reloaded && !o.newBoard ? `${what} The page reloaded for the new settings.` : what, "dlg-question"));
    if (o.kept) this.preview.append(planNote(`${plural(o.kept, "item")} changed here while you reviewed the preview, so the live ${o.kept === 1 ? "edit was" : "edits were"} kept. Run Update Files again to use your files instead.`, true));
    this.next.replaceChildren();
    this.next.hidden = true;
    const schematic = o.versions.schematic !== undefined;
    const line =
      schematic && o.board
        ? "If you haven't already synced the board in desktop KiCad, run Update PCB from Schematic."
        : schematic || o.libraries
          ? "Next, run Update PCB from Schematic to bring new parts and connections onto the board."
          : "";
    this.shell.ok.focus();
    if (!line || !this.deps.updatePcb || !this.deps.project.hasBoard) return;
    this.next.append(this.note(line, "dlg-question"));
    const b = document.createElement("button");
    b.type = "button";
    b.className = "primary-btn";
    b.textContent = "Update PCB from Schematic…";
    b.addEventListener("click", () => {
      this.shell.dialog.close("ok");
      this.deps.updatePcb?.();
    });
    const row = document.createElement("div");
    row.className = "dlg-actions";
    row.append(b);
    this.next.append(row);
    this.next.hidden = false;
    b.focus();
  }
}
