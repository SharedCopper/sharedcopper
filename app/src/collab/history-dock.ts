// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The dock's History section (index.html #history-panel) holds the board's history or the schematic's
// (history-panel.ts): that of the canvas on screen. Side by side, a switch under its heading says which one it is.

import type { Views } from "../views";
import { Segmented } from "./controls";
import type { HistoryPanel } from "./history-panel";

export type HistoryOf = "board" | "sch";

export class HistoryDock {
  private readonly section = document.getElementById("history-panel")!;
  private readonly boardBody = document.getElementById("history-body")!;
  private readonly bodies = new Map<HistoryOf, HTMLElement>();
  /** The page's histories. */
  readonly panels = new Map<HistoryOf, HistoryPanel>();
  private readonly choice: Segmented<HistoryOf>;
  /** Side by side: the one that was shown before, or chosen since, with the switch or by an operation. */
  private chosen: HistoryOf = "board";
  private unfold: (keep: boolean) => void = () => undefined;
  /** The section has been open: what comes into it loads. */
  private opened = false;

  constructor(
    private readonly views: Views,
    /** The page that makes a copy of the project as it was at a version of one of its documents (null: not for this person). */
    readonly copyUrl: (of: HistoryOf, seq: number) => string | null,
  ) {
    this.choice = new Segmented<HistoryOf>(
      "History of",
      [
        ["board", "Board"],
        ["sch", "Schematic"],
      ],
      "board",
      (of) => this.show(of),
    );
    this.choice.el.classList.add("history-of");
    this.choice.el.hidden = true;
    this.section.querySelector(".dock-head")!.after(this.choice.el);
    views.onChange(() => this.sync());
  }

  /** Where the list of @a of goes. */
  body(of: HistoryOf) {
    if (of === "board") return this.boardBody;
    const body = this.boardBody.cloneNode(false) as HTMLElement;
    body.id = "sch-history-body";
    this.boardBody.after(body);
    return body;
  }

  /** The page has the history of @a of, in @a body. */
  add(of: HistoryOf, body: HTMLElement, panel: HistoryPanel) {
    this.bodies.set(of, body);
    this.panels.set(of, panel);
    if (this.panels.size === 1) this.chosen = of;
    this.section.hidden = false;
    this.sync();
  }

  /** How the section opens (the page's collapsible panels). @a unfold's `keep`: the user wants it open next time too. */
  opensWith(unfold: (keep: boolean) => void) {
    this.unfold = unfold;
  }

  /** The section was opened. */
  load() {
    this.opened = true;
    void this.panels.get(this.shown)?.open();
  }

  /** Open the section, on the history of @a of. */
  reveal(of: HistoryOf, keep = true) {
    this.chosen = of;
    this.unfold(keep);
    this.opened = true;
    this.sync();
  }

  private show(of: HistoryOf) {
    this.chosen = of;
    this.sync();
  }

  private onCanvas(of: HistoryOf) {
    if (!this.panels.has(of)) return false;
    // (The 3D view is the board's)
    return this.views.shows(of) || (of === "board" && this.views.shows("3d"));
  }

  /** The one the section holds now. */
  get shown(): HistoryOf {
    const other = this.chosen === "board" ? "sch" : "board";
    return this.onCanvas(this.chosen) || !this.onCanvas(other) ? this.chosen : other;
  }

  private sync() {
    const { shown } = this;
    const both = this.onCanvas("board") && this.onCanvas("sch");
    // (Another canvas beside this one: the section stays as it is)
    if (!both) this.chosen = shown;
    this.choice.el.hidden = !both;
    this.choice.set(shown);
    this.boardBody.hidden = shown !== "board";
    for (const [of, body] of this.bodies) body.hidden = of !== shown;
    if (this.opened) this.load();
  }
}
