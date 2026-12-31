// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A library's editor, whatever its parts are (plans/symbol-editor.md, "Seams for c"): the list of its parts, the
// canvas showing one of them, and the edits of whole parts (new, duplicate, copy, paste, rename, delete). What a part is,
// and how it's drawn and described, comes from a PartKind (symbols.ts, footprints.ts).
//
// The editor works on the document itself, as every editor here does: other people's changes show as they arrive, and
// there is no Save. A library to look at (one of KiCad's) has no session, and nothing in it can be changed.

import type { CoreClient } from "../client";
import { copyPng, TextClipboard } from "../clipboard";
import { DialogShell } from "../collab/dialog-shell";
import { PopupMenu } from "../collab/menu";
import { breakable } from "../collab/part-list";
import type { PresenceState } from "../collab/protocol";
import type { CollabSession } from "../collab/session";
import { pressControl } from "../keys/controls";
import { keys } from "../keys/keys";
import { h } from "../pages/ui";
import type { EditResult, Surface } from "../protocol";
import { saveBlob } from "../save-blob";
import { typing } from "../shortcuts-overlay";
import type { BoardView } from "../view";
import { svgToPng } from "./part-image";

/** A part as the list shows it. */
export interface PartRow {
  kiid: string;
  name: string;
  description: string;
  keywords: string;
}

export type PartEdit = { op: "new"; name: string; reference?: string; parent?: string } | { op: "duplicate" | "delete"; kiid: string } | { op: "rename"; kiid: string; name: string } | { op: "paste"; text: string };

export interface PartKind<Row extends PartRow> {
  /** "symbol": what the page calls a part. */
  readonly noun: string;
  readonly surface: Surface;
  rows(): Promise<Row[]>;
  edit(e: PartEdit): Promise<EditResult & { kiid?: string }>;
  /** A part as KiCad's clipboard text. */
  copy(row: Row): Promise<string>;
  /** A picture of the part as the canvas shows it (of a symbol, that unit and body style), and a name for its file. */
  picture(row: Row): Promise<{ svg: string; name: string }>;
  /** Draw a part on the canvas ("": none). */
  show(row: Row | null): Promise<void>;
  /** The canvas's own controls for the part shown (its unit, say). */
  bar(row: Row | null): HTMLElement[];
  /** What the panel says about it, as label and value. */
  facts(row: Row, rows: Row[]): [string, string][];
  /** The rows that go with it when it's deleted. */
  goWith(row: Row, rows: Row[]): Row[];
  /** Which drawing of the part is on the canvas, where it has several (PresenceState.drawing). */
  readonly drawing: string;
  /** Show another drawing of the part on the canvas. */
  showDrawing?(drawing: string): Promise<void>;
  /** A short note beside its name in the list, or "". */
  tag(row: Row): string;
  /** What else its panel can do with it; an action that edits is only for a library that can be edited. */
  actions(row: Row): { label: string; run(): unknown; edits?: boolean }[];
  /** What a new name doesn't change, for the Rename dialog. */
  readonly renameNote: string;
  /** Fields New asks for besides the name. */
  readonly newFields: { key: "reference"; label: string; value: string }[];
}

export interface EditorDeps<Row extends PartRow> {
  /** A page that shows parts of several libraries (browse.ts): which the part shown is in, and the page it can be edited on. */
  library?(): { name: string; edit: string | null };
  client: CoreClient;
  kind: PartKind<Row>;
  /** The document's session, or null: a library to look at. */
  session: CollabSession | null;
  view: BoardView;
  els: { list: HTMLElement; filter: HTMLInputElement; count: HTMLElement; bar: HTMLElement; info: HTMLElement; add: HTMLButtonElement; paste: HTMLButtonElement; undo: HTMLButtonElement; redo: HTMLButtonElement; empty: HTMLElement };
  status(text: string): void;
  /** Another part is shown (null: none). */
  onShow(row: Row | null): void;
  /** The document changed, or whether it can be edited did: the part shown may have too. */
  onChange(): void;
  /** The canvas's tools get a key first; true: they took it. */
  toolKey(e: KeyboardEvent): boolean;
  /** Paste from the browser's clipboard onto the canvas; false: the text is for the list. */
  toolPaste(text: string): Promise<boolean>;
  /** Save a Copy of the part @a name, whose text @a text gives. */
  saveCopy(part: { name: string; text: () => Promise<string> }): Promise<void>;
}

