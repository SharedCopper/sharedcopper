// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Layers panel's Presets and Viewports menus: KiCad's layer presets with the project's own, and its saved viewports
// (pcbnew's Appearance panel). The project's are in its project file (the core's "board-layer-presets" and
// "board-viewports" pieces), so everyone has them, and saving or deleting one is an edit that can be undone. What is
// shown is each person's own.

import type { CoreClient } from "../client";
import { activeCopper, appliesTo, isShowing, presetOf, shownObjects, type LayerPreset } from "../layer-presets";
import type { LayerInfo } from "../protocol";
import type { BoardView } from "../view";
import { DialogShell } from "./dialog-shell";
import { PopupMenu, type MenuItem } from "./menu";
import type { CollabSession } from "./session";
import { labelled } from "./controls";
import { attachTooltip } from "../tooltip";

const PRESETS = "board-layer-presets";
const VIEWPORTS = "board-viewports";

/** An area of the board, nm (KiCad's VIEWPORT). */
interface Viewport {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SavedViewsDeps {
  client: CoreClient;
  session: CollabSession;
  view: BoardView;
  stage: HTMLElement;
  presetsButton: HTMLButtonElement;
  viewportsButton: HTMLButtonElement;
  builtins: LayerPreset[];
  flipped(): boolean;
  /** Show the layers, the objects, and the side @a preset has. */
  show(preset: LayerPreset): Promise<void>;
  activeLayer(): number;
  activate(layer: number): Promise<void>;
  readOnly(): boolean;
  status(text: string): void;
}

const nameOf = (l: LayerInfo) => l.canonical ?? l.name;
/** A name in a JSON pointer. */
const escaped = (name: string) => name.replaceAll("~", "~0").replaceAll("/", "~1");

export class SavedViews {
  private readonly menu = new PopupMenu(document.body);
  private readonly dialog: NameDialog;
  private presets: LayerPreset[] = [];
  private viewports = new Map<string, Viewport>();
  /** The objects shown before one of the project's presets changed them: KiCad's built-in ones bring them back. */
  private objects: Record<string, boolean> | undefined;

  constructor(private readonly d: SavedViewsDeps) {
    this.dialog = new NameDialog(document.body);
    d.presetsButton.hidden = d.viewportsButton.hidden = false;
    attachTooltip(d.presetsButton, "Show a set of layers and objects, or save what you see as one", document.body);
    attachTooltip(d.viewportsButton, "Go to a named area of the board, or save the one in view", document.body);
    d.presetsButton.addEventListener("click", () => void this.openPresets());
    d.viewportsButton.addEventListener("click", () => void this.openViewports());
  }

  /** What the project has now. */
  private async load(what: "presets" | "viewports") {
    const r = await this.d.client.request("sharedcopper.boardsetup.v1.Get", {});
    if (!r.ok) throw new Error(r.error ?? `Couldn't load the project's ${what}.`);
    const presets = ((r.pages[PRESETS] as { presets?: Record<string, Omit<LayerPreset, "name">> } | undefined)?.presets ?? {}) as Record<string, Omit<LayerPreset, "name">>;
    const viewports = ((r.pages[VIEWPORTS] as { viewports?: Record<string, Viewport> } | undefined)?.viewports ?? {}) as Record<string, Viewport>;
    this.presets = Object.entries(presets).map(([name, p]) => ({ ...p, name }));
    this.viewports = new Map(Object.entries(viewports));
  }

  private open(button: HTMLButtonElement, label: string, items: MenuItem[], choose: (id: string) => Promise<unknown>) {
    const at = button.getBoundingClientRect();
    button.setAttribute("aria-expanded", "true");
    const closed = () => button.setAttribute("aria-expanded", "false");
    this.menu.open({
      at: { x: at.left, y: at.bottom + 4 },
      label,
      items,
      returnFocus: button,
      onCancel: closed,
      onChoose: (id) => {
        closed();
        void choose(id).catch((err) => this.d.status(String((err as Error).message ?? err)));
      },
    });
  }

