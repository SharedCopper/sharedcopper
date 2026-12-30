// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The PCB Calculator: one panel with a page for each kind of number that a board needs. Everything follows what is typed
// at once. What was typed is kept for the next time.

import { pages as pagesView, plugin, type App, type Panel } from "@sharedcopper/plugin";
import { Engine } from "./engine";
import { Form, type Page, type State } from "./form";
import { lines } from "./pages/lines";
import { attenuators, colors, dividers, eseries, resistors, wavelength } from "./pages/passives";
import { cables, fusing, regulators, tracks, vias } from "./pages/power";
import { classes, corrosion, holes, insulation, spacing } from "./pages/rules";

const GROUPS: { label: string; pages: Page[] }[] = [
  { label: "Current", pages: [tracks, vias, cables, fusing, regulators] },
  { label: "Signals", pages: [lines, attenuators, wavelength] },
  { label: "Resistors", pages: [resistors, dividers, eseries, colors] },
  { label: "Rules", pages: [spacing, insulation, holes, classes, corrosion] },
];
const PAGES = GROUPS.flatMap((g) => g.pages);
const KEEP_MS = 400;

interface Kept {
  page: string;
  pages: Record<string, State>;
}

/** @a kept in the shape that @a page has now: it may be from an older version of it. */
function restore(page: Page, kept: State | undefined): State {
  const s: State = { ...page.start };
  for (const [k, first] of Object.entries(page.start)) {
    const v = kept?.[k];
    if (v === undefined) continue;
    const number = first === null || typeof first === "number";
    if (number ? v === null || typeof v === "number" : typeof v === typeof first && Array.isArray(v) === Array.isArray(first)) s[k] = v;
  }
  return s;
}

let panel: Promise<Panel> | null = null;

async function open(app: App): Promise<Panel> {
  const [kept, wasm] = await Promise.all([app.recall<Kept>("state"), app.file("calc.wasm")]);
  const engine = await Engine.load(wasm);
  const forms = new Map(PAGES.map((p) => [p.id, new Form(engine, p, restore(p, kept?.pages?.[p.id]))]));
  let page = PAGES.find((p) => p.id === kept?.page) ?? PAGES[0];

  let was = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save = () => {
    clearTimeout(timer);
    const now = { page: page.id, pages: Object.fromEntries([...forms].map(([id, f]) => [id, f.s])) } satisfies Kept;
    const text = JSON.stringify(now);
    if (text === was) return;
    was = text;
    app.keep("state", now).catch((e) => console.warn(e));
  };

  return app.panel(
    "calculator",
    "PCB Calculator",
    () => {
      clearTimeout(timer);
      timer = setTimeout(save, KEEP_MS);
      return [
        pagesView({
          id: "page",
          label: "Calculators",
          value: page.id,
          groups: GROUPS.map((g) => ({ label: g.label, pages: g.pages.map((p) => ({ value: p.id, label: p.label })) })),
          items: page.view(forms.get(page.id)!),
          onChange: (id) => (page = PAGES.find((p) => p.id === id) ?? page),
        }),
      ];
    },
    {
      onClose() {
        panel = null;
        save();
      },
    },
  );
}

plugin({
  async calculator(app) {
    if (panel) return (await panel).update();
    panel = open(app);
    panel.catch(() => (panel = null));
    await panel;
  },
});
