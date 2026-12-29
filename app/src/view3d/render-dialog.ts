// SPDX-License-Identifier: AGPL-3.0-or-later
// Render Image (KiCad's 3D viewer with its raytracing engine, and its Export Image): the board from where it is looked at,
// with a preview that follows the settings, and the picture made at its own size when it is saved or copied.

import type { CoreClient } from "../client";
import { Entry, fieldset, row, Segmented, Switch } from "../collab/controls";
import { DialogShell } from "../collab/dialog-shell";
import { icon } from "../icons";
import type { BoardRenderImage, BoardRenderOptions } from "../protocol";
import { saveBlob } from "../save-blob";
import type { Models } from "./models";
import { MAX_PIXELS, MAX_SIDE, MIN_SIDE, packModels, renderBoard } from "./render";
import type { SceneFootprint } from "./scene";
import type { CameraState, Shown } from "./view";

type Size = "view" | "fhd" | "uhd" | "custom";
type Background = "transparent" | "white" | "black" | "gradient";
type Format = "png" | "jpeg";

interface Settings {
  size: Size;
  width: number;
  height: number;
  background: Background;
  format: Format;
  shadows: boolean;
  reflections: boolean;
  textures: boolean;
  floor: boolean;
}

const DEFAULTS: Readonly<Settings> = { size: "view", width: 1600, height: 1200, background: "transparent", format: "png", shadows: true, reflections: true, textures: true, floor: false };
const KEY = "sharedcopper.render-image";
/** The preview's pixels, across: about twice those it is shown with. */
const PREVIEW = 1000;

/** What the 3D view shows as the dialog opens. */
export interface RenderSubject {
  camera: CameraState;
  /** Half of the angle the view's height takes in, and the view's size in pixels. */
  halfAngle: number;
  size: { width: number; height: number };
  shown: Shown;
  clipSilk: boolean;
  footprints: SceneFootprint[];
  /** What the file is named after. */
  name: string;
}

function load(): Settings {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Settings>) };
  } catch {
    return { ...DEFAULTS };
  }
}

/** Half of the angle a picture's height takes in: all that the view shows from left to right is in it. */
export function pictureAngle(halfAngle: number, view: { width: number; height: number }, picture: { width: number; height: number }) {
  const narrower = view.width / view.height / (picture.width / picture.height);
  return Math.atan(Math.tan(halfAngle) * Math.max(1, narrower));
}

/** Copy a PNG that is still being made: asked for right away, while the click counts as the user's. */
export function copyPng(png: Promise<Blob>): Promise<void> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") return Promise.reject(new Error("This browser can't copy images. Save the image instead."));
  return navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

const BACKGROUNDS: Record<Background, BoardRenderOptions["background"]> = { transparent: "transparent", white: [1, 1, 1], black: [0, 0, 0], gradient: "gradient" };

export class RenderDialog {
  private readonly shell: DialogShell;
  private readonly settings = load();
  private readonly canvas = document.createElement("canvas");
  private readonly frame = document.createElement("div");
  private readonly bar = document.createElement("div");
  private readonly status = document.createElement("div");
  private readonly copy = document.createElement("button");
  private readonly format: Segmented<Format>;
  private readonly background: Segmented<Background>;
  private readonly width: Entry;
  private readonly height: Entry;
  private readonly custom: HTMLElement;
  private readonly noJpeg = Object.assign(document.createElement("div"), { className: "dlg-note", textContent: "A JPEG file can't be transparent. Choose another background to save one." });

  private subject: RenderSubject | null = null;
  private models: Promise<Map<string, ArrayBuffer>> | null = null;
  /** Ends the render going on. */
  private running: AbortController | null = null;
  /** The picture at its own size, kept until a setting changes: Copy, then Save, makes it once. */
  private picture: { canvas: Promise<HTMLCanvasElement | null>; stop: AbortController } | null = null;

