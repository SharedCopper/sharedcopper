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
  /** Program text: as it is, in letters of one width. */
  code?: boolean;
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
  tip?: string;
  /** The label is for a screen reader only: what is around it says what it is. */
  quiet?: boolean;
}

/** A number to find by moving it, or to type. */
export interface SliderView {
  type: "slider";
  id: string;
  label: string;
  value: number;
  /** The ends of its track, the least first (a number that is typed can be beyond them). */
  from: number;
  to: number;
  /** The same way on the track is the same factor. Both ends are over 0 then. */
  log?: boolean;
  /** On the track it takes only these. */
  steps?: number[];
  /** It is shown with an SI prefix: "4.7 kΩ". */
  unit?: string;
  /** A value that is pointed out on the track, and easy to come back to. */
  mark?: number;
  disabled?: boolean;
  tip?: string;
  /** The label is for a screen reader only: what is around it says what it is. */
  quiet?: boolean;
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
  /** Shown after it: "Ω". */
  unit?: string;
  /** More than one line: so many are seen at once. */
  lines?: number;
  /** It has the keyboard once it is there. */
  focus?: boolean;
  disabled?: boolean;
  /** The label is for a screen reader only: what is around it says what it is. */
  quiet?: boolean;
  /** The plugin hears when the person goes on to something else ("leave"). */
  leaves?: boolean;
  note?: string;
  problem?: string;
  /** More about it, in a tooltip (any other control can have one too). */
  tip?: string;
}

/** One of a few. */
export interface ChoiceView {
  type: "choice";
  id: string;
  label: string;
  value: string;
  options: { value: string; label: string }[];
  /** The label is for a screen reader only: what it is says itself. */
  quiet?: boolean;
  /** In a menu, however few there are. */
  menu?: boolean;
  disabled?: boolean;
  tip?: string;
}

export interface SwitchView {
  type: "switch";
  id: string;
  label: string;
  value: boolean;
  disabled?: boolean;
  quiet?: boolean;
  tip?: string;
}

export interface ButtonView {
  type: "button";
  id: string;
  label: string;
  primary?: boolean;
  disabled?: boolean;
  icon?: "play" | "stop" | "probe" | "tune" | "symbol" | "measure" | "plus" | "close";
  /** A picture in place of the icon: a PNG, JPEG, or GIF as a data: URL. */
  picture?: string;
  /** Only the icon or the picture is seen; the label is its tooltip. */
  small?: boolean;
  /** It is on (a button that turns something on and off). */
  pressed?: boolean;
  tip?: string;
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
  id?: string;
  /** `removes`: it can be taken out ("remove", with this). */
  rows: (Shown & { label: string; removes?: string })[];
}

/** What can be in a table's cell. */
export type CellView = NumberView | EntryView | ChoiceView | SwitchView | ButtonView;

export interface TableView {
  type: "table";
  /** What it shows, for a screen reader. */
  label: string;
  /** With an id its rows can be pressed ("pick"), and opened with a double-click or Enter ("done"). */
  id?: string;
  disabled?: boolean;
  columns: { label: string; align?: "start" | "center" | "end" }[];
  /** `head`: its first cell names the row. */
  rows: { cells: (string | Shown | { view: CellView })[]; head?: boolean; picked?: boolean }[];
}

