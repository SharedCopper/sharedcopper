// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Design blocks in both editors: the dialog that finds one and places it (KiCad's Design Blocks panel), and the one that
// saves a selection, a sheet, or a board as one, or changes what a block says about itself (KiCad's Design Block
// Properties). On a board a block's layout counts, on a schematic its sheet; a block can have both.

import type { DesignBlockInfo, DesignBlockPlacement, DesignBlockRef, DesignBlockText } from "../protocol";
import { h } from "../pages/ui";
import { Segmented, Switch } from "./controls";
import { DialogShell } from "./dialog-shell";
import { LibraryTaken, type BlockHalf, type DesignBlock, type DesignBlockLibrary } from "./design-blocks";
import { drawPreview } from "./footprints";
import { LibraryPicker, refuseEntry } from "./library-picker";
import { PartList, partId } from "./part-list";

/** Something a block can be made from. */
export interface BlockSource {
  /** "Selection", "This Sheet" */
  label: string;
  read(): Promise<DesignBlockText>;
  /** The items saved are the block's from now on: its group. */
  link?(block: DesignBlockRef): Promise<unknown>;
}

/** How to place a block. "sheet": as a sheet of its own. */
export interface BlockPick extends DesignBlockPlacement {
  as: "group" | "loose" | "sheet";
  /** Place another one after each. */
  keep: boolean;
}

export interface BlockDialogDeps {
  library: DesignBlockLibrary;
  half: BlockHalf;
  /** What there is to save now, best first (none: this page can't). */
  sources(): BlockSource[];
  /** Manage Design Block Libraries, if this page has it. */
  manage?(): void;
  /** Why nothing can be placed now, or "". */
  locked(): string;
  status(text: string): void;
}

const HALF: Record<BlockHalf, { noun: string; none: string; whole: string }> = {
  sheet: { noun: "schematic", none: "This block has no schematic. To add one, save part of a sheet under its name.", whole: "This saves the whole sheet. To save part of it, select that first." },
  layout: { noun: "layout", none: "This block has no layout. To add one, save part of a board under its name.", whole: "This saves the whole board. To save part of it, select that first." },
};

const button = (text: string, onclick: () => void, className = "") => h("button", { type: "button", className, text, onclick });
const textInput = (value = "", label?: string) => h("input", { type: "text", value, autocomplete: "off", spellcheck: "false", "aria-label": label });
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** @a svg (its units are mm) showing just @a box with room around it. */
function framed(svg: string, [x, y, w, height]: [number, number, number, number]) {
  const m = Math.max(2, Math.max(w, height) * 0.06);
  const n = (v: number) => Number(v.toFixed(3));
  return svg.replace(/<svg\b[^>]*>/, (root) =>
    root
      .replace(/\s(width|height|viewBox|preserveAspectRatio)\s*=\s*"[^"]*"/g, "")
      .replace(/^<svg\b/, `<svg width="${n(w + 2 * m)}mm" height="${n(height + 2 * m)}mm" viewBox="${n(x - m)} ${n(y - m)} ${n(w + 2 * m)} ${n(height + 2 * m)}"`),
  );
}

const PLACE_KEY = "sharedcopper.designBlocks";
interface PlaceOptions {
  as: BlockPick["as"];
  annotations: boolean;
  keep: boolean;
}

function savedOptions(half: BlockHalf): PlaceOptions {
  let v: Partial<PlaceOptions> = {};
  try {
    v = JSON.parse(localStorage.getItem(`${PLACE_KEY}.${half}`) ?? "{}") as Partial<PlaceOptions>;
  } catch {
    // private window: nothing remembered
  }
  return { as: v.as ?? "group", annotations: v.annotations ?? false, keep: v.keep ?? false };
}

export class DesignBlockChooser {
  readonly dialog: HTMLDialogElement;
  readonly list: PartList<DesignBlock>;
  private readonly canvas: HTMLCanvasElement;
  private readonly image: HTMLImageElement;
  private readonly info: HTMLDivElement;
  private readonly actions: HTMLDivElement;
  private readonly confirm = h("div", { className: "dlg-confirm", hidden: true });
  private readonly error = h("div", { className: "dlg-error", role: "alert" });
  private readonly as: Segmented<BlockPick["as"]>;
  private readonly annotations: Switch;
  private readonly keep: Switch;
  private readonly ok: HTMLButtonElement;
  private readonly create: HTMLButtonElement;
  private imageUrl = "";
  /** The preview asked for last (tests wait for it). */
  loading: Promise<void> = Promise.resolve();
  private result: BlockPick | null = null;
  private resolve: ((p: BlockPick | null) => void) | null = null;

