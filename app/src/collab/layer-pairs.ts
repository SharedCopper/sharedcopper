// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's layer pairs (M11 f5): the current pair, which the router's via (V) and Place Vias' blind and micro vias
// go between, and the project's presets (.kicad_pro board.layer_pairs; the core's "board-layer-pairs" piece).
// The presets are shared: Set Layer Pair's OK changes them in one op. The current pair is each person's, as
// pcbnew's (the frame's screen, not saved in the project): kept in the page's view state by canonical layer name.
// Shift+V is pcbnew's Cycle Layer Pair Presets (PCB_CONTROL::CycleLayerPresets), with LayerPresetFeedback's
// message in the status bar.

import type { CoreClient } from "../client";
import type { LayerInfo } from "../protocol";
import { Segmented } from "./controls";
import { DialogShell } from "./dialog-shell";
import type { CollabSession } from "./session";

/** A preset, by canonical layer names (pcbnew's LAYER_PAIR_INFO). */
export interface LayerPairPreset {
  top: string;
  bottom: string;
  enabled: boolean;
  name?: string;
}

const KIID = "board-layer-pairs";

export interface LayerPairsDeps {
  client: CoreClient;
  session: CollabSession;
  status(text: string): void;
  /** The board's layers (the view's list). */
  layers(): LayerInfo[];
  /** The saved current pair (canonical names), if any. */
  saved(): [string, string] | undefined;
  save(pair: [string, string]): void;
  /** Watching only: the presets can be looked at, not changed. */
  readOnly(): boolean;
  /** Hands the current pair (layer ids) to the router and Place Vias. */
  apply(pair: [number, number]): Promise<void>;
}

/** Whether two pairs have the same layers, in either order (LAYER_PAIR::HasSameLayers). */
const sameLayers = (a: [string, string], b: [string, string]) => (a[0] === b[0] && a[1] === b[1]) || (a[0] === b[1] && a[1] === b[0]);

export class LayerPairs {
  private pair: [string, string] = ["F.Cu", "B.Cu"];
  readonly dialog: LayerPairDialog;

  constructor(private readonly deps: LayerPairsDeps) {
    this.dialog = new LayerPairDialog(this, deps);
  }

  copper() {
    return this.deps.layers().filter((l) => l.kind === "copper" && l.canonical);
  }

  /** The board's name for a layer given by canonical name. */
  layerName(canonical: string) {
    return this.copper().find((l) => l.canonical === canonical)?.name ?? canonical;
  }

  /** pcbnew's getLayerPairName ("F.Cu / B.Cu"), with the preset's name. */
  describe(pair: [string, string], name?: string) {
    const text = `${this.layerName(pair[0])} / ${this.layerName(pair[1])}`;
    return name ? `${text} (${name})` : text;
  }

  get current(): [string, string] {
    return [...this.pair];
  }

  /** Restores the saved pair (or F.Cu / B.Cu) once the board's layers are known; a layer the board no longer has
   *  falls back to the outer layers. */
  async restore() {
    const names = new Set(this.copper().map((l) => l.canonical));
    const saved = this.deps.saved();
    const pair: [string, string] = saved && names.has(saved[0]) && names.has(saved[1]) && saved[0] !== saved[1] ? saved : ["F.Cu", "B.Cu"];
    await this.set(pair, false);
  }

  async set(pair: [string, string], save = true) {
    const ids = pair.map((c) => this.copper().find((l) => l.canonical === c)?.id);
    if (ids[0] === undefined || ids[1] === undefined) return;
    this.pair = [...pair];
    if (save) this.deps.save(this.current);
    await this.deps.apply([ids[0], ids[1]]);
  }

  /** The project's presets, in their order. */
  async presets(): Promise<LayerPairPreset[]> {
    const r = await this.deps.client.request("sharedcopper.boardsetup.v1.Get", {});
    if (!r.ok) throw new Error(r.error ?? "Could not load the layer pair presets.");
    return presetsOf(r.pages[KIID] as Record<string, unknown> | undefined);
  }