  private get builtins() {
    return this.d.builtins.filter((p) => appliesTo(this.d.view.layers, p));
  }

  private readonly showing = (p: LayerPreset) => isShowing(this.d.view.layers, this.d.flipped(), p);

  /** @a names in a submenu that deletes one. */
  private deleting(label: string, names: string[]): MenuItem[] {
    if (!names.length || this.d.readOnly()) return [];
    return [{ id: "delete", label, icon: "trash", danger: true, submenu: names.map((name) => ({ id: `delete:${name}`, label: name, accel: "", danger: true })) }];
  }

  async openPresets() {
    await this.load("presets");
    // (one of the project's may have the layers of a built-in one, and objects besides)
    const checked = this.presets.find(this.showing) ?? this.builtins.find(this.showing);
    const entry = (p: LayerPreset): MenuItem => ({ id: `show:${p.name}`, label: p.name, accel: "", checked: p === checked });
    const own = this.presets.map(entry);
    this.open(
      this.d.presetsButton,
      "Layer Presets",
      [
        ...this.builtins.map(entry),
        ...(own.length ? (["separator", ...own] as MenuItem[]) : []),
        ...(this.d.readOnly() ? [] : (["separator", { id: "save", label: "Save Preset…", accel: "", icon: "plus" }] as MenuItem[])),
        ...this.deleting("Delete Preset", this.presets.map((p) => p.name)),
      ],
      async (id) => {
        if (id === "save") return this.savePreset();
        const name = id.slice(id.indexOf(":") + 1);
        if (id.startsWith("delete:")) return this.remove(PRESETS, `/presets/${escaped(name)}`, `Deleted the preset “${name}”`);
        const preset = this.presets.find((p) => p.name === name) ?? this.builtins.find((p) => p.name === name);
        if (preset) await this.apply(preset);
      },
    );
  }

  /** Show what @a preset has, and work on one of its copper layers. */
  async apply(preset: LayerPreset) {
    const { view } = this.d;
    if (!this.presets.some(this.showing)) this.objects = shownObjects(view.layers);
    await this.d.show(preset.objects ? preset : { ...preset, objects: this.objects });
    const current = view.layers.find((l) => l.id === this.d.activeLayer());
    const next = activeCopper(view.layers, preset, current && nameOf(current));
    const layer = next && view.layers.find((l) => l.kind === "copper" && nameOf(l) === next);
    if (layer) await this.d.activate(layer.id);
  }

  private async savePreset() {
    const taken = (name: string) => (this.d.builtins.some((p) => p.name === name) ? "builtin" : this.presets.some((p) => p.name === name) ? "own" : null);
    const { name: _, ...state } = presetOf("", this.d.view.layers, this.d.flipped());
    await this.dialog.ask({
      title: "Save Layer Preset",
      noun: "preset",
      label: "Preset name",
      note: "Saves the layers and objects shown, and whether the view is flipped. Everyone in the project can use it.",
      check: (name) => (taken(name) === "builtin" ? { error: "That’s a built-in preset. Use a different name." } : taken(name) ? { replaces: true } : {}),
      save: (name) => this.set(PRESETS, `/presets/${escaped(name)}`, state, `Saved the preset “${name}”`),
    });
  }

  async openViewports() {
    await this.load("viewports");
    const names = [...this.viewports.keys()];
    this.open(
      this.d.viewportsButton,
      "Viewports",
      [
        ...names.map((name): MenuItem => ({ id: `show:${name}`, label: name, accel: "" })),
        ...(names.length && !this.d.readOnly() ? (["separator"] as MenuItem[]) : []),
        ...(this.d.readOnly()
          ? names.length
            ? []
            : ([{ id: "none", label: "No saved viewports", accel: "", disabled: true }] as MenuItem[])
          : ([{ id: "save", label: "Save Viewport…", accel: "", icon: "plus" }] as MenuItem[])),
        ...this.deleting("Delete Viewport", names),
      ],
      async (id) => {
        if (id === "save") return this.saveViewport();
        const name = id.slice(id.indexOf(":") + 1);
        if (id.startsWith("delete:")) return this.remove(VIEWPORTS, `/viewports/${escaped(name)}`, `Deleted the viewport “${name}”`);
        const v = this.viewports.get(name);
        if (v) await this.goTo(v);
      },
    );
  }

