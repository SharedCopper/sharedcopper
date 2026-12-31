// SPDX-License-Identifier: AGPL-3.0-or-later
// The 3D view in an editor's page: the canvas (view.ts) with its view cube and buttons, the panel in the dock that says
// what is shown, KiCad's 3D viewer keys, and the board's scene asked of the core again after an edit. The page loads
// this, and three.js with it, when 3D is first shown.

import "./view3d.css";
import type { CoreClient } from "../client";
import { Segmented, Switch } from "../collab/controls";
import { PopupMenu } from "../collab/menu";
import { icon, type IconName } from "../icons";
import type { CommandId } from "../keys/commands";
import { commandTip, keyed, pressControl } from "../keys/controls";
import { keys } from "../keys/keys";
import { attachTooltip } from "../tooltip";
import { ViewCube } from "./cube";
import { sentence, type ModelPlace } from "./model-source";
import { Models, RETRY_MS } from "./models";
import type { PaintSheets } from "../plugins/layers";
import { fromScene, Peers3D, type Peer3D } from "./peers";
import { saveBlob } from "../save-blob";
import { copyPng } from "../clipboard";
import { RenderDialog } from "./render-dialog";
import { readScene, type SceneFootprint } from "./scene";
import { Board3D, HALF_ANGLE, SHOWN, type CameraState, type Grid, type ModelsState, type Projection, type Shown } from "./view";
import { reveal } from "../phone-panes";

/** What a user's view state keeps of the 3D view of a board (viewstate.ts). */
export interface View3DState {
  shown?: Partial<Shown>;
  /** Silkscreen over the solder mask's openings isn't drawn (KiCad's Clip silkscreen at solder mask edges). */
  clipSilk?: boolean;
  camera?: CameraState;
}

export interface Pane3DOptions {
  client: CoreClient;
  /** The stage it is on, and the dock section its settings go in. */
  stage: HTMLElement;
  panel: HTMLElement;
  /** The project the board is in (its own model files). */
  place(): ModelPlace;
  /** The board's name, for the images made of it. */
  name(): string;
  /** Opens Export 3D. */
  exportFile(): void;
  /** Says how something went, in the status bar. */
  say(text: string): void;
  /** Changes when the board does. */
  version(): string;
  saved: View3DState;
  save(state: View3DState): void;
  /** A click on a part (null: beside every part); @a add with Shift or Ctrl held. */
  onPick(footprint: SceneFootprint | null, add: boolean): void;
  /** The others who have the board open. */
  peers(): Iterable<Peer3D>;
  /** What plugins have on the board. */
  sheets(): PaintSheets | null;
  /** The pointer is over this point of the board or of a part, nm (z: above the board's middle); null: over neither. */
  onPoint(at: { x: number; y: number; z: number } | null): void;
  /** The pointer is over a part. */
  onHover(footprint: SceneFootprint | null): void;
}

/** After an edit, the scene is made again once no other edit has come for this long. */
const SETTLE_MS = 350;
const PAN = 0.1;
const SPIN = Math.PI / 18;

/** What the view's commands show, by their names in the list. */
const LOOKS = ["home", "top", "bottom", "front", "rear", "right", "left"] as const;
/** Which way the arrow keys pan. */
const PANS: Partial<Record<string, readonly [x: number, y: number]>> = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

export class Pane3D {
  private view: Board3D | null = null;
  private sheetsDue = 0;
  private hasSheets = false;
  private peers: Peers3D | null = null;
  private readonly models: Models;
  private readonly shown: Shown;
  private clipSilk: boolean;
  private camera: CameraState | undefined;
  private visible = false;
  /** The board's version the scene is of, and the one being made. */
  private at: string | null = null;
  private loading = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Asks again for models the library couldn't be reached for. */
  private retry: ReturnType<typeof setTimeout> | null = null;
  /** How long the last scene took: a board that takes long waits longer for a pause in the edits. */
  private took = 0;
  private selected: string[] = [];
  private readonly cube: ViewCube;
  private readonly tools = document.createElement("div");
  private readonly note = document.createElement("button");
  private readonly message = document.createElement("p");
  private readonly missing = document.createElement("div");
  private readonly projection: Segmented<Projection>;
  private readonly grid: Segmented<string>;
  private readonly switches = new Map<keyof Shown, Switch>();
  private readonly menu: PopupMenu;
  private render: RenderDialog | null = null;

