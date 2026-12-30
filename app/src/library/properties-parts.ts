// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What Symbol Properties and Footprint Properties are made of: labeled inputs, lists of texts, and embedded files.

import { Switch } from "../collab/controls";
import { iconSvg, type IconName } from "../icons";
import { h } from "../pages/ui";
import type { SymProperties, SymPropertyChanges } from "../protocol";
import type { HeldFile } from "../view3d/models";

type Embedded = SymProperties["embedded"];
type EmbeddedChanges = NonNullable<SymPropertyChanges["embedded"]>;

export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KiB` : `${(n / 1024 / 1024).toFixed(1)} MiB`);

const ICONS = { up: "chevronUp", down: "chevronDown", remove: "close", show: "fit" } as const satisfies Record<string, IconName>;

export function iconButton(label: string, icon: keyof typeof ICONS, run: () => void) {
  const b = h("button", { type: "button", className: `icon-btn${icon === "remove" ? " danger-hover" : ""}`, "aria-label": label, onclick: run });
  b.innerHTML = iconSvg(ICONS[icon]);
  return b;
}

export function textInput(label: string, value: string, attrs: Record<string, string> = {}) {
  return h("input", { type: "text", value, autocomplete: "off", spellcheck: "false", "aria-label": label, ...attrs });
}

export function field(label: string, input: HTMLElement, note = "") {
  input.removeAttribute("aria-label");
  return h("label", { className: "field" }, h("span", { text: label }), input, note && h("span", { className: "dlg-note", text: note }));
}

export const group = (title: string, ...children: (Node | false)[]) => h("div", { className: "symbol-group", role: "group", "aria-label": title }, h("div", { className: "props-group", "aria-hidden": "true", text: title }), ...children);
export const note = (text: string) => h("p", { className: "dlg-note", text });

/** Texts in order, each with Up, Down, and Remove. */
export class TextList {
  readonly el = h("div", { className: "symbol-list" });
  private readonly rows = h("div", { className: "symbol-list" });
  private values: string[];

  constructor(
    private readonly noun: string,
    values: string[],
    private readonly ordered: boolean,
    private readonly onChange: () => void = () => {},
  ) {
    this.values = [...values];
    this.el.append(this.rows, h("div", {}, h("button", { type: "button", text: `Add ${noun}`, onclick: () => this.add() })));
    this.render();
  }

  get() {
    return this.values.map((v) => v.trim()).filter(Boolean);
  }

  private add() {
    this.values.push("");
    this.render();
    this.rows.querySelector<HTMLInputElement>(".symbol-list-row:last-child input")?.focus();
  }

  private move(i: number, by: number) {
    [this.values[i], this.values[i + by]] = [this.values[i + by], this.values[i]];
    this.render();
    this.onChange();
    this.rows.querySelectorAll<HTMLInputElement>("input")[i + by]?.focus();
  }

  private render() {
    this.rows.replaceChildren(
      ...this.values.map((v, i) => {
        const name = `${this.noun} ${i + 1}`;
        const input = textInput(name, v);
        input.addEventListener("input", () => {
          this.values[i] = input.value;
          this.onChange();
        });
        const up = iconButton(`Move ${name} up`, "up", () => this.move(i, -1));
        const down = iconButton(`Move ${name} down`, "down", () => this.move(i, 1));
        up.disabled = i === 0;
        down.disabled = i === this.values.length - 1;
        const remove = iconButton(`Remove ${name}`, "remove", () => {
          this.values.splice(i, 1);
          this.render();
          this.onChange();
        });
        return h("div", { className: "symbol-list-row" }, input, ...(this.ordered ? [up, down] : []), remove);
      }),
    );
  }
}

/** Embedded files (PANEL_EMBEDDED_FILES). */
export class FilesPage {
  readonly el = h("div", { className: "dlg-stack" });
  private readonly list = h("ul", { className: "setup-fields", "aria-label": "Embedded files" });
  private readonly added: { id: number; name: string; data: string; size: number }[] = [];
  private ids = 0;
  private readonly removed = new Set<string>();
  private readonly fonts: Switch;

  constructor(
    private readonly embedded: Embedded,
    private readonly read: (name: string) => Promise<string>,
    private readonly status: (text: string) => void,
  ) {
    this.fonts = new Switch("Embed fonts", embedded.embedded_fonts);
    const picker = h("input", { type: "file", multiple: true, hidden: true, "aria-hidden": "true" });
    picker.addEventListener("change", () => void this.add([...(picker.files ?? [])]).finally(() => (picker.value = "")));
    this.el.append(this.list, h("div", { className: "props-actions" }, h("button", { type: "button", text: "Add File…", onclick: () => picker.click() }), picker), this.fonts.el);
    this.render();
  }

  async add(files: File[]) {
    for (const f of files) {
      const data = new Uint8Array(await f.arrayBuffer());
      let s = "";
      for (let i = 0; i < data.length; i += 0x8000) s += String.fromCharCode(...data.subarray(i, i + 0x8000));
      const at = this.added.findIndex((a) => a.name === f.name);
      this.added.splice(at < 0 ? this.added.length : at, at < 0 ? 0 : 1, { id: ++this.ids, name: f.name, data: btoa(s), size: f.size });
    }
    this.render();
  }

  /** The page's copy of file @a name: one added here, or (@a kept) one that is embedded already. */
  held(name: string, kept: boolean): HeldFile | null {
    const added = this.added.find((a) => a.name === name);
    const blob = (data: string) => new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]);
    if (added) return { key: `added ${added.id}`, data: async () => blob(added.data) };
    return kept && this.embedded.files[name] && !this.removed.has(name) ? { key: "embedded", data: async () => blob(await this.read(name)) } : null;
  }

  /** (A name that isn't there is no matter.) */
  remove(name: string) {
    const at = this.added.findIndex((a) => a.name === name);
    if (at >= 0) this.added.splice(at, 1);
    if (this.embedded.files[name]) this.removed.add(name);
    this.render();
  }

  private async download(name: string) {
    const bytes = Uint8Array.from(atob(await this.read(name)), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes]));
    h("a", { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  private render() {
    const kept = Object.entries(this.embedded.files).filter(([name]) => !this.removed.has(name) && !this.added.some((a) => a.name === name));
    const row = (name: string, about: string, ...buttons: HTMLElement[]) =>
      h("li", { "data-file": name }, h("strong", { text: name }), h("div", { className: "dlg-note", text: about }), h("div", { className: "props-actions" }, ...buttons));
    this.list.replaceChildren(
      ...kept.map(([name, f]) =>
        row(
          name,
          `${f.type}, ${size(f.size)}`,
          h("button", { type: "button", "aria-label": `Download ${name}`, text: "Download", onclick: () => void this.download(name).catch((e) => this.status(String(e))) }),
          h("button", { type: "button", "aria-label": `Remove ${name}`, text: "Remove", onclick: () => (this.removed.add(name), this.render()) }),
        ),
      ),
      ...this.added.map((a, i) => row(a.name, `Added, ${size(a.size)}`, h("button", { type: "button", "aria-label": `Remove ${a.name}`, text: "Remove", onclick: () => (this.added.splice(i, 1), this.render()) }))),
      ...(kept.length || this.added.length ? [] : [h("li", { className: "dlg-note", text: "No embedded files." })]),
    );
  }

  changes(): EmbeddedChanges | undefined {
    const fonts = this.fonts.get();
    const changed = fonts !== this.embedded.embedded_fonts;
    if (!changed && !this.added.length && !this.removed.size) return undefined;
    return {
      ...(changed ? { fonts } : {}),
      ...(this.added.length ? { add: this.added.map(({ name, data }) => ({ name, data })) } : {}),
      ...(this.removed.size ? { remove: [...this.removed] } : {}),
    };
  }
}
