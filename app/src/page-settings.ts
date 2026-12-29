// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's Page Settings (DIALOG_PAGES_SETTINGS) for the board and for the schematic: the paper, the title block, and the
// drawing sheet, with the page as KiCad draws it beside them, which follows every change. OK is one edit. On a
// schematic a field can go to every sheet, as with the dialog's "Export to other sheets".
//
// A project's own drawing sheet opens in its editor from here; any other can become one, as a copy to edit.
//
// A drawing sheet of KiCad's own, or a file from this computer, is embedded in the board or schematic (one edit with
// the rest): it travels with the file, and everyone who opens it sees the same sheet.

import type { CoreClient } from "./client";
import { Entry, fieldset, Segmented } from "./collab/controls";
import { DialogShell } from "./collab/dialog-shell";
import { PopupMenu, type MenuItem } from "./collab/menu";
import { iconSvg } from "./icons";
import type { EditResult, PageChanges, PageChoices, PagePaper, PagePreview, PagePreviewRequest, PageState, TitleBlockField } from "./protocol";
import { attachTooltip } from "./tooltip";

export interface PageSettingsDeps {
  client: CoreClient;
  session: { readonly readOnly: boolean; edit(fn: () => Promise<EditResult & { invalid?: string }>): Promise<EditResult & { invalid?: string }> };
  status(text: string): void;
  /** The schematic's sheet on the canvas, by its path. */
  sheet?(): string;
  /** The project's drawing sheets (null: a board on its own). */
  project(): ProjectSheets | null;
}

/** The files a project's drawing sheets are, and their editor (sheet/main.ts). */
export interface ProjectSheets {
  /** The editor's page for the one at @a path, shown on @a page. */
  edit(path: string, page: PageState): string;
  /** A new file in the project; false: there is one by that name. */
  create(path: string, text: string): Promise<boolean>;
}

/** One of KiCad's drawing sheets (server/src/templates.ts). */
interface TemplateSheet {
  file: string;
  title: string;
  group: string | null;
  paper?: { type: string; portrait: boolean };
}

const FIELDS: [TitleBlockField, string][] = [
  ["title", "Title"],
  ["date", "Date"],
  ["rev", "Revision"],
  ["company", "Company"],
  ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n) => [`comment_${n}`, `Comment ${n}`] as [TitleBlockField, string]),
];
/** (KiCad's default drawing sheet shows the first four) */
const COMMENTS_SHOWN = 4;

const EMBEDDED = "kicad-embed://";
const NO_SHEET = "empty.kicad_wks";
/** The core draws in one color, for the page to choose: ink on paper, in both themes. */
const INK = "#3b3f46";

const PAPER_NAMES: Record<string, string> = { USLetter: "US Letter", USLegal: "US Legal", USLedger: "US Ledger", GERBER: "Gerber" };
const paperName = (type: string) => PAPER_NAMES[type] ?? type;
const NM = 1e6;
const size = (mm: number) => String(+mm.toFixed(1));

let sheetsOfKicad: Promise<TemplateSheet[]> | null = null;
/** KiCad's drawing sheets as the server has them (none on one without KiCad's templates). */
const kicadSheets = () =>
  (sheetsOfKicad ??= fetch("/api/templates").then(async (res) => {
    if (res.status === 404) return [];
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return ((await res.json()) as { sheets: TemplateSheet[] }).sheets;
  }).catch((err) => {
    sheetsOfKicad = null;
    throw err;
  }));

const toBase64 = (text: string) => {
  let bytes = "";
  for (const b of new TextEncoder().encode(text)) bytes += String.fromCharCode(b);
  return btoa(bytes);
};

/** What is drawn on the page: a sheet the project names, or a file to embed (its text). */
interface SheetChoice {
  name: string;
  layout?: string;
}

/** Over the column of "every sheet" buttons, which say the same to screen readers. */
function allSheets() {
  const el = Object.assign(document.createElement("span"), { className: "page-all-sheets", textContent: "All sheets" });
  el.setAttribute("aria-hidden", "true");
  return el;
}

