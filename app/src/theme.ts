// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Canvas light/dark theme preferences for the PCB and schematic editors:
//   - Traditional defaults: darkfield PCB ("dark"), brightfield schematic ("light").
//   - Alternate modes: brightfield PCB ("light"), darkfield schematic ("dark").
//   - System sync: either or both editors can follow prefers-color-scheme ("system"), with a
//     convenience "Sync both to system" switch.
//   - Color themes: KiCad's, from its catalog or a file (color-theme.ts, theme-dialog.ts). A canvas that has one is
//     light or dark by its background, for what the page draws over it.
//   - Tool pointers: whether the pointer over the canvases shows the active tool (pointers/pointer.ts).
//   - Crosshair: lines through the pointer, across the canvas (pointers/crosshair.ts).
//
// Persisted per account in the view-state store under PREFS_VIEW_KEY (/api/viewstate/prefs when
// signed in; localStorage when signed out) and mirrored in localStorage so the stage background
// matches immediately on page load and updates across open tabs. The color themes themselves are under their own key
// (THEMES_VIEW_KEY): the ones in use, and those from files.

import { currentAccount } from "./account";
import type { ColorTheme } from "./color-theme";
import type { CrosshairStyle } from "./pointers/crosshair";
import type { CanvasColors, CanvasTheme } from "./protocol";
import { viewStateStore, type ViewStateKey } from "./viewstate";
import { PREFS_VIEW_KEY, THEMES_VIEW_KEY } from "./viewstate-keys";

export type { CanvasTheme };

/** Per-editor theme choice: explicit dark/light, synchronized to the OS theme, or a color theme by its id. */
export type CanvasThemeMode = CanvasTheme | "system" | `own:${string}`;

export type CanvasKind = "pcb" | "schematic";

/** A color theme that a person has: from KiCad's catalog, or from a file, which stays until they remove it. */
export interface OwnTheme extends ColorTheme {
  /** The catalog's package it's from; none: a file. */
  package?: string;
  url?: string;
}

/** The most color themes a person keeps (from files; besides them, the two in use). */
export const MAX_OWN_THEMES = 20;

export interface ThemePrefs {
  pcb: CanvasThemeMode;
  schematic: CanvasThemeMode;
  /** The pointer over a canvas shows the active tool; off: the system's pointers. */
  toolPointers: boolean;
  crosshair: CrosshairStyle;
}

export interface ResolvedThemes {
  pcb: CanvasTheme;
  schematic: CanvasTheme;
}