  /** Replaces the project's presets (one op). */
  async savePresets(before: LayerPairPreset[], after: LayerPairPreset[]) {
    const changes = presetChanges(before, after);
    if (!changes) return { ok: true as const };
    return this.deps.session.edit(() => this.deps.client.request("sharedcopper.boardsetup.v1.Set", { kiid: KIID, changes }));
  }

  /** Shift+V: the next enabled preset (two or more; pcbnew does nothing otherwise). */
  async cycle() {
    let presets: LayerPairPreset[];
    try {
      presets = (await this.presets()).filter((p) => p.enabled);
    } catch (err) {
      this.deps.status(String((err as Error).message ?? err));
      return false;
    }
    if (presets.length < 2) {
      this.deps.status("Cycle Layer Pair Presets needs two or more enabled presets. Open Set Layer Pair from Routing & Grid to add them.");
      return false;
    }
    const i = presets.findIndex((p) => sameLayers([p.top, p.bottom], this.pair));
    const next = presets[(i + 1) % presets.length];
    await this.set([next.top, next.bottom]);
    this.deps.status(`Layer pair: ${this.describe([next.top, next.bottom], next.name)}`);
    return true;
  }
}

/** A copper layer's place in the stack (F.Cu, In1.Cu .. In30.Cu, B.Cu). */
const stackRank = (canonical: string) => (canonical === "F.Cu" ? 0 : canonical === "B.Cu" ? 1000 : Number(/^In(\d+)\.Cu$/.exec(canonical)?.[1] ?? 999));

/** The piece's key of a pair (board_setup.h): the upper layer first, so either order is one preset. */
export const presetKey = (top: string, bottom: string) => (stackRank(top) <= stackRank(bottom) ? `${top},${bottom}` : `${bottom},${top}`);

/** The piece's state ({"pairs": {key: {top, bottom, enabled, order, name?}}}) as a list of presets, in order. */
function presetsOf(state: Record<string, unknown> | undefined): LayerPairPreset[] {
  type Entry = LayerPairPreset & { order?: number };
  const pairs = (state?.pairs ?? {}) as Record<string, Entry>;
  return Object.entries(pairs)
    .sort(([ka, a], [kb, b]) => (a.order ?? 0) - (b.order ?? 0) || (ka < kb ? -1 : ka > kb ? 1 : 0))
    .map(([, p]) => ({ top: p.top, bottom: p.bottom, enabled: p.enabled !== false, ...(p.name ? { name: p.name } : {}) }));
}

/**
 * The piece's changes from @a before to @a after, by preset (a delete, an add, a name or Enabled), or null when there
 * are none: a preset someone else changed meanwhile keeps their change unless this dialog changed it too.
 */
function presetChanges(before: LayerPairPreset[], after: LayerPairPreset[]): Record<string, unknown> | null {
  const keyed = (list: LayerPairPreset[]) => new Map(list.map((p) => [presetKey(p.top, p.bottom), p]));
  const was = keyed(before);
  const now = keyed(after);
  const changes: Record<string, unknown> = {};
  for (const key of was.keys()) if (!now.has(key)) changes[`/pairs/${key}`] = null;
  for (const [key, p] of now) {
    const old = was.get(key);
    if (!old) changes[`/pairs/${key}`] = { top: p.top, bottom: p.bottom, enabled: p.enabled, ...(p.name ? { name: p.name } : {}) };
    else {
      if ((old.name ?? "") !== (p.name ?? "")) changes[`/pairs/${key}/name`] = p.name || null;
      if (old.enabled !== p.enabled) changes[`/pairs/${key}/enabled`] = p.enabled;
    }
  }
  return Object.keys(changes).length ? changes : null;
}

