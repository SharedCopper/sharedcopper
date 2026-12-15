// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Via Stitching Properties (DIALOG_VIA_STITCH_PROPERTIES) on KiCad's code in the core
// (core-harness/src/via_stitch.h): the stitch net, Stitch or Guard mode (a via fence along the guard net), the
// pattern and its pitch and seed, the outline's position, and the stitch's via (its Configure...: diameter and
// drill). Opened by the Draw Via Stitch area tool for the stitch its outline makes (drawing.ts), and by
// Properties… (E) on a placed stitch or one of its vias (one op group). As in pcbnew, the pattern only applies to
// Stitch mode, the guard net only to Guard mode, the seed only to the Poisson pattern; the preview shows a tile of
// the pattern (in Guard mode, a fence along a sample track).

import type { CoreClient } from "../client";
import type { ViaStitchControls, ViaStitchDialog, ViaStitchPreview } from "../protocol";
import { Entry, fieldset, row, Segmented } from "./controls";
import { DialogShell } from "./dialog-shell";
import { PopupMenu } from "./menu";
import type { CollabSession } from "./session";

export interface ViaStitchDialogDeps {
  client: CoreClient;
  session: CollabSession;
  status(text: string): void;
}

/** What OK does: "" when done, or the error the dialog shows (it stays open). */
type Submit = (controls: Partial<ViaStitchControls>) => Promise<string>;

type Mode = ViaStitchControls["mode"];
type Layout = ViaStitchControls["layout"];

const SVG = "http://www.w3.org/2000/svg";

export class ViaStitchPropertiesDialog {
  private readonly shell: DialogShell;
  private readonly menu: PopupMenu;
  private readonly net: HTMLButtonElement;
  private readonly guardNet: HTMLButtonElement;
  private readonly guardRow: HTMLDivElement;
  private readonly mode: Segmented<Mode>;
  private readonly layout: Segmented<Layout>;
  private readonly pitch: Entry;
  private readonly seed: Entry;
  private readonly x: Entry;
  private readonly y: Entry;
  private readonly viaSize: Entry;
  private readonly viaDrill: Entry;
  private readonly preview: SVGSVGElement;
  private nets: { code: number; name: string }[] = [];
  private netCode = 0;
  private guardCode = 0;
  private submit: Submit | null = null;
  private previewSeq = 0;
  /** The last OK's result (tests read it). */
  last: { ok: boolean; error?: string } | null = null;

  constructor(private readonly deps: ViaStitchDialogDeps) {
    this.shell = new DialogShell("via-stitch-props", "Via Stitching Properties", "OK", () => this.ok(), "via-stitching");
    this.shell.dialog.classList.add("via-stitch-dialog");
    const menuHost = document.createElement("div");
    menuHost.className = "tg-menu-host";
    this.shell.dialog.append(menuHost);
    this.menu = new PopupMenu(menuHost);

    const changed = () => this.sync();
    this.net = this.chooser("Stitch net", () => this.netCode, (code) => (this.netCode = code));
    this.guardNet = this.chooser("Guard net", () => this.guardCode, (code) => (this.guardCode = code));
    this.mode = new Segmented("Mode", [["stitch", "Stitch"], ["guard", "Guard"]], "stitch", changed);
    this.layout = new Segmented("Pattern", [["plain", "Normal grid"], ["staggered", "Staggered grid"], ["poisson", "Poisson"]], "plain", changed);
    this.pitch = new Entry("Pitch", "length", 0);
    this.seed = new Entry("Seed", "count", 0);
    this.x = new Entry("Position X", "length", 0);
    this.y = new Entry("Position Y", "length", 0);
    this.viaSize = new Entry("Via diameter", "length", 0);
    this.viaDrill = new Entry("Via hole", "length", 0);
    for (const e of [this.pitch, this.seed, this.viaSize, this.viaDrill]) e.input.addEventListener("change", changed);

    this.preview = document.createElementNS(SVG, "svg");
    this.preview.classList.add("via-stitch-preview");
    this.preview.setAttribute("role", "img");
    this.preview.setAttribute("aria-label", "Via stitching preview");

    this.guardRow = this.labelledRow("Guard net", this.guardNet);
    this.shell.body.append(
      this.labelledRow("Stitch net", this.net),
      row(this.labelled("Mode", this.mode.el)),
      this.guardRow,
      fieldset("Pattern", this.layout.el, row(this.pitch.el, this.seed.el), this.previewBox()),
      fieldset("Position", row(this.x.el, this.y.el)),
      fieldset("Vias", row(this.viaSize.el, this.viaDrill.el)),
    );
  }

  get shown() {
    return this.shell.dialog.open;
  }

  /** Properties… of a placed via stitch (or of one of its vias): OK is one op group. */
  async open(kiid: string) {
    const d = await this.deps.client.request("sharedcopper.edit.v1.ViaStitchProperties", { kiid });
    if (!d.ok) {
      this.deps.status(d.error ?? "Could not open the via stitching's properties.");
      return;
    }
    const stitch = d.kiid ?? kiid;
    await this.run(d, async (controls) => {
      const r = await this.deps.session.edit(() => this.deps.client.request("sharedcopper.edit.v1.SetViaStitchProperties", { kiid: stitch, controls }));
      this.last = { ok: r.ok, error: r.error };
      return r.ok ? "" : (r.error ?? "Could not save changes.");
    });
  }

  /** The Draw Via Stitch area tool's new stitch: the dialog until @a submit takes its controls (true) or Cancel (false). */
  ask(d: ViaStitchDialog, submit: Submit): Promise<boolean> {
    return this.run(d, submit);
  }

