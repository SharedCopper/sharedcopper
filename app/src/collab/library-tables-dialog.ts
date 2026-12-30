// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's Manage Symbol Libraries, Manage Footprint Libraries, and Manage Design Block Libraries (M12 a and e,
// plans/library-tables.md): the project's library table, its organization's, which applies to every project in it (M12 f),
// and the user's own, which applies to every project they open. Rows are KiCad's (nickname, path, options, description,
// enabled, and Show for symbols), read, checked and written by KiCad's code in the core.
//
// A library is added by uploading it: into the project's files (libs/), where the project's download and commits have it
// and everyone gets it, into the organization's, or into the user's own, kept with their account. Save is one import of
// the project's files (POST /api/projects/<id>/files) or one save of the others' (OwnedLibraries), with the table as it
// was when the dialog read it: if someone changed it since, nothing is saved and the dialog says so.
//
// Libraries from KiCad's catalog (catalog-libraries.ts) are added the same way. A package can have symbols and footprints
// that go together, so one save may also add to the table of the other kind.

import type { CoreClient } from "../client";
import type { HelpTopic } from "../help";
import { iconSvg, type IconName } from "../icons";
import { PageLibraries, pathOf, ROOT, sha256Hex, TABLE_FILE, type LibraryPages, type LibrarySide as Side } from "../libraries";
import type { FpIndex, LibraryKind, LibraryRowStatus, LibraryTableRow, SymIndex, TableKind } from "../protocol";
import { CatalogLibraries, type CatalogKind, type CatalogLibrary } from "./catalog-libraries";
import { Segmented, Switch } from "./controls";
import { DialogShell } from "./dialog-shell";
import { readDrop, type Chosen } from "./import-plan";

/** In this order: a nickname means the library of the first table that has it. */
const SIDES: Side[] = ["project", "org", "user"];
type Bytes = Uint8Array<ArrayBuffer>;

/** The served index of the official libraries (a LibraryList has it). */
interface Official {
  index: FpIndex | SymIndex | null;
  load(): Promise<FpIndex | SymIndex>;
}

export interface LibraryTablesDeps {
  core: CoreClient;
  /** The open project (null: a board alone, where only the user's own libraries apply). */
  project: { id: string; readOnly(): boolean } | null;
  /** The pages of its kind's editor (null: it has none). */
  editor: LibraryPages | null;
  /** Its kind's official libraries (null: there are none). */
  official: Official | null;
  /** The name this page goes by (the history's author). */
  user(): string;
  status(text: string): void;
}

/** A library as files: "Parts.kicad_sym", or a folder ("Parts.pretty", "Parts.kicad_symdir") with files in it. */
interface Library {
  name: string;
  files: Map<string, Bytes>;
}

/** One table being edited. */
interface Table {
  /** The table file's SHA-256 as it was read (null: there is none yet). */
  sha: string | null;
  /** Its rows then, as JSON, for "has it changed". */
  saved: string;
  rows: LibraryTableRow[];
  /** Every file there is, and the ones of this kind's libraries. */
  all: string[];
  files: Set<string>;
  /** Uploads to save, by path. */
  add: Map<string, Bytes>;
  /** Libraries whose row was removed, with their files: deleted too when asked. */
  removed: { library: string; row: LibraryTableRow; at: number; deleteFiles: boolean }[];
  /** Libraries from the catalog that belong in the other kind's table (symbols' or footprints'), which Save adds to. */
  also: CatalogLibrary[];
  /** The table can't be read (KiCad's message). */
  error: string | null;
  /** Nothing here can be changed, and why. */
  locked: string | null;
}

interface Override {
  disabled?: boolean;
  hidden?: boolean;
}
type Overrides = Partial<Record<LibraryKind, Record<string, Override>>>;

const OVERRIDES = "overrides.json";
/** KiCad's default global table: one row that nests its table of the official libraries, if there are any. */
const defaultRows = (kind: TableKind): LibraryTableRow[] =>
  kind === "block" ? [] : [{ nickname: "KiCad", uri: `\${KICAD10_TEMPLATE_DIR}/${TABLE_FILE[kind]}`, type: "Table", options: "", descr: "", enabled: true, visible: true }];

/** What the dialog says for each kind. */
const TEXT: Record<TableKind, { title: string; add: string; how: string; none: string; saved: string }> = {
  symbol: {
    title: "Symbol Libraries",
    add: "Add Libraries…",
    how: "Choose .kicad_sym files, or drop them here. Adding a file with the same name replaces the existing library.",
    none: "No symbol library (.kicad_sym) found. Choose or drop .kicad_sym files.",
    saved: "Symbol libraries saved",
  },
  footprint: {
    title: "Footprint Libraries",
    add: "Add Library Folder…",
    how: "Choose a .pretty folder (or a folder of .pretty folders), or drop it here. Adding a folder with the same name replaces the existing library.",
    none: "No footprint library found. Choose or drop a .pretty folder containing .kicad_mod files.",
    saved: "Footprint libraries saved",
  },
  block: {
    title: "Design Block Libraries",
    add: "Add Library Folder…",
    how: "Choose a .kicad_blocks folder (or a folder of them), or drop it here. Adding a folder with the same name replaces the existing library.",
    none: "No design block library found. Choose or drop a .kicad_blocks folder containing .kicad_block folders.",
    saved: "Design block libraries saved",
  },
};

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

