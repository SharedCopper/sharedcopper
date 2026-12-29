// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The open Gerber files as the page has them: what the Worker says about the layers, how they're drawn, what is picked,
// and what is highlighted. The panels read it and are told when a part of it changes.

import type { CoreClient } from "../client";
import type { GerberHighlight, GerberItem, GerberJob, GerberLayer, GerberLists, GerberMessage, GerberOptions, GerberUnits, Vec } from "./types";

/** What changed: the files, the lists of what's in them, how they're drawn, or what is picked or highlighted. */
export type Change = "layers" | "lists" | "options" | "picked" | "highlight";

/** A file to open, with where it came from in a dropped folder. */
export interface NamedFile {
  name: string;
  file: File;
  /** Where the browser lets a page read the file again later. */
  handle?: FileSystemFileHandle;
}

/** What is remembered in this browser. */
interface Saved {
  units: GerberUnits;
  options: Pick<GerberOptions, "fillFlashes" | "fillLines" | "fillRegions" | "showClear" | "opacity" | "inactive">;
}

const KEY = "sharedcopper.gerbers.v1";
const DEFAULTS: Saved = { units: "mm", options: { fillFlashes: true, fillLines: true, fillRegions: true, showClear: false, opacity: 1, inactive: "dimmed" } };

function load(): Saved {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Saved>;
    return { units: s.units ?? DEFAULTS.units, options: { ...DEFAULTS.options, ...s.options } };
  } catch {
    return { units: DEFAULTS.units, options: { ...DEFAULTS.options } };
  }
}

export class GerberDoc {
  /** On top first. */
  layers: GerberLayer[] = [];
  job: GerberJob | null = null;
  lists: GerberLists = { nets: [], components: [], functions: [], apertures: [] };
  options: GerberOptions;
  units: GerberUnits;
  /** The items under the last click, and which of them is shown. */
  picked: GerberItem[] = [];
  at = 0;

  private readonly listeners = new Set<(what: Change) => void>();
  /** Someone put the layers in an order of their own: new files don't change it. */
  private ownOrder = false;
  private readonly handles = new Map<string, FileSystemFileHandle>();

  constructor(readonly client: CoreClient) {
    const { units, options } = load();
    this.units = units;
    this.options = options;
  }

  onChange(fn: (what: Change) => void) {
    this.listeners.add(fn);
  }

  private tell(what: Change) {
    for (const fn of this.listeners) fn(what);
  }

  layer(id: number | null | undefined) {
    return this.layers.find((l) => l.id === id);
  }

  get active(): GerberLayer | null {
    return this.layer(this.options.active) ?? null;
  }

  get item(): GerberItem | null {
    return this.picked[this.at] ?? null;
  }

  /** Read files, one after another. @a onFile is told before each. */
  async open(files: NamedFile[], onFile: (n: number, name: string) => void) {
    const messages: GerberMessage[] = [];
    let opened = 0;
    let replaced = 0;
    for (const [i, { name, file, handle }] of files.entries()) {
      onFile(i, name);
      let data: ArrayBuffer;
      try {
        data = await file.arrayBuffer();
      } catch {
        messages.push({ file: name, kind: "unreadable" });
        continue;
      }
      const r = await this.client.request("sharedcopper.gerber.v1.Open", { name, data }, [data]);
      messages.push(...r.messages);
      opened += r.opened.length;
      replaced += r.replaced.length;
      if (handle && (r.opened.length || r.replaced.length || r.messages.some((m) => m.kind === "job"))) this.handles.set(name, handle);
    }
    if (opened && !this.ownOrder) await this.client.request("sharedcopper.gerber.v1.Order", "board");
    if (replaced) await this.pick([]);
    await this.refresh();
    return { opened, replaced, messages };
  }

  /** The files that can be read again from where they were opened. */
  get reloadable(): boolean {
    return this.handles.size > 0;
  }

  /** The files again, as they are on disk now. */
  async reload(onFile: (n: number, name: string) => void) {
    const files: NamedFile[] = [];
    const gone: GerberMessage[] = [];
    for (const [name, handle] of this.handles) {
      try {
        files.push({ name, file: await handle.getFile(), handle });
      } catch {
        gone.push({ file: name, kind: "unreadable" });
      }
    }
    const r = await this.open(files, onFile);
    return { ...r, messages: [...gone, ...r.messages] };
  }

  /** What the Worker has now. */
  async refresh() {
    const s = await this.client.request("sharedcopper.gerber.v1.State", {});
    this.layers = s.layers;
    this.job = s.job;
    if (this.options.active && !this.active) await this.configure({ active: null });
    this.tell("layers");
    this.lists = await this.client.request("sharedcopper.gerber.v1.Lists", {});
    this.tell("lists");
  }

