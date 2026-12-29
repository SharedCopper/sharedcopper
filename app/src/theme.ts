// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Canvas light/dark theme preferences for the PCB and schematic editors:
//   - Traditional defaults: darkfield PCB ("dark"), brightfield schematic ("light").
//   - Alternate modes: brightfield PCB ("light"), darkfield schematic ("dark").
//   - System sync: either or both editors can follow prefers-color-scheme ("system"), with a
//     convenience "Sync both to system" switch.
//   - Tool pointers: whether the pointer over the canvases shows the active tool (pointers/pointer.ts).
//
// Persisted per account in the view-state store under PREFS_VIEW_KEY (/api/viewstate/prefs when
// signed in; localStorage when signed out) and mirrored in localStorage so the stage background
// matches immediately on page load and updates across open tabs.

import { currentAccount } from "./account";
import type { CanvasTheme } from "./protocol";
import { viewStateStore, type ViewStateKey } from "./viewstate";
import { PREFS_VIEW_KEY } from "./viewstate-keys";

export type { CanvasTheme };

/** Per-editor theme choice: explicit dark/light, or synchronized to the OS theme. */
export type CanvasThemeMode = CanvasTheme | "system";

export interface ThemePrefs {
  pcb: CanvasThemeMode;
  schematic: CanvasThemeMode;
  /** The pointer over a canvas shows the active tool; off: the system's pointers. */
  toolPointers: boolean;
}

export interface ResolvedThemes {
  pcb: CanvasTheme;
  schematic: CanvasTheme;
}

/** Traditional defaults: darkfield PCB, brightfield schematic. */
export const DEFAULT_THEME_PREFS: Readonly<ThemePrefs> = Object.freeze({
  pcb: "dark",
  schematic: "light",
  toolPointers: false,
});

/** Stage CSS background colors matching core-harness/src/color_themes.cpp. */
export const PCB_STAGE_BG: Record<CanvasTheme, string> = {
  dark: "#001023",
  light: "#f6f6f3",
};

export const SCH_STAGE_BG: Record<CanvasTheme, string> = {
  light: "#f5f4ef",
  dark: "#12161c",
};

const CACHE_KEY = "sharedcopper.themes.v1";

/** Validate a stored theme mode, falling back to @a fallback. */
export function normalizeThemeMode(value: unknown, fallback: CanvasThemeMode): CanvasThemeMode {
  return value === "dark" || value === "light" || value === "system" ? value : fallback;
}

/** Validate a stored ThemePrefs object, applying traditional defaults for missing/invalid fields. */
export function normalizeThemePrefs(raw: unknown): ThemePrefs {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    pcb: normalizeThemeMode(obj.pcb, DEFAULT_THEME_PREFS.pcb),
    schematic: normalizeThemeMode(obj.schematic, DEFAULT_THEME_PREFS.schematic),
    toolPointers: typeof obj.toolPointers === "boolean" ? obj.toolPointers : DEFAULT_THEME_PREFS.toolPointers,
  };
}

/** Resolve an editor's theme mode to a concrete canvas theme ("dark" or "light"). */
export function resolveCanvasTheme(mode: CanvasThemeMode, systemDark: boolean): CanvasTheme {
  return mode === "system" ? (systemDark ? "dark" : "light") : mode;
}

/** Resolve both editors' themes for a given system dark-mode state. */
export function resolveThemes(prefs: Pick<ThemePrefs, "pcb" | "schematic">, systemDark: boolean): ResolvedThemes {
  return {
    pcb: resolveCanvasTheme(prefs.pcb, systemDark),
    schematic: resolveCanvasTheme(prefs.schematic, systemDark),
  };
}

/** Whether both PCB and schematic are synchronized to the system theme. */
export function isSyncedToSystem(prefs: Pick<ThemePrefs, "pcb" | "schematic">): boolean {
  return prefs.pcb === "system" && prefs.schematic === "system";
}

/** Both editors' themes when toggling "Sync both to system" on or off. */
export function withSystemSync(sync: boolean): Pick<ThemePrefs, "pcb" | "schematic"> {
  return sync ? { pcb: "system", schematic: "system" } : { pcb: DEFAULT_THEME_PREFS.pcb, schematic: DEFAULT_THEME_PREFS.schematic };
}

export function sameThemePrefs(a: ThemePrefs, b: ThemePrefs): boolean {
  return a.pcb === b.pcb && a.schematic === b.schematic && a.toolPointers === b.toolPointers;
}

