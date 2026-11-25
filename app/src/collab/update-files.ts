// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The project page's Update Files… (B3a): files changed in desktop KiCad go into the live project.
// Drop the changed files or the project's folder, see what would change (the server's dry run: one
// edit to the schematic, one to the PCB, the libraries and settings replaced), confirm, and then go
// on to Update PCB from Schematic, as in KiCad after editing the schematic. The API is
// POST /api/projects/<id>/files (server/src/projects.ts importFiles, docs/deploy.md).
//
// The page reloads after an import that replaced libraries or settings (its core read them when it
// opened); the URL's #after-import brings this dialog back on its last step after the reload.

import { DialogShell } from "./dialog-shell";

/** A dry run's or an import's answer (server/src/import.ts ImportResult), the parts shown here. */
interface DocImport {
  doc: string;
  seq: number;
  version: number | null;
  summary: string;
  ops: number;
  projectSettings: boolean;
  named: { added: string[]; removed: string[]; modified: string[] };
  exact: boolean;
}

export interface ImportAnswer {
  dryRun: boolean;
  import: number | null;
  documents: { schematic?: DocImport; board?: DocImport };
  files: { path: string; kind: string; action: "added" | "replaced" | "removed" | "unchanged" }[];
  versions: { schematic?: number; board?: number };
  warnings: string[];
  error?: string;
}

interface Chosen {
  file: File;
  /** Its path in a dropped or chosen folder ("" for a file chosen alone). */
  path: string;
}

/** The marker in the URL that brings the dialog back after the reload an import causes. */
const AFTER_IMPORT = "#after-import";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "U8, C33, C34, and 3 more". */
function listRefs(refs: string[], max = 8) {
  if (refs.length <= max) return refs.length < 3 ? refs.join(" and ") : `${refs.slice(0, -1).join(", ")}, and ${refs[refs.length - 1]}`;
  return `${refs.slice(0, max).join(", ")}, and ${refs.length - max} more`;
}

/** Every file under a dropped folder, with its path. */
async function readEntry(entry: FileSystemEntry, out: Chosen[]) {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    out.push({ file, path: entry.fullPath.replace(/^\//, "") });
  } else if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) break;
      for (const e of batch) await readEntry(e, out);
    }
  }
}

/** What the page gives the dialog. */
export interface UpdateFilesDeps {
  project: { id: string; name: string; hasBoard: boolean };
  /** The name this page goes by (the history's author). */
  user: () => string;
  /** Open Update PCB from Schematic (null: the project has no PCB, or the page cannot). */
  updatePcb: (() => void) | null;
}

export class UpdateFilesDialog {
  private readonly shell: DialogShell;
  private readonly drop: HTMLDivElement;
  private readonly dropText: HTMLSpanElement;
  private readonly filesInput: HTMLInputElement;
  private readonly folderInput: HTMLInputElement;
  private readonly preview: HTMLDivElement;
  private readonly next: HTMLDivElement;
  private chosen: Chosen[] = [];
  private step: "pick" | "checking" | "preview" | "applying" | "done" = "pick";
  /** The dry run the confirm stands for. */
  private plan: ImportAnswer | null = null;
  /** The last answer (tests). */
  last: ImportAnswer | null = null;

