// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Pinned libraries: a library in use all the time is kept at the top of the choosers and the library browser. A pin is
// the user's own (their pinned.json: libraries.ts). A project's file may pin libraries too, as KiCad writes it: those are
// pinned for everyone, and stay so here.

import { icon } from "../icons";
import type { PinnedBy } from "../libraries";
import { attachTooltip } from "../tooltip";

/** Marks a pinned library, or a part of one, in a list. */
export function pinnedMark() {
  const mark = Object.assign(document.createElement("span"), { className: "pinned-mark" });
  mark.setAttribute("role", "img");
  mark.setAttribute("aria-label", "Pinned");
  mark.append(icon("pinned"));
  return mark;
}

/** What the button needs of a list of libraries (LibraryList). */
interface Pins {
  readonly canPin: boolean;
  pinnedBy(nickname: string): PinnedBy | null;
  pin(nickname: string, on: boolean): Promise<void>;
}

/** The choosers' button that pins the library of the part picked. */
export class PinButton {
  readonly el = document.createElement("button");
  private readonly text = document.createElement("span");
  private readonly tip: HTMLElement;
  private lib: string | null = null;
  private busy = false;

  /** @a parts: what the libraries hold ("symbol"). @a onPinned: the lists are in another order now. */
  constructor(
    private readonly pins: Pins,
    private readonly parts: string,
    host: HTMLElement,
    private readonly onPinned: () => void,
    private readonly onError: (message: string) => void,
  ) {
    this.el.type = "button";
    this.el.className = "pin-library";
    this.el.hidden = true;
    this.el.append(icon("pinned"), this.text);
    this.el.addEventListener("click", () => void this.toggle());
    this.tip = attachTooltip(this.el, "", host, "above");
  }

  /** The library of the part picked, or null. */
  show(lib: string | null) {
    this.lib = lib;
    const by = lib === null ? null : this.pins.pinnedBy(lib);
    this.el.hidden = lib === null || (!this.pins.canPin && by !== "project");
    if (lib === null) return;
    this.text.textContent = by === "project" ? "Pinned by Project" : by ? "Unpin Library" : "Pin Library";
    this.el.classList.toggle("on", !!by);
    this.el.setAttribute("aria-label", by === "project" ? `${lib}: pinned by project` : `${by ? "Unpin" : "Pin"} library ${lib}`);
    this.el.setAttribute("aria-disabled", String(by === "project"));
    this.tip.textContent =
      by === "project"
        ? `The project file (.kicad_pro) pins ${lib} for everyone. Change it in desktop KiCad.`
        : by
          ? `${lib} is at the top of your ${this.parts} lists`
          : `Keep ${lib} at the top of your ${this.parts} lists in every project`;
  }

  private async toggle() {
    const { lib } = this;
    if (lib === null || this.busy || this.pins.pinnedBy(lib) === "project") return;
    this.busy = true;
    try {
      await this.pins.pin(lib, !this.pins.pinnedBy(lib));
      this.onPinned();
      this.show(this.lib);
    } catch (e) {
      this.onError((e as Error).message);
    } finally {
      this.busy = false;
    }
  }
}
