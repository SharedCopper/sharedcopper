// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The package that a plugin is written with (plans/m18-plugins.md). A plugin runs in a Worker of its own, with no page,
// no storage, and no network: what it can do is what this package has. Its bundle is one classic script.
//
//   import { number, plugin, results } from "@sharedcopper/plugin";
//
//   plugin({
//     area(app) {
//       let side = 0.002;
//       app.panel("area", "Area", () => [
//         number({ label: "Side", value: side, units: LENGTH, onChange: v => (side = v ?? 0) }),
//         results([{ label: "Area", value: side * side * 1e6, unit: "mm²" }]),
//       ]);
//     },
//   });
//
// The open board and schematic are in "@sharedcopper/plugin/design" (design.ts).
//
// A panel is a function that says what it holds now. It is asked again after everything a person does in it.

import { ask, listen, on, send, type Message } from "./port";
import { VERSION, type BarView, type ButtonView, type ChartView, type ChoiceView, type ColumnsView, type DrawingView, type EntryView, type GroupView, type ListView, type NumberView, type PagesView, type PanelInput, type PanelShow, type Shown, type PlotView, type PointAt, type ProgressView, type ResultsView, type SliderView, type SplitView, type SwitchView, type TableView, type TextView, type Tone, type View } from "./views";

export * from "./views";

type Handler = (value: never) => void;
/** A view that can hold what to do when a person uses it; such a view needs no id of its own. */
type With<V, H> = Omit<V, "type" | "id" | "items"> & { id?: string } & H;
/** A view as the plugin made it: with its functions, and maybe without an id. */
export type Built = { type: View["type"]; on?: Partial<Record<PanelInput["kind"], Handler>> } & Record<string, unknown>;
/** What a panel's function gives; what is false or null isn't there. */
export type Items = (Built | false | null | undefined)[];

const built = (type: View["type"], view: object, on?: Built["on"]): Built => ({ ...view, type, ...(on ? { on } : {}) });
/** @a o without its functions. */
function plain(o: object) {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => typeof v !== "function"));
}

export const text = (text: string, tone?: Tone) => built("text", { text, tone } satisfies Omit<TextView, "type">);
export const code = (text: string) => built("text", { text, code: true } satisfies Omit<TextView, "type">);
export const group = (title: string | undefined, items: Items) => built("group", { title, items } satisfies Omit<GroupView, "type" | "items"> & { items: Items });
export const columns = (items: Items) => built("columns", { items } satisfies Omit<ColumnsView, "type" | "items"> & { items: Items });
export const pages = (o: With<PagesView, { items: Items; onChange(value: string): void }>) => built("pages", { ...plain(o), items: o.items }, { change: o.onChange as Handler });
export const number = (o: With<NumberView, { onChange?(value: number | null): void }>) => built("number", plain(o), { change: o.onChange as Handler });
/** `onChange` hears of the values on the way, and `onDone` of the one that it is left at. */
export const slider = (o: With<SliderView, { onChange(value: number): void; onDone(value: number): void }>) => built("slider", plain(o), { change: o.onChange as Handler, done: o.onDone as Handler });
/** `onEnter`: the person pressed Enter in it. `onLeave`: they went on to something else. */
export const entry = (o: Omit<With<EntryView, { onChange(value: string): void; onPick?(preset: number): void; onEnter?(value: string): void; onLeave?(value: string): void }>, "leaves">) =>
  built("entry", { ...plain(o), leaves: !!o.onLeave }, { change: o.onChange as Handler, pick: o.onPick as Handler, done: o.onEnter as Handler, leave: o.onLeave as Handler });
export const choice = <T extends string>(o: Omit<With<ChoiceView, unknown>, "value" | "options"> & { value: T; options: { value: T; label: string }[]; onChange(value: T): void }) =>
  built("choice", plain(o), { change: o.onChange as unknown as Handler });
export const toggle = (o: With<SwitchView, { onChange(value: boolean): void }>) => built("switch", plain(o), { change: o.onChange as Handler });
export const button = (o: With<ButtonView, { onPress(): void }>) => built("button", plain(o), { press: o.onPress as Handler });
export const results = (rows: ResultsView["rows"], onRemove?: (which: string) => void) => built("results", { rows, ...(onRemove ? { label: "results" } : {}) }, onRemove && { remove: onRemove as Handler });
/** A cell can hold a control: `{ view: entry({ … }) }`. `onOpen`: a double-click, or Enter. */
export const table = (o: Omit<With<TableView, { onPick?(row: number): void; onOpen?(row: number): void }>, "rows"> & { rows: { cells: (string | Shown | { view: Built })[]; head?: boolean; picked?: boolean }[] }) =>
  built("table", plain(o), o.onPick && { pick: o.onPick as Handler, done: o.onOpen as Handler });
