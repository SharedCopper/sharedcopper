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

import { inDesignBlock, isLibraryFile, isModelFile } from "../project-files";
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

type FileAction = "added" | "replaced" | "removed" | "unchanged";

export interface ImportAnswer {
  dryRun: boolean;
  import: number | null;
  documents: { schematic?: DocImport; board?: DocImport };
  files: { path: string; kind: string; action: FileAction }[];
  versions: { schematic?: number; board?: number };
  warnings: string[];
  error?: string;
}

/** A line of the project's import log (server/src/import.ts ImportRecord), the parts used here. */
interface ImportRecord {
  n: number;
  files: { path: string; kind: string; action: string }[];
  versions: { schematic?: number; board?: number };
}

export interface Chosen {
  file: File;
  /** Its path in a dropped or chosen folder ("" for a file chosen alone). */
  path: string;
}

/** The marker in the URL that brings the dialog back after the reload an import causes. */
const AFTER_IMPORT = "#after-import=";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "U8, C33, C34, and 3 more". */
function listRefs(refs: string[], max = 8) {
  if (refs.length <= max) return refs.length < 3 ? refs.join(" and ") : `${refs.slice(0, -1).join(", ")}, and ${refs[refs.length - 1]}`;
  return `${refs.slice(0, max).join(", ")}, and ${refs.length - max} more`;
}

/** The history's summary of an edit ("Edited 105 symbols, drew 96 wires, and 265 other edits") as
 *  what an import would do ("Edits 105 symbols, draws 96 wires, and makes 265 other edits"). */
