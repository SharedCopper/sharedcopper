// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, test } from "bun:test";
import {
  DEFAULT_THEME_PREFS,
  isSyncedToSystem,
  normalizeThemePrefs,
  resolveCanvasTheme,
  resolveThemes,
  withSystemSync,
} from "../../src/theme";
import { matchesOpacityPreset, OPAQUE_OPACITY, TRANSLUCENT_OPACITY } from "../../src/collab/display-panel";

describe("editor themes", () => {
  test("traditional defaults: darkfield PCB and brightfield schematic", () => {
    expect(DEFAULT_THEME_PREFS).toEqual({ pcb: "dark", schematic: "light", toolPointers: true, crosshair: "off" });
    expect(resolveThemes(DEFAULT_THEME_PREFS, false)).toEqual({ pcb: "dark", schematic: "light" });
    expect(resolveThemes(DEFAULT_THEME_PREFS, true)).toEqual({ pcb: "dark", schematic: "light" });
    expect(isSyncedToSystem(DEFAULT_THEME_PREFS)).toBe(false);
  });

  test("alternate modes enable brightfield PCB and darkfield schematic independently of OS", () => {
    const inverted = { pcb: "light" as const, schematic: "dark" as const };
    expect(resolveThemes(inverted, false)).toEqual({ pcb: "light", schematic: "dark" });
    expect(resolveThemes(inverted, true)).toEqual({ pcb: "light", schematic: "dark" });
    expect(isSyncedToSystem(inverted)).toBe(false);
  });

  test("system sync follows OS light/dark preference for both editors", () => {
    const synced = withSystemSync(true);
    expect(synced).toEqual({ pcb: "system", schematic: "system" });
    expect(isSyncedToSystem(synced)).toBe(true);
    expect(resolveThemes(synced, false)).toEqual({ pcb: "light", schematic: "light" });
    expect(resolveThemes(synced, true)).toEqual({ pcb: "dark", schematic: "dark" });

    // Turning sync off restores the traditional defaults (and no other preference)
    expect(withSystemSync(false)).toEqual({ pcb: "dark", schematic: "light" });
    // Only one editor synced is not "both synced"
    expect(isSyncedToSystem({ pcb: "system", schematic: "light" })).toBe(false);
    expect(resolveCanvasTheme("system", true)).toBe("dark");
    expect(resolveCanvasTheme("system", false)).toBe("light");
  });

  test("normalizeThemePrefs falls back cleanly for missing or invalid stored data", () => {
    expect(normalizeThemePrefs(null)).toEqual(DEFAULT_THEME_PREFS);
    expect(normalizeThemePrefs({})).toEqual(DEFAULT_THEME_PREFS);
    expect(normalizeThemePrefs({ pcb: "bogus", schematic: "dark" })).toEqual({ pcb: "dark", schematic: "dark", toolPointers: true, crosshair: "off" });
    expect(normalizeThemePrefs({ pcb: "light", schematic: 123, toolPointers: 1 })).toEqual({ pcb: "light", schematic: "light", toolPointers: true, crosshair: "off" });
    expect(normalizeThemePrefs({ crosshair: "full" }).crosshair).toBe("full");
    expect(normalizeThemePrefs({ crosshair: "huge" }).crosshair).toBe("off");
    expect(normalizeThemePrefs({ toolPointers: false })).toEqual({ ...DEFAULT_THEME_PREFS, toolPointers: false });
  });
});

describe("PCB opacity quick presets", () => {
  test("opaque preset sets every object layer to 100%", () => {
    expect(OPAQUE_OPACITY).toEqual({ tracks: 1, vias: 1, pads: 1, zones: 1, images: 1, shapes: 1 });
    expect(matchesOpacityPreset({ ...OPAQUE_OPACITY }, OPAQUE_OPACITY)).toBe(true);
    expect(matchesOpacityPreset({ ...OPAQUE_OPACITY, zones: 0.9 }, OPAQUE_OPACITY)).toBe(false);
  });

  test("translucent preset is deeper on pours, moderate on traces, and lightest on pads", () => {
    expect(TRANSLUCENT_OPACITY.pads).toBeLessThan(1);
    expect(TRANSLUCENT_OPACITY.pads).toBeGreaterThan(TRANSLUCENT_OPACITY.tracks);
    expect(TRANSLUCENT_OPACITY.tracks).toBeGreaterThan(TRANSLUCENT_OPACITY.zones);
    expect(TRANSLUCENT_OPACITY.zones).toBeGreaterThan(0);
    expect(matchesOpacityPreset({ ...TRANSLUCENT_OPACITY }, TRANSLUCENT_OPACITY)).toBe(true);
    expect(matchesOpacityPreset(TRANSLUCENT_OPACITY, OPAQUE_OPACITY)).toBe(false);
  });
});