export class PageSettingsDialog {
  private readonly shell: DialogShell;
  private readonly menu: PopupMenu;
  private readonly picker: HTMLInputElement;
  private readonly preview = Object.assign(document.createElement("img"), { className: "page-preview", alt: "Preview of the page" });
  private readonly problem = Object.assign(document.createElement("div"), { className: "dlg-note page-problem" });
  private readonly sheetNote = Object.assign(document.createElement("div"), { className: "dlg-note" });

  private choices!: PageChoices;
  /** The page as it was when the dialog opened, and as it is now. */
  private before!: PageState;
  private state!: PageState;
  private sheetBefore = "";
  private sheet: SheetChoice = { name: "" };
  /** A drawing sheet under the pointer in the menu: shown, not chosen. */
  private hovered: SheetChoice | null = null;
  private templates: TemplateSheet[] = [];
  /** The schematic: the sheet whose page this is, and every sheet file with its page. */
  private path = "";
  private page = "";
  private pages: Record<string, PageState> = {};
  /** What goes to every sheet. */
  private everywhere = new Set<"paper" | TitleBlockField>();
  private orientation!: Segmented<"landscape" | "portrait">;
  private custom!: { row: HTMLElement; width: Entry; height: Entry };
  private paperBtn!: HTMLButtonElement;
  private sheetBtn!: HTMLButtonElement;
  private editBtn!: HTMLAnchorElement;
  private copyBtn!: HTMLButtonElement;
  /** The name of the copy to make. */
  private naming!: { row: HTMLElement; input: HTMLInputElement; create: HTMLButtonElement };
  private drawing: "no" | "yes" | "again" = "no";

  constructor(
    private readonly target: "board" | "schematic",
    private readonly deps: PageSettingsDeps,
  ) {
    // (A project's page has the board's and the schematic's)
    this.shell = new DialogShell(target === "board" ? "page-settings" : "sch-page-settings", "Page Settings", "OK", () => this.ok(), "page-settings");
    this.shell.dialog.classList.add("text-props-dialog", "page-settings-dialog");
    const menuHost = document.createElement("div");
    menuHost.className = "tg-menu-host";
    this.picker = Object.assign(document.createElement("input"), { type: "file", accept: ".kicad_wks", hidden: true });
    this.picker.addEventListener("change", () => void this.takeFile());
    this.shell.dialog.append(menuHost, this.picker);
    this.menu = new PopupMenu(menuHost);
    // A click looks closer, where the pointer is; another goes back
    const look = (e: MouseEvent) => {
      const r = this.preview.parentElement!.getBoundingClientRect();
      this.preview.style.transformOrigin = `${((e.clientX - r.left) / r.width) * 100}% ${((e.clientY - r.top) / r.height) * 100}%`;
    };
    this.preview.addEventListener("click", (e) => {
      if (this.preview.classList.toggle("closer")) look(e);
    });
    this.preview.addEventListener("pointermove", (e) => this.preview.classList.contains("closer") && look(e));
  }

  get shown() {
    return this.shell.dialog.open;
  }

  async open() {
    const { client, status, session, sheet } = this.deps;
    if (this.target === "board") {
      const d = await client.request("sharedcopper.page.v1.Get", {});
      if (!d.ok) return status(d.error ?? "Could not open Page Settings.");
      this.choices = d;
      this.before = { paper: d.state.paper, title_block: d.state.title_block };
      this.sheetBefore = d.state.drawing_sheet;
      this.pages = {};
    } else {
      this.path = sheet?.() ?? "";
      const d = await client.request("sharedcopper.schpage.v1.Get", { sheet: this.path });
      if (!d.ok) return status(d.error ?? "Could not open Page Settings.");
      this.choices = d;
      this.page = d.page;
      this.pages = d.state.sheets;
      this.before = d.state.sheets[d.page];
      this.sheetBefore = d.state.drawing_sheet;
    }
    this.state = structuredClone(this.before);
    this.sheet = { name: this.sheetBefore };
    this.hovered = null;
    this.everywhere.clear();
    // (The menu opens without KiCad's own when they can't be had)
    void kicadSheets().then(
      (list) => {
        this.templates = list;
        this.sync();
      },
      (err) => console.warn(`KiCad's drawing sheets: ${err}`),
    );
    this.render();
    this.shell.ok.hidden = session.readOnly;
    this.shell.cancel.textContent = session.readOnly ? "Close" : "Cancel";
    this.shell.open();
    void this.draw();
  }