  constructor(
    private readonly client: CoreClient,
    private readonly library: Models,
    private readonly say: (text: string) => void,
  ) {
    const s = this.settings;
    this.shell = new DialogShell("render-image", "Render Image", "Save Image", () => this.save(), "render-image");
    this.shell.dialog.classList.add("render-dialog");
    this.shell.dialog.addEventListener("close", () => this.stop());

    this.canvas.setAttribute("role", "img");
    this.canvas.setAttribute("aria-label", "Preview of the image");
    this.frame.className = "render-frame";
    this.frame.append(this.canvas);
    this.bar.className = "dlg-progress";
    this.bar.setAttribute("role", "progressbar");
    this.bar.setAttribute("aria-label", "Rendering");
    this.status.className = "dlg-note render-status";
    this.status.setAttribute("role", "status");
    const preview = document.createElement("div");
    preview.className = "render-preview";
    preview.append(this.frame, this.bar, this.status);

    const size = new Segmented<Size>(
      "Size",
      [
        ["view", "Current"],
        ["fhd", "1080p"],
        ["uhd", "4K"],
        ["custom", "Custom"],
      ],
      s.size,
      (v) => {
        // (Custom starts from the size there was)
        if (v === "custom") {
          const now = this.size();
          this.width.setValue((s.width = now.width));
          this.height.setValue((s.height = now.height));
        }
        this.change({ size: v });
      },
    );
    this.width = new Entry("Width", "count", s.width, { unit: "px" });
    this.height = new Entry("Height", "count", s.height, { unit: "px" });
    this.custom = row(this.width.el, this.height.el);
    this.custom.classList.add("render-custom");
    for (const e of [this.width, this.height]) e.input.addEventListener("change", () => this.sized());

    this.background = new Segmented<Background>(
      "Background",
      [
        ["transparent", "Transparent"],
        ["white", "White"],
        ["black", "Black"],
        ["gradient", "Gradient"],
      ],
      s.background,
      (background) => this.change({ background }),
    );
    this.format = new Segmented<Format>(
      "File format",
      [
        ["png", "PNG"],
        ["jpeg", "JPEG"],
      ],
      s.format,
      // (the picture is the same: only its file isn't)
      (format) => {
        this.settings.format = format;
        this.keep();
      },
    );
    const on = (label: string, name: "shadows" | "reflections" | "textures" | "floor") => new Switch(label, s[name], (v) => this.change({ [name]: v })).el;

    const options = document.createElement("div");
    options.className = "dlg-stack";
    options.append(
      fieldset("Size", size.el, this.custom),
      fieldset("Background", this.background.el),
      fieldset("Look", on("Shadows", "shadows"), on("Reflections", "reflections"), on("Surface texture", "textures"), on("Floor under the board", "floor")),
      fieldset("File format", this.format.el, this.noJpeg),
    );
    const columns = document.createElement("div");
    columns.className = "render-columns";
    columns.append(preview, options);
    this.shell.body.append(columns);

    this.copy.type = "button";
    this.copy.append(icon("copy"), "Copy Image");
    this.copy.addEventListener("click", () => void this.copyImage());
    this.shell.ok.before(this.copy);
  }

  open(subject: RenderSubject) {
    this.subject = subject;
    this.models = packModels(subject.footprints, this.library);
    this.models.catch(() => undefined);
    this.shell.open();
    this.changed();
  }

  /** The picture's size in pixels. */
  private size() {
    const s = this.settings;
    if (s.size === "fhd") return { width: 1920, height: 1080 };
    if (s.size === "uhd") return { width: 3840, height: 2160 };
    if (s.size === "custom") return { width: s.width, height: s.height };
    return this.subject!.size;
  }

  private sized() {
    const width = this.width.value();
    const height = this.height.value();
    const bad = (v: number | null) => v === null || v < MIN_SIDE || v > MAX_SIDE;
    this.width.input.toggleAttribute("aria-invalid", bad(width));
    this.height.input.toggleAttribute("aria-invalid", bad(height));
    if (bad(width) || bad(height)) this.shell.error.textContent = `Enter a width and height from ${MIN_SIDE} to ${MAX_SIDE}\u00a0px.`;
    else if (width! * height! > MAX_PIXELS) this.shell.error.textContent = `That's ${(Math.ceil((width! * height!) / 1e5) / 10).toFixed(1)}\u00a0megapixels. An image can have up to ${MAX_PIXELS / 1e6}\u00a0megapixels.`;
    else return this.change({ width: width!, height: height! });
    this.stop();
    this.enable(false);
  }