  constructor(private readonly deps: BlockDialogDeps) {
    const { half, library } = deps;
    const id = `blocks-${half}`;
    this.list = new PartList<DesignBlock>({
      searchId: `${id}-search`,
      listId: `${id}-list`,
      label: "Design blocks",
      find: (query) => library.search(query),
      total: () => library.blocks.length,
      onPick: (b) => this.show(b),
      onChoose: () => this.place(),
    });
    this.list.search.placeholder = "Search name, description, or keywords";
    this.list.empty = () => this.nothing();
    this.canvas = h("canvas", { role: "img" });
    this.image = h("img", { className: "sym-preview", alt: "" });
    this.info = h("div", { className: "fp-info" });
    this.actions = h("div", { className: "block-actions" });
    const options = savedOptions(half);
    const ways: [BlockPick["as"], string][] = [["group", "Group"], ["loose", "Separate Items"]];
    if (half === "sheet") ways.push(["sheet", "Sheet"]);
    this.as = new Segmented("Place as", ways, options.as);
    this.as.el.classList.add("compact", "wrap");
    this.annotations = new Switch("Keep reference designators", options.annotations);
    this.keep = new Switch("Place more than one", options.keep);
    this.ok = h("button", { type: "submit", className: "primary-btn", text: "Place" });
    this.create = button("Save as Design Block…", () => {
      this.dialog.close();
      void saveDesignBlock(deps);
    });
    const title = h("h3", { id: `${id}-title`, text: "Place Design Block" });
    const form = h(
      "form",
      { method: "dialog" },
      h("div", { className: "dialog-head" }, title, this.list.count),
      h("div", { className: "fp-head" }, this.list.search),
      h("div", { className: "fp-body" }, this.list.list, h("div", { className: "fp-side" }, half === "sheet" ? this.image : this.canvas, this.info, this.actions)),
      h("div", { className: "block-place" }, h("span", { className: "dlg-note", text: "Place as" }), this.as.el, half === "sheet" && this.annotations.el, this.keep.el),
      this.confirm,
      this.error,
      h("div", { className: "fp-foot" }, this.create, button("Cancel", () => this.dialog.close()), this.ok),
    );
    this.dialog = h("dialog", { id: `${id}-dialog`, className: "place-dialog fp-chooser block-chooser", "aria-labelledby": title.id }, form);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      this.place();
    });
    // Keep the page's shortcuts away from the dialog
    this.dialog.addEventListener("keydown", (e) => e.stopPropagation());
    this.dialog.addEventListener("close", () => {
      const { resolve } = this;
      this.resolve = null;
      resolve?.(this.result);
    });
    // (someone else's change to the libraries, or this user's in another tab)
    library.libraries.onChange(() => {
      if (this.dialog.open) void this.reload(true);
    });
    document.body.append(this.dialog);
  }

  /** Open it: the block to place and how, or null. */
  async choose(): Promise<BlockPick | null> {
    if (this.dialog.open) return null;
    this.result = null;
    this.list.search.value = "";
    this.confirm.hidden = true;
    this.error.textContent = "";
    this.create.hidden = !this.deps.library.owners().length || !this.deps.sources().length;
    this.dialog.showModal();
    await this.reload();
    this.create.hidden = !this.deps.library.owners().length || !this.deps.sources().length;
    this.list.search.focus();
    return new Promise((resolve) => (this.dialog.open ? (this.resolve = resolve) : resolve(null)));
  }

  private async reload(keep = false) {
    try {
      this.error.textContent = (await this.deps.library.refresh()).join("\n");
    } catch (e) {
      this.error.textContent = message(e);
    }
    this.list.fill(keep);
  }

  private nothing(): Node[] {
    const query = this.list.search.value.trim();
    if (query && this.deps.library.blocks.length) return [document.createTextNode(`No design block matches “${query}”.`)];
    const { manage } = this.deps;
    return [
      h("p", { text: "No design blocks yet. Save part of a design as a block to use it again, or add a library that has some." }),
      ...(manage
        ? [
            button("Add a Library…", () => {
              this.dialog.close();
              manage();
            }),
          ]
        : []),
    ];
  }

  private show(b: DesignBlock | null) {
    this.confirm.hidden = true;
    const { half, library } = this.deps;
    const locked = this.deps.locked();
    const has = !!b?.[half];
    this.ok.disabled = !has || !!locked;
    const notes = b ? [b.descr, b.keywords && `Keywords: ${b.keywords}`, has ? locked : HALF[half].none] : [];
    const tell = (...more: string[]) => this.info.replaceChildren(...[...notes, ...more].filter(Boolean).map((text) => h("div", { text })));
    tell();
    this.actions.replaceChildren();
    if (b && library.placeOf(b)) {
      // KiCad's Update Design Block from Selection, Sheet, or Board
      if (this.deps.sources().length)
        this.actions.append(
          button(`${b[half] ? "Replace" : "Add"} ${half === "sheet" ? "Schematic" : "Layout"}…`, () => {
            this.dialog.close();
            void saveDesignBlock(this.deps, b);
          }),
        );
      this.actions.append(button("Edit Details…", () => void this.describe(b)), button("Delete…", () => this.askDelete(b)));
    }
    const loading: Promise<void> = (has ? this.preview(b!) : Promise.resolve([])).then(
      (more) => {
        if (this.loading !== loading) return; // another one picked meanwhile
        if (!has) this.draw(null, "");
        tell(...more);
      },
      (e) => {
        if (this.loading !== loading) return;
        this.draw(null, "");
        tell(message(e));
        this.ok.disabled = true;
      },
    );
    this.loading = loading;
  }

  /** Draw @a b; what else there is to say about it. */
  private async preview({ lib, name }: DesignBlock): Promise<string[]> {
    const { core } = this.deps.library;
    const now = () => this.list.picked?.lib === lib && this.list.picked.name === name;
    const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
    if (this.deps.half === "sheet") {
      const p = await core.request("sharedcopper.blocks.v1.SheetPreview", { lib, name });
      if (!p.ok) throw new Error(p.error);
      if (now()) this.draw(null, framed(p.svg, p.bbox), `${lib}:${name}`);
      return [count(p.symbols, "symbol")];
    }
    const p = await core.request("sharedcopper.blocks.v1.LayoutPreview", { lib, name });
    if (!p.ok) throw new Error(p.error);
    if (now()) this.draw(p, "", `${lib}:${name}`);
    return [`${count(p.footprints, "footprint")}, ${count(p.copperLayers, "copper layer")}`];
  }

  private draw(layout: Parameters<typeof drawPreview>[1], svg: string, label = "No preview") {
    if (this.deps.half === "sheet") {
      if (this.imageUrl) URL.revokeObjectURL(this.imageUrl);
      this.imageUrl = svg && URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
      // (an image without a source, shown as an empty box, not as a broken picture)
      if (this.imageUrl) this.image.src = this.imageUrl;
      else this.image.removeAttribute("src");
      this.image.alt = svg ? label : "";
      return;
    }
    // (As sharp as the screen)
    this.canvas.width = Math.round(this.canvas.clientWidth * devicePixelRatio);
    this.canvas.height = Math.round(this.canvas.clientHeight * devicePixelRatio);
    drawPreview(this.canvas, layout);
    this.canvas.setAttribute("aria-label", label);
  }

  private async describe(b: DesignBlock) {
    const name = await describeDesignBlock(this.deps, b);
    if (!name) return;
    this.list.search.value = "";
    await this.reload(true);
    if (name !== b.name) this.list.pick((x) => x.lib === b.lib && x.name === name);
  }

  private askDelete(b: DesignBlock) {
    const done = () => {
      this.confirm.hidden = true;
      this.list.search.focus();
    };
    const run = async () => {
      this.confirm.hidden = true;
      try {
        await this.deps.library.remove(b);
        await this.reload();
        this.deps.status(`Deleted ${partId(b)}`);
      } catch (e) {
        this.error.textContent = message(e);
      }
      this.list.search.focus();
    };
    const keep = button("Keep", done);
    this.confirm.replaceChildren(
      h("p", { className: "dlg-question", text: `Delete ${partId(b)}? What was placed from it stays.` }),
      h("div", { className: "dlg-actions" }, keep, button("Delete", () => void run(), "danger-btn")),
    );
    this.confirm.hidden = false;
    keep.focus();
  }

  private place() {
    this.list.settle();
    const b = this.list.picked;
    if (!b || !b[this.deps.half] || this.ok.disabled) return;
    const options: PlaceOptions = { as: this.as.get(), annotations: this.annotations.get(), keep: this.keep.get() };
    try {
      localStorage.setItem(`${PLACE_KEY}.${this.deps.half}`, JSON.stringify(options));
    } catch {
      // private window: not remembered
    }
    const { as, annotations, keep } = options;
    // (a sheet is linked to its block, by a group around it, if the block has a layout to give its parts on the board)
    this.result = { lib: b.lib, name: b.name, as, group: as === "group" || (as === "sheet" && !!b.layout), keep, ...(this.deps.half === "sheet" ? { keepAnnotations: annotations } : {}) };
    this.dialog.close();
  }
}

