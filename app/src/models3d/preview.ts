// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One footprint in 3D, with the models a dialog has for it now: KiCad's preview beside the models' list
// (PANEL_PREVIEW_3D_MODEL), in the 3D view's own look and with its cube. Loaded with three.js when it is first shown.

import "../view3d/view3d.css";
import type { CoreClient } from "../client";
import { icon } from "../icons";
import type { FpBody, FpModel } from "../protocol";
import { attachTooltip } from "../tooltip";
import { ViewCube } from "../view3d/cube";
import type { ModelPlace } from "../view3d/model-source";
import { Models, type HeldFile } from "../view3d/models";
import { readScene } from "../view3d/scene";
import { Board3D, type ModelsState } from "../view3d/view";

/** Changes that come faster than this are drawn once. */
const SETTLE_MS = 120;

export interface PreviewOptions {
  client: CoreClient;
  kiid: string;
  place: ModelPlace;
  /** The dialog's own copy of an embedded file. */
  held(name: string): HeldFile | null;
  /** Every model is there or known not to be: the files that aren't, and why. */
  onMissing(missing: Map<string, string>): void;
}

interface Wanted {
  models: FpModel[];
  body: FpBody | null;
}

const filesOf = (w: Wanted) => JSON.stringify([w.models.filter((m) => m.show).map((m) => m.file), !!w.body]);

export class FootprintPreview {
  readonly el = document.createElement("div");
  private view: Board3D | null = null;
  private readonly models: Models;
  private readonly cube: ViewCube;
  private readonly message = document.createElement("p");
  private wanted: Wanted | null = null;
  private drawn: Wanted | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private loading = false;
  private disposed = false;
  /** Turned or zoomed by hand: the view stays as it was left. */
  private touched = false;
  /** Other models than before: they are brought into view once they are there. */
  private refit = true;
  private state: ModelsState | null = null;

  constructor(private readonly opts: PreviewOptions) {
    this.models = new Models(() => opts.place, opts.held);
    this.el.className = "preview-3d";
    this.el.setAttribute("role", "group");
    this.el.setAttribute("aria-label", "3D preview");
    this.message.className = "message-3d";
    this.message.setAttribute("role", "status");
    this.message.textContent = "Loading…";
    this.cube = new ViewCube({
      onView: (v) => this.view?.look(v),
      onDrag: (dx, dy) => {
        this.touched = true;
        this.view?.turn(dx, dy);
      },
    });
    const home = document.createElement("button");
    home.type = "button";
    home.className = "icon-btn";
    home.setAttribute("aria-label", "Default view");
    home.append(icon("home"));
    home.addEventListener("click", () => {
      this.touched = false;
      this.view?.look("home");
    });
    const buttons = document.createElement("div");
    buttons.className = "buttons-3d";
    buttons.append(home);
    const tools = document.createElement("div");
    tools.className = "tools-3d";
    tools.append(this.cube.el, buttons);
    this.el.append(this.message, tools);
    attachTooltip(home, "Default view", this.el);
  }

  /** The footprint with these (copied: the dialog goes on changing its own). */
  show(models: FpModel[], body: FpBody | null) {
    this.wanted = structuredClone({ models, body });
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.load(), this.drawn ? SETTLE_MS : 0);
  }

  dispose() {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.view?.dispose();
    this.view = null;
    this.el.remove();
  }

  /** For tests: the view, and is everything asked for drawn? */
  get board3d() {
    return this.view;
  }

  get settled() {
    return !!this.view && !this.loading && !this.timer && this.drawn === this.wanted && !!this.state && this.state.done === this.state.total;
  }

  private async load() {
    this.timer = null;
    // (Changed while it was made: made again when it's done)
    if (this.loading) return;
    this.loading = true;
    try {
      while (this.wanted !== this.drawn && !this.disposed) await this.draw(this.wanted!);
    } finally {
      this.loading = false;
    }
  }

  private async draw(wanted: Wanted) {
    const { kiid, client } = this.opts;
    const before = this.drawn;
    try {
      const { data } = await client.request("sharedcopper.board3d.v1.FootprintScene", { kiid, ...wanted });
      if (this.disposed) return;
      if (!before || filesOf(before) !== filesOf(wanted)) this.refit = true;
      this.view ??= this.create();
      this.view.setScene(readScene(data));
    } catch (e) {
      this.say((e as Error).message);
    } finally {
      this.drawn = wanted;
    }
  }

  private create() {
    let view: Board3D;
    try {
      view = new Board3D(this.el, this.models, { onCamera: (d) => this.cube.turn(d), onModels: (s) => this.modelsAre(s) });
    } catch (e) {
      console.error("3D preview:", e);
      throw new Error("The 3D preview needs WebGL 2. Turn on graphics acceleration in your browser's settings, or use another browser.");
    }
    for (const type of ["pointerdown", "wheel"]) view.canvas.addEventListener(type, () => (this.touched = true), { passive: true });
    // (A part marked Do Not Populate is looked at here all the same)
    view.show({ dnp: true });
    view.run(true);
    return view;
  }

  private modelsAre(state: ModelsState) {
    this.state = state;
    const loading = state.done < state.total;
    this.say(loading ? "Loading model…" : "");
    if (loading) return;
    this.opts.onMissing(new Map(state.missing.map((m) => [m.file, m.why])));
    if (this.refit && !this.touched) this.view?.fit();
    this.refit = false;
  }

  private say(text: string) {
    this.message.textContent = text;
    this.message.hidden = !text;
  }
}