  private get severalPages() {
    return Object.keys(this.pages).length > 1;
  }

  // ---- The controls

  private render() {
    const { title_block } = this.state;
    const rows = FIELDS.map(([field, label]) => this.field(field, label));
    const more = document.createElement("details");
    more.className = "page-more";
    more.append(Object.assign(document.createElement("summary"), { textContent: `Comments ${COMMENTS_SHOWN + 1} to 9` }), ...rows.slice(COMMENTS_SHOWN * 2));
    more.open = FIELDS.slice(COMMENTS_SHOWN * 2).some(([f]) => title_block[f]);

    const settings = document.createElement("div");
    settings.className = "page-settings-fields";
    settings.append(this.paper(), this.drawingSheet(), fieldset("Title block", ...(this.severalPages ? [allSheets()] : []), ...rows.slice(0, COMMENTS_SHOWN * 2), more));
    const shows = document.createElement("div");
    shows.className = "page-preview-box";
    shows.append(this.preview);
    this.preview.classList.remove("closer");
    this.shell.body.replaceChildren(shows, settings);
    settings.inert = this.deps.session.readOnly;
    this.sync();
  }

  private paper() {
    this.paperBtn = this.menuButton("paper", () => this.paperMenu());
    this.orientation = new Segmented("Orientation", [["landscape", "Landscape"], ["portrait", "Portrait"]], "landscape", (v) => {
      this.state.paper = { type: this.state.paper.type, portrait: v === "portrait" };
      void this.draw();
    });
    const side = (key: "width" | "height", label: string) => {
      const e = new Entry(label, "length", 0);
      e.input.dataset.control = key;
      e.input.addEventListener("input", () => {
        const v = e.value();
        const { paper } = this.state;
        if (v === null || !("width" in paper)) return;
        paper[key] = v / NM;
        void this.draw();
      });
      return e;
    };
    const width = side("width", "Width");
    const height = side("height", "Height");
    const row = document.createElement("div");
    row.className = "page-custom";
    row.append(width.el, height.el);
    this.custom = { row, width, height };
    const head = document.createElement("div");
    head.className = "page-row";
    head.append(this.paperBtn, this.orientation.el);
    if (!this.severalPages) return fieldset("Paper", head, row);
    head.append(this.everywhereButton("paper", "paper"));
    return fieldset("Paper", allSheets(), head, row);
  }

