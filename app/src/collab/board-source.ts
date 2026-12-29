// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Which other board a dialog takes something from: one of those the user can open here, found by name, or a file, KiCad's
// or another tool's (converted in this browser, as an upload is). It says what was chosen once the board is read.

import { convertedDesign, importFailure, OTHER_TOOL_EXTENSIONS } from "../convert-formats";
import { convertHere } from "../convert";
import { h } from "../pages/ui";
import { Segmented } from "./controls";
import { LISTED, PartList, type ListedPart } from "./part-list";

/** A board's files, as text. */
export interface OtherBoard {
  name: string;
  /** Its document here, or null (a file). */
  id: string | null;
  pcb: string;
  pro: string | null;
  dru: string | null;
}

interface BoardRow extends ListedPart {
  id: string;
}

export interface BoardSourceOptions {
  /** For the element ids. */
  id: string;
  /** The document the dialog is on: not offered. */
  self: string;
  /** The project file is wanted too (the board's settings are in it). */
  settings?: boolean;
  /** What a dialog on files needs besides the board ("Choose its .kicad_pro too…"), or "". */
  fileNote?: string;
  /** Read another one (null: none is chosen, or it can't be read, and why), or @a busy: what it is doing. */
  onChange(board: OtherBoard | null, error: string, busy: string): void;
  /** Double-clicked, or Enter in the list. */
  onChoose(): void;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class BoardSource {
  readonly el: HTMLElement;
  private readonly from: Segmented<"here" | "file">;
  readonly list: PartList<BoardRow>;
  private readonly files = h("div", { className: "bs-file" });
  private readonly input: HTMLInputElement;
  private readonly fileName = h("span", { className: "bs-name" });
  private rows: BoardRow[] = [];
  private loaded = false;
  private failed = "";
  private seq = 0;
  /** The files chosen last, read. */
  private file: { board: OtherBoard | null; error: string } = { board: null, error: "" };

  constructor(private readonly opts: BoardSourceOptions) {
    this.from = new Segmented<"here" | "file">("Board from", [["here", "Your Boards"], ["file", opts.settings ? "Local Files" : "Local File"]], "here", () => this.show());
    this.list = new PartList<BoardRow>({
      searchId: `${opts.id}-search`,
      listId: `${opts.id}-list`,
      label: "Boards",
      labelOf: (b) => b.name,
      find: (query) => {
        const words = query.toLowerCase().split(/\s+/).filter(Boolean);
        return this.rows.filter((b) => words.every((w) => `${b.name} ${b.descr}`.toLowerCase().includes(w))).slice(0, LISTED);
      },
      total: () => this.rows.length,
      onPick: (b) => void this.pick(b),
      onChoose: () => opts.onChoose(),
    });
    this.list.search.placeholder = "Search by name or project";
    this.list.empty = () => [document.createTextNode(this.failed || (!this.loaded ? "Loading…" : this.rows.length ? "No board matches." : "You have no other boards here. Choose a file instead."))];
    this.input = h("input", { type: "file", multiple: true, hidden: true, accept: [".kicad_pcb", ".kicad_pro", ".kicad_dru", ...OTHER_TOOL_EXTENSIONS].join(",") });
    this.input.addEventListener("change", () => {
      if (this.input.files?.length) void this.choose([...this.input.files]);
      this.input.value = "";
    });
    const [files, them] = opts.settings ? ["Files", "them"] : ["File", "it"];
    this.fileName.textContent = `No ${files.toLowerCase()} chosen`;
    const pick = h("button", { type: "button", text: `Choose ${files}…`, onclick: () => this.input.click() });
    this.files.append(h("div", { className: "bs-pick" }, pick, this.fileName), h("p", { className: "dlg-note", text: `Or drop ${them} here. Boards from KiCad and other tools work.${opts.fileNote ? ` ${opts.fileNote}` : ""}` }), this.input);
    this.from.el.classList.add("compact");
    this.el = h("div", { className: "board-source" }, this.from.el, this.list.search, this.list.list, this.files);
    this.sync();
  }

  /** A file dropped on @a dialog is chosen. */
  takeDrops(dialog: HTMLElement) {
    dialog.addEventListener("dragover", (e) => e.preventDefault());
    dialog.addEventListener("drop", (e) => {
      e.preventDefault();
      const files = [...(e.dataTransfer?.files ?? [])];
      if (!files.length) return;
      this.from.set("file");
      this.sync();
      void this.choose(files);
    });
  }

  /** Read the list again, and say what is chosen. */
  async open() {
    this.show();
    try {
      const res = await fetch("/api/boards", { headers: { accept: "application/json" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const boards = (await res.json()) as { id: string; name: string; title?: string; url: string; lastChange: number | null; createdAt?: number }[];
      const when = (b: (typeof boards)[number]) => b.lastChange ?? b.createdAt ?? 0;
      this.rows = boards
        .filter((b) => b.id !== this.opts.self)
        .sort((a, b) => when(b) - when(a))
        .map((b) => ({ id: b.id, lib: b.id, name: b.title || b.name, descr: placeOf(b.url), scope: "official" }));
      this.failed = "";
    } catch (e) {
      this.failed = `Couldn't load your boards (${message(e)}). Close this and try again.`;
    }
    this.loaded = true;
    if (this.from.get() === "here") this.list.fill(true);
  }

  focus() {
    if (this.from.get() === "here") this.list.search.focus();
  }

  /** Choose files (tests: as the file picker would). */
  async choose(files: File[]) {
    const mine = ++this.seq;
    this.from.set("file");
    this.sync();
    this.fileName.textContent = files.map((f) => f.name).join(", ");
    this.opts.onChange(null, "", files.length > 1 ? "Reading files…" : "Reading file…");
    let read: typeof this.file;
    try {
      read = { board: await readFiles(files, (busy) => mine === this.seq && this.opts.onChange(null, "", busy)), error: "" };
    } catch (e) {
      read = { board: null, error: message(e) };
    }
    if (mine !== this.seq) return;
    this.file = read;
    this.opts.onChange(read.board, read.error, "");
  }

  private sync() {
    const here = this.from.get() === "here";
    this.list.search.hidden = this.list.list.hidden = !here;
    this.files.hidden = here;
  }

  private show() {
    this.sync();
    this.seq++;
    if (this.from.get() === "here") {
      this.opts.onChange(null, "", "");
      this.list.fill(true);
      if (this.list.picked) void this.pick(this.list.picked);
    } else this.opts.onChange(this.file.board, this.file.error, "");
  }

  private async pick(b: BoardRow | null) {
    if (this.from.get() !== "here") return;
    const mine = ++this.seq;
    this.opts.onChange(null, "", b ? "Loading board…" : "");
    if (!b) return;
    try {
      const api = `/api/boards/${encodeURIComponent(b.id)}`;
      const res = await fetch(`${api}/download?format=native`);
      if (!res.ok) throw new Error(`Couldn't load ${b.name} (HTTP ${res.status}).`);
      const pcb = await res.text();
      let pro: string | null = null;
      if (this.opts.settings) {
        const p = await fetch(`${api}/project-file?format=held`);
        // (404: it was added without one)
        if (!p.ok && p.status !== 404) throw new Error(`Couldn't load the settings of ${b.name} (HTTP ${p.status}).`);
        if (p.ok) pro = await p.text();
      }
      if (mine === this.seq) this.opts.onChange({ name: b.name, id: b.id, pcb, pro, dru: null }, "", "");
    } catch (e) {
      if (mine === this.seq) this.opts.onChange(null, message(e), "");
    }
  }
}

/** "/org/folder/repo/-/board/amp" → "org/folder/repo/amp" */
function placeOf(url: string) {
  return decodeURIComponent(url.split("?")[0]).replace("/-/board", "").replace(/^\//, "");
}

async function readFiles(files: File[], busy: (text: string) => void): Promise<OtherBoard> {
  const own = (list: File[], ext: string) => list.find((f) => f.name.toLowerCase().endsWith(ext)) ?? null;
  let [pcb, pro, dru] = [own(files, ".kicad_pcb"), own(files, ".kicad_pro"), own(files, ".kicad_dru")];
  if (!pcb) {
    if (!files.some((f) => OTHER_TOOL_EXTENSIONS.some((x) => f.name.toLowerCase().endsWith(x)))) throw new Error("Choose a board file, such as a .kicad_pcb.");
    const reply = await convertHere(files.map((file) => ({ path: file.name, file })), undefined, busy);
    if (reply.choices) throw new Error("This file has several designs in it. Add the one you want to SharedCopper first, then choose it under Your Boards.");
    if (!reply.board?.ok) throw new Error(reply.ok || reply.board === null ? "There is no board in this file." : importFailure(reply));
    const out = convertedDesign(reply);
    const made = out.kind === "project" ? out.files.filter((f) => !f.path.includes("/")).map((f) => f.file) : [out.pcb, out.pro, out.dru].filter((f) => f !== null);
    [pcb, pro, dru] = [own(made, ".kicad_pcb"), own(made, ".kicad_pro"), own(made, ".kicad_dru")];
    if (!pcb) throw new Error("There is no board in this file.");
  }
  return { name: (own(files, ".kicad_pcb") ?? files[0]).name.replace(/\.[^.]+$/, ""), id: null, pcb: await pcb.text(), pro: (await pro?.text()) ?? null, dru: (await dru?.text()) ?? null };
}
