// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The icons (src/icons.ts) are one set: each keeps its rules, and the pages' HTML names ones there are.

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { iconPlugin } from "../../icon-plugin";
import { ICONS } from "../../src/icons";
import { CROSS_POINTERS, pointerSvg } from "../../src/pointers/art";

test("one color, one line width (but for the bus), and no letters from a font", () => {
  for (const [name, body] of Object.entries(ICONS)) {
    const colors = [...body.matchAll(/ (?:fill|stroke)="([^"]*)"/g)].map((m) => m[1]);
    expect(colors.filter((c) => c !== "currentColor" && c !== "none"), name).toEqual([]);
    if (!name.startsWith("bus") && name !== "unfoldBus") expect(body, name).not.toContain("stroke-width");
    expect(body, name).not.toMatch(/<text|style=/);
  }
});

test("the pages' HTML is drawn with them", () => {
  const draw = iconPlugin().transformIndexHtml as (html: string) => string;
  for (const page of ["index", "library", "gerbers"]) {
    const html = readFileSync(new URL(`../../${page}.html`, import.meta.url), "utf8");
    expect(html).toContain("data-icon=");
    expect(draw(html)).not.toContain("data-icon=");
  }
  expect(() => draw(`<svg data-icon="nope"></svg>`)).toThrow("nope");
});

test("a tool's pointer has the drawing on its button", () => {
  for (const name of CROSS_POINTERS) if (name !== "cross") expect(pointerSvg(name, "dark")).toContain(ICONS[name]);
});