  private drawingSheet() {
    this.sheetBtn = this.menuButton("drawing-sheet", () => this.sheetMenu());
    this.editBtn = Object.assign(document.createElement("a"), { className: "button page-edit-sheet", target: "_blank", rel: "noopener" });
    this.editBtn.innerHTML = `Edit ${iconSvg("newTab")}`;
    this.editBtn.setAttribute("aria-label", "Edit in a new tab");
    this.editBtn.dataset.control = "edit-sheet";
    // (The page as it is here now: the editor shows the drawing sheet on it)
    const address = () => (this.editBtn.href = this.deps.project()!.edit(this.sheet.name, this.state));
    for (const type of ["pointerdown", "focus", "click"]) this.editBtn.addEventListener(type, address);
    this.copyBtn = Object.assign(document.createElement("button"), { type: "button", textContent: "Save a Copy" });
    this.copyBtn.dataset.control = "copy-sheet";
    this.copyBtn.addEventListener("click", () => this.nameCopy());
    const head = document.createElement("div");
    head.className = "page-row";
    head.append(this.sheetBtn, this.editBtn, this.copyBtn);

    const id = `${this.shell.dialog.id}-new-sheet`;
    const input = Object.assign(document.createElement("input"), { id, type: "text", autocomplete: "off", spellcheck: false });
    input.dataset.control = "new-sheet";
    const create = Object.assign(document.createElement("button"), { type: "button", textContent: "Create" });
    create.dataset.control = "create-sheet";
    create.addEventListener("click", () => void this.makeCopy());
    const cancel = Object.assign(document.createElement("button"), { type: "button", textContent: "Cancel" });
    const row = document.createElement("div");
    row.className = "page-row page-new-sheet";
    row.hidden = true;
    row.append(Object.assign(document.createElement("label"), { htmlFor: id, textContent: "New file" }), input, create, cancel);
    const close = () => {
      row.hidden = true;
      this.shell.error.textContent = "";
      this.sync();
      this.copyBtn.focus();
    };
    cancel.addEventListener("click", close);
    input.addEventListener("input", () => (this.shell.error.textContent = ""));
    // (Enter and Escape are this row's, not the dialog's)
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Enter") void this.makeCopy();
      else close();
    });
    this.naming = { row, input, create };
    return fieldset(this.severalPages ? "Drawing sheet (shared by all sheets)" : "Drawing sheet", head, row, this.sheetNote, this.problem);
  }

  /** Ask what the project's copy of the drawing sheet shown is called. */
  private nameCopy() {
    const { name } = this.sheet;
    const from = !name || name === NO_SHEET ? "drawing-sheet" : name.split("/").pop()!.replace(/\.kicad_wks$/i, "");
    const taken = new Set(this.choices.projectSheets.map((p) => p.toLowerCase()));
    let as = from;
    for (let n = 2; taken.has(`${as}.kicad_wks`.toLowerCase()); n++) as = `${from}-${n}`;
    this.naming.row.hidden = false;
    this.naming.input.value = `${as}.kicad_wks`;
    this.naming.input.focus();
    this.naming.input.setSelectionRange(0, as.length);
    this.sync();
  }

  /** The drawing sheet shown as a new file of the project, which is chosen then. */
  private async makeCopy() {
    const { input, create, row } = this.naming;
    const { error } = this.shell;
    const typed = input.value.trim().replace(/\.kicad_wks$/i, "");
    error.textContent = !typed ? "Enter a name for the new file." : /[\\/:*?"<>|]|^\./.test(typed) ? "A file name can't start with a dot or have any of these: \\ / : * ? \" < > |" : "";
    if (error.textContent) return input.focus();
    const path = `${typed}.kicad_wks`;
    create.disabled = true;
    try {
      const { file } = await this.request(this.sheet, true);
      if (!file) throw new Error("Couldn't read the drawing sheet.");
      if (!(await this.deps.project()!.create(path, file))) {
        error.textContent = `The project already has a file named ${path}.`;
        return input.focus();
      }
      this.choices.projectSheets = [...new Set([...this.choices.projectSheets, path])].sort();
      row.hidden = true;
      this.choose({ name: path });
      this.sheetNote.textContent = `Added ${path} to the project. Click OK to use it here, or Edit to open it in a new tab.`;
      this.sheetNote.hidden = false;
      this.editBtn.focus();
    } catch (err) {
      error.textContent = (err as Error).message;
    } finally {
      create.disabled = false;
    }
  }

  private menuButton(control: string, open: () => void) {
    const b = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn" });
    b.dataset.control = control;
    b.setAttribute("aria-haspopup", "menu");
    b.addEventListener("click", open);
    return b;
  }

  private field(field: TitleBlockField, label: string) {
    const id = `${this.shell.dialog.id}-${field}`;
    const row = document.createElement("div");
    row.className = "page-row page-field";
    const input = Object.assign(document.createElement("input"), { id, type: "text", autocomplete: "off", value: this.state.title_block[field] });
    input.dataset.control = field;
    input.addEventListener("input", () => {
      this.state.title_block[field] = input.value;
      void this.draw();
    });
    row.append(Object.assign(document.createElement("label"), { htmlFor: id, textContent: label }), input);
    if (field === "date") {
      const today = Object.assign(document.createElement("button"), { type: "button", textContent: "Today" });
      today.dataset.control = "today";
      today.addEventListener("click", () => {
        const d = new Date();
        input.value = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
        this.state.title_block.date = input.value;
        void this.draw();
      });
      row.append(today);
    }
    if (this.severalPages) row.append(this.everywhereButton(field, label.toLowerCase()));
    return row;
  }

  /** On: OK gives every sheet this value. */
  private everywhereButton(field: "paper" | TitleBlockField, what: string) {
    const b = Object.assign(document.createElement("button"), { type: "button", className: "icon-btn page-everywhere" });
    b.innerHTML = iconSvg("everySheet");
    b.dataset.everywhere = field;
    b.setAttribute("aria-label", `Use this ${what} on every sheet`);
    b.setAttribute("aria-pressed", "false");
    b.addEventListener("click", () => {
      const on = !this.everywhere.delete(field);
      if (on) this.everywhere.add(field);
      b.setAttribute("aria-pressed", String(on));
    });
    attachTooltip(b, `Use this ${what} on every sheet`, this.shell.dialog);
    return b;
  }

  private sync() {
    const { paper } = this.state;
    const custom = "width" in paper;
    const known = this.choices.papers.find((p) => p.type === paper.type);
    this.paperBtn.textContent = custom ? "Custom" : `${paperName(paper.type)}${known ? ` · ${this.sizeOf(known, paper.portrait)}` : ""}`;
    this.paperBtn.setAttribute("aria-label", `Size: ${this.paperBtn.textContent}`);
    this.orientation.el.hidden = custom;
    this.custom.row.hidden = !custom;
    if (custom) {
      this.custom.width.setValue(paper.width * NM);
      this.custom.height.setValue(paper.height * NM);
    } else {
      this.orientation.set(paper.portrait ? "portrait" : "landscape");
    }
    this.sheetBtn.textContent = this.sheetTitle(this.sheet);
    this.sheetBtn.setAttribute("aria-label", `Drawing sheet: ${this.sheetBtn.textContent}`);
    const own = !!this.deps.project() && this.choices.projectSheets.includes(this.sheet.name);
    this.editBtn.hidden = !own;
    this.copyBtn.hidden = own || !this.deps.project() || !this.naming.row.hidden;
    this.sheetNote.textContent = this.sheet.layout !== undefined ? `Saved inside the ${this.target} file, so it goes along with downloads and shares.` : "";
    this.sheetNote.hidden = !this.sheetNote.textContent;
  }

  private sizeOf(p: { width: number; height: number }, portrait: boolean) {
    const [w, h] = portrait ? [p.height, p.width] : [p.width, p.height];
    return `${size(w)} × ${size(h)} mm`;
  }

  // ---- The menus

  private openMenu(button: HTMLButtonElement, label: string, items: MenuItem[], onChoose: (id: string) => void, onHover?: (id: string | null) => void) {
    const r = button.getBoundingClientRect();
    this.menu.open({ at: { x: r.left, y: r.bottom }, label, items, returnFocus: button, onChoose, onHover, onCancel: () => onHover?.(null) });
  }

  private paperMenu() {
    const { papers } = this.choices;
    const { paper } = this.state;
    const portrait = "portrait" in paper && paper.portrait;
    const now = (type: string) => (paper.type === type ? ("check" as const) : undefined);
    const items: MenuItem[] = papers.map((p) => ({ id: p.type, label: paperName(p.type), key: this.sizeOf(p, portrait), accel: "", icon: now(p.type) }));
    this.openMenu(this.paperBtn, "Size", [...items, "separator", { id: "User", label: "Custom Size", icon: now("User") }], (type) => {
      if (type !== "User") {
        this.state.paper = { type, portrait };
      } else if (!("width" in paper)) {
        // (from the size it has)
        const p = papers.find((x) => x.type === paper.type) ?? papers[0];
        this.state.paper = { type: "User", width: portrait ? p.height : p.width, height: portrait ? p.width : p.height };
      }
      this.sync();
      void this.draw();
    });
  }

  private sheetTitle({ name }: SheetChoice) {
    if (!name) return "Default";
    if (name === NO_SHEET) return "None";
    if (!name.startsWith(EMBEDDED)) return name;
    const file = name.slice(EMBEDDED.length);
    const kicad = this.templates.find((t) => t.file === file);
    return kicad ? [kicad.title, kicad.group].filter(Boolean).join(" · ") : file;
  }

  private sheetMenu() {
    const { projectSheets, embeddedSheets } = this.choices;
    const groups = new Map<string | null, MenuItem[]>();
    for (const t of this.templates) groups.set(t.group, [...(groups.get(t.group) ?? []), { id: `kicad:${t.file}`, label: t.title }]);
    const kicad: MenuItem[] = [];
    for (const [group, items] of groups) kicad.push(...(group === null ? items : [{ id: `group:${group}`, label: group, submenu: items }]));
    const named = (name: string): MenuItem => ({ id: `name:${name}`, label: this.sheetTitle({ name }), icon: this.sheet.name === name ? "check" : undefined });
    const sections: MenuItem[][] = [
      ["", NO_SHEET].map(named),
      projectSheets.map(named),
      embeddedSheets.map((n) => named(EMBEDDED + n)),
      [...(kicad.length ? [{ id: "kicad", label: "KiCad's Drawing Sheets", submenu: kicad }] : []), { id: "file", label: "From This Computer…" }],
    ];
    const items = sections.filter((s) => s.length).flatMap<MenuItem>((s, i) => (i ? ["separator", ...s] : s));
    let latest = 0;
    this.openMenu(
      this.sheetBtn,
      "Drawing sheet",
      items,
      (id) => {
        latest++;
        if (id === "file") {
          this.hovered = null;
          this.picker.value = "";
          this.picker.click();
          return void this.draw();
        }
        void this.choiceOf(id).then(
          (c) => c && this.choose(c, this.templates.find((t) => id === `kicad:${t.file}`)?.paper),
          (err) => (this.shell.error.textContent = String((err as Error).message)),
        );
      },
      (id) => {
        // The page with the drawing sheet under the pointer
        const mine = ++latest;
        void (id === null ? Promise.resolve(null) : this.choiceOf(id).catch(() => null)).then((c) => {
          if (mine !== latest) return;
          this.hovered = c;
          void this.draw();
        });
      },
    );
  }

  private async choiceOf(id: string): Promise<SheetChoice | null> {
    if (id.startsWith("name:")) return { name: id.slice(5) };
    if (!id.startsWith("kicad:")) return null;
    const file = id.slice(6);
    const res = await fetch(`/api/templates/sheets/${encodeURIComponent(file)}`);
    if (!res.ok) throw new Error(`Couldn't load the drawing sheet (HTTP ${res.status}).`);
    return { name: EMBEDDED + file, layout: await res.text() };
  }

  /** @a paper: what the drawing sheet is drawn for, so the page gets it too. */
  private choose(choice: SheetChoice, paper?: { type: string; portrait: boolean }) {
    this.shell.error.textContent = "";
    this.naming.row.hidden = true;
    this.sheet = choice;
    this.hovered = null;
    if (paper) this.state.paper = { ...paper };
    this.sync();
    void this.draw();
  }

  private async takeFile() {
    const file = this.picker.files?.[0];
    if (!file) return;
    const layout = await file.text();
    const name = EMBEDDED + file.name;
    const r = await this.request({ name, layout });
    // (one that can't be read would leave the page with the default drawing sheet)
    if (r.problem) this.shell.error.textContent = `${file.name}: ${r.problem}`;
    else this.choose({ name, layout });
  }

  // ---- The preview

  private request(sheet: SheetChoice, file = false): Promise<PagePreview> {
    const request: PagePreviewRequest = { state: this.state, drawing_sheet: sheet.name, layout: sheet.layout, file };
    return this.target === "board"
      ? this.deps.client.request("sharedcopper.page.v1.Preview", request)
      : this.deps.client.request("sharedcopper.schpage.v1.Preview", { ...request, sheet: this.path });
  }

  /** One at a time, and once more for what changed meanwhile, so it keeps up with typing. */
  private async draw() {
    if (this.drawing !== "no") {
      this.drawing = "again";
      return;
    }
    try {
      do {
        this.drawing = "yes";
        // (a size being typed isn't a page yet: the last one stays)
        const { paper } = this.state;
        const { minSize, maxSize } = this.choices;
        if ("width" in paper && [paper.width, paper.height].some((mm) => mm < minSize || mm > maxSize)) continue;
        const r = await this.request(this.hovered ?? this.sheet);
        this.problem.textContent = r.problem ?? "";
        this.problem.hidden = !r.problem;
        if (!r.ok || !r.svg) throw new Error(r.error ?? "The preview could not be drawn.");
        const url = URL.createObjectURL(new Blob([r.svg.replaceAll("currentColor", INK)], { type: "image/svg+xml" }));
        const old = this.preview.src;
        this.preview.src = url;
        await this.preview.decode().catch(() => undefined);
        if (old) URL.revokeObjectURL(old);
      } while ((this.drawing as string) === "again");
    } catch (err) {
      if (this.shown) this.shell.error.textContent = String((err as Error).message);
    } finally {
      this.drawing = "no";
    }
  }

  // ---- OK

  private changes(): PageChanges {
    const changes: Record<string, unknown> = {};
    const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
    const paperOf = (p: PagePaper) => ("width" in p ? { type: "User", width: p.width, height: p.height } : { type: p.type, portrait: p.portrait });
    const take = (at: string, was: PageState, fields: (field: "paper" | TitleBlockField) => boolean) => {
      if (fields("paper") && differs(paperOf(was.paper), paperOf(this.state.paper))) changes[`${at}/paper`] = paperOf(this.state.paper);
      for (const [f] of FIELDS)
        if (fields(f) && was.title_block[f] !== this.state.title_block[f]) changes[`${at}/title_block/${f}`] = this.state.title_block[f];
    };
    if (this.target === "board") take("", this.before, () => true);
    else
      for (const [file, was] of Object.entries(this.pages))
        take(`/sheets/${file.replaceAll("~", "~0").replaceAll("/", "~1")}`, was, (f) => file === this.page || this.everywhere.has(f));
    const { name, layout } = this.sheet;
    if (name !== this.sheetBefore) changes["/drawing_sheet"] = name;
    return { changes, embed: layout === undefined ? undefined : { name: name.slice(EMBEDDED.length), data: toBase64(layout) } };
  }

  private async ok() {
    const { client, session } = this.deps;
    const { width, height } = this.custom;
    if ("width" in this.state.paper && (width.value() === null || height.value() === null)) {
      this.shell.error.textContent = "Enter the page's width and height.";
      return false;
    }
    const request = this.changes();
    if (!Object.keys(request.changes).length && !request.embed) return true;
    const r = await session.edit(() =>
      this.target === "board" ? client.request("sharedcopper.page.v1.Apply", request) : client.request("sharedcopper.schpage.v1.Apply", request),
    );
    if (r.ok) return true;
    this.shell.error.textContent = r.error ?? "Couldn't change the page.";
    if (r.invalid?.endsWith("/paper/width")) width.input.setAttribute("aria-invalid", "true");
    if (r.invalid?.endsWith("/paper/height")) height.input.setAttribute("aria-invalid", "true");
    return false;
  }
}
