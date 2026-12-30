// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a plugin's panel can hold (sharedcopper.plugin.v1). A panel is data: the app draws it with its own controls, so
// it has the app's look, theme, and keys, and works on a phone. Whatever holds a value has an id, unique in the panel.
// Numbers are in the unit that the plugin counts in (SI, for ours); the app shows them in the unit a person picked.
//
// The app reads these types too (app/src/plugins/view.ts checks what arrives against them).

/** How a text or a value is meant. */
export type Tone = "note" | "good" | "warning" | "error";

/** A unit that a number can be shown in. */
export interface Unit {
  label: string;
  /** One of it, in the plugin's own unit: 0.001 for mm, where the plugin counts in m. */
  scale: number;
}

/** A line or a paragraph. */
export interface TextView {
  type: "text";
  text: string;
  tone?: Tone;
}

/** Views under a title. */
export interface GroupView {
  type: "group";
  title?: string;
  items: View[];
}

/** Views beside each other, as many as fit. */
export interface ColumnsView {
  type: "columns";
  items: View[];
}

/** One of several pages, picked from a list (a menu, where there is no room for the list). */
export interface PagesView {
  type: "pages";
  id: string;
  label: string;
  value: string;
  groups: { label?: string; pages: { value: string; label: string }[] }[];
  /** The page that is picked. */
  items: View[];
}

/** A number to type, with its unit: "0.2", "10 mil", "4k7", "1.6e-8". */
export interface NumberView {
  type: "number";
  id: string;
  label: string;
  /** null: empty. */
  value: number | null;
  units?: Unit[];
  /** The label of the one shown at first (default: the first one); then it is the one that the person picked last. */
  unit?: string;
  /** Usual values, offered in a menu. */
  presets?: { label: string; value: number }[];
  /** Worked out by the plugin: shown, not typed. */
  computed?: boolean;
  disabled?: boolean;
  /** Significant digits it is shown with (default 5 where it is worked out, else 10). */
  digits?: number;
  /** What it is, under it. */
  note?: string;
  /** What is wrong with it, under it. */
  problem?: string;
}

/** A text to type. */
export interface EntryView {
  type: "entry";
  id: string;
  label: string;
  value: string;
  placeholder?: string;
  /** Offered in a menu: the one that is picked is told by its number ("pick"), and changes nothing by itself. */
  presets?: string[];
  problem?: string;
}

/** One of a few. */
export interface ChoiceView {
  type: "choice";
  id: string;
  label: string;
  value: string;
  options: { value: string; label: string }[];
}

export interface SwitchView {
  type: "switch";
  id: string;
  label: string;
  value: boolean;
}

export interface ButtonView {
  type: "button";
  id: string;
  label: string;
  primary?: boolean;
  disabled?: boolean;
}

/** A value to read: a text, or a number with its unit. A press copies it. */
export interface Shown {
  value: number | string | null;
  unit?: string;
  /** Show it with an SI prefix: 0.0021 V as 2.1 mV. */
  si?: boolean;
  /** Significant digits (default 4). */
  digits?: number;
  tone?: Tone;
}

/** Names and values, one a line. */
export interface ResultsView {
  type: "results";
  rows: (Shown & { label: string })[];
}

export interface TableView {
  type: "table";
  /** What it shows, for a screen reader. */
  label: string;
  /** With an id its rows can be pressed. */
  id?: string;
  columns: { label: string; align?: "start" | "center" | "end" }[];
  /** `head`: its first cell names the row. */
  rows: { cells: (string | Shown)[]; head?: boolean; picked?: boolean }[];
}

export interface Axis {
  label: string;
  unit?: string;
  log?: boolean;
}

/** Lines over one pair of axes. */
export interface PlotView {
  type: "plot";
  label: string;
  x: Axis;
  y: Axis;
  /** At most eight. */
  series: { label: string; points: [number, number][] }[];
  /** Points to point out, on the series of that number. */
  marks?: { x: number; y: number; label: string; series?: number }[];
}

/** What a shape is, for its color in the light and the dark theme; or a color of its own, "#rrggbb". */
export type Ink = "ink" | "muted" | "copper" | "copper2" | "substrate" | "mask" | "metal" | "paper" | "accent" | `#${string}`;

export type Shape = { fill?: Ink; stroke?: Ink; width?: number; dashed?: boolean } & (
  | { rect: [x: number, y: number, w: number, h: number]; r?: number }
  | { circle: [x: number, y: number, r: number] }
  | { path: [x: number, y: number][]; closed?: boolean }
  /** Its middle is at the point. */
  | { text: string; at: [x: number, y: number]; size?: number; align?: "start" | "middle" | "end" }
  /** A dimension: a line with an arrow at each end, and its name. */
  | { dimension: [x1: number, y1: number, x2: number, y2: number]; text: string }
);

/** A sketch. Its shapes are in units of its own; the app scales it. */
export interface DrawingView {
  type: "drawing";
  /** What it shows, for a screen reader. */
  label: string;
  width: number;
  height: number;
  shapes: Shape[];
}

export type View =
  | TextView
  | GroupView
  | ColumnsView
  | PagesView
  | NumberView
  | EntryView
  | ChoiceView
  | SwitchView
  | ButtonView
  | ResultsView
  | TableView
  | PlotView
  | DrawingView;

/** What a person did in a panel. `n` counts them: a panel says with `seen` which it has taken in, so that an answer
 *  that is late doesn't put back what was typed since. */
export interface PanelInput {
  panel: string;
  id: string;
  n: number;
  /** change: a new value (number | string | boolean | null); press; pick: a table's row, or one of a text's presets. */
  kind: "change" | "press" | "pick";
  value?: number | string | boolean | null;
}

/** panel.show: a panel, or what it holds now. */
export interface PanelShow {
  panel: string;
  title: string;
  seen: number;
  items: View[];
}

/** The version of all this, in the "ready" event and in what the app answers. */
export const VERSION = 1;