export const plot = (o: Omit<PlotView, "type">) => built("plot", o);
export const chart = (o: With<ChartView, { onRemove?(line: string): void }>) => built("chart", { id: "chart", ...plain(o), removable: !!o.onRemove }, { remove: o.onRemove as Handler });
export const list = (o: With<ListView, { onPick(value: string): void; onRemove?(value: string): void; onOpen?(value: string): void }>) =>
  built("list", plain(o), { pick: o.onPick as Handler, remove: o.onRemove as Handler, done: o.onOpen as Handler });
export const split = (side: Items, items: Items) => built("split", { side, items } satisfies Record<keyof Omit<SplitView, "type">, Items>);
export const bar = (items: Items) => built("bar", { items } satisfies Record<keyof Omit<BarView, "type">, Items>);
export const progress = (label: string, value: number | null) => built("progress", { label, value } satisfies Omit<ProgressView, "type">);
/** `onDown`: it was pressed; `onMove`: the pointer moved before `onUp`, where it was let go. */
export const drawing = (o: With<DrawingView, { onDown?(at: PointAt): void; onMove?(at: PointAt): void; onUp?(at: PointAt): void }>) =>
  o.onDown || o.onMove || o.onUp ? built("drawing", plain(o), { down: o.onDown as Handler, move: o.onMove as Handler, up: o.onUp as Handler }) : built("drawing", plain(o));

/** Units to give a number; the plugin then counts in the SI unit. */
export const LENGTH = [
  { label: "mm", scale: 1e-3 },
  { label: "µm", scale: 1e-6 },
  { label: "mil", scale: 2.54e-5 },
  { label: "in", scale: 0.0254 },
];
export const RESISTANCE = [
  { label: "Ω", scale: 1 },
  { label: "kΩ", scale: 1e3 },
  { label: "MΩ", scale: 1e6 },
];
export const FREQUENCY = [
  { label: "GHz", scale: 1e9 },
  { label: "MHz", scale: 1e6 },
  { label: "kHz", scale: 1e3 },
  { label: "Hz", scale: 1 },
];

export { Refused } from "./port";

export interface Panel {
  /** Show it as it is now, after something other than a person changed it. */
  update(): void;
  close(): void;
}

export interface PanelOptions {
  /** The person closed it. */
  onClose?(): void;
  /** Its size when it first opens, CSS px. Without a height it is as high as what it holds. */
  size?: { width: number; height?: number };
  /** It is used together with the design, so it starts under it, where both are seen; the person can make it a window. */
  below?: boolean;
}

/** What a plugin can do. */
export interface App {
  /** Open a panel (or bring it back to the front) that holds what @a view gives. */
  panel(id: string, title: string, view: () => Items, options?: PanelOptions): Panel;
  /** Give the app the numbers that a chart names @a name: @a values take the place of what there is from @a from on. */
  numbers(name: string, values: Float64Array, from?: number): Promise<void>;
  /** The app can let these go. */
  forget(names: string[]): Promise<void>;
  /** What this plugin kept for this person in this browser; null: nothing. */
  recall<T>(key: string): Promise<T | null>;
  /** Keep @a value (anything JSON can hold; null: forget it). */
  keep(key: string, value: unknown): Promise<void>;
  /** A file of the plugin's own package. */
  file(path: string): Promise<Uint8Array<ArrayBuffer>>;
  /** A file that the person chooses (@a accept: endings, such as ".csv"); null: none. Needs the permission "files", and only
   *  right after something they pressed, as the next two do. */
  open(accept?: string[]): Promise<{ name: string; data: Uint8Array<ArrayBuffer> } | null>;
  /** Save @a data as a file in the person's downloads. */
  save(name: string, data: Uint8Array | string): Promise<void>;
  /** Copy @a text. Needs the permission "clipboard". */
  copy(text: string): Promise<void>;
  /** Send a request to a host that the plugin has the permission "net:<host>" for. The app sends it, without cookies, and
   *  follows no redirect; the host has to allow it (CORS). */
  fetch(url: string, options?: { method?: string; headers?: Record<string, string>; body?: Uint8Array | string }): Promise<Answer>;
}

/** What a host answered. */
export interface Answer {
  /** The HTTP status is 200 to 299. */
  ok: boolean;
  status: number;
  /** By their names, in lower case. */
  headers: Record<string, string>;
  data: Uint8Array<ArrayBuffer>;
  text(): string;
  json<T>(): T;
}

interface Open {
  show(): void;
  input(m: PanelInput): void;
  closed(): void;
}

const panels = new Map<string, Open>();

