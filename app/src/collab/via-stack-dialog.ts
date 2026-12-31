// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Microvia Stack properties (DIALOG_MICROVIA_STACK) on KiCad's code in the core (core-harness/src/via_stack.h):
// the layers a stack joins, stacked or staggered, and its vias. Opened by Place Microvia Stack on a board without presets
// (drawing.ts), which places stacks with what it says, and by Properties… (E) on a placed stack or one of its vias (one op
// group). As in pcbnew, the pitch and the choice to fill the vias are a staggered stack's (a stacked one is always filled),
// and with the net class's sizes the sizes show what it gives.

import type { CoreClient } from "../client";
import type { LayerInfo, ViaStackControls, ViaStackDialog } from "../protocol";
import { Entry, fieldset, row, Segmented, Switch } from "./controls";
import { DialogShell } from "./dialog-shell";
import { PopupMenu } from "./menu";
import type { CollabSession } from "./session";

export interface ViaStackDialogDeps {
  client: CoreClient;
  session: CollabSession;
  status(text: string): void;
  layers(): LayerInfo[];
  /** Board Setup's Microvia Stacks page. */
  presets(): void;
}

/** What OK does: "" when done, or the error the dialog shows (it stays open). */
type Submit = (controls: Partial<ViaStackControls>) => Promise<string>;

export class ViaStackPropertiesDialog {
  private readonly shell: DialogShell;
  private readonly menu: PopupMenu;
  private readonly from: HTMLButtonElement;
  private readonly to: HTMLButtonElement;
  private readonly style: Segmented<"stacked" | "staggered">;
  private readonly netclass: Switch;
  private readonly size: Entry;
  private readonly drill: Entry;
  private readonly pitch: Entry;
  private readonly filled: Switch;
  private readonly capped: Switch;
  private readonly presetNote: HTMLParagraphElement;
  private startLayer = 0;
  private endLayer = 0;
  private netclassVia: [number, number] = [0, 0];
  /** The sizes and the filling typed before the net class or a stacked stack took over. */
  private own = { size: 0, drill: 0, filled: true };
  private submit: Submit | null = null;
  /** The settings the last new stack got: the next one starts with them. */
  private remembered: Partial<ViaStackControls> | null = null;
  /** The last OK's result (tests read it). */
  last: { ok: boolean; error?: string } | null = null;

  constructor(private readonly deps: ViaStackDialogDeps) {
    this.shell = new DialogShell("via-stack-props", "Microvia Stack Properties", "OK", () => this.ok(), "via-stacks");
    const menuHost = document.createElement("div");
    menuHost.className = "tg-menu-host";
    this.shell.dialog.append(menuHost);
    this.menu = new PopupMenu(menuHost);

    this.from = this.chooser("Start layer", () => this.startLayer, (id) => (this.startLayer = id));
    this.to = this.chooser("End layer", () => this.endLayer, (id) => (this.endLayer = id));
    this.style = new Segmented("Type", [["stacked", "Stacked"], ["staggered", "Staggered"]], "stacked", () => this.sync());
    this.netclass = new Switch("Use net class sizes", false, (on) => {
      if (on) this.own = { ...this.own, size: this.size.value() ?? this.own.size, drill: this.drill.value() ?? this.own.drill };
      this.size.setValue(on ? this.netclassVia[0] : this.own.size || this.netclassVia[0]);
      this.drill.setValue(on ? this.netclassVia[1] : this.own.drill || this.netclassVia[1]);
      this.sync();
    });
    this.size = new Entry("Via diameter", "length", 0);
    this.drill = new Entry("Via hole", "length", 0);
    this.pitch = new Entry("Pitch", "length", 0);
    this.filled = new Switch("Copper-filled", true, (on) => (this.own.filled = on));
    this.capped = new Switch("Capped", false);
    this.presetNote = Object.assign(document.createElement("p"), { className: "dlg-note" });
    const presets = Object.assign(document.createElement("button"), { type: "button", textContent: "Edit Presets…" });
    presets.addEventListener("click", () => {
      this.close();
      this.deps.presets();
    });

    presets.className = "dlg-start-btn";
    this.shell.cancel.before(presets);
    this.shell.body.append(
      fieldset("Layers", row(this.labelled("Start layer", this.from), this.labelled("End layer", this.to))),
      fieldset("Type", row(this.style.el, this.pitch.el)),
      fieldset("Vias", this.netclass.el, row(this.size.el, this.drill.el), row(this.filled.el, this.capped.el)),
      this.presetNote,
    );
  }

