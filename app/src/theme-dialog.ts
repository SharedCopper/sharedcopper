// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Color Themes: every theme that a canvas can have, each as a small board and a small schematic in its colors. A click on
// one draws that canvas with it at once. They are SharedCopper's own, the ones in KiCad's catalog (server/src/catalog.ts),
// and KiCad's theme files that a person adds. Opened from the editors' settings and the account's (theme.ts keeps them).

import "./theme-dialog.css";
import { MAX_THEME_BYTES, hexOf, readColor, readTheme, type ColorTheme } from "./color-theme";
import { readDrop } from "./collab/import-plan";
import { icon } from "./icons";
import { askInline, h } from "./pages/ui";
import type { CanvasKind, CanvasThemeMode, OwnTheme, ThemeController } from "./theme";
import { unzip } from "./unzip";
import { openViewDialog } from "./view-dialog";

const CANVASES: [CanvasKind, string][] = [
  ["pcb", "PCB"],
  ["schematic", "Schematic"],
];

/** KiCad's own colors, which a theme that leaves one out has, by their keys in a theme file. */
const PCB_COLORS = {
  background: "#001023",
  "copper.f": "#c83434",
  "copper.b": "#4d7fc4",
  f_silks: "#f2eda1",
  edge_cuts: "#d0d2cd",
  pad_plated_hole: "#c2c200",
};
const SCH_COLORS = {
  background: "#f5f4ef",
  wire: "#009600",
  junction: "#009600",
  component_outline: "#840000",
  component_body: "#ffffc2",
  pin: "#840000",
  reference: "#006464",
  value: "#006464",
  label_global: "#840000",
};
/** SharedCopper's two (core-harness/src/color_themes.cpp): the light board and the dark schematic. */
const BUILT_IN: { mode: "dark" | "light"; name: string; pcb: typeof PCB_COLORS; schematic: typeof SCH_COLORS }[] = [
  {
    mode: "dark",
    name: "Dark",
    pcb: PCB_COLORS,
    schematic: {
      background: "#12161c",
      wire: "#58cc74",
      junction: "#58cc74",
      component_outline: "#e46868",
      component_body: "#28261e",
      pin: "#e46868",
      reference: "#68d4d4",
      value: "#7cccda",
      label_global: "#ec746c",
    },
  },
  {
    mode: "light",
    name: "Light",
    pcb: { background: "#f6f6f3", "copper.f": "#c22a2a", "copper.b": "#265eb2", f_silks: "#84680c", edge_cuts: "#20242c", pad_plated_hole: "#9e7410" },
    schematic: SCH_COLORS,
  },
];

const NS = "http://www.w3.org/2000/svg";
type Mark = [d: string, color: string, width?: number];

/** @a marks: each a path, filled, or stroked when it has a width. */
function drawing(marks: Mark[]) {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 120 72");
  svg.setAttribute("aria-hidden", "true");
  for (const [d, color, width] of marks) {
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", d);
    path.setAttribute("fill", width ? "none" : color);
    if (width) {
      path.setAttribute("stroke", color);
      path.setAttribute("stroke-width", String(width));
      path.setAttribute("stroke-linecap", "round");
      path.setAttribute("stroke-linejoin", "round");
    }
    svg.append(path);
  }
  return svg;
}

const round = (x: number, y: number, r: number) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
const box = (x: number, y: number, w: number, hi: number) => `M${x} ${y}h${w}v${hi}h${-w}Z`;

/** A small board: an 8-pin part, a header, and tracks on both sides. */
const boardOf = (c: typeof PCB_COLORS) =>
  drawing([
    ["M0 0H120V72H0Z", c.background],
    ["M8 7H112V65H8Z", c.edge_cuts, 1.2],
    ["M96 20H78L70 44H60M96 44H84L78 54H42", c["copper.b"], 3],
    ["M34 24H18V50M34 32H26V56H42V54M60 24H72L82 34H96M60 38H66", c["copper.f"], 3],
    [[24, 31, 38, 45].flatMap((y) => [box(30, y - 1.8, 9, 3.6), box(55, y - 1.8, 9, 3.6)]).join(""), c["copper.f"]],
    [[20, 32, 44].map((y) => round(98, y, 4.6)).join(""), c["copper.f"]],
    [[[98, 20], [98, 32], [98, 44], [60, 44], [42, 54]].map(([x, y]) => round(x, y, 2)).join(""), c.pad_plated_hole],
    ["M42 20H52V49H42ZM91 13H105V51H91ZM44 14H50", c.f_silks, 1.2],
  ]);

