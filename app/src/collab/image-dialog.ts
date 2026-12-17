// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Reference Image Properties dialog (DIALOG_REFERENCE_IMAGE_PROPERTIES with its PANEL_IMAGE_EDITOR) on
// KiCad's code in the core (core-harness/src/reference_image_properties.h). Opened by Properties… (E) on a reference
// image; OK is one op group. The dialog's event handlers are here: Width and Height follow the scale and each other
// (onWidthChanged(), onHeightChanged(), onScaleChanged()), and Convert to Greyscale, Invert Colors, and Remove
// Background queue edits the core applies to a working copy of the image on OK, in order, as the panel applies them
// to its working image. pcbnew's CheckValues() runs in the core: a scale it calls "very large" comes back as a
// question, asked inline here, and OK again sends the yes.

import type { CoreClient } from "../client";
import type { ReferenceImageControls, ReferenceImageDialog, ReferenceImageEdit } from "../protocol";
import { Entry, fieldset, row, Switch } from "./controls";
import { DialogShell } from "./dialog-shell";
import { PopupMenu } from "./menu";
import { hexColor, NetColorDialog } from "./net-color-dialog";
import type { CollabSession } from "./session";

export interface ImageDialogDeps {
  client: CoreClient;
  session: CollabSession;
  status(text: string): void;
}

let labelIds = 0;

/** What the queued edits are called in the dialog's list. */
const EDIT_NAMES = { greyscale: "Will convert to grayscale", invert: "Will invert colors" };

export class ReferenceImagePropertiesDialog {
  private readonly shell: DialogShell;
  private readonly menu: PopupMenu;
  /** DIALOG_COLOR_PICKER, for Remove Background. */
  private readonly picker = new NetColorDialog({ id: "image-bg-color", clearable: false });
  /** OnRemoveBackground()'s s_defaultColor: white at first, then the last color chosen. */
  private background = "rgb(255, 255, 255)";
  private d: ReferenceImageDialog | null = null;
  private c: ReferenceImageControls | null = null;
  private kiid: string | null = null;
  private edits: ReferenceImageEdit[] = [];
  /** The "very large" question the core asked for these controls: OK again says yes. */
  private confirm: string | null = null;
  private x!: Entry;
  private y!: Entry;
  private rotation!: Entry;
  private opacity!: Entry;
  private scale!: Entry;
  private width!: Entry;
  private height!: Entry;
  private editsEl!: HTMLElement;
  /** The last OK's result (tests read it). */
  last: { ok: boolean; error?: string } | null = null;

  constructor(private readonly deps: ImageDialogDeps) {
    this.shell = new DialogShell("image-props", "Reference Image Properties", "OK", () => this.ok());
    this.shell.dialog.classList.add("text-props-dialog", "image-props-dialog");
    const menuHost = document.createElement("div");
    menuHost.className = "tg-menu-host";
    this.shell.dialog.append(menuHost);
    this.menu = new PopupMenu(menuHost);
  }

  get shown() {
    return this.shell.dialog.open;
  }

  /** Properties… of a reference image on the board. */
  async open(kiid: string) {
    const d = await this.deps.client.request("sharedcopper.edit.v1.ReferenceImageProperties", { kiid });
    if (!d.ok) {
      this.deps.status(d.error ?? "Could not open image properties.");
      return;
    }
    this.d = d;
    this.c = structuredClone(d.controls);
    this.kiid = kiid;
    this.edits = [];
    this.confirm = null;
    this.render();
    this.shell.open();
  }

  close() {
    this.shell.dialog.close("cancel");
  }

  private async ok() {
    const c = this.read();
    if (typeof c === "string") {
      this.shell.error.textContent = c;
      return false;
    }
    const kiid = this.kiid!;
    const controls: ReferenceImageControls = { ...c, edits: this.edits, confirmLarge: this.confirm !== null };
    const r = await this.deps.session.edit(() => this.deps.client.request("sharedcopper.edit.v1.SetReferenceImageProperties", { kiid, controls }));
    if (r.confirm) {
      // (IsOK(): nothing changed; the question stays until the scale changes)
      this.confirm = r.confirm;
      this.shell.error.textContent = `${r.confirm} Click OK again to apply it.`;
      return false;
    }
    this.last = { ok: r.ok, error: r.error };
    if (!r.ok) {
      this.shell.error.textContent = r.error ?? "Could not save changes.";
      return false;
    }
    return true;
  }

  private layerName(id: number) {
    return this.d?.layers.find((l) => l.id === id)?.name ?? String(id);
  }

  private labelled(label: string, control: HTMLElement) {
    const l = Object.assign(document.createElement("span"), { className: "tg-label", textContent: label });
    l.id = `ip-label-${++labelIds}`;
    control.setAttribute("aria-labelledby", l.id);
    const r = row(l, control);
    r.classList.add("tg-row");
    return r;
  }

  private entry(key: string, label: string, kind: "length" | "angle" | "number", value: number) {
    const e = new Entry(label, kind, value);
    e.input.dataset.control = key;
    return e;
  }

  private button(label: string, run: () => void) {
    const b = Object.assign(document.createElement("button"), { type: "button", textContent: label });
    b.addEventListener("click", run);
    return b;
  }

  /** The image's size at a scale (nm). */
  private sizeAt(scale: number): [number, number] {
    const [w, h] = this.d!.unitSize;
    return [w * scale, h * scale];
  }