const capital = (s: string) => s[0].toUpperCase() + s.slice(1);

export class LibraryEditor<Row extends PartRow> {
  rows: Row[] = [];
  current: Row | null = null;
  private readonly items = new Map<string, HTMLElement>();
  private seq = -1;
  private refreshing: Promise<void> | null = null;
  private again = false;
  /** Where the part shown is in the rows: when it goes, the one that takes its place is shown. */
  private at = 0;
  /** The part this user is deleting: that it's gone is no news to them. */
  private deleting = "";
  private shownPeers = "";
  /** What the bar and the panel show: they're made again only when it changes (a button in use stays, with its focus). */
  private shownKey = "";
  private wasReadOnly: boolean;
  private readonly clipboard: TextClipboard;
  private readonly menu = new PopupMenu(document.body);

  constructor(private readonly d: EditorDeps<Row>) {
    const { els, session, kind } = d;
    this.clipboard = new TextClipboard(d.status);
    els.list.setAttribute("aria-label", `${capital(kind.noun)}s`);
    els.filter.placeholder = `Filter ${kind.noun}s`;
    els.filter.setAttribute("aria-label", `Filter ${kind.noun}s`);
    els.filter.addEventListener("input", () => this.renderList());
    els.list.addEventListener("keydown", (e) => this.listKey(e));
    els.add.textContent = `New ${capital(kind.noun)}…`;
    els.add.addEventListener("click", () => this.newPart());
    els.paste.textContent = `Paste ${capital(kind.noun)}`;
    els.paste.addEventListener("click", () => void this.pastePart());
    els.undo.addEventListener("click", () => void this.undo());
    els.redo.addEventListener("click", () => void this.redo());
    window.addEventListener("keydown", (e) => this.key(e));
    // (Ctrl+V: the browser's paste event carries the clipboard's text, with no permission needed)
    document.addEventListener("paste", (e) => {
      const t = e.target as HTMLElement | null;
      if (!this.editable || t?.closest?.("input, textarea, [contenteditable], dialog") || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      const text = e.clipboardData?.getData("text/plain") ?? "";
      const paste = async () => {
        if (this.inList || !(await this.d.toolPaste(text))) await this.pastePart(text);
      };
      void paste().catch((err) => this.d.status(String(err)));
    });
    session?.onChange(() => this.changed());
    // (Not a change yet: the page is still being put together)
    this.wasReadOnly = !this.editable;
    this.controls();
  }

  /** The library may be edited here. */
  get editable() {
    return !!this.d.session && !this.d.session.readOnly && !this.d.session.ended;
  }

  /** The keyboard is the list's: its part is what's copied and pasted, not what is on the canvas. */
  private get inList() {
    return this.d.els.list.contains(document.activeElement) && !this.d.view.canvas.matches(":hover");
  }

  /** The list as it is first, showing @a wanted (a part's name) or the first part. False: there is no @a wanted. */
  async open(rows: Row[], wanted: string | null): Promise<boolean> {
    this.rows = rows;
    this.seq = this.d.session?.serverSeq ?? 0;
    const at = wanted === null ? undefined : rows.find((r) => r.name === wanted);
    await this.show(at ?? rows[0] ?? null);
    this.renderList();
    if (this.current) this.items.get(this.current.kiid)?.scrollIntoView({ block: "nearest" });
    return wanted === null || !!at;
  }

  /** Other parts are open in the core now: the list as they are, showing @a wanted. */
  async replace(rows: Row[], wanted: string): Promise<boolean> {
    this.current = null;
    this.shownKey = "";
    return this.open(rows, wanted);
  }

  // ---- The document changed

  private changed() {
    this.controls();
    this.renderPeers();
    const s = this.d.session!;
    if (s.serverSeq === this.seq) return;
    this.seq = s.serverSeq;
    void this.refresh().catch((e) => this.d.status(String(e)));
  }

  /** The list and the part shown, as the document has them now (one reading at a time, and once more if it changed meanwhile). */
  refresh(): Promise<void> {
    if (this.refreshing) {
      this.again = true;
      return this.refreshing;
    }
    const run = async () => {
      do {
        this.again = false;
        this.rows = await this.d.kind.rows();
      } while (this.again);
    };
    this.refreshing = run().finally(() => (this.refreshing = null));
    return this.refreshing.then(async () => {
      const was = this.current;
      const now = was ? this.rows.find((r) => r.kiid === was.kiid) : undefined;
      if (now) {
        this.current = now;
        this.at = this.rows.indexOf(now);
        this.renderShown();
        // (The address names it)
        if (now.name !== was!.name) this.d.onShow(now);
      } else {
        if (was && was.kiid !== this.deleting) this.d.status(`${was.name} was deleted`);
        await this.show(this.rows[Math.min(this.at, this.rows.length - 1)] ?? null);
      }
      this.renderList();
      this.d.onChange();
    });
  }

  private controls() {
    const s = this.d.session;
    const { add, paste, undo, redo } = this.d.els;
    const editable = this.editable;
    add.hidden = paste.hidden = undo.hidden = redo.hidden = !editable;
    undo.disabled = !s?.canUndo;
    redo.disabled = !s?.canRedo;
    document.body.classList.toggle("lib-read-only", !editable);
    if (editable === this.wasReadOnly) {
      this.wasReadOnly = !editable;
      this.renderShown();
      this.d.onChange();
    }
  }

  // ---- The list

  private renderList() {
    const { list, filter, count, empty } = this.d.els;
    const words = filter.value.toLowerCase().split(/\s+/).filter(Boolean);
    const shown = this.rows.filter((r) => {
      const text = `${r.name} ${r.description} ${r.keywords}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
    const focused = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement.dataset.kiid : undefined;
    this.items.clear();
    const stop = shown.some((r) => r.kiid === this.current?.kiid) ? this.current!.kiid : shown[0]?.kiid;
    list.replaceChildren(
      ...shown.map((r) => {
        const on = r.kiid === this.current?.kiid;
        const tag = this.d.kind.tag(r);
        const item = h(
          "div",
          { className: "lib-part", role: "option", "aria-selected": String(on), tabindex: r.kiid === stop ? "0" : "-1", "data-kiid": r.kiid, onclick: () => void this.choose(r) },
          h("span", { className: "lib-part-name", text: r.name }),
          tag && h("span", { className: "lib-part-tag", text: tag }),
          h("span", { className: "lib-part-peers" }),
        );
        this.items.set(r.kiid, item);
        return item;
      }),
    );
    if (focused) this.items.get(focused)?.focus();
    const n = (x: number) => x.toLocaleString("en-US");
    count.textContent = words.length ? `${n(shown.length)} of ${n(this.rows.length)}` : n(this.rows.length);
    empty.hidden = shown.length > 0;
    empty.textContent = this.rows.length ? `No ${this.d.kind.noun}s match.` : `This library has no ${this.d.kind.noun}s yet.`;
    this.shownPeers = "";
    this.renderPeers();
  }

  private listKey(e: KeyboardEvent) {
    const items = [...this.items.values()];
    const i = items.indexOf(document.activeElement as HTMLElement);
    const to: Record<string, number> = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: items.length - 1, PageDown: i + 10, PageUp: i - 10 };
    const next = to[e.key];
    if (next === undefined || !items.length || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    const item = items[Math.max(0, Math.min(items.length - 1, next))];
    item.focus();
    const row = this.rows.find((r) => r.kiid === item.dataset.kiid);
    if (row) void this.choose(row);
  }

  /** Who else has each part open, beside its name. */
  private renderPeers() {
    const peers = [...(this.d.session?.peers.values() ?? [])];
    const key = peers.map((p) => `${p.name}\t${p.color}\t${p.presence.sheet ?? ""}`).join("\n");
    if (key === this.shownPeers) return;
    this.shownPeers = key;
    for (const [kiid, item] of this.items) {
      const here = peers.filter((p) => p.presence.sheet === kiid);
      const host = item.querySelector(".lib-part-peers")!;
      host.replaceChildren(
        ...here.map((p) => {
          const dot = h("span", { className: "swatch", role: "img", "aria-label": `${p.name} is here` });
          dot.style.background = p.color;
          return dot;
        }),
      );
    }
  }

  // ---- The part shown

  private choose(row: Row) {
    return this.show(row).catch((e) => this.d.status(String(e)));
  }

  async show(row: Row | null) {
    if (row && row.kiid === this.current?.kiid) return;
    const before = this.current;
    this.current = row;
    if (row) this.at = Math.max(0, this.rows.indexOf(row));
    try {
      await this.d.kind.show(row);
    } catch (e) {
      // (Deleted by someone while it was being picked: the list says so next)
      this.current = before;
      throw e;
    }
    for (const [kiid, item] of this.items) {
      const on = kiid === row?.kiid;
      item.setAttribute("aria-selected", String(on));
      item.tabIndex = on ? 0 : -1;
    }
    this.renderShown();
    this.presence({ cursor: null, selection: [], boxes: [], drag: null });
    this.d.onShow(row);
  }

  /** Show a part by its KIID, and which of its drawings: somebody else's (follow.ts). */
  async showPart(kiid: string, drawing?: string) {
    const row = this.rows.find((r) => r.kiid === kiid);
    if (!row) throw new Error(`no ${this.d.kind.noun} ${kiid}`);
    await this.show(row);
    if (!drawing || drawing === this.d.kind.drawing || !this.d.kind.showDrawing) return;
    await this.d.kind.showDrawing(drawing);
    this.shownKey = "";
    this.renderShown();
  }

  private renderShown() {
    const { bar, info } = this.d.els;
    const { kind } = this.d;
    const row = this.current;
    const key = JSON.stringify([row, row && kind.facts(row, this.rows), this.editable]);
    if (key === this.shownKey) return;
    this.shownKey = key;
    bar.replaceChildren(...kind.bar(row));
    if (!row) return info.replaceChildren(h("p", { className: "empty-note", text: `Pick a ${kind.noun} to see it.` }));
    const facts = h("dl", { className: "lib-facts" });
    const library = this.d.library?.().name ?? "";
    for (const [label, value] of [["Library", library], ...kind.facts(row, this.rows)]) if (value) facts.append(h("dt", { text: label }), h("dd", { text: value }));
    info.replaceChildren(h("h2", { className: "lib-info-name" }, ...breakable(row.name)), facts, this.actions(row));
  }

  private actions(row: Row) {
    const copies = [
      h("button", { type: "button", text: "Copy", onclick: () => void this.copyPart(row) }),
      h("button", { type: "button", text: "Save a Copy…", onclick: () => void this.d.saveCopy({ name: row.name, text: () => this.d.kind.copy(row) }).catch((e) => this.d.status(String(e))) }),
      this.imageButton(row),
    ];
    const own = this.d.kind
      .actions(row)
      .filter((a) => this.editable || !a.edits)
      .map((a) => h("button", { type: "button", text: a.label, onclick: () => void a.run() }));
    const editAt = this.d.library?.().edit;
    const edit = editAt && h("a", { className: "button", href: editAt, text: `Open in ${capital(this.d.kind.noun)} Editor` });
    if (!this.editable) return h("div", { className: "lib-actions" }, edit, ...own, ...copies);
    const remove = h("button", { type: "button", className: "danger-hover", text: "Delete…" });
    const box = h(
      "div",
      { className: "lib-actions", role: "group", "aria-label": `Edit ${row.name}` },
      ...own,
      h("button", { type: "button", text: "Rename…", onclick: () => this.rename(row) }),
      h("button", { type: "button", text: "Duplicate", onclick: () => void this.act({ op: "duplicate", kiid: row.kiid }) }),
      ...copies,
      remove,
    );
    remove.addEventListener("click", () => {
      const more = this.d.kind.goWith(row, this.rows);
      const also = more.length === 1 ? ` ${more[0].name} is derived from it and will be deleted too.` : more.length ? ` The ${more.length} ${this.d.kind.noun}s derived from it will be deleted too.` : "";
      const no = h("button", { type: "button", text: "Cancel", onclick: () => (box.replaceWith(this.actions(row)), this.focusDelete()) });
      const yes = h("button", { type: "button", className: "danger-btn", text: "Delete", onclick: () => void this.act({ op: "delete", kiid: row.kiid }) });
      box.replaceChildren(h("p", { className: "lib-confirm", text: `Delete ${row.name}?${also} You can undo this.` }), no, yes);
      no.focus();
    });
    return box;
  }

  /** The part as a picture, for a document or a datasheet: a file, or on the clipboard. */
  private imageButton(row: Row) {
    const button = h("button", { type: "button", "aria-haspopup": "menu", text: "Export Image…" });
    button.addEventListener("click", () => {
      const at = button.getBoundingClientRect();
      this.menu.open({
        at: { x: at.left, y: at.bottom + 4 },
        label: `Image of ${row.name}`,
        items: [
          { id: "svg", label: "Save as SVG", icon: "download" },
          { id: "png", label: "Save as PNG", icon: "download" },
          { id: "copy", label: "Copy Image", icon: "copy" },
        ],
        returnFocus: button,
        onChoose: (id) => void this.exportImage(row, id as "svg" | "png" | "copy"),
      });
    });
    return button;
  }

  private async exportImage(row: Row, as: "svg" | "png" | "copy") {
    const picture = this.d.kind.picture(row);
    const png = as === "svg" ? null : picture.then((p) => svgToPng(p.svg));
    try {
      if (as === "copy") await copyPng(png!);
      else {
        const { svg, name } = await picture;
        const file = `${name.replace(/[\\/:*?"<>|]/g, "_")}.${as}`;
        saveBlob(png ? await png : new Blob([svg], { type: "image/svg+xml" }), file);
      }
      this.d.status(as === "copy" ? `Copied an image of ${row.name}.` : `Saved ${row.name} as ${as.toUpperCase()}.`);
    } catch (e) {
      // (Made, but the browser didn't take it: the page wasn't in front, or may not use the clipboard)
      const why = await (png ?? picture).then(() => (as === "copy" ? "The browser blocked it. Try again, or choose Save as PNG." : (e as Error).message), (failed) => (failed as Error).message);
      this.d.status(`Couldn't ${as === "copy" ? "copy" : "save"} the image: ${why}`);
    }
  }

  private focusDelete() {
    this.d.els.info.querySelector<HTMLButtonElement>(".danger-hover")?.focus();
  }

  // ---- Edits

  /** One edit of whole parts; the part it made (or changed) is shown. An error's text, or "". */
  edit(e: PartEdit): Promise<string> {
    this.deleting = e.op === "delete" ? e.kiid : "";
    return this.apply(() => this.d.kind.edit(e));
  }

  /** @a run's edit, as this user's own group. An error's text, or "". */
  async apply(run: () => Promise<EditResult & { kiid?: string }>): Promise<string> {
    const s = this.d.session;
    if (!s || !this.editable) return "This library is read-only.";
    let r: EditResult & { kiid?: string };
    try {
      r = await s.edit(run);
    } catch (err) {
      r = { ok: false, error: String(err) } as typeof r;
    }
    if (!r.ok) return r.error ?? "That didn't work.";
    this.d.status("Ready");
    await this.refresh();
    const made = r.kiid ? this.rows.find((x) => x.kiid === r.kiid) : undefined;
    if (made) {
      await this.show(made);
      this.renderList();
    }
    if (this.current) this.items.get(this.current.kiid)?.scrollIntoView({ block: "nearest" });
    return "";
  }

  /** An edit made without a dialog, so the status bar says why it didn't work. */
  private async act(e: PartEdit) {
    const error = await this.edit(e);
    if (error) this.d.status(error);
  }

  /** @a row onto the clipboard, for this library, another, or desktop KiCad. */
  private async copyPart(row: Row) {
    await this.clipboard.write(this.d.kind.copy(row)).then(
      () => this.d.status(`Copied ${row.name}. Paste it into any library you can edit.`),
      (e: Error) => this.d.status(e.message),
    );
  }

  private async pastePart(text?: string) {
    const content = await this.clipboard.read(text);
    if (!content) return this.d.status("Nothing to paste");
    await this.act({ op: "paste", text: content });
  }

  private newPart() {
    const { noun, newFields } = this.d.kind;
    this.ask(`New ${capital(noun)}`, "Create", [{ key: "name", label: "Name", value: "" }, ...newFields], (v) => this.edit({ op: "new", ...v } as PartEdit));
  }

  /** New, for a part derived from @a row. */
  derive(row: Row) {
    const noun = capital(this.d.kind.noun);
    this.ask(`Derive ${noun} from ${row.name}`, "Create", [{ key: "name", label: "Name", value: "" }], (v) => this.edit({ op: "new", name: v.name, parent: row.kiid }));
  }

  private rename(row: Row) {
    this.ask(`Rename ${capital(this.d.kind.noun)}`, "Rename", [{ key: "name", label: "Name", value: row.name }], (v) => this.edit({ op: "rename", kiid: row.kiid, name: v.name }), this.d.kind.renameNote);
  }

  private ask(title: string, ok: string, fields: { key: string; label: string; value: string }[], run: (values: Record<string, string>) => Promise<string>, note = "") {
    const inputs = fields.map((f) => [f.key, h("input", { type: "text", value: f.value, autocomplete: "off", spellcheck: "false" })] as const);
    const shell = new DialogShell("lib-part-dialog", title, ok, async () => {
      const error = await run(Object.fromEntries(inputs.map(([k, i]) => [k, i.value.trim()])));
      shell.error.textContent = error && !/[.!?]$/.test(error) ? `${error}.` : error;
      // (What is refused is the name)
      const [, name] = inputs[0];
      name.toggleAttribute("aria-invalid", false);
      if (error) {
        name.setAttribute("aria-invalid", "true");
        name.setAttribute("aria-describedby", shell.error.id);
        name.focus();
        name.select();
      }
      return !error;
    });
    inputs.forEach(([, input], i) => shell.body.append(h("label", { className: "field" }, h("span", { text: fields[i].label }), input)));
    shell.error.id = "lib-part-error";
    if (note) shell.body.append(h("p", { className: "lib-limits", text: note }));
    shell.dialog.addEventListener("close", () => shell.dialog.remove());
    shell.open();
    inputs[0][1].select();
  }

  async undo() {
    if (!this.editable) return;
    await this.d.session!.undo();
    await this.refresh();
  }

  async redo() {
    if (!this.editable) return;
    await this.d.session!.redo();
    await this.refresh();
  }

  private key(e: KeyboardEvent) {
    if (typing(e) || document.querySelector("dialog[open]")) return;
    const copies = keys.is(e, this.d.kind.noun === "symbol" ? "sym.copy" : "fp.copy");
    if (copies && this.inList && this.current) {
      e.preventDefault();
      return void this.copyPart(this.current);
    }
    if (this.d.toolKey(e)) return e.preventDefault();
    // (No tool took it: there is nothing on the canvas to copy but the part itself, unless text of the page is selected)
    if (copies && this.current && !getSelection()?.toString()) void this.copyPart(this.current);
    else if (keys.is(e, "edit.undo")) void this.undo();
    else if (keys.is(e, "edit.redo")) void this.redo();
    else if (keys.is(e, "view.fit")) this.d.view.fit();
    else if (this.d.view.trail.key(e)) return e.preventDefault();
    else return void pressControl(e, this.d.kind.noun === "symbol" ? "sym" : "fp");
    e.preventDefault();
  }

  // ---- Presence: `sheet` is the part shown

  presence(state: PresenceState) {
    this.d.session?.presence({ ...state, sheet: this.current?.kiid ?? "", drawing: this.d.kind.drawing });
  }
}
