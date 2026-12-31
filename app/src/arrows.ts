// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The arrow keys over a drawing, in every editor: they move the selection by one step of the grid (ten with Shift), as one
// change however often they are pressed; while a tool is in use or something follows the pointer, they step the pointer
// instead (as KiCad's do) and Enter clicks there; otherwise they pan.

import type { BoardView } from "./view";

type Point = { x: number; y: number };

/** An editor's selection, picked up and dropped by the arrow keys. */
export interface Nudged {
  /** Pick it up at @a at. False: there is nothing that moves. */
  take(at: Point): Promise<boolean>;
  /** Where it is held is at @a at now, exactly (no snapping). */
  to(at: Point): void;
  drop(): Promise<unknown>;
  /** Put it back. */
  cancel(): Promise<unknown>;
}

export interface ArrowDeps {
  view: BoardView;
  /** The steps, in nm. */
  grid(): readonly [number, number];
  /** What the arrows do now. */
  mode(): "nudge" | "pointer" | "pan";
  selection: Nudged;
}

interface Held {
  at: Point;
  taken: Promise<boolean>;
  /** It is picked up. */
  ok: boolean;
  /** It is being dropped. */
  done: Promise<void> | null;
}

const DIRECTIONS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta"]);
/** The selection is dropped this long (ms) after the last arrow key. */
const REST = 600;
/** The view moves by this many CSS pixels. */
const PAN = 80;
const TEXT = "input, textarea, [contenteditable]";
/** What has arrow keys (or an Enter) of its own. */
const OWN = `${TEXT}, select, dialog, .popup-menu, .plugin-panel, ${["toolbar", "radiogroup", "tree", "listbox", "grid", "tablist", "slider", "separator"].map((r) => `[role=${r}]`).join(", ")}`;
const within = (e: Event, what: string) => !!(e.target as Element | null)?.closest?.(what);

export class ArrowKeys {
  private held: Held | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private leaving: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly deps: ArrowDeps) {
    // Whatever comes next finds the selection dropped
    window.addEventListener("keydown", (e) => this.before(e), true);
    window.addEventListener("pointerdown", () => void this.drop(), true);
    window.addEventListener("blur", () => void this.drop());
    window.addEventListener("keyup", () => this.settle());
  }

  /** The keyboard's pointer goes with the tool (which may take a moment to end). */
  private settle() {
    clearTimeout(this.leaving);
    const { mode, view } = this.deps;
    if (view.hasKeyPointer) this.leaving = setTimeout(() => (mode() === "pointer" ? this.settle() : view.leaveKeyPointer()), 200);
  }

  /** The arrow keys hold the selection. */
  get holding() {
    return !!this.held;
  }

  /** A key while the editor's drawing has the keyboard; true: taken. */
  key(e: KeyboardEvent): boolean {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || within(e, OWN)) return false;
    const { view } = this.deps;
    const mode = this.held ? "nudge" : this.deps.mode();
    if (e.key === "Enter") {
      if (mode !== "pointer" || e.shiftKey || within(e, "button, a")) return false;
      view.clickPointer();
      return true;
    }
    const direction = DIRECTIONS[e.key];
    if (!direction) return false;
    const [right, down] = direction;
    if (mode === "pan") {
      const by = PAN * (e.shiftKey ? 4 : 1);
      view.pan(-right * by, -down * by);
      return true;
    }
    const [x, y] = this.deps.grid();
    const by = e.shiftKey ? 10 : 1;
    // (Seen from the back, right is where x gets smaller)
    const step = { x: right * x * by * (view.mirrored ? -1 : 1), y: down * y * by };
    if (mode === "pointer") {
      // (The keyboard is the drawing's now: Enter isn't for the button that was clicked last)
      if (within(e, "button, a")) (e.target as HTMLElement).blur();
      view.stepPointer(step.x, step.y);
    } else this.nudge(step);
    return true;
  }

  private nudge(step: Point) {
    const { selection } = this.deps;
    const last = this.held;
    // (Being dropped: this goes with the next change)
    if (last?.done) return void last.done.then(() => (this.held || this.deps.mode() === "nudge") && this.nudge(step));
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.drop(), REST);
    if (last) {
      last.at = { x: last.at.x + step.x, y: last.at.y + step.y };
      if (last.ok) selection.to(last.at);
      return;
    }
    const held: Held = { at: step, taken: selection.take({ x: 0, y: 0 }), ok: false, done: null };
    this.held = held;
    void held.taken.then((ok) => {
      if (!ok) this.held = null;
      else {
        held.ok = true;
        selection.to(held.at);
      }
    });
  }

  /** Drop what the arrow keys hold. */
  drop(): Promise<void> {
    return this.end(() => this.deps.selection.drop());
  }

  private end(how: () => Promise<unknown>): Promise<void> {
    const { held } = this;
    if (!held) return Promise.resolve();
    clearTimeout(this.timer);
    held.done ??= held.taken.then(async (ok) => {
      if (ok) await how();
      this.held = null;
    });
    return held.done;
  }

  /** Another key while the selection is held: Esc puts it back, and any other comes again once it's dropped. */
  private before(e: KeyboardEvent) {
    if (!this.held || e.key in DIRECTIONS || MODIFIERS.has(e.key)) return;
    if (e.key === "Escape") void this.end(() => this.deps.selection.cancel());
    else {
      const dropped = this.drop();
      // (The browser's own paste follows Ctrl+V, and what is typed goes where it was typed)
      if (within(e, TEXT) || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v")) return;
      const { target, key, code, ctrlKey, metaKey, altKey, shiftKey } = e;
      void dropped.then(() => target?.dispatchEvent(new KeyboardEvent("keydown", { key, code, ctrlKey, metaKey, altKey, shiftKey, bubbles: true, cancelable: true })));
    }
    e.preventDefault();
    e.stopImmediatePropagation();
  }
}