  constructor(private readonly opts: Pane3DOptions) {
    const { stage, panel, saved } = opts;
    this.models = new Models(opts.place);
    this.shown = { ...SHOWN, ...saved.shown };
    this.clipSilk = saved.clipSilk ?? false;
    this.camera = saved.camera;

    this.cube = new ViewCube({ onView: (v) => this.view?.look(v), onDrag: (dx, dy) => this.view?.turn(dx, dy) });
    this.message.className = "message-3d";
    this.message.setAttribute("role", "status");
    this.message.textContent = "Loading 3D view…";
    this.note.type = "button";
    this.note.className = "note-3d";
    this.note.hidden = true;
    this.note.addEventListener("click", () => reveal(this.missing));
    this.tools.className = "tools-3d";
    stage.append(this.message, this.tools, this.note);
    this.tools.append(this.cube.el);
    const buttons = document.createElement("div");
    buttons.className = "buttons-3d";
    buttons.append(this.button("home", "Default view", "3d.home", () => this.view?.look("home")), this.button("flip", "Turn the board over", "3d.flip", () => this.view?.flip()));
    this.menu = new PopupMenu(stage);
    const images: HTMLButtonElement = this.button("image", "Images and 3D files", undefined, () => this.imageMenu(images));
    images.setAttribute("aria-haspopup", "menu");
    buttons.append(images);
    this.tools.append(buttons);

    this.projection = new Segmented<Projection>(
      "Projection",
      [
        ["perspective", "Perspective"],
        ["orthographic", "Orthographic"],
      ],
      saved.camera?.projection ?? "perspective",
      (v) => this.view?.setProjection(v),
    );
    this.grid = new Segmented<string>(
      "Grid, millimeters",
      [
        ["0", "Off"],
        ["1", "1"],
        ["2.5", "2.5"],
        ["5", "5"],
        ["10", "10"],
      ],
      String(this.shown.grid),
      (v) => this.show({ grid: Number(v) as Grid }),
    );
    const clip = new Switch("Clip silkscreen at mask openings", this.clipSilk, (on) => {
      this.clipSilk = on;
      this.save();
      this.at = null;
      void this.load();
    });
    this.missing.className = "missing-3d";
    this.missing.hidden = true;
    const sub = (text: string) => Object.assign(document.createElement("div"), { className: "dock-subhead", textContent: text });
    const list = (...names: [keyof Shown, string][]) =>
      names.map(([name, label]) => {
        const s = new Switch(label, !!this.shown[name], (on) => this.show({ [name]: on }));
        this.switches.set(name, s);
        return keyed(s.el, `3d.${name}` as CommandId);
      });
    keyed(clip.el, "3d.clipSilk");
    const projectionHead = sub("Projection");
    keyed(this.projection.el, "3d.projection", { at: projectionHead });
    const gridHead = sub("Grid (mm)");
    keyed(this.grid.el, "3d.gridNext", { back: "3d.gridPrevious", at: gridHead });
    panel.replaceChildren(
      projectionHead,
      this.projection.el,
      sub("Parts"),
      ...list(["smd", "Surface mount"], ["tht", "Through hole"], ["other", "Other parts"], ["notInPos", "Not in position files"], ["dnp", "Do not populate"], ["missing", "Blocks for missing models"], ["boxes", "Model bounding boxes"]),
      sub("Board"),
      ...list(["board", "Board body"], ["mask", "Solder mask"], ["silk", "Silkscreen"], ["paste", "Solder paste"]),
      clip.el,
      gridHead,
      this.grid.el,
      this.missing,
    );
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => this.accent());
  }

  private button(name: IconName, label: string, command: CommandId | undefined, run: () => void) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "icon-btn";
    b.setAttribute("aria-label", label);
    b.append(icon(name));
    b.addEventListener("click", run);
    commandTip(b, label, command, document.body);
    return b;
  }

  private imageMenu(button: HTMLButtonElement) {
    if (this.menu.isOpen) return;
    const view = this.view;
    const host = this.opts.stage.getBoundingClientRect();
    const at = button.getBoundingClientRect();
    this.menu.open({
      at: { x: at.right - host.left, y: at.bottom - host.top + 6 },
      label: "Images and 3D files",
      items: [
        { id: "copy", label: "Copy Image", icon: "copy", disabled: !view },
        { id: "save", label: "Save Image", icon: "download", disabled: !view },
        "separator",
        { id: "render", label: "Render Image…", icon: "image", disabled: !view },
        { id: "export", label: "Export 3D…", icon: "download", disabled: !view },
      ],
      returnFocus: button,
      onChoose: (id) => {
        if (id === "render") this.renderImage();
        else if (id === "export") this.opts.exportFile();
        else void this.picture(id === "copy");
      },
    });
  }

  /** The view as it is now, copied or saved. */
  private async picture(copy: boolean) {
    const name = `${this.opts.name()}.png`;
    try {
      const png = this.view!.picture();
      if (copy) await copyPng(png);
      else saveBlob(await png, name);
      this.opts.say(copy ? "Copied an image of the board" : `Saved ${name}`);
    } catch (e) {
      this.opts.say(`The image couldn't be ${copy ? "copied" : "saved"}: ${(e as Error).message}`);
    }
  }

  private renderImage() {
    const view = this.view!;
    this.render ??= new RenderDialog(this.opts.client, this.models, (text) => this.opts.say(text));
    this.render.open({ camera: view.state, halfAngle: HALF_ANGLE, size: view.size, shown: { ...this.shown }, clipSilk: this.clipSilk, footprints: view.footprints, name: this.opts.name() });
  }

  /** On screen, or not: a hidden view draws nothing and lets the board change. */
  setVisible(on: boolean) {
    this.visible = on;
    this.view?.run(on);
    if (!on) return;
    this.peersChanged();
    this.sheetsChanged();
    void this.load();
  }

  /** The board may have changed. */
  changed() {
    if (!this.visible || this.at === this.opts.version()) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.load(), Math.max(SETTLE_MS, this.took));
  }

  /** The others moved, came, or left. */
  peersChanged() {
    if (this.visible) this.peers?.update(this.opts.peers());
  }

  /** What plugins have on the board changed. Several changes in one frame are one. */
  sheetsChanged() {
    if (!this.visible || !this.view?.where) return;
    this.sheetsDue ||= requestAnimationFrame(() => {
      this.sheetsDue = 0;
      const where = this.view?.where;
      const paint = this.opts.sheets();
      if (where && (paint || this.hasSheets)) this.view!.setSheets(paint?.(where) ?? { front: null, back: null });
      this.hasSheets = !!paint;
    });
  }

  /** The project's files changed. */
  filesChanged() {
    this.models.forget();
    this.at = null;
    if (this.visible) void this.load();
  }

  /** The board's selection: these footprints (KIIDs). */
  select(ids: string[]) {
    this.selected = ids;
    this.view?.select(ids);
  }

  private async load() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const version = this.opts.version();
    if (this.loading || this.at === version) return;
    this.loading = true;
    const start = performance.now();
    try {
      const { data } = await this.opts.client.request("sharedcopper.board3d.v1.Scene", { clipSilk: this.clipSilk });
      const scene = readScene(data);
      this.took = performance.now() - start;
      const view = this.view ?? this.create();
      view.setScene(scene);
      if (this.camera) {
        view.restore(this.camera);
        this.camera = undefined;
      }
      view.select(this.selected);
      this.peersChanged();
      this.sheetsChanged();
      this.at = version;
      this.message.hidden = !scene.head.outline;
      this.message.classList.toggle("is-warning", !!scene.head.outline);
      this.message.textContent = scene.head.outline ? `The board's outline has a problem, so its shape here is a guess. Fix it on the Edge.Cuts layer: ${scene.head.outline}` : "";
    } catch (e) {
      // (Not asked again until the board changes)
      this.at = version;
      this.message.hidden = false;
      this.message.textContent = `The 3D view couldn't be shown: ${(e as Error).message}`;
      console.error("3D view:", e);
    } finally {
      this.loading = false;
    }
    // (Changed while it was made)
    this.changed();
  }

  private create() {
    let view: Board3D;
    try {
      view = new Board3D(this.opts.stage, this.models, {
        onCamera: (d) => this.cube.turn(d),
        onRest: () => this.save(),
        onModels: (s) => this.showModels(s),
        onHover: (f) => this.opts.onHover(f),
        onPoint: (p) => this.opts.onPoint(p && fromScene(this.view!.where!.origin, p)),
        onDrawn: () => this.peers?.place(),
        onPick: (f, add) => this.opts.onPick(f, add),
      });
    } catch (e) {
      console.error("3D view:", e);
      throw new Error("it needs WebGL 2, which this browser doesn't have or has turned off. Turn on graphics acceleration in its settings, or use another browser.");
    }
    // The browser took the graphics memory back (a phone does, for a page in the background): the view is made anew
    view.canvas.addEventListener("webglcontextrestored", () => {
      this.camera = view.state;
      view.dispose();
      this.peers?.dispose();
      this.view = this.peers = null;
      this.at = null;
      if (this.visible) void this.load();
    });
    this.view = view;
    this.peers = new Peers3D(this.opts.stage, view);
    this.accent();
    if (this.projection.get() === "orthographic") view.setProjection("orthographic");
    view.show(this.shown);
    view.run(this.visible);
    return view;
  }

  private accent() {
    this.view?.setAccent(getComputedStyle(document.documentElement).getPropertyValue("--accent").trim());
  }

  private show(change: Partial<Shown>) {
    Object.assign(this.shown, change);
    this.view?.show(change);
    this.save();
  }

  private save() {
    this.opts.save({ shown: { ...this.shown }, clipSilk: this.clipSilk, camera: this.view?.state ?? this.camera });
  }

  private showModels(s: ModelsState) {
    const loading = s.done < s.total;
    const n = s.missing.length;
    this.note.hidden = !loading && !n;
    this.note.disabled = loading;
    this.note.textContent = loading ? `Loading models: ${s.done} of ${s.total}` : `${n} ${n === 1 ? "model isn't" : "models aren't"} shown`;
    if (!loading) this.note.append(icon("chevronRight"));
    this.missing.hidden = loading || !n;
    if (loading) return;
    if (this.retry) clearTimeout(this.retry);
    this.retry = s.retry ? setTimeout(() => this.visible && this.view?.retry(), RETRY_MS) : null;
    const title = Object.assign(document.createElement("div"), { className: "dock-subhead", textContent: "Models not shown" });
    const list = document.createElement("ul");
    for (const m of s.missing) {
      const li = document.createElement("li");
      const parts = m.references.length > 6 ? `${m.references.slice(0, 5).join(", ")}, and ${m.references.length - 5} more` : m.references.join(", ");
      const file = Object.assign(document.createElement("button"), { type: "button", className: "missing-file", textContent: m.file.split(/[/\\]/).pop() ?? m.file });
      file.addEventListener("click", () => this.view?.focus(m.ids));
      attachTooltip(file, m.ids.length === 1 ? "Zoom to part" : "Zoom to parts", document.body);
      li.append(file, Object.assign(document.createElement("span"), { className: "missing-why", textContent: `${sentence(m.why)} For ${parts}.` }));
      list.append(li);
    }
    this.missing.replaceChildren(title, list);
  }

  fit() {
    this.view?.fit();
  }

  /** A key pressed while the view is the active canvas: true when it was for it. */
  key(e: KeyboardEvent): boolean {
    const v = this.view;
    if (!v) return false;
    const look = LOOKS.find((at) => keys.is(e, `3d.${at}`));
    const pan = !e.ctrlKey && !e.metaKey && !e.altKey && PANS[e.key];
    if (look) v.look(look === "rear" ? "back" : look);
    else if (pan) v.shift(pan[0] * PAN, pan[1] * PAN);
    else if (keys.is(e, "3d.flip")) v.flip();
    else if (keys.is(e, "3d.spinCw")) v.spin(-SPIN);
    else if (keys.is(e, "3d.spinCcw")) v.spin(SPIN);
    else if (keys.is(e, "3d.zoomIn")) v.shift(0, 0, 1.25);
    else if (keys.is(e, "3d.zoomOut")) v.shift(0, 0, 0.8);
    else return pressControl(e, "3d");
    return true;
  }

  /** For tests: the view, once it is there. */
  get board3d() {
    return this.view;
  }

  /** For tests: Render Image, once it was opened. */
  get renderDialog() {
    return this.render;
  }

  /** For tests: is everything asked for drawn? */
  get settled() {
    return !!this.view && !this.loading && !this.timer && this.at === this.opts.version() && (this.note.hidden || !this.note.disabled);
  }
}