  /** All of @a v in view, as large as it goes (VIEW::SetViewport). */
  private async goTo(v: Viewport) {
    const { width, height } = this.d.stage.getBoundingClientRect();
    // (KiCad saves a flipped view's from right to left)
    const nm = Math.max(Math.abs(v.w) / width, Math.abs(v.h) / height);
    if (!(nm > 0)) return;
    await this.d.view.setViewport(v.x + v.w / 2 - (width / 2) * nm, v.y + v.h / 2 - (height / 2) * nm, nm);
  }

  private async saveViewport() {
    const { width, height } = this.d.stage.getBoundingClientRect();
    const c = this.d.view.worldAt(width / 2, height / 2);
    const k = this.d.view.cssPerNm();
    if (!c || !k) return;
    const state = { x: c.x - width / 2 / k, y: c.y - height / 2 / k, w: width / k, h: height / k };
    await this.dialog.ask({
      title: "Save Viewport",
      noun: "viewport",
      label: "Viewport name",
      note: "Saves the area of the board in view. Everyone in the project can go to it.",
      check: (name) => (this.viewports.has(name) ? { replaces: true } : {}),
      save: (name) => this.set(VIEWPORTS, `/viewports/${escaped(name)}`, state, `Saved the viewport “${name}”`),
    });
  }

  private remove(kiid: typeof PRESETS | typeof VIEWPORTS, pointer: string, done: string) {
    return this.set(kiid, pointer, null, done).then((error) => {
      if (error) this.d.status(error);
    });
  }

  /** What went wrong, or null. */
  private async set(kiid: typeof PRESETS | typeof VIEWPORTS, pointer: string, value: unknown, done: string) {
    const r = await this.d.session.edit(() => this.d.client.request("sharedcopper.boardsetup.v1.Set", { kiid, changes: { [pointer]: value } }));
    if (!r.ok) return r.error ?? `Couldn't ${value === null ? "delete" : "save"} the ${kiid === PRESETS ? "preset" : "viewport"}.`;
    this.d.status(done);
    return null;
  }
}

interface NameRequest {
  title: string;
  /** What is saved. */
  noun: string;
  label: string;
  note: string;
  check(name: string): { error?: string; replaces?: boolean };
  /** What went wrong, or null. */
  save(name: string): Promise<string | null>;
}

/** Asks for a name to save under. One that is taken is replaced, and the button says so. */
class NameDialog {
  private readonly shell = new DialogShell("save-view", "", "Save", () => this.submit(), "saved-views");
  private readonly input = document.createElement("input");
  private readonly note = document.createElement("p");
  private request: NameRequest | null = null;

  constructor(host: HTMLElement) {
    this.input.type = "text";
    this.input.className = "text-input";
    this.input.autocomplete = "off";
    this.input.maxLength = 80;
    this.input.addEventListener("input", () => this.sync());
    this.note.className = "dlg-note";
    host.append(this.shell.dialog);
  }

  private get name() {
    return this.input.value.trim();
  }

  private sync() {
    const { error, replaces } = this.request!.check(this.name);
    this.shell.ok.textContent = replaces ? "Replace" : "Save";
    this.shell.ok.disabled = !this.name || !!error;
    this.shell.error.textContent = error ?? "";
    this.note.textContent = replaces ? `Replaces the project's ${this.request!.noun} “${this.name}” for everyone.` : this.request!.note;
  }

  async ask(request: NameRequest) {
    this.request = request;
    this.shell.dialog.querySelector("h3")!.textContent = request.title;
    this.shell.body.replaceChildren(labelled(request.label, this.input), this.note);
    this.input.value = "";
    this.sync();
    this.shell.dialog.showModal();
    this.input.focus();
  }

  private async submit() {
    const error = await this.request!.save(this.name);
    this.shell.error.textContent = error ?? "";
    return !error;
  }
}
