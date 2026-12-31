// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The footprint wizard: a kind of package (packages.ts), its sizes, and what they make, drawn by KiCad's engine as they are
// typed. The size that has the keyboard is drawn on the footprint too, so nobody has to guess what it measures.

import type { CoreClient } from "../../client";
import { Entry, labelled, Segmented, Switch } from "../../collab/controls";
import { DialogShell } from "../../collab/dialog-shell";
import { drawPreview } from "../../collab/footprints";
import { h } from "../../pages/ui";
import type { TextPreview } from "../../protocol";
import { group } from "../properties-parts";
import { dimension, type Line, padNumbers } from "./dimension";
import { defaults, type Made, type Package, PACKAGES, type Param, type Values, wrong } from "./packages";

const NM = 1e6;

export interface WizardDeps {
  client: CoreClient;
  /** Put a footprint in the library, from its file's text. An error's text, or "". */
  add(text: string): Promise<string>;
  /** The names that are taken. */
  names(): string[];
}

/** What was typed for each kind, for the next footprint: this page's. */
const typed = new Map<string, Values>();
let last = PACKAGES[0].id;

export function openFootprintWizard({ client, add, names }: WizardDeps) {
  let kind: Package = PACKAGES.find((p) => p.id === last)!;
  let values: Values = {};
  let made: Made | null = null;
  let drawn: TextPreview | null = null;
  /** The size drawn on the footprint. */
  let shown = "";
  /** The user's own name for it is in the field, not the kind's. */
  let ownName = false;
  /** What is typed that isn't a value, by size: why. */
  const bad = new Map<string, string>();

  const shell = new DialogShell(
    "footprint-wizard",
    "Footprint Wizard",
    "Add to Library",
    async () => {
      if (!made) return false;
      const error = await add(named(made, name.value.trim() || made.name));
      if (error) shell.error.textContent = /[.!?]$/.test(error) ? error : `${error}.`;
      return !error;
    },
    "footprint-wizard",
  );
  shell.dialog.classList.add("fp-wizard");
  shell.error.id = "footprint-wizard-error";

  // ---- The kinds of package
  const buttons = PACKAGES.map((p) =>
    h(
      "button",
      { type: "button", role: "radio", className: "wizard-kind", "data-kind": p.id, onclick: () => choose(p) },
      h("span", { className: "wizard-kind-name", text: p.name }),
      h("span", { className: "wizard-kind-hint", text: p.hint }),
    ),
  );
  const kinds = h("div", { className: "wizard-kinds", role: "radiogroup", "aria-label": "Package" }, ...buttons);
  kinds.addEventListener("keydown", (e) => {
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const to: Record<string, number> = { ArrowDown: i + 1, ArrowRight: i + 1, ArrowUp: i - 1, ArrowLeft: i - 1, Home: 0, End: buttons.length - 1 };
    if (i < 0 || to[e.key] === undefined) return;
    e.preventDefault();
    const next = (to[e.key] + buttons.length) % buttons.length;
    choose(PACKAGES[next]);
    buttons[next].focus();
  });

  // ---- Its sizes
  const sizes = h("div", { className: "wizard-sizes" });
  let controls: { p: Param; el: HTMLElement }[] = [];

  const entryOf = (p: Param) => {
    const scale = p.kind === "length" ? NM : 1;
    const entry = new Entry(p.label, p.kind === "percent" ? "number" : (p.kind as "length" | "count" | "angle"), (values[p.key] as number) * scale, { unit: p.kind === "percent" ? "%" : "" });
    const { input } = entry;
    input.name = p.key;
    input.addEventListener("input", () => {
      const v = entry.value();
      const error = wrong(p, v === null ? null : v / scale);
      if (error) {
        bad.set(p.key, error);
        input.setAttribute("aria-invalid", "true");
        input.setAttribute("aria-describedby", shell.error.id);
      } else {
        bad.delete(p.key);
        input.removeAttribute("aria-invalid");
        input.removeAttribute("aria-describedby");
        values[p.key] = v! / scale;
      }
      update();
    });
    input.addEventListener("focus", () => show(p.key));
    input.addEventListener("blur", () => show(""));
    // (The arrows step a count)
    if (p.kind !== "count") return entry.el;
    input.addEventListener("keydown", (e) => {
      const by = { ArrowUp: 1, ArrowDown: -1 }[e.key];
      const v = entry.value();
      if (!by || v === null) return;
      e.preventDefault();
      entry.setValue(Math.min(p.max!, Math.max(p.min!, v + by * (p.step ?? 1))));
      input.dispatchEvent(new Event("input"));
    });
    return entry.el;
  };

  const control = (p: Param): HTMLElement => {
    const set = (v: string | boolean) => {
      values[p.key] = v;
      update();
    };
    if (p.kind === "switch") return new Switch(p.label, !!values[p.key], set).el;
    if (p.kind === "choice") return labelled(p.label, new Segmented(p.label, p.choices!, String(values[p.key]), set).el);
    return entryOf(p);
  };

  // ---- What they make
  const canvas = h("canvas", { className: "wizard-preview", role: "img" });
  const facts = h("p", { className: "dlg-note wizard-facts", role: "status" });
  const name = h("input", { type: "text", autocomplete: "off", spellcheck: "false", name: "name" });
  name.addEventListener("input", () => {
    ownName = !!name.value.trim() && name.value !== made?.name;
    checkName();
  });
  name.addEventListener("blur", () => {
    if (!name.value.trim() && made) name.value = made.name;
    checkName();
  });

  const draw = () => {
    const { clientWidth, clientHeight } = canvas;
    if (!clientWidth) return;
    canvas.width = Math.round(clientWidth * devicePixelRatio);
    canvas.height = Math.round(clientHeight * devicePixelRatio);
    const fit = drawPreview(canvas, drawn?.ok ? drawn : null);
    if (!fit || !made) return;
    const placed = (l: Line) => l.map((v, i) => v * NM * fit.k + (i % 2 ? fit.oy : fit.ox)) as Line;
    padNumbers(canvas, made.numbered.map(({ number, box }) => ({ number, box: placed(box) })));
    const dim = shown && made.dims[shown];
    if (dim) dimension(canvas, placed(dim), `${values[shown]} mm`);
  };
  const sized = new ResizeObserver(draw);
  const show = (key: string) => {
    shown = key;
    draw();
  };

  let asked = 0;
  let asking = false;
  /** The picture of what is made now. While one is on its way, only the newest after it is asked for. */
  const picture = async () => {
    asked++;
    if (asking) return;
    asking = true;
    try {
      for (let at = 0; at !== asked; ) {
        at = asked;
        if (!made) continue;
        const { preview } = await client.request("sharedcopper.fplibdoc.v1.TextPreview", { text: made.text });
        if (!preview.ok) throw new Error(preview.error);
        drawn = preview;
        draw();
      }
    } finally {
      asking = false;
    }
  };

  const checkName = () => {
    const taken = !!made && names().some((x) => x.toLowerCase() === name.value.trim().toLowerCase());
    if (taken) name.setAttribute("aria-invalid", "true");
    else name.removeAttribute("aria-invalid");
    name.setAttribute("aria-describedby", shell.error.id);
    if (made) shell.error.textContent = taken ? "This library has a footprint with that name." : "";
    shell.ok.disabled = !made || taken;
  };

  /** Make it from the values as they are. */
  const update = () => {
    typed.set(kind.id, { ...values });
    for (const { p, el } of controls) el.hidden = !!p.when && !p.when(values);
    const wrongOne = controls.find(({ p, el }) => !el.hidden && bad.has(p.key));
    let error = wrongOne ? bad.get(wrongOne.p.key)! : "";
    made = null;
    if (!error) {
      try {
        made = kind.make(values);
      } catch (e) {
        error = (e as Error).message;
      }
    }
    canvas.classList.toggle("stale", !made);
    shell.error.textContent = error;
    if (made) {
      if (!ownName) name.value = made.name;
      facts.textContent = `${made.pads} pad${made.pads === 1 ? "" : "s"}`;
      canvas.setAttribute("aria-label", `${made.name}, ${facts.textContent}`);
    }
    checkName();
    void picture().catch((e) => (shell.error.textContent = String(e)));
  };

  const choose = (p: Package) => {
    kind = p;
    last = p.id;
    values = { ...(typed.get(p.id) ?? defaults(p)) };
    bad.clear();
    shown = "";
    PACKAGES.forEach((q, i) => {
      buttons[i].setAttribute("aria-checked", String(q === p));
      buttons[i].tabIndex = q === p ? 0 : -1;
    });
    controls = p.params.map((x) => ({ p: x, el: control(x) }));
    const reset = h("button", { type: "button", text: "Reset Sizes" });
    reset.addEventListener("click", () => {
      typed.delete(p.id);
      choose(p);
      sizes.querySelector("input")?.focus();
    });
    const groups = [...new Set(p.params.map((x) => x.group))];
    sizes.replaceChildren(...groups.map((g) => group(g, ...controls.filter((c) => c.p.group === g).map((c) => c.el))), h("div", {}, reset));
    sizes.scrollTop = 0;
    update();
  };

  const result = h("div", { className: "wizard-result" }, canvas, facts, h("label", { className: "field" }, h("span", { text: "Name" }), name));
  shell.body.append(h("div", { className: "wizard-body" }, kinds, sizes, result));
  shell.dialog.addEventListener("close", () => {
    sized.disconnect();
    shell.dialog.remove();
  });
  choose(kind);
  shell.open();
  sized.observe(canvas);
  const chosen = buttons[PACKAGES.indexOf(kind)];
  chosen.focus();
  chosen.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** The file's text under another name (its name, and the value that repeats it). */
const named = (made: Made, name: string) => (name === made.name ? made.text : made.text.replaceAll(JSON.stringify(made.name), JSON.stringify(name)));