/** pcbnew's Set Layer Pair (SELECT_COPPER_LAYERS_PAIR_DIALOG): the current pair, and the project's presets. */
class LayerPairDialog {
  private readonly shell: DialogShell;
  private readonly lists = document.createElement("div");
  private readonly presetsNote = document.createElement("p");
  private readonly scroller = document.createElement("div");
  private readonly table = document.createElement("table");
  private readonly rows = document.createElement("tbody");
  private readonly add = document.createElement("button");
  private readonly addNote = document.createElement("span");
  private top!: Segmented<string>;
  private bottom!: Segmented<string>;
  private before: LayerPairPreset[] = [];
  private edited: LayerPairPreset[] = [];
  private readOnly = false;

  constructor(
    private readonly pairs: LayerPairs,
    private readonly deps: LayerPairsDeps,
  ) {
    this.shell = new DialogShell("layer-pair", "Set Layer Pair", "OK", () => this.apply(), "layer-pairs");
    this.lists.className = "layer-pair-lists";
    const mine = document.createElement("p");
    mine.className = "dlg-note";
    mine.textContent = "Your layer pair applies only to you.";
    const presets = document.createElement("fieldset");
    presets.className = "layer-pair-presets";
    const legend = document.createElement("legend");
    legend.textContent = "Copper Layer Pair Presets";
    this.presetsNote.className = "dlg-note";
    const head = document.createElement("thead");
    head.innerHTML =
      "<tr><th scope=col><span class=visually-hidden>Enabled</span></th><th scope=col>Layers</th><th scope=col>Name</th><th scope=col><span class=visually-hidden>Actions</span></th></tr>";
    this.table.className = "layer-pair-table";
    this.table.append(head, this.rows);
    this.scroller.className = "layer-pair-scroller";
    this.scroller.append(this.table);
    this.add.type = "button";
    this.add.textContent = "Add current pair";
    this.add.addEventListener("click", () => this.addCurrent());
    this.addNote.className = "dlg-note";
    this.addNote.id = "layer-pair-add-note";
    this.add.setAttribute("aria-describedby", this.addNote.id);
    const addRow = document.createElement("div");
    addRow.className = "layer-pair-add";
    addRow.append(this.add, this.addNote);
    presets.append(legend, this.presetsNote, this.scroller, addRow);
    this.shell.body.append(this.lists, mine, presets);
  }

  get shown() {
    return this.shell.dialog.open;
  }

  async open() {
    try {
      this.before = await this.pairs.presets();
    } catch (err) {
      this.deps.status(String((err as Error).message ?? err));
      return;
    }
    this.readOnly = this.deps.readOnly();
    this.edited = this.before.map((p) => ({ ...p }));
    const options = this.pairs.copper().map((l) => [l.canonical!, l.name] as [string, string]);
    const [top, bottom] = this.pairs.current;
    this.top = new Segmented("Top/Front layer", options, top, () => this.syncAdd());
    this.bottom = new Segmented("Bottom/Back layer", options, bottom, () => this.syncAdd());
    this.lists.replaceChildren(this.column("Top/Front layer", this.top), this.column("Bottom/Back layer", this.bottom));
    this.presetsNote.textContent = this.readOnly
      ? "Shared with collaborators and saved in the project. View only: the presets can't be changed."
      : "Shared with collaborators and saved in the project. Enable two or more presets to cycle them with Shift+V. Click a preset's layers to select them.";
    this.add.hidden = this.readOnly;
    this.renderRows();
    this.shell.open();
    // (the chosen layer, not the list's first: the arrow keys step from it)
    (this.top.el.querySelector('[aria-checked="true"]') as HTMLElement | null)?.focus();
  }

  close() {
    this.shell.dialog.close("cancel");
  }

  private column(title: string, list: Segmented<string>) {
    const box = document.createElement("div");
    box.className = "layer-pair-column";
    const h = document.createElement("h4");
    h.textContent = title;
    list.el.classList.add("layer-pair-list");
    box.append(h, list.el);
    return box;
  }

  private chosen(): [string, string] {
    return [this.top.get(), this.bottom.get()];
  }