const button = (text: string, run: () => void, cls = "") => {
  const b = el("button", cls, text);
  b.type = "button";
  b.addEventListener("click", run);
  return b;
};

/** A file in a library's folder; its first group is the folder. */
const IN_FOLDER: Record<TableKind, RegExp> = {
  symbol: /^((?:.*\/)?[^/]+\.kicad_symdir)\/[^/]+\.kicad_sym$/i,
  footprint: /^((?:.*\/)?[^/]+\.pretty)\/[^/]+\.kicad_mod$/i,
  block: /^((?:.*\/)?[^/]+\.kicad_blocks)\/([^/]+)\.kicad_block\/\2\.(?:kicad_sch|kicad_pcb|json)$/,
};

/** The library a path is part of: the file itself, or the folder it is in ("libs/Parts.pretty"); null if it isn't one's. */
export function libraryOf(kind: TableKind, path: string): string | null {
  const m = IN_FOLDER[kind].exec(path);
  if (m) return m[1];
  return kind === "symbol" && /\.kicad_sym$/i.test(path) ? path : null;
}

const inLibrary = (library: string, path: string) => path === library || path.startsWith(`${library}/`);

export class LibraryTablesDialog {
  readonly shell: DialogShell;
  private tabs: Segmented<Side> | null = null;
  private readonly tabBar = el("div");
  private readonly note = el("p", "dlg-note");
  private readonly list = el("div", "lib-rows");
  private readonly tools = el("div", "lib-tools");
  private readonly conflict = el("div", "dlg-confirm");
  private readonly stock = el("details", "lib-stock");
  private readonly files: HTMLInputElement;
  private readonly folder: HTMLInputElement;
  private readonly libraries: PageLibraries;
  /** KiCad's catalog, which takes the table's place while someone looks through it. */
  private readonly catalog: CatalogLibraries | null;
  private side: Side = "user";
  /** The tables as edited (tests read them). */
  tables: Partial<Record<Side, Table>> = {};
  private overrides: Overrides = {};
  private savedOverrides = "{}";
  private overridesSha: string | null = null;
  private status: LibraryRowStatus[] = [];
  private seq = 0;
  private statusTimer: ReturnType<typeof setTimeout> | null = null;
  /** What the last save, or adding files, did (tests). */
  busy: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly deps: LibraryTablesDeps,
    readonly kind: TableKind,
  ) {
    const title = `Manage ${TEXT[kind].title}`;
    const help: HelpTopic = "libraries";
    this.shell = new DialogShell(`${kind}-libraries-dialog`, title, "Save", () => this.save(), help);
    this.shell.dialog.classList.add("library-tables-dialog");
    this.libraries = PageLibraries.of(deps.core);
    this.list.setAttribute("role", "list");
    this.list.setAttribute("aria-label", TEXT[kind].title);
    this.conflict.hidden = true;
    this.files = Object.assign(el("input"), { type: "file", multiple: true, hidden: true, accept: ".kicad_sym" });
    this.folder = Object.assign(el("input"), { type: "file", multiple: true, hidden: true });
    this.folder.setAttribute("webkitdirectory", "");
    for (const input of [this.files, this.folder])
      input.addEventListener("change", () => {
        this.busy = this.upload([...(input.files ?? [])].map((file) => ({ file, path: file.webkitRelativePath || file.name })));
        input.value = "";
      });
    this.catalog =
      kind === "block"
        ? null
        : new CatalogLibraries(kind, {
            table: () => this.label(this.side),
            has: (l) => this.hasCatalog(l),
            add: (libraries) => (this.busy = this.addCatalog(libraries)) as Promise<void>,
            back: () => this.showCatalog(false),
          });
    this.shell.body.append(this.tabBar, this.note, this.list, this.tools, this.stock, this.conflict, this.files, this.folder);
    if (this.catalog) {
      this.catalog.el.hidden = true;
      this.shell.body.append(this.catalog.el);
      this.shell.dialog.addEventListener("close", () => this.catalog!.stop());
    }
    this.shell.dialog.addEventListener("dragover", (e) => e.preventDefault());
    this.shell.dialog.addEventListener("drop", (e) => {
      e.preventDefault();
      if (e.dataTransfer) this.busy = readDrop(e.dataTransfer).then((files) => this.upload(files.map((c) => ({ ...c, path: c.path || c.file.name }))));
    });
    // Someone else's change to the table, or this user's in another tab: shown if nothing is being edited here
    this.libraries.onChange(() => {
      if (this.shell.dialog.open && !this.changed() && !this.browsing) void this.load().then(() => this.render());
    });
  }

  async open() {
    this.tables = {};
    this.shell.ok.disabled = true;
    this.conflict.hidden = true;
    this.note.textContent = "Loading…";
    this.list.replaceChildren();
    this.tools.replaceChildren();
    this.stock.hidden = true;
    if (this.catalog) this.catalog.el.hidden = true;
    for (const e of this.views) e.classList.remove("lib-aside");
    this.shell.open();
    try {
      await this.load();
      this.renderTabs();
      this.render();
    } catch (e) {
      this.note.textContent = "";
      this.shell.error.textContent = `Couldn't load the libraries: ${e instanceof Error ? e.message : e}`;
    }
  }

  private get table() {
    return this.tables[this.side]!;
  }

  // ---- Reading

  private async load() {
    await Promise.all([this.libraries.ready(), this.deps.official?.load()]);
    const [project, org, user] = await Promise.all([this.loadProject(), this.libraries.org?.files ? this.loadOwned("org") : null, this.loadOwned("user")]);
    this.tables = { ...(project && { project }), ...(org && { org }), user };
  }

  /** What the tables of @a side are for, as its tab says. */
  private label(side: Side) {
    return { project: "This Project", org: this.libraries.org?.name ?? "", user: "All My Projects" }[side];
  }

  /** A tab for each table there is, when it's more than the user's own. The one shown last stays, else the first. */
  private renderTabs() {
    const sides = SIDES.filter((s) => this.tables[s]);
    if (!this.tabs || !sides.includes(this.side)) this.side = sides[0];
    this.tabs = null;
    if (sides.length > 1) {
      const pick = (s: Side) => {
        this.side = s;
        this.render();
      };
      this.tabs = new Segmented<Side>("Library table", sides.map((s) => [s, this.label(s)]), this.side, pick);
    }
    this.tabBar.replaceChildren(...(this.tabs ? [this.tabs.el] : []));
  }

  private async read(text: string | null): Promise<Pick<Table, "rows" | "error">> {
    const r = await this.deps.core.request("sharedcopper.libs.v1.Read", { kind: this.kind, text: text ?? "" });
    return { rows: r.rows ?? [], error: r.ok ? null : (r.error ?? "unreadable") };
  }

  private async loadProject(): Promise<Table | null> {
    const p = this.deps.project;
    if (!p) return null;
    const api = `/api/projects/${encodeURIComponent(p.id)}`;
    const [info, file] = await Promise.all([fetch(api), fetch(`${api}/files/${TABLE_FILE[this.kind]}`)]);
    if (!info.ok) throw new Error(`HTTP ${info.status}`);
    if (!file.ok && file.status !== 404) throw new Error(`${TABLE_FILE[this.kind]}: HTTP ${file.status}`);
    const data = file.ok ? await file.arrayBuffer() : null;
    const { files } = (await info.json()) as { files: { path: string }[] };
    const { rows, error } = await this.read(data && new TextDecoder().decode(data));
    return {
      sha: data && (await sha256Hex(data)),
      saved: JSON.stringify(rows),
      rows,
      all: files.map((f) => f.path),
      files: new Set(files.map((f) => f.path).filter((f) => libraryOf(this.kind, f))),
      add: new Map(),
      removed: [],
      also: [],
      error,
      locked: p.readOnly() ? "You can view this project but not change it." : null,
    };
  }

  /** The organization's table, or the user's own (with their switches for KiCad's libraries). */
  private async loadOwned(side: "org" | "user"): Promise<Table> {
    const { files, text, name, write } = this.libraries.owned(side)!;
    const own = text.get(TABLE_FILE[this.kind]);
    const { rows, error } = own === undefined ? { rows: side === "user" ? defaultRows(this.kind) : [], error: null } : await this.read(own);
    if (side === "user") {
      const overrides = text.get(OVERRIDES);
      this.overridesSha = files?.get(OVERRIDES) ?? null;
      this.overrides = overrides ? (JSON.parse(overrides) as Overrides) : {};
      this.savedOverrides = JSON.stringify(this.overrides);
    }
    let locked: string | null = null;
    if (side === "org" && !write) locked = `You can use ${name}'s libraries but not change them.`;
    else if (!files) locked = "Sign in to add libraries of your own to every project you open.";
    return {
      sha: files?.get(TABLE_FILE[this.kind]) ?? null,
      saved: JSON.stringify(rows),
      rows,
      all: [...(files?.keys() ?? [])],
      files: new Set([...(files?.keys() ?? [])].filter((f) => libraryOf(this.kind, f))),
      add: new Map(),
      removed: [],
      also: [],
      error,
      locked,
    };
  }

  private tableChanged(t: Table | undefined) {
    return !!t && (t.add.size > 0 || t.removed.length > 0 || t.also.length > 0 || JSON.stringify(t.rows) !== t.saved);
  }

  private changed() {
    return SIDES.some((s) => this.tableChanged(this.tables[s])) || JSON.stringify(this.overrides) !== this.savedOverrides;
  }

  // ---- Showing

  private render() {
    const t = this.table;
    if (!t) return;
    this.note.textContent = t.locked ?? this.about();
    this.list.replaceChildren(...t.rows.map((r, i) => this.row(r, i)), ...t.removed.map((r) => this.removedRow(r)));
    if (t.error) this.list.prepend(el("p", "dlg-note update-warning", `This library table can't be read: ${t.error}`));
    else if (!t.rows.length && !t.removed.length) this.list.append(el("p", "dlg-note", "No libraries yet."));
    this.renderTools();
    this.renderStock();
    this.renderSave();
    void this.refreshStatus();
  }

  /** Who the table shown is for. */
  private about(): string {
    const org = this.tables.org && this.label("org");
    if (this.side === "project")
      return `Shared with everyone who opens this project. Libraries here override any with the same nickname in ${org ? `${org} or ` : ""}All My Projects.`;
    if (this.side === "org") return `Shared with everyone in ${org}, for every project in it. Libraries here override any with the same nickname in All My Projects.`;
    const shared = [this.tables.project && this.label("project"), org].filter(Boolean).join(" or ");
    return `Kept with your account for every project you open. Only you have these libraries${shared ? `; add a library under ${shared} to share it` : ""}.`;
  }

  /** Save: not while nothing here can be changed, nor while a conflict waits for its answer (it would only be refused again). */
  private renderSave() {
    const locked = SIDES.every((s) => !this.tables[s] || !!this.tables[s].locked);
    this.shell.ok.disabled = locked || !this.conflict.hidden;
    // (The catalog has a button of its own, and Save comes after it)
    this.shell.ok.hidden = this.browsing;
  }

  private renderTools() {
    const t = this.table;
    this.tools.replaceChildren();
    this.tools.hidden = !!t.locked;
    if (t.locked) return;
    if (t.error) {
      this.tools.append(button("Start a New Table", () => this.reset()));
      return;
    }
    const bar = el("div", "lib-bar");
    bar.append(button(TEXT[this.kind].add, () => (this.kind === "symbol" ? this.files : this.folder).click()));
    bar.append(
      button("Add Empty Row", () => {
        t.rows.push({ nickname: "", uri: "", type: "KiCad", options: "", descr: "", enabled: true, visible: true });
        this.render();
        this.list.querySelector<HTMLInputElement>(`[data-row="${t.rows.length - 1}"] input`)?.focus();
      }),
    );
    if (this.catalog) bar.append(button("Add from KiCad's Catalog…", () => this.showCatalog(true), "lib-from-catalog"));
    if (this.side === "user" && this.deps.official) bar.append(button("Reset to Default", () => this.reset(), "lib-reset"));
    this.tools.append(bar, el("p", "dlg-note", TEXT[this.kind].how));
    if (t.also.length) {
      const names = t.also.map((l) => l.name.replace(/\.[^.]+$/, ""));
      const some = names.length > 4 ? `${names.slice(0, 3).join(", ")}, and ${names.length - 3} more` : names.join(", ");
      const what = `${names.length} ${names.length === 1 ? "library" : "libraries"} to ${this.other === "footprint" ? "Footprint" : "Symbol"} Libraries`;
      const line = el("div", "lib-bar lib-also");
      line.append(el("span", "dlg-note", `Save also adds ${what}: ${some}.`), button("Don't Add", () => ((t.also = []), this.render())));
      this.tools.append(line);
    }
    // Libraries among the files that no row names
    const named = new Set(t.rows.map((r) => pathOf(this.side, r.uri)));
    const removed = new Set(t.removed.map((r) => r.library));
    const loose = [...new Set([...t.files].map((f) => libraryOf(this.kind, f)!))].filter((l) => !named.has(l) && !removed.has(l)).sort();
    if (loose.length) {
      const box = el("div", "lib-loose");
      box.append(el("span", "dlg-note", this.side === "project" ? "In the project's files, but not in this table:" : "Uploaded, but not in this table:"));
      for (const l of loose) box.append(button(`Add ${l.split("/").at(-1)}`, () => (this.busy = this.addRow(l).then(() => this.render())), "lib-chip"));
      this.tools.append(box);
    }
  }

  private row(r: LibraryTableRow, i: number) {
    const t = this.table;
    const box = el("div", "lib-row");
    box.setAttribute("role", "listitem");
    box.dataset.row = String(i);
    const name = r.nickname || "new library";
    const input = (label: string, key: "nickname" | "uri" | "options" | "descr") => {
      const wrap = el("label", `lib-field lib-${key}`);
      const x = el("input");
      x.type = "text";
      x.value = r[key];
      x.spellcheck = false;
      x.autocomplete = "off";
      x.disabled = !!t.locked;
      x.addEventListener("input", () => {
        r[key] = x.value;
        x.removeAttribute("aria-invalid");
        if (key === "uri" || key === "nickname") this.statusSoon();
      });
      wrap.append(el("span", "", label), x);
      return wrap;
    };
    const toggle = (label: string, key: "enabled" | "visible") => {
      const s = new Switch(label, r[key], (on) => {
        r[key] = on;
        box.classList.toggle("off", !r.enabled);
      });
      s.el.disabled = !!t.locked;
      return s.el;
    };
    const icon = (label: string, name: IconName, run: () => void, disabled = false) => {
      const b = button("", run, "icon-btn");
      b.setAttribute("aria-label", `${label} ${name}`);
      b.innerHTML = iconSvg(name);
      b.disabled = disabled || !!t.locked;
      return b;
    };
    const move = (step: number) => {
      t.rows.splice(i + step, 0, ...t.rows.splice(i, 1));
      this.render();
      const b = this.list.querySelectorAll<HTMLButtonElement>(`[data-row="${i + step}"] .icon-btn`);
      (b[step < 0 ? 0 : 1].disabled ? b[step < 0 ? 1 : 0] : b[step < 0 ? 0 : 1]).focus();
    };
    // (together on one line, also where a phone wraps them)
    const order = el("span", "lib-order");
    order.append(
      icon("Move up", "arrowUp", () => move(-1), i === 0),
      icon("Move down", "arrowDown", () => move(1), i === t.rows.length - 1),
      icon("Remove", "close", () => this.remove(i)),
    );
    const head = el("div", "lib-head");
    head.append(
      toggle("Enabled", "enabled"),
      ...(this.kind === "symbol" ? [toggle("Show in chooser", "visible")] : []),
      ...(r.type === "KiCad" ? [] : [el("span", "cv-tag", r.type === "Table" ? "Nested table" : r.type)]),
      this.editorLink(name),
      order,
    );
    const main = el("div", "lib-main");
    main.append(input("Nickname", "nickname"), input("Path", "uri"));
    const more = el("details", "lib-more");
    more.append(el("summary", "", "Description and options"), input("Description", "descr"), input("Options", "options"));
    const state = el("div", "lib-state");
    state.setAttribute("role", "status");
    box.classList.toggle("off", !r.enabled);
    box.append(head, main, state, more);
    return box;
  }

  /** A link to a library's editor, in a new tab (this dialog may have changes): hidden until @a href is known. */
  private editorLink(name: string, href?: string | null) {
    const a = el("a", "lib-open", "Open");
    a.target = "_blank";
    a.rel = "noopener";
    a.setAttribute("aria-label", `Open ${name} in the ${this.kind} editor (new tab)`);
    if (href) a.href = href;
    a.hidden = !href;
    return a;
  }

  private removedRow(r: Table["removed"][number]) {
    const t = this.table;
    const box = el("div", "lib-row lib-removed");
    box.setAttribute("role", "listitem");
    const del = new Switch("Delete its files too", r.deleteFiles, (on) => (r.deleteFiles = on));
    box.append(
      el("span", "", `${r.row.nickname || r.library} will be removed when you save.`),
      del.el,
      button("Undo", () => {
        t.removed.splice(t.removed.indexOf(r), 1);
        t.rows.splice(r.at, 0, r.row);
        this.render();
      }),
    );
    return box;
  }

  /** KiCad's own libraries, with the user's switches for each (LIBRARY_MANAGER's overrides). */
  private renderStock() {
    const t = this.table;
    const open = this.stock.open;
    const listed = t.rows.some((r) => r.type === "Table" && r.enabled);
    const { kind } = this;
    this.stock.hidden = this.side !== "user" || !!t.locked || !listed;
    if (this.stock.hidden || kind === "block") return;
    const index = this.deps.official!.index!;
    const mine = (this.overrides[kind] ??= {});
    const off = () => Object.values(mine).filter((o) => o.disabled).length;
    const summary = el("summary", "", "");
    const title = () => (summary.textContent = `KiCad's libraries (${index.libs.length.toLocaleString("en-US")}${off() ? `, ${off()} turned off` : ""})`);
    title();
    const search = el("input");
    search.type = "search";
    search.placeholder = "Filter libraries";
    search.setAttribute("aria-label", "Filter KiCad's libraries");
    const list = el("div", "lib-stock-list");
    const set = (name: string, key: keyof Override, on: boolean) => {
      const o = { ...mine[name], [key]: on };
      if (!o.disabled && !o.hidden) delete mine[name];
      else mine[name] = { disabled: !!o.disabled, hidden: !!o.hidden };
      title();
    };
    const fill = () => {
      const q = search.value.trim().toLowerCase();
      list.replaceChildren(
        ...index.libs
          .filter((l) => l.name.toLowerCase().includes(q))
          .map((l) => {
            const line = el("div", "lib-stock-row");
            line.dataset.library = l.name;
            line.append(new Switch(l.name, !mine[l.name]?.disabled, (on) => set(l.name, "disabled", !on)).el);
            line.append(this.editorLink(l.name, this.deps.editor?.kicad(l.name)));
            if (kind === "symbol")
              line.append(new Switch("Show in chooser", !mine[l.name]?.hidden, (on) => set(l.name, "hidden", !on)).el);
            return line;
          }),
      );
    };
    search.addEventListener("input", fill);
    this.stock.replaceChildren(summary, search, list);
    this.stock.ontoggle = () => this.stock.open && !list.childElementCount && fill();
    this.stock.open = open;
    if (open) fill();
  }

  private statusSoon() {
    if (this.statusTimer) clearTimeout(this.statusTimer);
    this.statusTimer = setTimeout(() => void this.refreshStatus(), 250);
  }

  /** What each row names now, under it. */
  private async refreshStatus() {
    const t = this.table;
    const mine = ++this.seq;
    const r = await this.deps.core.request("sharedcopper.libs.v1.Status", { kind: this.kind, rows: t.rows });
    if (mine !== this.seq || t !== this.table) return;
    this.status = r.rows ?? [];
    const index = this.deps.official?.index;
    const served = (name: string) => !!index?.libs.some((l) => l.name === name);
    // (the tables that come before this one)
    const over = SIDES.slice(0, SIDES.indexOf(this.side)).filter((s) => this.tables[s]);
    t.rows.forEach((row, i) => {
      const s = this.status[i] ?? {};
      const state = this.list.querySelector(`[data-row="${i}"] .lib-state`);
      if (!state) return;
      const library = pathOf(this.side, row.uri);
      const fresh = library ? [...t.add.keys()].filter((p) => inLibrary(library, p)).length : 0;
      let text = "", bad = false;
      if (fresh) text = "Uploads when you save.";
      else if (!row.uri) text = "Enter a path, or this row won't be saved.";
      else if (s.official && !served(s.official)) [text, bad] = [`"${s.official}" isn't in KiCad's libraries (${index?.version}). Check the path, or add the library.`, true];
      else if (s.error) [text, bad] = [s.error, true];
      const by = text ? undefined : over.find((s) => this.tables[s]!.rows.some((x) => x.nickname === row.nickname));
      if (by) text = `Overridden by a library with the same nickname in ${this.label(by)}.`;
      state.textContent = text;
      state.classList.toggle("bad", bad);
      const link = this.list.querySelector<HTMLAnchorElement>(`[data-row="${i}"] .lib-open`);
      if (!link) return;
      const { editor } = this.deps;
      const kicad = s.official && served(s.official) ? s.official : null;
      const href = bad || fresh || !editor ? null : kicad ? editor.kicad(kicad) : library ? editor[this.side](library) : null;
      if (href) link.href = href;
      link.hidden = !href;
    });
  }

  // ---- Editing

  private remove(i: number) {
    const t = this.table;
    const [row] = t.rows.splice(i, 1);
    const library = pathOf(this.side, row.uri);
    if (library) {
      const uploads = [...t.add.keys()].filter((p) => inLibrary(library, p));
      for (const p of uploads) t.add.delete(p);
      // (its files are there, and no other row names them)
      if ([...t.files].some((p) => inLibrary(library, p)) && !t.rows.some((r) => pathOf(this.side, r.uri) === library))
        t.removed.push({ library, row, at: i, deleteFiles: this.side === "user" });
    }
    this.render();
  }

  /** KiCad's default table (the user's); an empty one (a project's that can't be read). */
  private reset() {
    const t = this.table;
    t.rows = this.side === "user" ? defaultRows(this.kind) : [];
    t.error = null;
    t.add.clear();
    t.removed = [];
    t.also = [];
    if (this.side === "user" && this.kind !== "block") this.overrides[this.kind] = {};
    // (an unreadable table is replaced even if nothing else is changed)
    t.saved = "";
    this.render();
  }

  /** The row KiCad adds for the library at @a library, unless one names it already. */
  private async addRow(library: string) {
    const t = this.table;
    if (t.rows.some((r) => pathOf(this.side, r.uri) === library)) return;
    const r = await this.deps.core.request("sharedcopper.libs.v1.RowFor", { kind: this.kind, uri: `${ROOT[this.side]}/${library}` });
    if (!r.ok) throw new Error(r.error);
    t.rows.push(r.row);
  }

  /** The libraries among chosen or dropped files. */
  private async grouped(chosen: Chosen[]): Promise<Library[]> {
    const out = new Map<string, Library>();
    for (const c of chosen) {
      const path = c.path || c.file.name;
      const library = libraryOf(this.kind, path);
      if (!library) continue;
      const name = library.split("/").at(-1)!;
      let l = out.get(library);
      if (!l) out.set(library, (l = { name, files: new Map() }));
      l.files.set(path === library ? name : `${name}/${path.slice(library.length + 1)}`, new Uint8Array(await c.file.arrayBuffer()));
    }
    return [...out.values()];
  }

  /** Add the libraries among @a chosen: checked by KiCad's reader first, saved with the table. */
  private async upload(chosen: Chosen[]) {
    const t = this.table;
    this.shell.error.textContent = "";
    if (!chosen.length || t.locked || t.error) return;
    const libraries = await this.grouped(chosen);
    const problems = libraries.length ? await this.take(libraries) : [TEXT[this.kind].none];
    this.render();
    this.shell.error.textContent = problems.join("\n");
    await this.reveal(libraries);
  }

  /** Scroll to the first of @a libraries that has a row. */
  private async reveal(libraries: { name: string }[]) {
    await this.refreshStatus(); // (a row is taller with what it says under it)
    const i = this.table.rows.findIndex((r) => libraries.some((l) => `/${pathOf(this.side, r.uri)}`.endsWith(`/${l.name}`)));
    this.list.querySelector(`[data-row="${i}"]`)?.scrollIntoView({ block: "nearest" });
  }

  /** Why KiCad's reader refuses @a l, a library of a @a kind; null: it doesn't. */
  private async wrongWith(kind: TableKind, l: Library): Promise<string | null> {
    const files = Object.fromEntries([...l.files].map(([p, d]) => [p, d.slice().buffer]));
    const check = await this.deps.core.request("sharedcopper.libs.v1.Check", { kind, files, library: l.name });
    return check.ok ? null : `${l.name}: ${check.error}`;
  }

  /** Put @a libraries in the table shown. What KiCad's reader refuses isn't, and why is returned. */
  private async take(libraries: (Library & { descr?: string })[]): Promise<string[]> {
    const t = this.table;
    const problems: string[] = [];
    for (const l of libraries) {
      const wrong = await this.wrongWith(this.kind, l);
      if (wrong) {
        problems.push(wrong);
        continue;
      }
      // Where a library of this file name is already, or libs/
      const same = [...new Set([...t.files, ...t.add.keys()].map((f) => libraryOf(this.kind, f)!))].filter((f) => f.split("/").at(-1) === l.name);
      const library = same.length === 1 ? same[0] : `libs/${l.name}`;
      t.removed = t.removed.filter((r) => r.library !== library);
      for (const p of [...t.add.keys()]) if (inLibrary(library, p)) t.add.delete(p);
      for (const [p, data] of l.files) t.add.set(library + p.slice(l.name.length), data);
      await this.addRow(library);
      if (l.descr) for (const r of t.rows) if (pathOf(this.side, r.uri) === library) r.descr = l.descr;
    }
    return problems;
  }

  // ---- KiCad's catalog

  private get other(): CatalogKind {
    return this.kind === "symbol" ? "footprint" : "symbol";
  }

  /** The dialog's own view, which the catalog takes the place of. */
  private get views() {
    return [this.tabBar, this.note, this.list, this.tools, this.stock];
  }

  private get browsing() {
    return !!this.catalog && !this.catalog.el.hidden;
  }

  private showCatalog(on: boolean) {
    this.shell.error.textContent = "";
    for (const e of this.views) e.classList.toggle("lib-aside", on);
    this.catalog!.el.hidden = !on;
    this.renderSave();
    if (on) void this.catalog!.open();
    else {
      this.catalog!.stop();
      this.tools.querySelector<HTMLElement>(".lib-from-catalog")?.focus();
    }
  }

  /** Whether the table shown, or the other kind's of the same side, has @a l already. */
  private hasCatalog(l: CatalogLibrary) {
    const t = this.table;
    const path = `libs/${l.name}`;
    if (l.kind !== this.kind) return t.also.some((a) => a.name === l.name) || t.all.some((p) => inLibrary(path, p));
    return t.rows.some((r) => pathOf(this.side, r.uri) === path);
  }

  private async addCatalog(libraries: CatalogLibrary[]) {
    const t = this.table;
    try {
      const problems = await this.take(libraries.filter((l) => l.kind === this.kind));
      for (const l of libraries.filter((l) => l.kind !== this.kind)) {
        const wrong = await this.wrongWith(l.kind, l);
        if (wrong) problems.push(wrong);
        else t.also = [...t.also.filter((a) => a.name !== l.name), l];
      }
      this.showCatalog(false);
      this.render();
      this.shell.error.textContent = problems.join("\n");
      await this.reveal(libraries.filter((l) => l.kind === this.kind));
    } catch (e) {
      this.showCatalog(false);
      this.render();
      this.shell.error.textContent = `${e instanceof Error ? e.message : e}`;
    }
  }

  /** What saving @a t's libraries of the other kind takes: their files, and their table with their rows, as it was read.
   *  The files of an older version of them, to remove. */
  private async saveAlso(side: Side, t: Table, files: Map<string, Bytes>, expect: Record<string, string | null>): Promise<string[]> {
    if (!t.also.length) return [];
    const kind = this.other;
    const name = TABLE_FILE[kind];
    let text: string | null;
    if (side === "project") {
      const r = await fetch(`/api/projects/${encodeURIComponent(this.deps.project!.id)}/files/${name}`);
      if (!r.ok && r.status !== 404) throw new Error(`${name}: HTTP ${r.status}`);
      const data = r.ok ? await r.arrayBuffer() : null;
      text = data && new TextDecoder().decode(data);
      expect[name] = data && (await sha256Hex(data));
    } else {
      const owned = this.libraries.owned(side)!;
      text = owned.text.get(name) ?? null;
      expect[name] = owned.files?.get(name) ?? null;
    }
    const read = await this.deps.core.request("sharedcopper.libs.v1.Read", { kind, text: text ?? "" });
    if (!read.ok) throw new Error(`${this.label(side)}: the ${kind} library table can't be read: ${read.error}`);
    const rows = text === null ? (side === "user" ? defaultRows(kind) : []) : (read.rows ?? []);
    for (const l of t.also) {
      const library = `libs/${l.name}`;
      for (const [p, data] of l.files) files.set(`libs/${p}`, data);
      const had = rows.find((r) => pathOf(side, r.uri) === library);
      if (had) {
        had.descr = l.descr;
        continue;
      }
      const r = await this.deps.core.request("sharedcopper.libs.v1.RowFor", { kind, uri: `${ROOT[side]}/${library}` });
      if (!r.ok) throw new Error(r.error);
      rows.push({ ...r.row, descr: l.descr });
    }
    const w = await this.deps.core.request("sharedcopper.libs.v1.Write", { kind, rows });
    if (!w.ok) throw new Error(`${this.label(side)}: ${w.error}`);
    files.set(name, new TextEncoder().encode(w.text));
    return t.all.filter((p) => !files.has(p) && t.also.some((l) => inLibrary(`libs/${l.name}`, p)));
  }

  // ---- Saving

  private async save(): Promise<boolean> {
    await this.busy;
    this.conflict.hidden = true;
    for (const side of SIDES) {
      const t = this.tables[side];
      if (!t || t.locked || t.error) continue;
      const table = this.tableChanged(t);
      if (!table && (side !== "user" || JSON.stringify(this.overrides) === this.savedOverrides)) continue;
      const files = new Map(t.add);
      const expect: Record<string, string | null> = {};
      let older: string[] = [];
      if (table) {
        // (KiCad drops rows without a path)
        t.rows = t.rows.filter((r) => r.uri.trim());
        const w = await this.deps.core.request("sharedcopper.libs.v1.Write", { kind: this.kind, rows: t.rows });
        if (!w.ok) {
          this.show(side);
          this.shell.error.textContent = w.error ?? "";
          const input = this.list.querySelector<HTMLInputElement>(`[data-row="${w.row}"] .lib-nickname input`);
          input?.setAttribute("aria-invalid", "true");
          input?.focus();
          return false;
        }
        files.set(TABLE_FILE[this.kind], new TextEncoder().encode(w.text));
        expect[TABLE_FILE[this.kind]] = t.sha;
        older = await this.saveAlso(side, t, files, expect);
      }
      // A removed library's files, and the ones a replaced library no longer has
      const gone = t.removed.filter((r) => r.deleteFiles).map((r) => r.library);
      const replaced = [...new Set([...t.add.keys()].map((p) => libraryOf(this.kind, p)!))];
      const remove = [...older, ...[...t.files].filter((p) => !files.has(p) && [...gone, ...replaced].some((l) => inLibrary(l, p)))];
      if (side === "user" && JSON.stringify(this.overrides) !== this.savedOverrides) {
        files.set(OVERRIDES, new TextEncoder().encode(JSON.stringify(this.overrides, null, 2)));
        expect[OVERRIDES] = this.overridesSha;
      }
      const saved = side === "project" ? this.libraries.saveProject(this.deps.project!.id, this.deps.user(), files, remove, expect) : this.libraries.saveOwned(side, files, remove, expect);
      if (!(await saved)) {
        this.show(side);
        this.refused(side);
        return false;
      }
      // (saved: the other table may still be refused)
      Object.assign(t, { add: new Map(), removed: [], also: [], saved: JSON.stringify(t.rows) });
      if (side === "user") this.savedOverrides = JSON.stringify(this.overrides);
    }
    this.deps.status(TEXT[this.kind].saved);
    return true;
  }

  private show(side: Side) {
    this.side = side;
    this.tabs?.set(side);
    this.render();
  }

  /** The table changed since it was read: take the new one, or replace it. */
  private refused(side: Side) {
    const reread = async (keep: boolean) => {
      this.conflict.hidden = true;
      this.renderSave();
      const mine = this.tables[side]!;
      const overrides = this.overrides;
      if (side !== "project") await this.libraries.owned(side)!.refresh();
      const now = side === "project" ? (await this.loadProject())! : await this.loadOwned(side);
      if (keep) {
        this.overrides = overrides;
        // (its content is replaced, whatever it says now)
        this.tables[side] = { ...mine, sha: now.sha, files: now.files, saved: "" };
        this.shell.form.requestSubmit();
      } else {
        this.tables[side] = now;
        this.render();
      }
    };
    const fail = (e: unknown) => (this.shell.error.textContent = `${e instanceof Error ? e.message : e}`);
    // (the tables are saved one by one, the project's first: it may be saved already when another is refused)
    const what = {
      project: "Someone else saved this project's library table while you were editing it. Nothing was saved.",
      org: `Someone else saved ${this.label("org")}'s library table while you were editing it. Your changes to it weren't saved.`,
      user: "Your own library table changed elsewhere while you were editing it. Your changes to it weren't saved.",
    }[side];
    const actions = el("div", "dlg-actions");
    actions.append(
      button("Discard Mine and Load", () => void reread(false).catch(fail)),
      button("Overwrite with Mine", () => void reread(true).catch(fail)),
    );
    this.conflict.replaceChildren(
      el("p", "dlg-question", `${what} Discard your edits and load the new version, or overwrite it with yours.`),
      actions,
    );
    this.conflict.hidden = false;
    this.renderSave();
    actions.querySelector("button")!.focus();
  }
}
