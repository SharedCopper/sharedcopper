// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Compare with File…: the library against a copy of it that someone has (an older one, one sent back by mail), as KiCad's
// Compare Library with File. The parts that differ are listed, and the one picked is drawn as it is here and in the file,
// with what differs in it. All in this browser's KiCad (core-harness/src/lib_compare.h): the file goes nowhere, nothing is
// changed, and it needs no more than leave to look.

import type { CoreClient } from "../client";
import { around, Picture } from "../collab/compare-library";
import { Segmented } from "../collab/controls";
import { DialogShell } from "../collab/dialog-shell";
import { PopupMenu } from "../collab/menu";
import type { CollabSession } from "../collab/session";
import { h } from "../pages/ui";
import type { LibraryChange, LibraryComparison, LibraryPartPictures, LibraryPartStatus } from "../protocol";
import { unzip } from "../unzip";
import { libraryName } from "./save-copy";

type View = "both" | "here" | "file";

/** What a zip may unpack to, bytes. */
const MAX_UNPACKED = 300_000_000;

export interface CompareFileDeps {
  client: CoreClient;
  /** "symbol" or "footprint". */
  noun: string;
  /** The library's name, without an ending. */
  name: string;
  button: HTMLButtonElement;
  session: CollabSession | null;
  status(text: string): void;
}

const GROUPS: [LibraryPartStatus, (what: string) => string][] = [
  ["changed", () => "Changed"],
  ["here", () => "Only in this library"],
  ["file", (what) => `Only in the ${what}`],
];

const plural = (n: number, noun: string) => `${n.toLocaleString("en-US")} ${noun}${n === 1 ? "" : "s"}`;
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const folderOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf("/"), 0));

/** What the core reads: a library's files by their names in it. */
export interface LibraryFiles {
  files: Record<string, string>;
  folder: boolean;
}

/** @a r without what only this library has: against some of a library's footprints, that's most of it. */
const ofThese = (r: LibraryComparison): LibraryComparison => ({ ...r, parts: r.parts.filter((p) => p.status !== "here") });

const endingOf = (noun: string) => (noun === "symbol" ? ".kicad_sym" : ".kicad_mod");
const isPart = (path: string, noun: string) => path.toLowerCase().endsWith(endingOf(noun)) && !/(^|\/)(\.|__MACOSX\/)/.test(path);

/**
 * The library among the files someone chose (their paths, with "/"): the only one, or the one named as this library.
 * Its message says what to choose instead.
 */
export function libraryAmong(files: Map<string, Uint8Array>, noun: string, name: string): LibraryFiles {
  const symbols = noun === "symbol";
  const found = [...files].filter(([path]) => isPart(path, noun));
  if (!found.length) throw new Error(symbols ? "No .kicad_sym file was found. Choose the library's .kicad_sym file." : "No .kicad_mod files were found. Choose a .pretty folder, .kicad_mod files, or a .zip with them.");
  // (A symbol library is one file, or a .kicad_symdir with one for each symbol; a footprint library is always a folder)
  const libraries = new Map<string, [string, Uint8Array][]>();
  for (const file of found) {
    const folder = folderOf(file[0]);
    const key = symbols && !/\.kicad_symdir$/i.test(folder) ? file[0] : folder;
    libraries.set(key, [...(libraries.get(key) ?? []), file]);
  }
  const own = [...libraries].filter(([key]) => libraryName(key) === name);
  const [chosen, more] = libraries.size === 1 ? [...libraries] : own;
  if (!chosen || more) throw new Error(`${libraries.size} ${noun} libraries were found, and ${own.length ? "more than one of them is" : "none of them is"} named ${name}. Choose one library.`);
  const text = new TextDecoder();
  return { files: Object.fromEntries(chosen[1].map(([path, data]) => [baseName(path), text.decode(data)])), folder: symbols && /\.kicad_symdir$/i.test(chosen[0]) };
}

