// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Per-user, per-board view state: what pcbnew keeps in a project's .kicad_prl (visible layers and
// objects, object opacities, inactive layer display, active layer, selection filter, ratsnest
// display and hidden nets) and what the page adds (renderer, collapsed panels, grid, the last viewport, the polar
// coordinates display). It is the viewer's own: it never goes over /collab and never changes what
// another user sees.
//
// It sits behind a small store interface. The one backend today keeps it in this browser
// (localStorage), keyed by the user's name and the board's id; there are no accounts yet. Once the
// server has authentication, a server-side per-user store replaces BrowserViewStateStore behind the
// same interface (and follows the user across browsers). A board uploaded again gets a new id, and
// starts from the defaults. Every storage access is guarded: without storage (a private window, a
// blocked site) the page works the same and simply does not remember.

import type { HighContrastMode, ObjectOpacity, RatsnestMode, Renderer, SelectionFilter } from "./protocol";

export interface ViewState {
  /** Board layers by KiCad's canonical name ("F.Cu"), object toggles by their name ("Tracks"). */
  layers?: Record<string, boolean>;
  opacity?: ObjectOpacity;
  highContrast?: HighContrastMode;
  ratsnestMode?: RatsnestMode;
  /** Nets left out of the ratsnest, by name (.kicad_prl's hidden_nets). */
  hiddenNets?: string[];
  /** The active (routing) layer, by canonical name. */
  activeLayer?: string;
  selectionFilter?: SelectionFilter;
  renderer?: Renderer;
  /** Collapsed panels by element id. */
  collapsed?: Record<string, boolean>;
  /** Grid size, nm. */
  grid?: number;
  /** The view's centre (nm) and zoom (nm per CSS pixel). */
  viewport?: { cx: number; cy: number; nmPerCssPixel: number };
  polar?: boolean;
  /** A project's schematic (kept under the project's key, "project:<id>"). */
  schematic?: SchematicView;
}

/** This user's view of a project's schematic. */
export interface SchematicView {
  /** What the page shows: the board, the schematic, or both side by side. */
  mode?: "board" | "sch" | "split";
  /** The sheet shown (its KIID path). */
  sheet?: string;
  /** Each sheet's last viewport: its centre (nm) and zoom (nm per CSS pixel). */
  viewports?: Record<string, { cx: number; cy: number; nmPerCssPixel: number }>;
}

/** Whose view of which board (or project: "project:<id>"). */
export interface ViewStateKey {
  user: string;
  board: string;
}

/** Where view state lives. Today the browser; with accounts, the server. */
export interface ViewStateStore {
  load(key: ViewStateKey): ViewState | null;
  save(key: ViewStateKey, state: ViewState): void;
}

const VERSION = 1;

/** View state in this browser's localStorage, one entry per user and board. */
export class BrowserViewStateStore implements ViewStateStore {
  private storageKey(key: ViewStateKey) {
    return `sharedcopper.view.v${VERSION}.${encodeURIComponent(key.user)}.${encodeURIComponent(key.board)}`;
  }

  load(key: ViewStateKey): ViewState | null {
    try {
      const text = localStorage.getItem(this.storageKey(key));
      if (!text) return null;
      const parsed = JSON.parse(text) as { version?: number; state?: ViewState };
      return parsed.version === VERSION && parsed.state && typeof parsed.state === "object" ? parsed.state : null;
    } catch {
      // No storage, or something unreadable in it: start from the defaults
      return null;
    }
  }

  save(key: ViewStateKey, state: ViewState) {
    try {
      localStorage.setItem(this.storageKey(key), JSON.stringify({ version: VERSION, state }));
    } catch {
      // No storage (private window, quota): not remembered
    }
  }
}

/**
 * The page's view state for one board: read once at start, then every change patched in and saved
 * shortly after (and when the page is hidden or left).
 */
export class ViewStateController {
  readonly state: ViewState;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly store: ViewStateStore,
    private readonly key: ViewStateKey,
  ) {
    this.state = store.load(key) ?? {};
    const flush = () => this.flush();
    addEventListener("pagehide", flush);
    addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flush();
    });
  }

  patch(change: Partial<ViewState>) {
    Object.assign(this.state, change);
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 300);
  }

  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.store.save(this.key, this.state);
  }
}