/** A small sheet: a part with its pins, a resistor, a label, and wires. */
const sheetOf = (c: typeof SCH_COLORS) =>
  drawing([
    ["M0 0H120V72H0Z", c.background],
    ["M44 20H78V54H44Z", c.component_body],
    ["M44 20H78V54H44Z", c.component_outline, 1.6],
    ["M36 28H44M36 46H44M78 28H86M78 46H86", c.pin, 1.4],
    ["M86 28H100V34M86 46H100V44M36 28H22M36 46H28V60H100V46M12 46H28", c.wire, 1.4],
    ["M97 34H103V44H97Z", c.component_body],
    ["M97 34H103V44H97Z", c.component_outline, 1.4],
    [round(28, 46, 1.9) + round(100, 46, 1.9), c.junction],
    ["M6 24H18L22 28L18 32H6Z", c.label_global, 1.4],
    ["M44 14H56", c.reference, 2.6],
    ["M44 60H62", c.value, 2.6],
    ["M108 36H114", c.reference, 2.2],
    ["M108 42H113", c.value, 2.2],
  ]);

/** The colors of @a or, with the ones that @a theme has. */
function colorsOf<T extends Record<string, string>>(theme: unknown, or: T): T {
  const at = (key: string) => key.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], theme);
  return Object.fromEntries(
    Object.entries(or).map(([key, dflt]) => {
      const rgb = readColor(at(key));
      return [key, rgb ? hexOf(rgb) : dflt];
    }),
  ) as T;
}

/** A theme as its card shows it. */
interface Card {
  id: string;
  name: string;
  about: (Node | string)[];
  canvases: { kind: CanvasKind; preview: () => SVGSVGElement; mode: CanvasThemeMode; use: () => Promise<void> }[];
  remove?: () => Promise<void>;
}

const tooLarge = (name: string) => `"${name}" is too large to be a color theme. Choose a file from the colors folder of KiCad's settings.`;

/** The themes in @a files: KiCad's theme files, or zips with them, as in KiCad's catalog. */
export async function themesIn(files: { name: string; data: Uint8Array<ArrayBuffer> }[]): Promise<OwnTheme[]> {
  const out: OwnTheme[] = [];
  for (const { name, data } of files) {
    const zipped = /\.zip$/i.test(name);
    const inside = zipped ? (await unzip(data, 16 * MAX_THEME_BYTES, tooLarge(name))).filter((f) => /(^|\/)colors\/[^/]+\.json$/.test(f.name)) : [{ name, data }];
    if (zipped && !inside.length) throw new Error(`"${name}" has no color themes. Choose a color theme from KiCad's catalog, or a .json file.`);
    for (const f of inside) {
      if (f.data.length > MAX_THEME_BYTES) throw new Error(tooLarge(f.name));
      out.push(readTheme(new TextDecoder().decode(f.data), f.name));
    }
  }
  return out;
}

export class ThemesView {
  readonly el = h("div", { className: "themes-view" });
  private readonly rows = h("div", { className: "themes-rows" });
  private readonly status = h("p", { className: "themes-status", role: "status" });
  /** KiCad's catalog: its themes, why there are none, or null while they load. "off": this server has no catalog. */
  private catalog: { themes: OwnTheme[] } | { wrong: string } | "off" | null = null;
  private readonly stop: () => void;
  private readonly marks = new Map<HTMLButtonElement, { kind: CanvasKind; mode: CanvasThemeMode }>();