export class LibraryCompareFile {
  private readonly shell: DialogShell;
  private readonly summary = h("p", { className: "dlg-note", role: "status" });
  private readonly list = h("div", { className: "lib-compare-parts", role: "listbox", "aria-label": "What differs" });
  private readonly name = h("h4", { className: "lib-compare-name" });
  private readonly choices = h("div", { className: "lib-compare-choices" });
  private readonly view: Segmented<View>;
  private readonly here = new Picture("In this library");
  private readonly file = new Picture("In the file");
  private readonly pictures = h("div", { className: "compare-pictures" }, this.here.el, this.file.el);
  private readonly changes = h("div", { className: "lib-compare-changes" });
  private readonly detail: HTMLElement;
  private readonly columns: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly folder = h("input", { type: "file", webkitdirectory: true });
  private readonly menu = new PopupMenu(document.body);
  private picked = "";
  private unit = 1;
  private bodyStyle = 1;
  private asked = 0;
  private fileName = "";
  /** What was chosen: "file" or "folder". */
  private what = "file";
  /** Footprint files on their own were chosen, not a library. */
  private some = false;
  private seq = 0;
  private later: ReturnType<typeof setTimeout> | undefined;
  /** What is shown (tests read it). */
  last: LibraryComparison | null = null;

  constructor(private readonly d: CompareFileDeps) {
    this.shell = new DialogShell("library-compare", "Compare with File", "Close", async () => true, "compare-library");
    this.shell.dialog.classList.add("lib-compare");
    // (One way out: nothing here is done or undone)
    this.shell.cancel.hidden = true;
    this.shell.ok.classList.remove("primary-btn");
    this.view = new Segmented<View>("Show", [["both", "Side by side"], ["here", "This library"], ["file", "File"]], "both", () => this.show());
    this.view.el.classList.add("wrap");
    const hint = h("span", { className: "lib-compare-hint" }, "Press ", h("kbd", { text: "/" }), " to switch");
    this.detail = h("div", { className: "lib-compare-detail" }, this.name, h("div", { className: "lib-compare-bar" }, this.view.el, hint, this.choices), this.pictures, this.changes);
    this.columns = h("div", { className: "lib-compare-columns" }, this.list, this.detail);
    this.shell.body.append(this.summary, this.columns);
    this.shell.dialog.addEventListener("keydown", (e) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || this.view.el.hidden) return;
      e.preventDefault();
      this.view.set(this.view.get() === "here" ? "file" : "here");
      this.show();
    });
    this.shell.dialog.addEventListener("close", () => {
      clearTimeout(this.later);
      this.asked++;
      this.last = null;
      void d.client.request("sharedcopper.libcompare.v1.Close", {}).catch(() => {});
    });
    this.list.addEventListener("keydown", (e) => this.key(e));

    // (A symbol library is one file)
    this.input = h("input", { type: "file", multiple: d.noun !== "symbol", accept: `${endingOf(d.noun)},.zip` });
    for (const input of [this.input, this.folder]) {
      input.addEventListener("change", () => {
        const files = [...(input.files ?? [])];
        input.value = "";
        if (files.length) void this.compare(files);
      });
    }
    d.button.hidden = false;
    d.button.addEventListener("click", () => this.choose());
    // Someone edits the library meanwhile
    d.session?.onChange(() => {
      if (!this.last || d.session!.serverSeq === this.seq) return;
      clearTimeout(this.later);
      this.later = setTimeout(() => void this.again(), 500);
    });
  }

  /** The other side, in a heading. */
  private get other() {
    return this.what === "folder" ? "Folder" : "File";
  }

  /** Ask for the file. A footprint library is a folder, which a browser asks for apart from files. */
  private choose() {
    if (this.d.noun === "symbol") return this.input.click();
    const at = this.d.button.getBoundingClientRect();
    this.menu.open({
      at: { x: at.left, y: at.bottom },
      label: "Compare with",
      items: [
        { id: "folder", label: "Choose Folder (.pretty)…" },
        { id: "files", label: "Choose Files (.kicad_mod, .zip)…" },
      ],
      returnFocus: this.d.button,
      onChoose: (id) => (id === "folder" ? this.folder : this.input).click(),
    });
  }

  /** Compare with @a files, and show what differs. */
  async compare(files: File[]) {
    const { client, noun, name, status } = this.d;
    status("Comparing…");
    try {
      const all = new Map<string, Uint8Array>();
      for (const f of files) {
        const data = new Uint8Array(await f.arrayBuffer());
        if (/\.zip$/i.test(f.name)) for (const file of await unzip(data, MAX_UNPACKED, `${f.name} is too large to unpack here`, (path) => isPart(path, noun))) all.set(file.name, file.data);
        else all.set(f.webkitRelativePath || f.name, data);
      }
      const library = libraryAmong(all, noun, name);
      this.seq = this.d.session?.serverSeq ?? 0;
      const r = await client.request("sharedcopper.libcompare.v1.Open", library);
      this.some = noun !== "symbol" && files.every((f) => !f.webkitRelativePath && !/\.zip$/i.test(f.name));
      this.fileName = files.length === 1 ? files[0].name : files[0].webkitRelativePath.split("/")[0] || plural(files.length, "file");
      this.what = files[0].webkitRelativePath ? "folder" : "file";
      this.file.rename(`In the ${this.what}`);
      this.view.el.querySelector('[data-value="file"]')!.textContent = this.other;
      this.picked = "";
      this.view.set("both");
      this.fill(r);
      this.shell.open();
      status("");
      this.focusPicked();
    } catch (e) {
      status(`Couldn't compare: ${(e as Error).message}`);
    }
  }

  private async again() {
    this.seq = this.d.session!.serverSeq;
    try {
      const r = await this.d.client.request("sharedcopper.libcompare.v1.Again", {});
      if (this.shell.dialog.open) this.fill(r);
    } catch (e) {
      this.shell.error.textContent = `Couldn't update the comparison: ${(e as Error).message}`;
    }
  }

  private fill(all: LibraryComparison) {
    const r = this.some ? ofThese(all) : all;
    this.last = r;
    const { noun } = this.d;
    const n = r.parts.length;
    this.summary.textContent = n
      ? `${n === 1 ? `1 ${noun} differs` : `${plural(n, noun)} differ`} between this library and ${this.fileName}. ${r.same ? `${plural(r.same, noun)} ${r.same === 1 ? "is" : "are"} the same.` : ""}`
      : !r.same
        ? `Both are empty: this library and ${this.fileName}.`
        : `No differences: ${r.same === 1 ? `the ${noun} is` : `all ${plural(r.same, noun)} are`} the same in this library and ${this.fileName}.`;
    this.columns.hidden = !n;
    this.list.replaceChildren(
      ...GROUPS.flatMap(([status, title]) => {
        const parts = r.parts.filter((p) => p.status === status).sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
        if (!parts.length) return [];
        const id = `lib-compare-${status}`;
        return [
          h(
            "div",
            { role: "group", "aria-labelledby": id },
            h("div", { className: "lib-compare-group", id, text: `${title(this.what)} (${parts.length.toLocaleString("en-US")})` }),
            ...parts.map((p) => h("div", { role: "option", className: "lib-compare-part", "data-name": p.name, tabindex: "-1", onclick: () => this.pick(p.name, true) }, p.name)),
          ),
        ];
      }),
    );
    if (!n) return;
    const names = this.options().map((o) => o.dataset.name!);
    this.pick(names.includes(this.picked) ? this.picked : names[0]);
  }

  private options() {
    return [...this.list.querySelectorAll<HTMLElement>("[role=option]")];
  }

  private focusPicked() {
    this.list.querySelector<HTMLElement>("[aria-selected=true]")?.focus();
  }

  private key(e: KeyboardEvent) {
    const all = this.options();
    const i = all.findIndex((o) => o.dataset.name === this.picked);
    const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: all.length - 1, PageDown: i + 10, PageUp: i - 10 }[e.key];
    if (to === undefined || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    this.pick(all[Math.min(Math.max(to, 0), all.length - 1)].dataset.name!, true);
  }

  private pick(name: string, focus = false) {
    if (name !== this.picked) this.unit = this.bodyStyle = 1;
    this.picked = name;
    for (const o of this.options()) {
      const on = o.dataset.name === name;
      o.setAttribute("aria-selected", String(on));
      o.tabIndex = on ? 0 : -1;
      if (on && focus) o.focus();
      if (on) o.scrollIntoView({ block: "nearest" });
    }
    const part = this.last!.parts.find((p) => p.name === name)!;
    this.name.textContent = name;
    this.view.el.hidden = part.status !== "changed";
    this.renderChanges(part);
    void this.draw(part.status);
  }

  private renderChanges(part: LibraryComparison["parts"][number]) {
    this.changes.replaceChildren();
    if (part.status !== "changed") return;
    const row = ({ name, here, file }: LibraryChange, inside = false) => h("tr", { className: inside ? "lib-compare-inner" : "" }, h("th", { scope: "row", text: name }), h("td", { text: here || "–" }), h("td", { text: file || "–" }));
    const items = part.items.map((i) => {
      const title = [i.type, i.key].filter(Boolean).join(" ");
      if (i.status !== "changed") return h("tbody", {}, h("tr", { className: "lib-compare-item" }, h("th", { scope: "row", text: title }), h("td", { text: i.status === "here" ? "Present" : "–" }), h("td", { text: i.status === "file" ? "Present" : "–" })));
      const rows = i.changes.length ? i.changes.map((c) => row(c, true)) : [h("tr", { className: "lib-compare-inner" }, h("td", { colspan: "3", text: "Shape or other details" }))];
      return h("tbody", {}, h("tr", { className: "lib-compare-item" }, h("th", { scope: "rowgroup", colspan: "3", text: title })), ...rows);
    });
    if (!part.changes.length && !items.length) {
      this.changes.append(h("p", { className: "dlg-note", text: "Only unlisted details differ." }));
      return;
    }
    this.changes.append(
      h(
        "table",
        {},
        h("thead", {}, h("tr", {}, h("td", {}), h("th", { scope: "col", text: "This library" }), h("th", { scope: "col", text: this.other }))),
        ...(part.changes.length ? [h("tbody", {}, ...part.changes.map((c) => row(c)))] : []),
        ...items,
      ),
    );
  }

  private async draw(status: LibraryPartStatus) {
    const n = ++this.asked;
    const { picked: name, unit, bodyStyle } = this;
    let p: LibraryPartPictures;
    try {
      p = await this.d.client.request("sharedcopper.libcompare.v1.Part", { name, unit, bodyStyle });
    } catch (e) {
      if (n === this.asked) this.shell.error.textContent = `Couldn't draw ${name}: ${(e as Error).message}`;
      return;
    }
    if (n !== this.asked) return;
    this.shell.error.textContent = "";
    const { here, file } = p;
    const box = typeof here === "object" && typeof file === "object" ? around(here.bbox, file.bbox) : null;
    this.here.draw(here, box, name);
    this.file.draw(file, box, name);
    this.renderChoices(p, status);
    this.show(status);
  }

  /** A symbol's units and body styles. */
  private renderChoices(p: LibraryPartPictures, status: LibraryPartStatus) {
    const make = (label: string, names: string[] | undefined, now: number, set: (v: number) => void) => {
      if (!names || names.length < 2) return [];
      const choice = new Segmented<string>(label, names.map((n, i) => [String(i + 1), n || String(i + 1)]), String(now), (v) => {
        set(Number(v));
        void this.draw(status);
      });
      choice.el.classList.add("wrap");
      return [choice.el];
    };
    // (The same choices again would take the keyboard from the one just used)
    const key = JSON.stringify([this.picked, p.unitNames, p.bodyStyleNames]);
    if (this.choices.dataset.of === key) return;
    this.choices.dataset.of = key;
    this.choices.replaceChildren(...make("Unit", p.unitNames, this.unit, (v) => (this.unit = v)), ...make("Body style", p.bodyStyleNames, this.bodyStyle, (v) => (this.bodyStyle = v)));
  }

  private show(status = this.last?.parts.find((p) => p.name === this.picked)?.status) {
    const view = status === "changed" ? this.view.get() : status;
    this.here.el.hidden = view === "file";
    this.file.el.hidden = view === "here";
    this.pictures.classList.toggle("one", view !== "both");
  }
}