  get shown() {
    return this.shell.dialog.open;
  }

  /** Properties… of a placed microvia stack (or of a via or track of it): OK is one op group. */
  async open(kiid: string) {
    const d = await this.deps.client.request("sharedcopper.edit.v1.ViaStackProperties", { kiid });
    if (!d.ok) {
      this.deps.status(d.error ?? "Could not open the microvia stack's properties.");
      return;
    }
    const stack = d.kiid ?? kiid;
    await this.run(d, d.preset ? `Placed from the preset “${d.preset}”. Changes here are only for this stack.` : "", async (controls) => {
      const r = await this.deps.session.edit(() => this.deps.client.request("sharedcopper.edit.v1.SetViaStackProperties", { kiid: stack, controls }));
      this.last = { ok: r.ok, error: r.error };
      return r.ok ? "" : (r.error ?? "Could not save changes.");
    });
  }

  /** Place Microvia Stack on a board without presets: what it places from here on (true), or Cancel (false). */
  ask(d: ViaStackDialog, submit: Submit): Promise<boolean> {
    return this.run({ ...d, controls: { ...d.controls, ...this.remembered } }, "Add presets to choose from them while placing.", async (controls) => {
      const error = await submit(controls);
      if (!error) this.remembered = controls;
      return error;
    });
  }

  close() {
    this.shell.dialog.close("cancel");
  }

  private async run(d: ViaStackDialog, note: string, submit: Submit) {
    const c = d.controls;
    this.netclassVia = d.netclassVia;
    this.own = { size: c.viaSize, drill: c.viaDrill, filled: c.filled };
    this.startLayer = c.startLayer;
    this.endLayer = c.endLayer;
    this.style.set(c.staggered ? "staggered" : "stacked");
    this.netclass.set(c.useNetclass);
    this.size.setValue(c.useNetclass ? this.netclassVia[0] : c.viaSize);
    this.drill.setValue(c.useNetclass ? this.netclassVia[1] : c.viaDrill);
    this.pitch.setValue(c.pitch);
    this.capped.set(c.capped);
    this.presetNote.textContent = note;
    this.submit = submit;
    this.sync();
    const closed = this.shell.closed();
    this.shell.open();
    const how = await closed;
    this.submit = null;
    return how === "ok";
  }

  /** updateEnableState() */
  private sync() {
    const staggered = this.style.get() === "staggered";
    this.pitch.disabled = !staggered;
    this.size.disabled = this.drill.disabled = this.netclass.get();
    this.filled.el.disabled = !staggered;
    this.filled.set(staggered ? this.own.filled : true);
    for (const [b, label, id] of [[this.from, "Start layer", this.startLayer], [this.to, "End layer", this.endLayer]] as const) {
      b.textContent = this.copper().find((l) => l.id === id)?.name ?? "";
      b.setAttribute("aria-label", `${label}: ${b.textContent}`);
    }
  }

  private copper() {
    return this.deps.layers().filter((l) => l.kind === "copper");
  }

  private async ok() {
    const [viaSize, viaDrill, pitch] = [this.size, this.drill, this.pitch].map((e) => e.value());
    let error = "";
    if (viaSize === null || viaDrill === null) error = "Enter the via diameter and hole as lengths.";
    else if (pitch === null) error = "Enter the pitch as a length.";
    else
      error = await this.submit!({
        startLayer: this.startLayer,
        endLayer: this.endLayer,
        staggered: this.style.get() === "staggered",
        useNetclass: this.netclass.get(),
        viaSize,
        viaDrill,
        filled: this.filled.get(),
        capped: this.capped.get(),
        pitch,
      });
    this.shell.error.textContent = error;
    return !error;
  }

  /** A button that opens the board's copper layers as a menu. */
  private chooser(label: string, get: () => number, set: (id: number) => void) {
    const b = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn" });
    b.setAttribute("aria-haspopup", "menu");
    b.dataset.chooser = label;
    b.addEventListener("click", () => {
      const r = b.getBoundingClientRect();
      this.menu.open({
        at: { x: r.left, y: r.bottom },
        label,
        items: this.copper().map((l) => ({ id: String(l.id), label: l.name, checked: l.id === get() })),
        returnFocus: b,
        onChoose: (id) => {
          set(Number(id));
          this.sync();
        },
      });
    });
    return b;
  }

  private labelled(label: string, control: HTMLElement) {
    const wrap = document.createElement("div");
    wrap.className = "entry";
    wrap.append(Object.assign(document.createElement("span"), { className: "tg-label", textContent: label }), control);
    return wrap;
  }
}
