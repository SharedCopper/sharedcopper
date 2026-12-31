// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Per-user, per-board view state: what pcbnew keeps in a project's .kicad_prl (visible layers and
// objects, object opacities, inactive layer display, active layer, selection filter, ratsnest
// display and hidden nets) and what the page adds (renderer, collapsed panels, grid, the last viewport, the polar
// coordinates display). It is the viewer's own: it never goes over /collab and never changes what
// another user sees.
//
// It sits behind a small store interface (viewStateStore() picks one). Signed in, ServerViewStateStore keeps it
// on the server per account (GET/PUT /api/viewstate/<key>: it follows the user across browsers). Signed out (a
// public repo's visitor, or a server without accounts: the --doc documents), BrowserViewStateStore keeps it in
// this browser (localStorage), keyed by the typed name and the board's id; every storage access there is
// guarded: without storage (a private window, a blocked site) the page works the same and simply does not
// remember. A board uploaded again gets a new id, and starts from the defaults.

import { currentAccount } from "./account";
import type { CopperLabels, GridOverrides, GridStyle, HighContrastMode, LibraryPartKind, NetColorMode, ObjectOpacity, Outlines, RatsnestMode, Renderer, SelectionFilter } from "./protocol";
import type { KeyChanges } from "./keys/keys";
import type { PersonalKind } from "./thumbnail-kinds";
import type { OwnTheme, ThemePrefs } from "./theme";
import type { View3DState } from "./view3d/pane";
import type { Beside, ViewMode } from "./views";

export interface ViewState {
  /** Board layers by KiCad's canonical name ("F.Cu"), object toggles by their name ("Tracks"). */
  layers?: Record<string, boolean>;
  /** Seen from the back (.kicad_prl's flip_board_view). */
  flipped?: boolean;
  /** What is drawn as outlines, and whether zones show their fills. */
  outlines?: Outlines;
  /** What is written on the copper. */
  labels?: CopperLabels;
  zoneFills?: boolean;
  opacity?: ObjectOpacity;
  highContrast?: HighContrastMode;
  ratsnestMode?: RatsnestMode;
  /** Nets left out of the ratsnest, by name (.kicad_prl's hidden_nets). */
  hiddenNets?: string[];
  /** Net classes hidden in the ratsnest (.kicad_prl's hidden_netclasses). */
  hiddenNetclasses?: string[];
  /** pcbnew's Net colors (.kicad_prl's net_color_mode). */
  netColorMode?: NetColorMode;
  /** The active (routing) layer, by canonical name. */
  activeLayer?: string;
  /** The current layer pair (pcbnew's Set Layer Pair), by canonical name. */
  layerPair?: [string, string];
  selectionFilter?: SelectionFilter;
  renderer?: Renderer;
  /** Collapsed panels by element id. */
  collapsed?: Record<string, boolean>;
  /** Grid size, nm: across and down where they differ. */
  grid?: number | [number, number];
  /** Grids of their own for kinds of items, and whether they are in use. */
  itemGrids?: { on: boolean; grids: GridOverrides };
  /** How the board's grid shows. */
  gridStyle?: GridStyle;
  /** The view's centre (nm) and zoom (nm per CSS pixel). */
  viewport?: { cx: number; cy: number; nmPerCssPixel: number };
  polar?: boolean;
  /** pcbnew's Always Show Geometric Constraints (off), and Automatic Constraints while drawing (on). */
  constraints?: { always: boolean; auto: boolean };
  /** The board in 3D, and (a board alone) whether it is what the page shows. */
  view3d?: View3DState & { mode?: ViewMode };
  /** A project's schematic (kept under the project's key, "project:<id>"). */
  schematic?: SchematicView;
  /** What every list's project thumbnails show for this viewer (kept under LISTS_VIEW_KEY); none: each project's
   *  own choice. */
  thumbnail?: PersonalKind;
  /** The viewer's PCB and schematic light/dark theme preferences (kept under PREFS_VIEW_KEY). */
  themes?: ThemePrefs;
  /** The viewer's color themes (kept under THEMES_VIEW_KEY). */
  colorThemes?: OwnTheme[];
  /** The keys the viewer changed (kept under KEYS_VIEW_KEY). */
  keys?: KeyChanges;
  /** The viewer's own presets for libraries' fields tables, by what the library holds (TABLES_VIEW_KEY). */
  fieldsPresets?: Partial<Record<LibraryPartKind, unknown>>;
}

/** This user's view of a project's schematic. */
export interface SchematicView {
  /** What the page shows: the board, the schematic, the board in 3D, or two side by side. */
  mode?: ViewMode;
  /** What is beside the board in Split. */
  beside?: Beside;
  /** The sheet shown (its KIID path). */
  sheet?: string;
  /** The grid for shapes and images, mils. */
  grid?: number;
  /** Each sheet's last viewport: its centre (nm) and zoom (nm per CSS pixel). */
  viewports?: Record<string, { cx: number; cy: number; nmPerCssPixel: number }>;
}

/** Whose view of which board (or project: "project:<id>"). */
export interface ViewStateKey {
  user: string;
  board: string;
}

/** Where view state lives: the server (signed in) or this browser. */
export interface ViewStateStore {
  load(key: ViewStateKey): Promise<ViewState | null>;
  /** (Called as the page is left too: it must not need the page to stay.) */
  save(key: ViewStateKey, state: ViewState): void;
}

/** The store for this page: the server's when signed in, this browser's otherwise. */
export async function viewStateStore(): Promise<ViewStateStore> {
  return (await currentAccount()) ? new ServerViewStateStore() : new BrowserViewStateStore();
}

/** The signed-in user's view state on the server, one entry per board or project (key.user is the account). */
export class ServerViewStateStore implements ViewStateStore {
  private url(key: ViewStateKey) {
    return `/api/viewstate/${encodeURIComponent(key.board)}`;
  }

  async load(key: ViewStateKey): Promise<ViewState | null> {
    const r = await fetch(this.url(key));
    if (!r.ok) throw new Error(`the server didn't give this page's view state (${r.status}): ${await r.text()}`);
    const { state } = (await r.json()) as { state: ViewState | null };
    return state && typeof state === "object" ? state : null;
  }

  save(key: ViewStateKey, state: ViewState) {
    // keepalive: the last save goes out as the page is left
    void fetch(this.url(key), { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ state }), keepalive: true })
      .then(async (r) => {
        if (!r.ok) console.error(`view state not saved (${r.status}): ${await r.text()}`);
      })
      .catch((e) => console.error("view state not saved:", e));
  }
}

const VERSION = 1;

/** View state in this browser's localStorage, one entry per user and board. */
export class BrowserViewStateStore implements ViewStateStore {
  private storageKey(key: ViewStateKey) {
    return `sharedcopper.view.v${VERSION}.${encodeURIComponent(key.user)}.${encodeURIComponent(key.board)}`;
  }

  async load(key: ViewStateKey): Promise<ViewState | null> {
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

  /** The controller of @a key's view state, read from @a store. */
  static async open(store: ViewStateStore, key: ViewStateKey) {
    return new ViewStateController(store, key, (await store.load(key)) ?? {});
  }

  private constructor(
    private readonly store: ViewStateStore,
    private readonly key: ViewStateKey,
    state: ViewState,
  ) {
    this.state = state;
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