/** Traditional defaults: darkfield PCB, brightfield schematic. */
export const DEFAULT_THEME_PREFS: Readonly<ThemePrefs> = Object.freeze({
  pcb: "dark",
  schematic: "light",
  toolPointers: true,
  crosshair: "off",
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
const OWN_CACHE_KEY = "sharedcopper.color-themes.v1";

/** Validate a stored theme mode, falling back to @a fallback. */
export function normalizeThemeMode(value: unknown, fallback: CanvasThemeMode): CanvasThemeMode {
  const known = value === "dark" || value === "light" || value === "system" || (typeof value === "string" && /^own:[a-z0-9-]{1,60}$/.test(value));
  return known ? (value as CanvasThemeMode) : fallback;
}

/** Validate a stored ThemePrefs object, applying traditional defaults for missing/invalid fields. */
export function normalizeThemePrefs(raw: unknown): ThemePrefs {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    pcb: normalizeThemeMode(obj.pcb, DEFAULT_THEME_PREFS.pcb),
    schematic: normalizeThemeMode(obj.schematic, DEFAULT_THEME_PREFS.schematic),
    toolPointers: typeof obj.toolPointers === "boolean" ? obj.toolPointers : DEFAULT_THEME_PREFS.toolPointers,
    crosshair: obj.crosshair === "full" || obj.crosshair === "diagonal" ? obj.crosshair : DEFAULT_THEME_PREFS.crosshair,
  };
}

/** The color theme that @a mode names, when it's among @a own and has colors for a @a kind. */
export function ownTheme(mode: CanvasThemeMode, kind: CanvasKind, own: OwnTheme[]): OwnTheme | null {
  return own.find((t) => mode === `own:${t.id}` && t[kind]) ?? null;
}

/** Whether the canvas of a @a kind is dark or light in @a mode. One of a color theme that isn't there: as it comes. */
export function resolveCanvasTheme(mode: CanvasThemeMode, systemDark: boolean, kind: CanvasKind = "pcb", own: OwnTheme[] = []): CanvasTheme {
  if (mode === "system") return systemDark ? "dark" : "light";
  if (mode === "dark" || mode === "light") return mode;
  const theme = ownTheme(mode, kind, own);
  return theme ? (theme[kind]!.light ? "light" : "dark") : (DEFAULT_THEME_PREFS[kind] as CanvasTheme);
}

/** Resolve both editors' themes for a given system dark-mode state. */
export function resolveThemes(prefs: Pick<ThemePrefs, "pcb" | "schematic">, systemDark: boolean, own: OwnTheme[] = []): ResolvedThemes {
  return {
    pcb: resolveCanvasTheme(prefs.pcb, systemDark, "pcb", own),
    schematic: resolveCanvasTheme(prefs.schematic, systemDark, "schematic", own),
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
  return a.pcb === b.pcb && a.schematic === b.schematic && a.toolPointers === b.toolPointers && a.crosshair === b.crosshair;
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

const viewKey = async (board: string): Promise<ViewStateKey> => ({ user: (await currentAccount())?.id ?? "", board });
const prefsKey = () => viewKey(PREFS_VIEW_KEY);

const isOwnTheme = (t: OwnTheme) => !!t && typeof t.id === "string" && typeof t.name === "string" && !!t.colors && !!(t.pcb || t.schematic);
const ownThemesIn = (raw: unknown): OwnTheme[] => (Array.isArray(raw) ? raw.filter(isOwnTheme) : []);

/** This browser's copy of the person's color themes. */
export function readCachedOwnThemes(): OwnTheme[] {
  try {
    return ownThemesIn(JSON.parse(localStorage.getItem(OWN_CACHE_KEY) ?? "[]"));
  } catch {
    return [];
  }
}

function writeCachedOwnThemes(own: OwnTheme[]) {
  try {
    localStorage.setItem(OWN_CACHE_KEY, JSON.stringify(own));
  } catch {
    // (As with the choice)
  }
}

/** The person's color themes from their account, or this browser's copy. */
async function loadOwnThemes(): Promise<OwnTheme[]> {
  try {
    const state = await (await viewStateStore()).load(await viewKey(THEMES_VIEW_KEY));
    if (state?.colorThemes) {
      const own = ownThemesIn(state.colorThemes);
      writeCachedOwnThemes(own);
      return own;
    }
  } catch {
    // This browser's copy, then
  }
  return readCachedOwnThemes();
}

async function saveOwnThemes(own: OwnTheme[]) {
  writeCachedOwnThemes(own);
  try {
    const store = await viewStateStore();
    store.save(await viewKey(THEMES_VIEW_KEY), { colorThemes: own });
  } catch {
    // Storage blocked or offline: this page has them
  }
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

/** What a page's canvas is drawn with, for the core and for the element behind it. */
export interface CanvasLook {
  /** Another one has another. */
  key: string;
  theme: CanvasTheme | CanvasColors;
  /** The background of a color theme; none: the style sheet's for light and dark. */
  background: string | null;
}

export type ThemeListener = (resolved: ResolvedThemes, prefs: ThemePrefs) => void;

/**
 * Live editor theme controller: starts synchronously from the local cache, hydrates from the
 * account store once ready, watches OS prefers-color-scheme changes and cross-tab storage updates,
 * and notifies subscribers whenever either editor's preference or resolved theme changes.
 */
export class ThemeController {
  private prefs: ThemePrefs;
  private own: OwnTheme[];
  private dark: boolean;
  private readonly listeners = new Set<ThemeListener>();
  private readonly cleanup: () => void;

  constructor() {
    this.prefs = readCachedThemePrefs();
    this.own = readCachedOwnThemes();
    this.dark = systemIsDark();

    const mql = typeof window !== "undefined" ? window.matchMedia?.("(prefers-color-scheme: dark)") : null;
    const onMedia = (e: MediaQueryListEvent) => {
      if (e.matches === this.dark) return;
      this.dark = e.matches;
      this.notify();
    };
    mql?.addEventListener?.("change", onMedia);

    const onStorage = (e: StorageEvent) => {
      if (e.key === OWN_CACHE_KEY) {
        this.own = readCachedOwnThemes();
        return this.notify();
      }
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
    return resolveThemes(this.prefs, this.dark, this.own);
  }

  /** The person's color themes. */
  get ownThemes(): readonly OwnTheme[] {
    return this.own;
  }

  /** The color theme of the @a kind of canvas, if it has one. */
  colorTheme(kind: CanvasKind): OwnTheme | null {
    return ownTheme(this.prefs[kind], kind, this.own);
  }

  look(kind: CanvasKind): CanvasLook {
    const own = this.colorTheme(kind);
    if (own) return { key: own.id, theme: { id: own.id, colors: JSON.stringify(own.colors) }, background: own[kind]!.background };
    const theme = this.resolved[kind];
    return { key: theme, theme, background: null };
  }

  /** Give @a stage, the element behind a @a kind of canvas, its light or dark side and its background. */
  dress(stage: HTMLElement, kind: CanvasKind) {
    stage.dataset.theme = this.resolved[kind];
    stage.style.background = this.look(kind).background ?? "";
  }

  /** Draw the @a kind of canvas with @a theme, and keep it. */
  async choose(kind: CanvasKind, theme: OwnTheme): Promise<void> {
    if (!theme[kind]) return;
    await this.setOwn([...this.own.filter((t) => t.id !== theme.id), theme], { [kind]: `own:${theme.id}` });
  }

  /** Keep @a themes, from files. */
  async add(themes: OwnTheme[]): Promise<void> {
    const ids = new Set(themes.map((t) => t.id));
    const next = [...this.own.filter((t) => !ids.has(t.id)), ...themes];
    if (next.filter((t) => !t.package).length > MAX_OWN_THEMES) throw new Error(`You can keep up to ${MAX_OWN_THEMES} color themes of your own. Remove one first.`);
    await this.setOwn(next, {});
  }

  /** Forget a theme from a file; a canvas that has it goes back to how it comes. */
  async remove(id: string): Promise<void> {
    const back: Partial<ThemePrefs> = {};
    for (const kind of ["pcb", "schematic"] as const) if (this.prefs[kind] === `own:${id}`) back[kind] = DEFAULT_THEME_PREFS[kind];
    await this.setOwn(this.own.filter((t) => t.id !== id), back);
  }

  private async setOwn(own: OwnTheme[], change: Partial<ThemePrefs>) {
    const prefs = normalizeThemePrefs({ ...this.prefs, ...change });
    // (The catalog has the ones that aren't used)
    const kept = own.filter((t) => !t.package || prefs.pcb === `own:${t.id}` || prefs.schematic === `own:${t.id}`);
    const other = kept.map((t) => t.id).join() !== this.own.map((t) => t.id).join();
    this.own = kept;
    this.prefs = prefs;
    this.notify();
    // (The themes first: another tab reads them when it hears of the choice)
    if (other) await saveOwnThemes(kept);
    await saveThemePrefs(prefs);
  }

  get syncedToSystem(): boolean {
    return isSyncedToSystem(this.prefs);
  }

  /** Hydrate from the account store (when signed in, follows the user across browsers). */
  async hydrate(): Promise<void> {
    const before = this.prefs;
    const loaded = await loadThemePrefs();
    const own = await loadOwnThemes();
    // (Somebody chose while it loaded)
    if (this.prefs !== before) return;
    const same = own.map((t) => t.id).join() === this.own.map((t) => t.id).join();
    if (same && sameThemePrefs(loaded, this.prefs)) return;
    this.own = own;
    this.prefs = loaded;
    this.notify();
  }

  async set(change: Partial<ThemePrefs>): Promise<void> {
    const next = normalizeThemePrefs({ ...this.prefs, ...change });
    if (sameThemePrefs(next, this.prefs)) return;
    await this.setOwn(this.own, next);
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
