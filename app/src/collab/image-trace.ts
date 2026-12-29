// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What of an image is traced: a threshold, inverted or not, and a preview that follows both, drawn by KiCad's own code
// (core-harness/src/image_preview.h). In Import Graphics, and in Convert to Outlines.

import type { GraphicsPreview } from "../convert-formats";
import { fieldset, row, Slider, Switch } from "./controls";

/** What is dark enough is traced, or with invert, what is light enough. */
export interface TraceSettings {
  threshold: number;
  invert: boolean;
}

/** The preview's largest side, in CSS pixels. */
const ROOM = 220;

export class ImageTrace {
  readonly el: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private drawing: "no" | "yes" | "again" = "no";

  /** @a settings are changed in place. */
  constructor(
    private readonly settings: TraceSettings,
    private readonly read: (request: TraceSettings & { width: number; height: number }) => Promise<GraphicsPreview>,
    private readonly failed: (err: Error) => void,
  ) {
    this.canvas = Object.assign(document.createElement("canvas"), { className: "image-trace-preview", width: 1, height: 1 });
    this.canvas.setAttribute("role", "img");
    this.canvas.setAttribute("aria-label", "Preview: the black areas become filled shapes");
    const threshold = new Slider("Threshold", settings.threshold, (v) => {
      settings.threshold = v;
      void this.draw();
    });
    threshold.el.dataset.control = "threshold";
    const invert = new Switch("Invert colors", settings.invert, (on) => {
      settings.invert = on;
      void this.draw();
    });
    invert.el.dataset.control = "invert";
    const note = Object.assign(document.createElement("div"), { className: "dlg-note", textContent: "The black areas become filled shapes." });
    const controls = Object.assign(document.createElement("div"), { className: "image-trace-controls" });
    controls.append(threshold.el, row(invert.el), note);
    const beside = Object.assign(document.createElement("div"), { className: "image-trace" });
    beside.append(this.canvas, controls);
    this.el = fieldset("Image", beside);
    void this.draw();
  }

  /** One at a time, and once more for what changed meanwhile, so it keeps up with the slider. */
  private async draw() {
    if (this.drawing !== "no") {
      this.drawing = "again";
      return;
    }
    const { canvas } = this;
    do {
      this.drawing = "yes";
      const { threshold, invert } = this.settings;
      try {
        const room = Math.round(ROOM * (window.devicePixelRatio || 1));
        const p = await this.read({ threshold, invert, width: room, height: room });
        if (p.width) {
          const pixels = new ImageData(p.width, p.height);
          const rgba = new Uint32Array(pixels.data.buffer);
          for (let i = 0; i < rgba.length; i++) rgba[i] = 0xff000000 | (p.level[i] * 0x010101);
          canvas.width = p.width;
          canvas.height = p.height;
          // (a small image's pixels are drawn larger)
          canvas.style.width = `${(p.width / (window.devicePixelRatio || 1)) * Math.max(1, Math.floor(room / 2 / Math.max(p.width, p.height)))}px`;
          canvas.getContext("2d")!.putImageData(pixels, 0, 0);
          canvas.dataset.drawn = `${threshold},${invert}`;
        }
      } catch (err) {
        // (The controls went meanwhile: another file, or the dialog closed)
        if (canvas.isConnected) this.failed(err as Error);
      }
    } while ((this.drawing as string) === "again");
    this.drawing = "no";
  }
}