/** @a items as they go to the app: each that has something to do gets an id, and what it does goes to @a on. */
function wire(items: Items, on: Map<string, NonNullable<Built["on"]>>): View[] {
  return items
    .filter((v) => !!v)
    .map(({ on: does, ...view }) => {
      for (const inside of ["side", "items"]) if (Array.isArray(view[inside])) view[inside] = wire(view[inside] as Items, on);
      if (view.type === "table")
        view.rows = (view.rows as { cells: (string | object)[] }[]).map((r) => ({ ...r, cells: r.cells.map((c) => (typeof c === "object" && "view" in c ? { view: wire([c.view as Built], on)[0] } : c)) }));
      if (!does) return view as unknown as View;
      const name = (view.id as string | undefined) ?? `${view.type}:${view.label}`;
      let id = name;
      for (let i = 2; on.has(id); i++) id = `${name}:${i}`;
      on.set(id, does);
      return { ...view, id } as unknown as View;
    });
}

function openPanel(id: string, title: string, view: () => Items, { onClose, size, below }: PanelOptions = {}): Panel {
  let on = new Map<string, NonNullable<Built["on"]>>();
  let seen = 0;
  let due = false;
  const open: Open = {
    show() {
      if (due) return;
      due = true;
      // (What else was typed by then is taken in first: one answer for all of it)
      setTimeout(() => {
        due = false;
        if (panels.get(id) !== open) return;
        const now: typeof on = new Map();
        const items = wire(view(), now);
        on = now;
        ask("panel.show", { panel: id, title, seen, items, size, below } satisfies PanelShow).catch((e) => console.error(e));
      });
    },
    input(m) {
      seen = Math.max(seen, m.n);
      on.get(m.id)?.[m.kind]?.(m.value as never);
      open.show();
    },
    closed() {
      if (panels.get(id) === open) panels.delete(id);
      onClose?.();
    },
  };
  panels.set(id, open);
  open.show();
  return {
    update: open.show,
    close() {
      if (panels.get(id) !== open) return;
      panels.delete(id);
      void ask("panel.close", { panel: id });
    },
  };
}

/** Numbers in one message: well under what it may have. */
const PART = 1 << 20;

const app: App = {
  panel: openPanel,
  recall: async <T>(key: string) => JSON.parse((await ask("keep.get", { key })).body ?? "null") as T | null,
  keep: (key, value) => ask("keep.set", { key, value }).then(() => undefined),
  async numbers(name, values, from = 0) {
    let at = 0;
    do {
      const part = values.slice(at, at + PART);
      await ask("numbers.set", { name, from: from + at }, new Uint8Array(part.buffer), true);
      at += PART;
    } while (at < values.length);
  },
  forget: (names) => ask("numbers.drop", { names }).then(() => undefined),
  file: async (path) => (await ask("package.read", { path })).data!,
  async open(accept = []) {
    const { body, data } = await ask("file.open", { accept });
    return data ? { ...(JSON.parse(body!) as { name: string }), data } : null;
  },
  save: (name, data) => ask("file.save", { name }, typeof data === "string" ? new TextEncoder().encode(data) : data).then(() => undefined),
  copy: (text) => ask("clipboard.write", { text }).then(() => undefined),
  async fetch(url, { method, headers, body: sent } = {}) {
    const { body, data = new Uint8Array() } = await ask("net.fetch", { url, method, headers }, typeof sent === "string" ? new TextEncoder().encode(sent) : sent);
    const { status, headers: got } = JSON.parse(body!) as { status: number; headers: Record<string, string> };
    const text = () => new TextDecoder().decode(data);
    return { ok: status >= 200 && status < 300, status, headers: got, data, text, json: () => JSON.parse(text()) };
  },
};

/** What the plugin does for each of its actions (plugin.json, "actions"), by the action's identifier; or one for all. */
export function plugin(actions: Record<string, (app: App) => void | Promise<void>> | ((action: string, app: App) => void | Promise<void>)) {
  const hear = async (m: Message) => {
    const body = m.body === undefined ? undefined : JSON.parse(m.body);
    if (m.t === "event") {
      on.get(m.method!)?.(body);
      if (m.method === "panel.input") panels.get((body as PanelInput).panel)?.input(body as PanelInput);
      else if (m.method === "panel.closed") panels.get((body as { panel: string }).panel)?.closed();
      return;
    }
    // (Only whether it can answer)
    if (m.method === "ping") return send({ t: "reply", id: m.id });
    try {
      const { action } = body as { action: string };
      const one = typeof actions === "function";
      if (m.method !== "action.run" || (!one && !Object.hasOwn(actions, action))) throw new Error(`There is no ${action ?? m.method}`);
      await (one ? actions(action, app) : actions[action](app));
      send({ t: "reply", id: m.id });
    } catch (e) {
      send({ t: "reply", id: m.id, error: { code: "failed", message: String((e as Error)?.message ?? e) } });
      throw e;
    }
  };
  listen(
    () => send({ t: "event", method: "ready", body: JSON.stringify({ version: VERSION }) }),
    (m) => void hear(m),
  );
}