/** What a block says about itself: the name, description, keywords, and the fields of the sheet it is placed as. */
class BlockDetails {
  readonly name = textInput();
  readonly descr = textInput();
  readonly keywords = textInput();
  readonly el: HTMLElement[];
  private readonly rows = h("div", { className: "block-fields" });
  private readonly more: HTMLDetailsElement;
  /** The user changed more than the name. */
  touched = false;

  constructor() {
    this.more = h(
      "details",
      { className: "lib-more" },
      h("summary", { text: "Sheet fields" }),
      h("p", { className: "dlg-note", text: "A sheet placed from this block gets these fields." }),
      this.rows,
      button("Add Field", () => this.addField("", "").focus()),
    );
    const field = (label: string, input: HTMLInputElement) => h("label", { className: "field" }, h("span", { text: label }), input);
    this.el = [field("Name", this.name), field("Description", this.descr), field("Keywords", this.keywords), this.more];
    for (const el of [this.descr, this.keywords, this.rows]) el.addEventListener("input", () => (this.touched = true));
  }

  set(v: Omit<DesignBlockInfo, "name">) {
    this.descr.value = v.description;
    this.keywords.value = v.keywords;
    this.rows.replaceChildren();
    for (const [name, value] of v.fields) this.addField(name, value);
    this.more.open = v.fields.length > 0;
  }