  /** "Add current pair": the chosen pair as an enabled preset, unless it is one already (LAYER_PAIR_SETTINGS). */
  private syncAdd() {
    const pair = this.chosen();
    const same = pair[0] === pair[1];
    const preset = this.edited.some((p) => sameLayers([p.top, p.bottom], pair));
    this.add.disabled = this.readOnly || same || preset;
    this.addNote.textContent = this.readOnly ? "" : same ? "Choose two different layers to add." : preset ? "Already a preset." : "";
    if (!same) this.shell.error.textContent = "";
  }

  private addCurrent() {
    const [top, bottom] = this.chosen();
    if (top === bottom) return;
    this.edited.push({ top, bottom, enabled: true });
    this.renderRows();
    (this.rows.lastElementChild?.querySelector("input") as HTMLInputElement | null)?.focus();
  }

  private renderRows() {
    this.rows.replaceChildren(
      ...this.edited.map((p, i) => {
        const tr = document.createElement("tr");
        const label = this.pairs.describe([p.top, p.bottom]);
        const enabled = document.createElement("button");
        enabled.type = "button";
        enabled.className = "chip";
        enabled.textContent = "Enabled";
        enabled.setAttribute("role", "checkbox");
        enabled.setAttribute("aria-checked", String(p.enabled));
        enabled.setAttribute("aria-label", `Enabled: ${label}`);
        enabled.disabled = this.readOnly;
        enabled.addEventListener("click", () => {
          p.enabled = !p.enabled;
          enabled.setAttribute("aria-checked", String(p.enabled));
        });
        // (pcbnew: a double click on the layers makes the preset the current pair)
        const use = document.createElement("button");
        use.type = "button";
        use.className = "link-btn";
        use.textContent = label;
        use.setAttribute("aria-label", `Use ${label}`);
        use.addEventListener("click", () => {
          this.top.set(p.top);
          this.bottom.set(p.bottom);
          this.syncAdd();
          this.deps.status(`Selected ${label}.`);
        });
        const name = Object.assign(document.createElement("input"), { type: "text", value: p.name ?? "", autocomplete: "off", spellcheck: false });
        name.setAttribute("aria-label", `Name: ${label}`);
        name.disabled = this.readOnly;
        name.addEventListener("input", () => {
          if (name.value) p.name = name.value;
          else delete p.name;
        });
        // (Enter names the preset; it does not submit the dialog)
        name.addEventListener("keydown", (e) => {
          if (e.key === "Enter") e.preventDefault();
        });
        const del = document.createElement("button");
        del.type = "button";
        del.textContent = "Delete";
        del.setAttribute("aria-label", `Delete ${label}`);
        del.hidden = this.readOnly;
        del.addEventListener("click", () => {
          this.edited.splice(i, 1);
          this.renderRows();
          ((this.rows.children[Math.min(i, this.rows.children.length - 1)]?.querySelector("button") as HTMLElement | null) ?? this.add).focus();
        });
        const cells = [enabled, use, name, del].map((el) => {
          const td = document.createElement("td");
          td.append(el);
          return td;
        });
        tr.append(...cells);
        return tr;
      }),
    );
    this.scroller.hidden = !this.edited.length;
    this.syncAdd();
  }

  private async apply() {
    const pair = this.chosen();
    if (pair[0] === pair[1]) {
      this.shell.error.textContent = "Top/Front layer and Bottom/Back layer must be different.";
      return false;
    }
    if (!this.readOnly) {
      const r = await this.pairs.savePresets(this.before, this.edited);
      if (!r.ok) {
        this.shell.error.textContent = ("error" in r && r.error) || "Could not save the layer pair presets.";
        return false;
      }
    }
    await this.pairs.set(pair);
    const preset = this.edited.find((p) => sameLayers([p.top, p.bottom], pair));
    this.deps.status(`Layer pair: ${this.pairs.describe(pair, preset?.name)}`);
    return true;
  }
}