  /** The layers alone: their colors, order, or places changed, not what's in them. */
  private async refreshLayers() {
    this.layers = (await this.client.request("sharedcopper.gerber.v1.State", {})).layers;
    this.tell("layers");
  }

  async configure(change: GerberOptions) {
    this.options = { ...this.options, ...change };
    this.tell("options");
    this.save();
    await this.client.request("sharedcopper.gerber.v1.Configure", change);
    // (A layer's color depends on the canvas's)
    if (change.theme) await this.refreshLayers();
  }

  setUnits(units: GerberUnits) {
    this.units = units;
    this.save();
    this.tell("options");
    this.tell("lists");
    this.tell("picked");
  }

  private save() {
    const { fillFlashes, fillLines, fillRegions, showClear, opacity, inactive } = this.options;
    try {
      localStorage.setItem(KEY, JSON.stringify({ units: this.units, options: { fillFlashes, fillLines, fillRegions, showClear, opacity, inactive } } satisfies Saved));
    } catch {
      // (Storage blocked: for this page only)
    }
  }

  /** Show these layers and hide the others. */
  async showOnly(which: (l: GerberLayer) => boolean) {
    const changes = this.layers.filter((l) => l.visible !== which(l));
    for (const l of changes) l.visible = !l.visible;
    this.tell("layers");
    await Promise.all(changes.map((l) => this.client.request("sharedcopper.gerber.v1.SetLayer", { layer: l.id, visible: l.visible })));
  }

  async show(l: GerberLayer, visible: boolean) {
    l.visible = visible;
    this.tell("layers");
    await this.client.request("sharedcopper.gerber.v1.SetLayer", { layer: l.id, visible });
  }

  /** null: the layer's own color again. */
  async setColor(l: GerberLayer, color: string | null) {
    await this.client.request("sharedcopper.gerber.v1.SetLayer", { layer: l.id, color });
    await this.refreshLayers();
  }

  async place(l: GerberLayer, offset: Vec, rotation: number) {
    await this.client.request("sharedcopper.gerber.v1.SetLayer", { layer: l.id, offset, rotation });
    await this.pick([]);
    await this.refreshLayers();
  }

  async move(l: GerberLayer, to: number) {
    const from = this.layers.indexOf(l);
    const at = Math.max(0, Math.min(this.layers.length - 1, to));
    if (from < 0 || at === from) return;
    this.ownOrder = true;
    this.layers.splice(from, 1);
    this.layers.splice(at, 0, l);
    this.tell("layers");
    await this.client.request("sharedcopper.gerber.v1.Order", { layer: l.id, to: at });
  }

  async sort() {
    this.ownOrder = false;
    await this.client.request("sharedcopper.gerber.v1.Order", "board");
    await this.refreshLayers();
  }

  /** Make a layer the active one: drawn on top, the others as `inactive` says. The active one again, or null: none. */
  activate(l: GerberLayer | null) {
    const active = l && l.id !== this.options.active ? l.id : null;
    if (active && !l!.visible) void this.show(l!, true);
    return this.configure({ active });
  }

  async close(l: GerberLayer | "all") {
    if (l === "all") {
      this.handles.clear();
      this.ownOrder = false;
      this.options = { ...this.options, active: null, highlight: null };
      await this.client.request("sharedcopper.gerber.v1.Configure", { active: null, highlight: null });
      this.tell("highlight");
    } else {
      this.handles.delete(l.name);
    }
    await this.pick([]);
    await this.client.request("sharedcopper.gerber.v1.Close", l === "all" ? "all" : { layer: l.id });
    await this.refresh();
  }

  /** Show these items' details, the one at @a at first and outlined on the canvas. */
  async pick(items: GerberItem[], at = 0) {
    this.picked = items;
    this.at = at;
    this.tell("picked");
    const i = this.item;
    await this.client.request("sharedcopper.gerber.v1.Select", i ? { layer: i.layer, index: i.index } : null);
  }

  /** What @a h names keeps its color, and the rest dims; the same again, or null: nothing is highlighted. */
  async highlight(h: GerberHighlight | null) {
    const next = h && !this.highlights(h) ? h : null;
    this.options = { ...this.options, highlight: next };
    this.tell("highlight");
    await this.client.request("sharedcopper.gerber.v1.Configure", { highlight: next });
  }

  highlights(h: GerberHighlight): boolean {
    return JSON.stringify(h) === JSON.stringify(this.options.highlight ?? null);
  }
}