  close() {
    this.shell.dialog.close("cancel");
  }

  private async run(d: ViaStitchDialog, submit: Submit) {
    const nets = await this.deps.client.request("sharedcopper.board.v1.Nets", {});
    this.nets = nets.nets.map((n) => ({ code: n.code, name: n.code ? n.name : "<no net>" }));
    const c = d.controls;
    this.netCode = c.net;
    this.guardCode = c.guardedNet;
    this.mode.set(c.mode);
    this.layout.set(c.layout);
    this.pitch.setValue(c.pitch);
    this.seed.setValue(c.seed);
    this.x.setValue(c.x);
    this.y.setValue(c.y);
    this.viaSize.setValue(c.viaSize);
    this.viaDrill.setValue(c.viaDrill);
    this.submit = submit;
    this.sync();
    const closed = this.shell.closed();
    this.shell.open();
    const how = await closed;
    this.submit = null;
    return how === "ok";
  }

  /** OnUpdateUI(): what applies to the mode and pattern; the net buttons' text; the preview. */
  private sync() {
    const stitching = this.mode.get() === "stitch";
    for (const v of ["plain", "staggered", "poisson"] as const) this.layout.disable(v, !stitching);
    this.guardNet.disabled = stitching;
    this.guardRow.classList.toggle("disabled", stitching);
    this.seed.disabled = !(stitching && this.layout.get() === "poisson");
    this.net.textContent = this.netName(this.netCode);
    this.guardNet.textContent = this.netName(this.guardCode);
    this.net.setAttribute("aria-label", `Stitch net: ${this.net.textContent}`);
    this.guardNet.setAttribute("aria-label", `Guard net: ${this.guardNet.textContent}`);
    void this.redrawPreview();
  }

  private netName(code: number) {
    return this.nets.find((n) => n.code === code)?.name ?? "<no net>";
  }

  /** The controls, or the error the dialog shows. */
  private read(): Partial<ViaStitchControls> | string {
    const [pitch, seed, x, y, viaSize, viaDrill] = [this.pitch, this.seed, this.x, this.y, this.viaSize, this.viaDrill].map((e) => e.value());
    if (pitch === null || pitch < 0) return "Enter the pitch as a non-negative length (0 uses the default: 2 mm or twice the via diameter, whichever is larger).";
    if (x === null || y === null) return "Enter the position as lengths (in mm, or with a unit: mil, in).";
    if (viaSize === null || viaDrill === null) return "Enter the via diameter and hole as lengths.";
    if (seed === null || seed < 0) return "Enter the seed as a non-negative whole number.";
    return { net: this.netCode, guardedNet: this.guardCode, mode: this.mode.get(), layout: this.layout.get(), pitch, seed, x, y, viaSize, viaDrill };
  }

  private async ok() {
    const c = this.read();
    if (typeof c === "string") {
      this.shell.error.textContent = c;
      return false;
    }
    const error = await this.submit!(c);
    if (error) {
      this.shell.error.textContent = error;
      return false;
    }
    return true;
  }

  /** The dialog's preview tile (redrawPreview()): the core's samples, drawn to fit. */
  private async redrawPreview() {
    const c = this.read();
    const seq = ++this.previewSeq;
    if (typeof c === "string") return;
    const p: ViaStitchPreview = await this.deps.client.request("sharedcopper.edit.v1.ViaStitchPreview", { controls: c });
    if (seq !== this.previewSeq) return;
    this.preview.replaceChildren();
    if (!p.ok || p.extent <= 0) return;
    const margin = c.pitch || p.extent / 6;
    this.preview.setAttribute("viewBox", `${-margin} ${-margin} ${p.extent + 2 * margin} ${p.extent + 2 * margin}`);
    for (const [x0, y0, x1, y1] of p.tracks) {
      const l = document.createElementNS(SVG, "line");
      Object.entries({ x1: x0, y1: y0, x2: x1, y2: y1, "stroke-width": p.trackWidth ?? 0 }).forEach(([k, v]) => l.setAttribute(k, String(v)));
      l.classList.add("track");
      this.preview.append(l);
    }
    for (const [x, y] of p.vias) {
      for (const [r, cls] of [[(p.viaSize ?? 0) / 2, "via"], [(p.viaDrill ?? 0) / 2, "hole"]] as const) {
        const circle = document.createElementNS(SVG, "circle");
        Object.entries({ cx: x, cy: y, r }).forEach(([k, v]) => circle.setAttribute(k, String(v)));
        circle.classList.add(cls);
        this.preview.append(circle);
      }
    }
  }

  /** The preview's frame (an SVG in an HTML box). */
  private previewBox() {
    const box = document.createElement("div");
    box.className = "via-stitch-preview-box";
    box.append(this.preview);
    return box;
  }

  /** A button that opens the board's nets as a menu. */
  private chooser(label: string, get: () => number, set: (code: number) => void) {
    const b = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn" });
    b.setAttribute("aria-haspopup", "menu");
    b.dataset.chooser = label;
    b.addEventListener("click", () => {
      const r = b.getBoundingClientRect();
      this.menu.open({
        at: { x: r.left, y: r.bottom },
        label,
        items: this.nets.map((n) => ({ id: String(n.code), label: n.code === get() ? `${n.name} ✓` : n.name })),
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
    const l = Object.assign(document.createElement("span"), { className: "tg-label", textContent: label });
    wrap.append(l, control);
    return wrap;
  }

  private labelledRow(label: string, control: HTMLElement) {
    const l = Object.assign(document.createElement("span"), { className: "tg-label", textContent: label });
    const r = row(l, control);
    r.classList.add("tg-row");
    return r;
  }
}