  constructor(private readonly deps: UpdateFilesDeps) {
    this.shell = new DialogShell("update-files-dialog", "Update Files", "Check Files", () => this.submit());
    this.shell.dialog.classList.add("update-files-dialog");

    const intro = document.createElement("p");
    intro.className = "dlg-note";
    intro.textContent =
      "Bring in files you changed in KiCad: schematic sheets, the project file, libraries, or the PCB. " +
      "Everyone sees each document's changes as one edit, which you can undo from History.";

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

    this.preview = document.createElement("div");
    this.preview.className = "update-preview";
    this.preview.setAttribute("aria-live", "polite");
    this.next = document.createElement("div");
    this.next.className = "dlg-confirm update-next";
    this.next.hidden = true;
    this.shell.body.append(intro, this.drop, this.filesInput, this.folderInput, this.preview, this.next);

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
      const entries = [...(e.dataTransfer?.items ?? [])].map((i) => i.webkitGetAsEntry?.()).filter((x): x is FileSystemEntry => !!x);
      if (entries.some((x) => x.isDirectory)) {
        const out: Chosen[] = [];
        void Promise.all(entries.map((x) => readEntry(x, out)))
          .then(() => this.choose(out))
          .catch((err) => (this.shell.error.textContent = `Couldn't read the folder: ${err}`));
      } else if (e.dataTransfer?.files.length) this.choose([...e.dataTransfer.files].map((file) => ({ file, path: "" })));
    });
  }

  /** Did the page just reload after an import from here? Then show its last step. */
  static afterReload() {
    return location.hash === AFTER_IMPORT;
  }

  open() {
    this.reset();
    this.shell.open();
  }

  /** Back after the reload an import caused: the import's result and the next step. */
  async reopenAfterImport() {
    history.replaceState(null, "", location.pathname + location.search);
    this.reset();
    this.shell.open();
    this.done(null);
  }

  private reset() {
    this.chosen = [];
    this.plan = null;
    this.step = "pick";
    this.drop.hidden = false;
    this.dropText.textContent = "Drop changed files or the project folder here";
    this.preview.replaceChildren();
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
    this.dropText.textContent = list.length ? plural(list.length, "file") + " chosen" : "Drop changed files or the project folder here";
    this.shell.ok.disabled = !list.length;
    this.shell.ok.textContent = "Check Files";
    this.step = "pick";
    // Check straight away: the summary is the next thing anyone wants
    if (list.length) void this.check();
  }

  private form(dryRun: boolean) {
    const form = new FormData();
    for (const c of this.chosen) form.append("files", c.file, c.file.name);
    form.append("paths", JSON.stringify(this.chosen.map((c) => c.path || c.file.name)));
    form.append("author", this.deps.user());
    if (dryRun) form.append("dryRun", "1");
    return form;
  }

  private async post(dryRun: boolean): Promise<ImportAnswer> {
    let res: Response;
    try {
      res = await fetch(`/api/projects/${encodeURIComponent(this.deps.project.id)}/files`, { method: "POST", body: this.form(dryRun) });
    } catch (err) {
      throw new Error(`Couldn't reach the server: ${err}`);
    }
    const body = (await res.json().catch(() => ({ error: `HTTP ${res.status}` }))) as ImportAnswer;
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
    return body;
  }

  /** The dry run: what would change, nothing changed. */
  private async check() {
    if (!this.chosen.length) return;
    this.step = "checking";
    this.shell.ok.disabled = true;
    this.shell.ok.textContent = "Checking…";
    this.preview.replaceChildren(this.note(`Checking ${plural(this.chosen.length, "file")}…`));
    try {
      const plan = await this.post(true);
      this.plan = this.last = plan;
      this.step = "preview";
      this.showPlan(plan);
      const nothing = !this.changes(plan);
      this.shell.ok.disabled = nothing;
      this.shell.ok.textContent = nothing ? "Nothing to Update" : "Update";
    } catch (err) {
      this.step = "pick";
      this.preview.replaceChildren();
      this.shell.error.textContent = `Couldn't check the files: ${(err as Error).message}`;
      this.shell.ok.disabled = false;
      this.shell.ok.textContent = "Check Files";
    }
  }

  /** How many changes the plan makes in all. */
  private changes(p: ImportAnswer) {
    return (p.documents.schematic?.ops ?? 0) + (p.documents.board?.ops ?? 0) + p.files.filter((f) => f.action !== "unchanged").length;
  }

  private note(text: string, cls = "dlg-note") {
    const el = document.createElement("p");
    el.className = cls;
    el.textContent = text;
    return el;
  }

  private showPlan(p: ImportAnswer) {
    const rows: HTMLElement[] = [];
    const doc = (label: string, d: DocImport | undefined) => {
      if (!d) return;
      const box = document.createElement("div");
      box.className = "update-doc";
      const h = document.createElement("strong");
      h.textContent = label;
      const what = document.createElement("span");
      what.textContent = d.ops ? d.summary : "No changes";
      box.append(h, what);
      const named = [
        d.named.added.length ? `Adds ${listRefs(d.named.added)}` : "",
        d.named.removed.length ? `Removes ${listRefs(d.named.removed)}` : "",
        d.named.modified.length ? `Changes ${listRefs(d.named.modified)}` : "",
      ].filter(Boolean);
      for (const n of named) box.append(this.note(n));
      rows.push(box);
    };
    doc("Schematic", p.documents.schematic);
    doc("PCB", p.documents.board);
    const files = p.files.filter((f) => f.action !== "unchanged");
    if (files.length) {
      const box = document.createElement("div");
      box.className = "update-doc";
      const h = document.createElement("strong");
      h.textContent = "Libraries and settings";
      box.append(h);
      const ul = document.createElement("ul");
      ul.className = "update-files";
      for (const f of files) {
        const li = document.createElement("li");
        li.textContent = `${f.path}: ${f.action}`;
        ul.append(li);
      }
      box.append(ul);
      rows.push(box);
    }
    if (!this.changes(p)) rows.push(this.note("These files match the project. Nothing to update."));
    for (const w of p.warnings) rows.push(this.note(w, "dlg-note update-warning"));
    this.preview.replaceChildren(...rows);
  }

  private async submit(): Promise<boolean> {
    if (this.step === "done") return true;
    if (this.step !== "preview" || !this.plan) {
      await this.check();
      return false;
    }
    this.step = "applying";
    this.shell.ok.disabled = true;
    this.shell.ok.textContent = "Updating…";
    // An import that replaces libraries or settings reloads this page: come back to the last step
    const reloads = this.plan.files.some((f) => f.action !== "unchanged");
    if (reloads) history.replaceState(null, "", AFTER_IMPORT);
    try {
      const r = await this.post(false);
      this.last = r;
      this.done(r);
    } catch (err) {
      if (reloads) history.replaceState(null, "", location.pathname + location.search);
      this.step = "preview";
      this.shell.ok.disabled = false;
      this.shell.ok.textContent = "Update";
      this.shell.error.textContent = `Couldn't update the files: ${(err as Error).message}`;
    }
    return false;
  }

  /** The last step: what the import made (@a r; null after a reload), then Update PCB. */
  private done(r: ImportAnswer | null) {
    this.step = "done";
    this.drop.hidden = true;
    this.shell.ok.disabled = false;
    this.shell.ok.textContent = "Close";
    const made = r
      ? [r.versions.schematic !== undefined ? `schematic version ${r.versions.schematic}` : "", r.versions.board !== undefined ? `PCB version ${r.versions.board}` : ""].filter(Boolean)
      : [];
    this.preview.replaceChildren(this.note(made.length ? `Files updated: ${made.join(" and ")}.` : "Files updated.", "dlg-question"));
    this.next.replaceChildren();
    if (this.deps.updatePcb && this.deps.project.hasBoard) {
      this.next.append(this.note("Next, update the PCB from the schematic to bring in new parts and connections.", "dlg-question"));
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
}