  get(): DesignBlockInfo {
    const fields = [...this.rows.children].map((row) => [...row.querySelectorAll("input")].map((i) => i.value.trim()) as [string, string]);
    return { name: this.name.value.trim(), description: this.descr.value.trim(), keywords: this.keywords.value.trim(), fields: fields.filter(([n, v]) => n || v) };
  }

  private addField(name: string, value: string) {
    const first = textInput(name, "Field name");
    first.placeholder = "Name";
    const second = textInput(value, "Field value");
    second.placeholder = "Value";
    const row = h("div", { className: "block-field" }, first, second);
    row.append(
      button("Remove", () => {
        this.touched = true;
        row.remove();
      }),
    );
    this.rows.append(row);
    return first;
  }
}

/** Change what @a block says about itself; its name then, or null (nothing changed). */
async function describeDesignBlock({ library, status }: BlockDialogDeps, block: DesignBlock): Promise<string | null> {
  const details = new BlockDetails();
  details.name.value = block.name;
  details.set({ description: block.descr, keywords: block.keywords, fields: block.fields });
  let name: string | null = null;
  const shell = new DialogShell("block-details", "Design Block Details", "Save", async () => {
    const info = details.get();
    const other = library.at(library.placeOf(block)!, info.name);
    if (other && other.name !== block.name) return refuseEntry(shell.error, details.name, `${block.lib} already has a block named ${other.name}.`);
    try {
      await library.describe(block, info);
    } catch (e) {
      return refuseEntry(shell.error, details.name, message(e));
    }
    name = info.name;
    status(`Saved ${block.lib}:${name}`);
    return true;
  });
  shell.error.id = "block-details-error";
  shell.dialog.classList.add("block-save");
  shell.body.append(...details.el);
  shell.open();
  details.name.select();
  await shell.closed();
  shell.dialog.remove();
  return name;
}

/** Save as Design Block: what there is to save, under a name of its choice, in a library. @a into: the block it starts at
 *  (KiCad's Update Design Block and Save to Linked Design Block). The block, or null. */
