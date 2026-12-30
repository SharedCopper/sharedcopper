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
// A panel is a function that says what it holds now. It is asked again after everything a person does in it.

import { VERSION, type ButtonView, type ChoiceView, type ColumnsView, type DrawingView, type EntryView, type GroupView, type NumberView, type PagesView, type PanelInput, type PanelShow, type PlotView, type ResultsView, type SwitchView, type TableView, type TextView, type Tone, type View } from "./views";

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
export const group = (title: string | undefined, items: Items) => built("group", { title, items } satisfies Omit<GroupView, "type" | "items"> & { items: Items });
export const columns = (items: Items) => built("columns", { items } satisfies Omit<ColumnsView, "type" | "items"> & { items: Items });
export const pages = (o: With<PagesView, { items: Items; onChange(value: string): void }>) => built("pages", { ...plain(o), items: o.items }, { change: o.onChange as Handler });
export const number = (o: With<NumberView, { onChange?(value: number | null): void }>) => built("number", plain(o), { change: o.onChange as Handler });
export const entry = (o: With<EntryView, { onChange(value: string): void; onPick?(preset: number): void }>) => built("entry", plain(o), { change: o.onChange as Handler, pick: o.onPick as Handler });
export const choice = <T extends string>(o: Omit<With<ChoiceView, unknown>, "value" | "options"> & { value: T; options: { value: T; label: string }[]; onChange(value: T): void }) =>
  built("choice", plain(o), { change: o.onChange as unknown as Handler });
export const toggle = (o: With<SwitchView, { onChange(value: boolean): void }>) => built("switch", plain(o), { change: o.onChange as Handler });
export const button = (o: With<ButtonView, { onPress(): void }>) => built("button", plain(o), { press: o.onPress as Handler });
export const results = (rows: ResultsView["rows"]) => built("results", { rows });
export const table = (o: With<TableView, { onPick?(row: number): void }>) => built("table", plain(o), o.onPick && { pick: o.onPick as Handler });
export const plot = (o: Omit<PlotView, "type">) => built("plot", o);
export const drawing = (o: Omit<DrawingView, "type">) => built("drawing", o);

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

/** What the app refused: `code` is "not-allowed", "bad-request", "busy", or "failed". */
export class Refused extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface Panel {
  /** Show it as it is now, after something other than a person changed it. */
  update(): void;
  close(): void;
}

/** What a plugin can do. */
export interface App {
  /** Open a panel (or bring it back to the front) that holds what @a view gives. @a onClose: the person closed it. */
  panel(id: string, title: string, view: () => Items, onClose?: () => void): Panel;
  /** What this plugin kept for this person in this browser; null: nothing. */
  recall<T>(key: string): Promise<T | null>;
  /** Keep @a value (anything JSON can hold; null: forget it). */
  keep(key: string, value: unknown): Promise<void>;
  /** A file of the plugin's own package. */
  file(path: string): Promise<Uint8Array<ArrayBuffer>>;
}

interface Message {
  t: "call" | "reply" | "event";
  id?: number;
  method?: string;
  body?: string;
  data?: Uint8Array<ArrayBuffer>;
  error?: { code: string; message: string };
}

interface Open {
  show(): void;
  input(m: PanelInput): void;
  closed(): void;
}

let port: MessagePort;
let calls = 0;
const waiting = new Map<number, { resolve(m: Message): void; reject(e: Error): void }>();
const panels = new Map<string, Open>();

/** Call the app. */
function ask(method: string, body?: unknown): Promise<Message> {
  return new Promise((resolve, reject) => {
    const id = ++calls;
    waiting.set(id, { resolve, reject });
    port.postMessage({ t: "call", id, method, body: JSON.stringify(body) });
  });
}

/** @a items as they go to the app: each that has something to do gets an id, and what it does goes to @a on. */
function wire(items: Items, on: Map<string, NonNullable<Built["on"]>>): View[] {
  return items
    .filter((v) => !!v)
    .map(({ on: does, ...view }) => {
      if (Array.isArray(view.items)) view.items = wire(view.items as Items, on);
      if (!does) return view as unknown as View;
      const name = (view.id as string | undefined) ?? `${view.type}:${view.label}`;
      let id = name;
      for (let i = 2; on.has(id); i++) id = `${name}:${i}`;
      on.set(id, does);
      return { ...view, id } as unknown as View;
    });
}

function openPanel(id: string, title: string, view: () => Items, onClose?: () => void): Panel {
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
        ask("panel.show", { panel: id, title, seen, items } satisfies PanelShow).catch((e) => console.error(e));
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

const app: App = {
  panel: openPanel,
  recall: async <T>(key: string) => JSON.parse((await ask("keep.get", { key })).body ?? "null") as T | null,
  keep: (key, value) => ask("keep.set", { key, value }).then(() => undefined),
  file: async (path) => (await ask("package.read", { path })).data!,
};

/** What the plugin does for each of its actions (plugin.json, "actions"), by the action's entry point. */
export function plugin(actions: Record<string, (app: App) => void | Promise<void>>) {
  const hear = async (m: Message) => {
    if (m.t === "reply") {
      const w = waiting.get(m.id!);
      waiting.delete(m.id!);
      if (m.error) w?.reject(new Refused(m.error.code, m.error.message));
      else w?.resolve(m);
      return;
    }
    const body = m.body === undefined ? undefined : JSON.parse(m.body);
    if (m.t === "event") {
      if (m.method === "panel.input") panels.get((body as PanelInput).panel)?.input(body as PanelInput);
      else if (m.method === "panel.closed") panels.get((body as { panel: string }).panel)?.closed();
      return;
    }
    // (Only whether it can answer)
    if (m.method === "ping") return port.postMessage({ t: "reply", id: m.id });
    try {
      const { action } = body as { action: string };
      if (m.method !== "action.run" || !Object.hasOwn(actions, action)) throw new Error(`There is no ${action ?? m.method}`);
      await actions[action](app);
      port.postMessage({ t: "reply", id: m.id });
    } catch (e) {
      port.postMessage({ t: "reply", id: m.id, error: { code: "failed", message: String((e as Error)?.message ?? e) } });
      throw e;
    }
  };
  self.onmessage = (e: MessageEvent) => {
    if (port || !e.ports[0]) return;
    port = e.ports[0];
    port.onmessage = (m) => void hear(m.data as Message);
    port.postMessage({ t: "event", method: "ready", body: JSON.stringify({ version: VERSION }) });
  };
}