  constructor(private readonly themes: ThemeController) {
    const input = h("input", { type: "file", hidden: true, multiple: true, accept: ".json,.zip", "aria-label": "Choose KiCad color theme files" });
    input.addEventListener("change", () => {
      const files = [...(input.files ?? [])];
      input.value = "";
      if (files.length) void this.addFiles(files);
    });
    const add = h(
      "section",
      { className: "themes-add", "aria-label": "Add a color theme" },
      h("p", { text: "Drop KiCad color theme files (.json or .zip) here, or choose them. KiCad keeps the ones you made in the colors folder of its settings." }),
      h("button", { type: "button", text: "Choose files…", onclick: () => input.click() }),
      input,
    );
    this.el.append(this.rows, add, this.status);
    this.el.addEventListener("dragover", (e) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      add.classList.add("is-over");
    });
    this.el.addEventListener("dragleave", (e) => !this.el.contains(e.relatedTarget as Node | null) && add.classList.remove("is-over"));
    this.el.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      add.classList.remove("is-over");
      if (e.dataTransfer) void readDrop(e.dataTransfer).then((files) => (files.length ? this.addFiles(files.map((f) => f.file)) : undefined));
    });
    this.stop = themes.subscribe(() => this.changed());
    this.render();
    void this.load();
  }

  end() {
    this.stop();
  }

  private async load() {
    this.catalog = null;
    this.render();
    try {
      const r = await fetch("/api/catalog/themes").catch(() => {
        throw new Error("The server can't be reached.");
      });
      const body = (await r.json().catch(() => ({}))) as { themes?: OwnTheme[]; error?: string };
      if (r.status === 404) this.catalog = "off";
      else if (!r.ok || !body.themes) throw new Error(body.error);
      else this.catalog = { themes: body.themes };
    } catch (e) {
      this.catalog = { wrong: (e as Error).message || "KiCad's catalog can't be reached." };
    }
    this.render();
  }

  private say(text: string, wrong = false) {
    this.status.textContent = text;
    this.status.classList.toggle("is-wrong", wrong);
  }

  private async does(what: () => Promise<string>) {
    this.say("");
    try {
      this.say(await what());
    } catch (e) {
      this.say((e as Error).message, true);
    }
  }

  private addFiles(files: File[]) {
    return this.does(async () => {
      const added = await themesIn(await Promise.all(files.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) }))));
      await this.themes.add(added);
      this.render();
      this.el.querySelector<HTMLElement>(`[data-theme-id="${added[0].id}"] button`)?.focus();
      return added.length === 1 ? `${added[0].name} added.` : `${added.length} color themes added.`;
    });
  }

  /** Someone chose, here or in another tab. */
  private changed() {
    if (this.listed() !== this.shown) this.render();
    else this.mark();
  }

  private shown = "";
  /** The themes that aren't the catalog's: from files, and the ones in use that the catalog doesn't have any more. */
  private mine() {
    const catalog = this.catalog && typeof this.catalog === "object" && "themes" in this.catalog ? this.catalog.themes : [];
    return this.themes.ownThemes.filter((t) => !t.package || (this.catalog && !catalog.some((c) => c.id === t.id)));
  }
  private listed() {
    return JSON.stringify([this.mine().map((t) => t.id), this.catalog && typeof this.catalog === "object" && "wrong" in this.catalog ? this.catalog : !!this.catalog]);
  }

  private card(theme: OwnTheme): Card {
    const by = [theme.author, theme.license].filter(Boolean).join(" · ");
    return {
      id: theme.id,
      name: theme.name,
      about: theme.package
        ? [theme.url ? h("a", { href: theme.url, target: "_blank", rel: "noopener noreferrer", text: by || "Homepage" }) : by]
        : ["From a file"],
      canvases: CANVASES.flatMap(([kind]) =>
        theme[kind]
          ? [{ kind, preview: () => preview(kind, theme), mode: `own:${theme.id}` as const, use: () => this.themes.choose(kind, theme) }]
          : [],
      ),
      ...(theme.package ? {} : { remove: () => this.themes.remove(theme.id) }),
    };
  }

  private render() {
    this.shown = this.listed();
    this.marks.clear();
    const at = document.activeElement as HTMLElement | null;
    const focus = at && this.rows.contains(at) ? [at.closest<HTMLElement>(".theme-card")?.dataset.themeId, at.dataset.canvas] : null;
    const section = (title: string, ...inside: (Node | null)[]) => h("section", { "aria-label": title }, h("h4", { text: title }), ...inside);
    const cards = (all: Card[]) => h("ul", {}, ...all.map((c) => this.item(c)));
    const own = this.mine();
    const { catalog } = this;
    this.rows.replaceChildren(
      section(
        "SharedCopper",
        cards(
          BUILT_IN.map((b) => ({
            id: b.mode,
            name: b.name,
            about: ["Built in"],
            canvases: CANVASES.map(([kind]) => ({
              kind,
              preview: () => (kind === "pcb" ? boardOf(b.pcb) : sheetOf(b.schematic)),
              mode: b.mode,
              use: () => this.themes.set({ [kind]: b.mode }),
            })),
          })),
        ),
      ),
      ...(own.length ? [section("Yours", cards(own.map((t) => this.card(t))))] : []),
      ...(catalog === "off"
        ? []
        : [
            section(
              "From KiCad's catalog",
              !catalog
                ? h("p", { className: "themes-note", text: "Loading…" })
                : "wrong" in catalog
                  ? h("p", { className: "themes-note" }, h("span", { text: `${catalog.wrong} ` }), h("button", { type: "button", className: "themes-link", text: "Try again", onclick: () => void this.load() }))
                  : cards(catalog.themes.map((t) => this.card(t))),
            ),
          ]),
    );
    this.mark();
    if (focus) this.rows.querySelector<HTMLElement>(`[data-theme-id="${focus[0]}"] ${focus[1] ? `[data-canvas="${focus[1]}"]` : "button"}`)?.focus();
  }

  private item(card: Card) {
    const buttons = card.canvases.map(({ kind, preview, mode, use }) => {
      const what = CANVASES.find(([k]) => k === kind)![1];
      const b = h("button", { type: "button", className: "theme-canvas", "data-canvas": kind, "aria-label": `${card.name} for the ${kind === "pcb" ? "PCB" : "schematic"}` }, preview(), h("span", { className: "theme-canvas-name" }, icon("check"), h("span", { text: what })));
      b.addEventListener("click", () => void this.does(async () => (await use(), `${what}: ${card.name}`)));
      this.marks.set(b, { kind, mode });
      return b;
    });
    const remove = card.remove && h("button", { type: "button", className: "themes-link", text: "Remove…" });
    remove?.addEventListener("click", () =>
      askInline(remove, remove, {
        prompt: `Remove ${card.name}?`,
        confirm: "Remove",
        run: async () => {
          await card.remove!();
          this.say(`${card.name} removed.`);
        },
      }),
    );
    return h(
      "li",
      { className: "theme-card", "data-theme-id": card.id },
      h("div", { className: "theme-canvases" }, ...buttons),
      h("div", { className: "theme-card-text" }, h("b", { text: card.name }), h("span", { className: "theme-card-about" }, ...card.about), remove),
    );
  }

  private mark() {
    const { current } = this.themes;
    for (const [b, { kind, mode }] of this.marks) b.setAttribute("aria-pressed", String(current[kind] === mode));
  }
}

const preview = (kind: CanvasKind, { colors }: ColorTheme) => (kind === "pcb" ? boardOf(colorsOf(colors.board, PCB_COLORS)) : sheetOf(colorsOf(colors.schematic, SCH_COLORS)));

export function openThemesDialog(themes: ThemeController) {
  openViewDialog("Color Themes", "themes-dialog", new ThemesView(themes));
}

/** What the themes in use are called, for a line under the choice of dark and light; "" when neither canvas has one. */
export const themesInUse = (themes: ThemeController) =>
  CANVASES.flatMap(([kind, what]) => {
    const theme = themes.colorTheme(kind);
    return theme ? [`${what}: ${theme.name}`] : [];
  }).join(" · ");