export interface Axis {
  label: string;
  unit?: string;
  log?: boolean;
  /** Its values get SI prefixes (default: where the unit is a plain one, such as V). */
  si?: boolean;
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

/** A chart's line: its numbers are what the plugin gave the app (app.numbers) under the names in `x` and `y`. */
export interface ChartLine {
  id: string;
  label: string;
  x: string;
  y: string;
  /** 0 to 7 (default: its place): a line that keeps its number keeps its color. */
  color?: number;
  dashed?: boolean;
  /** Behind the others, without a name or values: how it was before. */
  faint?: boolean;
}

/** Charts over one x axis, one under the other, with as many points as there are. A person zooms, moves, and reads values
 *  without the plugin hearing of it. Each has its own y axis. */
export interface ChartView {
  type: "chart";
  id: string;
  label: string;
  /** From where to where, when it is known before the numbers are (default: what the lines have). */
  x: Axis & { from?: number; to?: number };
  charts: { y: Axis; lines: ChartLine[] }[];
  /** A line can be taken out here ("remove", with its id). */
  removable?: boolean;
  /** What to say where there is no line. */
  empty?: string;
}

/** Things to pick from, any number of them (`one`: only one), with a field to find one. */
export interface ListView {
  type: "list";
  id: string;
  label: string;
  one?: boolean;
  groups: { label?: string; items: { value: string; label: string; note?: string; picked?: boolean; color?: number; removable?: boolean }[] }[];
  /** What to say where there is nothing. */
  empty?: string;
  disabled?: boolean;
}

/** Views at the side of the others, which fill the rest of the window. */
export interface SplitView {
  type: "split";
  side: View[];
  items: View[];
}

/** Views in a row, as in a toolbar. */
export interface BarView {
  type: "bar";
  items: View[];
}

/** How far something is, 0 to 1; null: nobody knows, but it goes on. */
export interface ProgressView {
  type: "progress";
  label: string;
  value: number | null;
}

/** What a shape is, for its color in the light and the dark theme; or a color of its own, "#rrggbb". */
export type Ink = "ink" | "muted" | "copper" | "copper2" | "substrate" | "mask" | "metal" | "paper" | "accent" | `#${string}`;

export type Shape = { fill?: Ink; stroke?: Ink; width?: number; dashed?: boolean } & (
  | { rect: [x: number, y: number, w: number, h: number]; r?: number }
  /** A PNG, JPEG, or GIF: "data:image/png;base64,…". */
  | { image: string; rect: [x: number, y: number, w: number, h: number] }
  | { circle: [x: number, y: number, r: number] }
  | { path: [x: number, y: number][]; closed?: boolean }
  /** Its middle is at the point. */
  | { text: string; at: [x: number, y: number]; size?: number; align?: "start" | "middle" | "end" }
  /** A dimension: a line with an arrow at each end, and its name. */
  | { dimension: [x1: number, y1: number, x2: number, y2: number]; text: string }
);

/** Where a drawing was pressed, or the pointer went from there, in the drawing's units; `clicks`: 2 for a double-click. */
export interface PointAt {
  x: number;
  y: number;
  clicks: number;
}

/** A sketch. Its shapes are in units of its own; the app scales it. */
export interface DrawingView {
  type: "drawing";
  /** With one, it can be pressed. */
  id?: string;
  /** One unit is one CSS px, and it is only made smaller, where it has to be. */
  natural?: boolean;
  disabled?: boolean;
  tip?: string;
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
  | SliderView
  | EntryView
  | ChoiceView
  | SwitchView
  | ButtonView
  | ResultsView
  | TableView
  | PlotView
  | ChartView
  | ListView
  | SplitView
  | BarView
  | ProgressView
  | DrawingView;

/** What a person did in a panel. `n` counts them: a panel says with `seen` which it has taken in, so that an answer
 *  that is late doesn't put back what was typed since. */
export interface PanelInput {
  panel: string;
  id: string;
  n: number;
  /** change: a new value (number | string | boolean | null); done: the value that a slider was let go at, or that was typed
   *  for it, the text that Enter was pressed in, or what was opened in a table or a list; press; pick: a table's row, one of
   *  a text's presets, or what was turned on or off in a list; remove: a chart's line, an item of a list, or a result;
   *  leave: the text that a field was left with; down, move, up: a drawing was pressed, the pointer moved, and it was let go
   *  (`at`). */
  kind: "change" | "done" | "press" | "pick" | "remove" | "leave" | "down" | "move" | "up";
  value?: number | string | boolean | null;
  at?: PointAt;
}

/** panel.show: a panel, or what it holds now. */
export interface PanelShow {
  panel: string;
  title: string;
  seen: number;
  items: View[];
  /** The window's size when it first opens, CSS px. Without a height it is as high as what it holds. */
  size?: { width: number; height?: number };
  /** It starts under the design, and not in a window over it. */
  below?: boolean;
  /** It can't be used for now: another of the plugin's windows waits for an answer. */
  waits?: boolean;
}

/** The version of all this, in the "ready" event and in what the app answers. */
export const VERSION = 1;