export async function saveDesignBlock({ library, half, sources, status }: BlockDialogDeps, into?: DesignBlockRef): Promise<DesignBlockRef | null> {
  const all = sources();
  if (!all.length) return null;
  try {
    await library.refresh();
  } catch (e) {
    status(message(e));
    return null;
  }
  const owners = library.owners();
  if (!owners.length) {
    status("Sign in to save design blocks to your own libraries.");
    return null;
  }
  const { noun } = HALF[half];
  const details = new BlockDetails();
  let source = all[0];
  let made!: Promise<DesignBlockText>;
  let saved: DesignBlockRef | null = null;
  /** The fields what is saved comes with. */
  let suggested: [string, string][] = [];

  // ---- What is there already under that name: its other half stays, and what it says is where the user starts
  const note = h("p", { className: "dlg-note", role: "status" });
  let shown: DesignBlock | null = null;
  const existing = () => {
    const { place } = picker.picked;
    return place && library.at(place, details.name.value.trim());
  };
  const look = (fresh = false) => {
    const b = existing();
    const other = half === "sheet" ? "layout" : "schematic";
    const keeps = b?.[half === "sheet" ? "layout" : "sheet"] ? ` and keeps its ${other}` : "";
    note.textContent = b ? `${partId(b)} already exists. Saving ${b[half] ? `replaces its ${noun}` : `adds this ${noun}`}${keeps}.` : "";
    note.hidden = !b;
    shell.ok.textContent = !b ? "Save" : b[half] ? "Replace" : "Add to Block";
    if ((fresh || b !== shown) && !details.touched) details.set(b ? { description: b.descr, keywords: b.keywords, fields: b.fields } : { description: "", keywords: "", fields: suggested });
    shown = b;
  };

  const picker = new LibraryPicker("block-library", owners, library.places(), "sharedcopper.saveDesignBlock", () => look());
  const shell = new DialogShell("block-save", into ? "Update Design Block" : "Save as Design Block", "Save", async () => {
    const refuse = (at: HTMLInputElement, why: string) => refuseEntry(shell.error, at, why);
    const to = picker.picked;
    const info = details.get();
    if (!info.name) return refuse(details.name, "The design block needs a name.");
    if (!to.place && !to.create) return refuse(picker.created, "The new library needs a name.");
    const there = existing();
    if (there && there.name !== info.name) return refuse(details.name, `${there.lib} already has a block named ${there.name}.`);
    const text = await made;
    if (!text.ok || text.text === undefined) return refuse(details.name, text.error ?? "This can't be saved as a design block.");
    let block: Awaited<ReturnType<DesignBlockLibrary["save"]>>;
    try {
      block = await library.save(to, info, half, text.text);
    } catch (e) {
      return refuse(e instanceof LibraryTaken ? picker.created : details.name, message(e));
    }
    picker.remember(to.owner, block.path);
    saved = { lib: block.lib, name: block.name };
    await source.link?.(saved);
    status(`Saved ${block.lib}:${block.name}`);
    return true;
  });
  shell.error.id = "block-save-error";
  shell.dialog.classList.add("block-save");

  // ---- What is saved
  const use = async (s: BlockSource) => {
    source = s;
    const mine = (made = s.read().catch((e): DesignBlockText => ({ ok: false, error: message(e) })));
    const r = await mine;
    if (made !== mine) return;
    shell.error.textContent = r.ok ? "" : (r.error ?? "");
    suggested = r.fields ?? [];
    // (A group placed from a block: that block, changed)
    const name = r.block?.name ?? r.name;
    if (!named && name) details.name.value = name;
    if (!named && r.block) picker.start((p) => p.name === r.block!.lib);
    look(true);
  };
  let named = !!into;
  details.name.addEventListener("input", () => {
    named = true;
    look();
  });
  const again = () => {
    for (const i of [details.name, picker.created]) i.removeAttribute("aria-invalid");
    shell.error.textContent = "";
  };
  for (const i of [details.name, picker.created]) i.addEventListener("input", again);

  if (all.length > 1) {
    const what = new Segmented<string>("Save", all.map((s, i) => [String(i), s.label]), "0", (i) => void use(all[Number(i)]));
    what.el.classList.add("compact", "wrap");
    shell.body.append(what.el);
  } else shell.body.append(h("p", { className: "dlg-note", text: HALF[half].whole }));
  shell.body.append(...details.el, ...picker.el, note);
  shell.open();
  if (into) details.name.value = into.name;
  picker.start((p) => p.name === into?.lib);
  await use(source);
  details.name.focus();
  details.name.select();
  if (shell.dialog.open) await shell.closed();
  shell.dialog.remove();
  return saved;
}