  private render() {
    const d = this.d!;
    const c = this.c!;
    const [w, h] = this.sizeAt(c.scale);
    this.x = this.entry("x", "Position X", "length", c.x);
    this.y = this.entry("y", "Position Y", "length", c.y);
    this.width = this.entry("width", "Width", "length", w);
    this.height = this.entry("height", "Height", "length", h);
    this.rotation = this.entry("rotation", "Rotation", "angle", c.rotation);
    this.opacity = this.entry("opacity", "Opacity", "number", c.opacity);
    this.scale = this.entry("scale", "Scale", "number", c.scale);

    // onWidthChanged() / onHeightChanged(): the scale for the new size, and the other side at that scale
    const fromSide = (side: 0 | 1) => () => {
      const v = (side ? this.height : this.width).value();
      const unit = d.unitSize[side];
      if (v === null || v <= 0 || unit <= 0) return;
      const scale = v / unit;
      this.scale.setValue(scale);
      (side ? this.width : this.height).setValue(this.sizeAt(scale)[side ? 0 : 1]);
      this.confirm = null;
    };
    this.width.input.addEventListener("input", fromSide(0));
    this.height.input.addEventListener("input", fromSide(1));
    // onScaleChanged(): both sides, the scale left as typed
    this.scale.input.addEventListener("input", () => {
      const s = this.scale.value();
      if (s === null || s <= 0) return;
      const [sw, sh] = this.sizeAt(s);
      this.width.setValue(sw);
      this.height.setValue(sh);
      this.confirm = null;
    });

    const layerItems = d.layers.map((l) => ({ id: String(l.id), label: l.name }));
    const layer = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn", textContent: this.layerName(c.layer) });
    layer.setAttribute("aria-haspopup", "menu");
    layer.dataset.chooser = "Associated layer";
    layer.addEventListener("click", () => {
      const r = layer.getBoundingClientRect();
      this.menu.open({
        at: { x: r.left, y: r.bottom },
        label: "Associated layer",
        items: layerItems,
        returnFocus: layer,
        onChoose: (id) => {
          c.layer = Number(id);
          layer.textContent = this.layerName(c.layer);
        },
      });
    });

    const placement: HTMLElement[] = [
      row(this.x.el, this.y.el),
      this.labelled("Associated layer", layer),
      row(this.width.el, this.height.el),
      row(this.rotation.el, this.opacity.el),
    ];
    // (the footprint editor's dialog leaves Locked alone)
    if (!d.footprintHolder) {
      const locked = new Switch("Locked", c.locked, (on) => (c.locked = on));
      locked.el.dataset.control = "locked";
      placement.push(row(locked.el));
    }

    const ppi = Object.assign(document.createElement("span"), { className: "tg-value", textContent: String(d.ppi) });
    ppi.dataset.control = "ppi";
    this.editsEl = Object.assign(document.createElement("ul"), { className: "image-edits" });
    this.editsEl.setAttribute("aria-label", "Changes to apply on OK");
    this.editsEl.setAttribute("aria-live", "polite");
    const image = fieldset(
      "Image",
      row(this.scale.el),
      this.labelled("PPI", ppi),
      Object.assign(row(
        this.button("Convert to Greyscale", () => this.queue("greyscale")),
        this.button("Invert Colors", () => this.queue("invert")),
        this.button("Remove Background", () => this.pickBackground()),
      ), { className: "dlg-row image-actions" }),
      this.editsEl,
    );
    this.syncEdits();
    this.shell.body.replaceChildren(fieldset("Placement", ...placement), image);
  }

  private queue(edit: ReferenceImageEdit) {
    this.edits.push(edit);
    this.syncEdits();
  }

  /** OnRemoveBackground(): DIALOG_COLOR_PICKER from the last color chosen, then the color made transparent. */
  private pickBackground() {
    this.picker.open("Remove Background", this.background, async (color) => {
      if (!color) return null;
      this.background = color;
      this.queue({ removeBackground: hexColor(color) });
      return null;
    });
  }

  private syncEdits() {
    this.editsEl.replaceChildren(
      ...this.edits.map((e) =>
        Object.assign(document.createElement("li"), {
          textContent: typeof e === "string" ? EDIT_NAMES[e] : `Will remove background ${e.removeBackground}`,
        }),
      ),
    );
    this.editsEl.hidden = this.edits.length === 0;
  }

  /** The controls from the entries, or the first entry's error. */
  private read(): ReferenceImageControls | string {
    const c = structuredClone(this.c!);
    const fields: [Entry, keyof ReferenceImageControls, string][] = [
      [this.x, "x", "a length in mm"],
      [this.y, "y", "a length in mm"],
      [this.rotation, "rotation", "an angle in degrees"],
      [this.opacity, "opacity", "a number from 0 to 1"],
      [this.scale, "scale", "a positive number"],
    ];
    for (const [e, key, what] of fields) {
      const v = e.value();
      if (v === null) return `${e.el.querySelector("label")?.textContent ?? key}: enter ${what}.`;
      (c as unknown as Record<string, number>)[key] = v;
    }
    if (c.opacity < 0 || c.opacity > 1) {
      this.opacity.input.setAttribute("aria-invalid", "true");
      return "Opacity: enter a number from 0 to 1.";
    }
    return c;
  }
}
