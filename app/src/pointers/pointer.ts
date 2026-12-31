// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The pointer over an editor's canvas shows what the active tool does there (when.ts), as the system's own pointer:
// the CSS `cursor` property takes the drawn image, so there is never a second pointer to chase the first one. Where
// that can't be relied on, the setting isn't offered and the system's pointers stay.

import { modsAfterKey, modsOf } from "../collab/tools";
import type { ThemeController } from "../theme";
import { Crosshair } from "./crosshair";
import { hotspot, POINTER_SCALES, systemPointer, type PointerName } from "./art";
import type { Shown } from "./when";

type Images = (typeof import("virtual:tool-pointers"))["default"];

/**
 * Can this browser show drawn pointers? Not without a mouse or trackpad, not on an iPhone or iPad, whose Safari (every
 * browser's engine there) has no hotspots, and not in WebKit on Linux, which misplaces them on a high-density screen.
 */
export function toolPointersOffered(): boolean {
  const ua = navigator.userAgent;
  if (/iPhone|iPad/.test(ua) || (/^Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1)) return false;
  if (/Linux/.test(ua) && /AppleWebKit/.test(ua) && !/Chrom/.test(ua)) return false;
  return matchMedia("(any-pointer: fine)").matches && CSS.supports("cursor", 'image-set(url("a.png") 1x, url("b.png") 2x) 1 1, crosshair');
}

let loading: Promise<Images> | null = null;
/** The images, held so that they stay decoded. */
let held: HTMLImageElement[] = [];

/** The images, decoded: Firefox shows a pointer it has yet to decode only once the mouse moves. */
function load(): Promise<Images> {
  loading ??= import("virtual:tool-pointers").then(async ({ default: images }) => {
    held = Object.values(images)
      .flatMap((theme) => Object.values(theme).flat())
      .map((src) => Object.assign(new Image(), { src }));
    await Promise.all(held.map((i) => i.decode()));
    return images;
  });
  return loading;
}

/** One canvas's pointer. Call refresh() after anything its state is read from changes. */
export class ToolPointer {
  /** What the host shows (tests read it); null: the system's pointers. */
  shown: Shown | null = null;
  /** With each refresh(): something that shows the same state (touch-bar.ts). */
  onRefresh: (() => void) | null = null;
  private images: Images | null = null;
  private mods = 0;
  private css = "";

  constructor(
    /** The canvas's host. */
    private readonly host: HTMLElement,
    private readonly themes: ThemeController,
    private readonly editor: "pcb" | "schematic",
    private readonly state: (mods: number) => Shown,
    /** With tool pointers off: the system pointer to show, or "" for the canvas's own. */
    private readonly system: () => string = () => "",
  ) {
    // Capturing: the pointer follows the keys, whatever then handles them
    const keys = (e: KeyboardEvent) => this.setMods(modsAfterKey(e));
    window.addEventListener("keydown", keys, true);
    window.addEventListener("keyup", keys, true);
    window.addEventListener("blur", () => this.setMods(0));
    host.addEventListener("pointermove", (e) => this.setMods(modsOf(e)));
    themes.subscribe(() => this.apply());
    new Crosshair(host, themes, editor);
    this.apply();
  }

  refresh() {
    this.onRefresh?.();
    const images = this.themes.current.toolPointers ? this.images : null;
    this.shown = images && this.state(this.mods);
    const css = !images || !this.shown ? this.system() : this.shown === "grabbing" ? "grabbing" : this.drawn(images, this.shown);
    if (css === this.css) return;
    this.css = css;
    if (css) this.host.style.setProperty("--tool-pointer", css);
    else this.host.style.removeProperty("--tool-pointer");
  }

  private setMods(mods: number) {
    this.mods = mods;
    this.refresh();
  }

  /** The preference or a theme changed. */
  private apply() {
    if (this.themes.current.toolPointers && !this.images && toolPointersOffered())
      void load().then((images) => {
        this.images = images;
        this.refresh();
      });
    this.refresh();
  }

  private drawn(images: Images, name: PointerName) {
    const { x, y } = hotspot(name);
    const set = images[this.themes.resolved[this.editor]][name].map((url, i) => `url("${url}") ${POINTER_SCALES[i]}x`);
    return `image-set(${set.join(", ")}) ${x} ${y}, ${systemPointer(name)}`;
  }
}