  private keep() {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.settings));
    } catch {
      // (kept for this page only)
    }
  }

  private change(change: Partial<Settings>) {
    Object.assign(this.settings, change);
    this.keep();
    this.changed();
  }

  private enable(on: boolean) {
    this.copy.disabled = !on;
    this.shell.ok.disabled = !on;
  }

  /** Shows the settings, and a preview with them. */
  private changed() {
    const s = this.settings;
    this.stop();
    this.enable(true);
    this.shell.error.textContent = "";
    this.custom.hidden = s.size !== "custom";
    // A JPEG has no transparency
    if (s.background === "transparent") s.format = "png";
    this.format.set(s.format);
    this.format.disable("jpeg", s.background === "transparent");
    this.noJpeg.hidden = s.background !== "transparent";
    this.frame.classList.toggle("is-clear", s.background === "transparent");
    void this.preview();
  }

  private stop() {
    this.running?.abort();
    this.running = null;
    this.picture?.stop.abort();
    this.picture = null;
    this.progress(null);
  }

  private options(width: number, height: number, antialias: boolean): BoardRenderOptions {
    const { camera, halfAngle, size, shown, clipSilk } = this.subject!;
    const { projection, direction, target, distance } = camera;
    const { board, mask, silk, paste, tht, smd, other, dnp, notInPos } = shown;
    const { background, shadows, reflections, textures, floor } = this.settings;
    return {
      width,
      height,
      camera: { projection, direction: { azimuth: direction.azimuth, polar: direction.polar }, target: [...target], distance },
      halfAngle: pictureAngle(halfAngle, size, { width, height }),
      shown: { board, mask, silk, paste, tht, smd, other, dnp, notInPos },
      clipSilk,
      antialias,
      background: BACKGROUNDS[background],
      shadows,
      reflections,
      textures,
      floor,
    };
  }

  private progress(share: number | null, text = "") {
    this.bar.classList.toggle("is-on", share !== null);
    this.bar.setAttribute("aria-valuenow", String(Math.round((share ?? 0) * 100)));
    this.bar.style.setProperty("--done", String(share ?? 1));
    this.status.textContent = text || this.sizeText();
  }

  private sizeText() {
    if (!this.subject) return "";
    const { width, height } = this.size();
    return `${width} × ${height} pixels`;
  }

  private draw(image: BoardRenderImage) {
    this.canvas.width = image.width;
    this.canvas.height = image.height;
    this.canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(image.data.buffer), image.width, image.height), 0, 0);
  }

  private async preview() {
    const { width, height } = this.size();
    const share = Math.min(1, PREVIEW / Math.max(width, height));
    const w = Math.max(MIN_SIDE, Math.round(width * share));
    const h = Math.max(MIN_SIDE, Math.round(height * share));
    this.frame.style.setProperty("--aspect", String(width / height));
    const run = (this.running = new AbortController());
    const text = `Rendering a preview of ${this.sizeText()}…`;
    this.progress(0, text);
    try {
      const models = await this.models!;
      if (run.signal.aborted) return;
      const image = await renderBoard(this.client, this.options(w, h, false), models, run.signal, {
        across: PREVIEW,
        onProgress: (p, soFar) => {
          this.progress(p, text);
          if (soFar) this.draw(soFar);
        },
      });
      if (!image) return;
      this.draw(image);
      this.progress(null);
    } catch (e) {
      if (!run.signal.aborted) this.failed(e);
    }
  }

  private failed(e: unknown) {
    this.progress(null);
    this.shell.error.textContent = `The image couldn't be rendered: ${(e as Error).message.replace(/^sharedcopper\.[\w.]+: (?:Error: )?/, "").split("\n")[0]}`;
    console.error("Render Image:", e);
  }

  /** The picture at its own size: made now, or the one there is. Null when it was stopped. */
  private full(): Promise<HTMLCanvasElement | null> {
    if (this.picture) return this.picture.canvas;
    this.running?.abort();
    this.shell.error.textContent = "";
    const stop = new AbortController();
    this.enable(false);
    const make = async () => {
      const { width, height } = this.size();
      const text = `Rendering ${width} × ${height} pixels…`;
      this.progress(0, text);
      // (Twice as large, and scaled down: thin silkscreen lines stay whole, which KiCad's smoothing breaks up, and it takes
      // less time than both would)
      const scale = width * height * 4 <= MAX_PIXELS && Math.max(width, height) * 2 <= MAX_SIDE ? 2 : 1;
      const image = await renderBoard(this.client, this.options(width * scale, height * scale, scale === 1), await this.models!, stop.signal, {
        across: PREVIEW,
        onProgress: (p, soFar) => {
          this.progress(p, text);
          if (soFar) this.draw(soFar);
        },
      });
      if (!image || stop.signal.aborted) return null;
      this.draw(image);
      this.progress(null);
      const canvas = Object.assign(document.createElement("canvas"), { width, height });
      const to = canvas.getContext("2d")!;
      to.imageSmoothingQuality = "high";
      to.drawImage(this.canvas, 0, 0, width, height);
      return canvas;
    };
    const canvas = make().catch((e: unknown) => {
      if (!stop.signal.aborted) {
        this.picture = null;
        this.failed(e);
      }
      return null;
    });
    // (Stopped by another setting, or by closing: those say themselves what can be done)
    void canvas.then(() => stop.signal.aborted || this.enable(true));
    this.picture = { canvas, stop };
    return canvas;
  }

  private async encoded(format: Format): Promise<Blob | null> {
    const canvas = await this.full();
    if (!canvas) return null;
    return new Promise((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new Error("The browser couldn't write the image. Try a smaller size."))), `image/${format}`, 0.95));
  }

  private async save(): Promise<boolean> {
    const { format } = this.settings;
    const blob = await this.encoded(format);
    if (!blob) return false;
    const name = `${this.subject!.name}.${format === "jpeg" ? "jpg" : "png"}`;
    saveBlob(blob, name);
    this.say(`Saved ${name}`);
    return true;
  }

  private async copyImage() {
    this.shell.error.textContent = "";
    // (The clipboard takes PNGs only)
    const png = this.encoded("png").then((b) => {
      if (!b) throw new Error("stopped");
      return b;
    });
    png.catch(() => undefined);
    try {
      await copyPng(png);
      if (!this.shell.dialog.open) return;
      this.status.textContent = "Copied";
    } catch (e) {
      const made = await png.catch(() => null);
      // (It was made, but the page wasn't in front when it was ready, or may not use the clipboard)
      if (made) this.shell.error.textContent = "The image is ready, but the browser blocked copying it. Click Copy Image again, or click Save Image.";
      else if (e instanceof Error && !this.picture && this.shell.dialog.open && !this.shell.error.textContent) console.error("Render Image:", e);
    }
  }

  /** For tests: is a render going on? */
  get busy() {
    return this.bar.classList.contains("is-on");
  }
}