export function willDo(summary: string) {
  const verbs: Record<string, string> = {
    edited: "edits", drew: "draws", placed: "places", routed: "routes", deleted: "deletes", moved: "moves",
    rotated: "rotates", added: "adds", filled: "fills", changed: "changes",
  };
  const s = summary
    .replace(/\bchanged the project settings\b/i, "changed project settings")
    .replace(/\b(\d+) other edits?\b/, (_, n: string) => `makes ${n} other edit${n === "1" ? "" : "s"}`)
    .replace(/\b(edited|drew|placed|routed|deleted|moved|rotated|added|filled|changed)\b/gi, (w) => verbs[w.toLowerCase()] ?? w);
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const FILE_VERB: Record<FileAction, string> = { added: "Add", replaced: "Replace", removed: "Remove", unchanged: "Keep" };

/** Every file under a dropped folder, with its path. */
export async function readEntry(entry: FileSystemEntry, out: Chosen[]) {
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

/** What an import changed, for its last step: from the answer, or after a reload from the log. */
interface Outcome {
  versions: { schematic?: number; board?: number };
  /** Libraries or settings (the files outside the documents) were added, replaced or removed. */
  libraries: boolean;
  /** A board file was among the files. */
  board: boolean;
  reloaded: boolean;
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
    this.shell = new DialogShell("update-files-dialog", "Update Files", "Check Files", () => this.submit(), "update-files");
    this.shell.dialog.classList.add("update-files-dialog");

    const intro = document.createElement("p");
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

  /** The import this page reloaded after (#after-import=<n>; 0: the newest, when the reload came
   *  before the import's answer), or null. */
  static afterReload() {
    const m = new RegExp(`^${AFTER_IMPORT}(\\d*)$`).exec(location.hash);
    return m ? Number(m[1] || 0) : null;
  }

  open() {
    this.reset();
    this.shell.open();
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
      reloaded: true,
    });
  }

  private reset() {
    this.chosen = [];
    this.plan = null;
    this.step = "pick";
    this.drop.hidden = false;
    this.dropText.textContent = "Drop KiCad files or your project folder here";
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
    this.dropText.textContent =
      list.length === 1 ? `1 file chosen (${list[0].file.name})` : list.length ? `${list.length} files chosen` : "Drop KiCad files or your project folder here";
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

  /** The server's answer; a network failure is a TypeError from fetch, told apart by the caller. */
  private async post(dryRun: boolean): Promise<ImportAnswer> {
    const res = await fetch(`/api/projects/${encodeURIComponent(this.deps.project.id)}/files`, { method: "POST", body: this.form(dryRun) });
    const body = (await res.json().catch(() => ({ error: `HTTP ${res.status}` }))) as ImportAnswer;
    if (!res.ok) throw Object.assign(new Error(body.error ?? `HTTP ${res.status}`), { status: res.status });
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
      this.shell.ok.disabled = !this.changes(plan);
      this.shell.ok.textContent = "Update Files";
    } catch (err) {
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

  /** How many changes the plan makes in all. */
  private changes(p: ImportAnswer) {
    return (p.documents.schematic?.ops ?? 0) + (p.documents.board?.ops ?? 0) + p.files.filter((f) => f.action !== "unchanged").length;
  }

  /** Whether open pages reload for it: files their cores read as they opened, not libraries or 3D models. */
  private reloads(p: ImportAnswer) {
    return p.files.some((f) => f.action !== "unchanged" && !isLibraryFile(f.path) && !isModelFile(f.path));
  }

  /** The project file among the chosen files, if any (it is in both documents, shown as a file). */
  private chosenPro() {
    return this.chosen.find((c) => /\.kicad_pro$/i.test(c.file.name));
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
    const rows: HTMLElement[] = [];
    // The documents the drop has files of: the sheets, the PCB (the project file is a file line)
    const doc = (label: string, d: DocImport | undefined, shown: boolean) => {
      if (!d || !shown) return;
      const box = document.createElement("div");
      box.className = "update-doc";
      const h = document.createElement("strong");
      h.textContent = label;
      const what = document.createElement("span");
      what.textContent = d.ops ? willDo(d.summary) : "No changes";
      box.append(h, what);
      const named = [
        d.named.added.length ? `Adds ${listRefs(d.named.added)}` : "",
        d.named.removed.length ? `Removes ${listRefs(d.named.removed)}` : "",
        d.named.modified.length ? `Edits ${listRefs(d.named.modified)}` : "",
      ].filter(Boolean);
      for (const n of named) box.append(this.note(n));
      rows.push(box);
    };
    doc("Schematic", p.documents.schematic, this.chose(/\.kicad_sch$/i));
    doc("PCB", p.documents.board, this.chose(/\.kicad_pcb$/i));
    const lines: string[] = p.files.filter((f) => f.action !== "unchanged").map((f) => `${FILE_VERB[f.action]} ${f.path}`);
    const pro = this.chosenPro();
    if (pro && (p.documents.schematic?.projectSettings || p.documents.board?.projectSettings))
      lines.unshift(`Replace ${pro.file.name}${p.documents.board?.projectSettings ? " (the PCB's design rules and net classes with it)" : ""}`);
    if (lines.length) {
      const box = document.createElement("div");
      box.className = "update-doc";
      const h = document.createElement("strong");
      h.textContent = "Libraries and settings";
      box.append(h);
      const ul = document.createElement("ul");
      ul.className = "update-files";
      for (const l of lines) {
        const li = document.createElement("li");
        li.textContent = l;
        ul.append(li);
      }
      box.append(ul);
      rows.push(box);
    }
    if (!this.changes(p)) rows.push(this.note("These files already match the project. Nothing to update."));
    else if (this.reloads(p)) rows.push(this.note("Settings changes will reload this project for everyone who has it open.", "dlg-note update-warning"));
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
    // An import that reloads this page: come back to the last step
    const reloads = this.reloads(this.plan);
    if (reloads) history.replaceState(null, "", AFTER_IMPORT);
    try {
      const r = await this.post(false);
      this.last = r;
      if (reloads && r.import) history.replaceState(null, "", `${AFTER_IMPORT}${r.import}`);
      this.done({
        versions: r.versions,
        libraries: r.files.some((f) => f.action !== "unchanged"),
        board: this.chose(/\.kicad_pcb$/i),
        reloaded: false,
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
    this.drop.hidden = true;
    this.shell.ok.disabled = false;
    this.shell.ok.textContent = "Close";
    const made = [o.versions.schematic !== undefined ? `schematic version ${o.versions.schematic}` : "", o.versions.board !== undefined ? `PCB version ${o.versions.board}` : ""].filter(Boolean);
    const what = made.length ? `Files updated: ${made.join(" and ")}.` : o.libraries ? "Files updated: libraries, 3D models, or settings replaced." : "Files updated.";
    this.preview.replaceChildren(this.note(o.reloaded ? `${what} The page reloaded for the new settings.` : what, "dlg-question"));
    this.next.replaceChildren();
    this.next.hidden = true;
    const schematic = o.versions.schematic !== undefined;
    const line =
      schematic && o.board
        ? "If you haven't already synced the board in desktop KiCad, run Update PCB from Schematic."
        : schematic || o.libraries
          ? "Next, run Update PCB from Schematic to bring new parts and connections onto the board."
          : "";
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