/** Current OS dark-mode preference. */
export function systemIsDark(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-color-scheme: dark)").matches;
}

/** Read cached theme preferences synchronously (for zero-flash startup); never throws. */
export function readCachedThemePrefs(): ThemePrefs {
  try {
    const text = localStorage.getItem(CACHE_KEY);
    if (!text) return { ...DEFAULT_THEME_PREFS };
    return normalizeThemePrefs(JSON.parse(text));
  } catch {
    return { ...DEFAULT_THEME_PREFS };
  }
}

function writeCachedThemePrefs(prefs: ThemePrefs) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(prefs));
  } catch {
    // Storage blocked (private window, quota): live session still works
  }
}

async function prefsKey(): Promise<ViewStateKey> {
  return { user: (await currentAccount())?.id ?? "", board: PREFS_VIEW_KEY };
}

/** Load the user's saved theme preferences (account view-state store, falling back to local cache). */
export async function loadThemePrefs(): Promise<ThemePrefs> {
  try {
    const store = await viewStateStore();
    const state = await store.load(await prefsKey());
    if (state?.themes) {
      const prefs = normalizeThemePrefs(state.themes);
      writeCachedThemePrefs(prefs);
      return prefs;
    }
  } catch {
    // Fall back to local cache or defaults
  }
  return readCachedThemePrefs();
}

/** Save the user's theme preferences to both local cache and the account view-state store. */
export async function saveThemePrefs(prefs: ThemePrefs): Promise<void> {
  const clean = normalizeThemePrefs(prefs);
  writeCachedThemePrefs(clean);
  try {
    const store = await viewStateStore();
    const key = await prefsKey();
    const state = (await store.load(key)) ?? {};
    state.themes = clean;
    store.save(key, state);
  } catch {
    // Storage blocked or offline: local cache / live session already updated
  }
}

export type ThemeListener = (resolved: ResolvedThemes, prefs: ThemePrefs) => void;

/**
 * Live editor theme controller: starts synchronously from the local cache, hydrates from the
 * account store once ready, watches OS prefers-color-scheme changes and cross-tab storage updates,
 * and notifies subscribers whenever either editor's preference or resolved theme changes.
 */
export class ThemeController {
  private prefs: ThemePrefs;
  private dark: boolean;
  private readonly listeners = new Set<ThemeListener>();
  private readonly cleanup: () => void;

  constructor() {
    this.prefs = readCachedThemePrefs();
    this.dark = systemIsDark();

    const mql = typeof window !== "undefined" ? window.matchMedia?.("(prefers-color-scheme: dark)") : null;
    const onMedia = (e: MediaQueryListEvent) => {
      if (e.matches === this.dark) return;
      this.dark = e.matches;
      this.notify();
    };
    mql?.addEventListener?.("change", onMedia);

    const onStorage = (e: StorageEvent) => {
      if (e.key !== CACHE_KEY || !e.newValue) return;
      try {
        const next = normalizeThemePrefs(JSON.parse(e.newValue));
        if (sameThemePrefs(next, this.prefs)) return;
        this.prefs = next;
        this.notify();
      } catch {
        // ignore malformed cache
      }
    };
    if (typeof window !== "undefined") window.addEventListener("storage", onStorage);

    this.cleanup = () => {
      mql?.removeEventListener?.("change", onMedia);
      if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
    };
  }

  get current(): ThemePrefs {
    return { ...this.prefs };
  }

  get resolved(): ResolvedThemes {
    return resolveThemes(this.prefs, this.dark);
  }

  get syncedToSystem(): boolean {
    return isSyncedToSystem(this.prefs);
  }

  /** Hydrate from the account store (when signed in, follows the user across browsers). */
  async hydrate(): Promise<void> {
    const loaded = await loadThemePrefs();
    if (sameThemePrefs(loaded, this.prefs)) return;
    this.prefs = loaded;
    this.notify();
  }

  async set(change: Partial<ThemePrefs>): Promise<void> {
    const next = normalizeThemePrefs({ ...this.prefs, ...change });
    if (sameThemePrefs(next, this.prefs)) return;
    this.prefs = next;
    this.notify();
    await saveThemePrefs(next);
  }

  async setSyncToSystem(sync: boolean): Promise<void> {
    await this.set(withSystemSync(sync));
  }

  subscribe(fn: ThemeListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  dispose() {
    this.cleanup();
    this.listeners.clear();
  }

  private notify() {
    const r = this.resolved;
    const p = this.current;
    for (const fn of this.listeners) fn(r, p);
  }
}
