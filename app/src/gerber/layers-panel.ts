// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Gerber viewer's layers, the one drawn on top first: the eye shows or hides one, its color opens the palette, its
// name makes it the active layer (on top, the others dimmed), and it's dragged to another place. The rest is in its menu.

import { PopupMenu, type MenuItem } from "../collab/menu";
import { iconSvg } from "../icons";
import { h } from "../pages/ui";
import { shownKey } from "../shortcut-key";
import type { GerberDoc } from "./doc";
import { fileName, layerTitle, sideOf } from "./names";
import type { GerberLayer } from "./types";

/** What a row's menu does that needs a dialog. */
export interface LayerActions {
  color(l: GerberLayer): void;
  position(l: GerberLayer): void;
  drillFormat(l: GerberLayer): void;
  picture(l: GerberLayer): void;
  compare(l: GerberLayer): void;
}

interface Row {
  el: HTMLElement;
  eye: HTMLButtonElement;
  swatch: HTMLButtonElement;
  name: HTMLButtonElement;
  title: HTMLElement;
  file: HTMLElement;
  flag: HTMLElement;
}

/** How far a press moves before it drags the layer, CSS px. */
const DRAG_AFTER = 5;

export class LayersPanel {
  private readonly rows = new Map<number, Row>();
  private readonly list = h("div", { className: "gv-layers", role: "group", "aria-label": "Layers, from the top" });
  private readonly line = h("div", { className: "gv-drop-line", hidden: true });
  private readonly menu = new PopupMenu(document.body);
  private readonly presets: [HTMLButtonElement, (l: GerberLayer) => boolean][] = [];

  constructor(
    host: HTMLElement,
    private readonly doc: GerberDoc,
    private readonly actions: LayerActions,
    private readonly failed: (e: unknown) => void,
  ) {
    const preset = (text: string, label: string, which: (l: GerberLayer) => boolean) => {
      const b = h("button", { type: "button", text, "aria-label": label, onclick: () => void doc.showOnly(which).catch(failed) });
      this.presets.push([b, which]);
      return b;
    };
    host.append(
      h(
        "div",
        { className: "dock-head" },
        h("h2", { text: "Layers" }),
        h(
          "div",
          { className: "layer-presets", role: "group", "aria-label": "Show layers" },
          preset("All", "Show all layers", () => true),
          preset("Front", "Show only the front's layers", (l) => ["front", "both"].includes(sideOf(l))),
          preset("Back", "Show only the back's layers", (l) => ["back", "both"].includes(sideOf(l))),
          preset("None", "Hide all layers", () => false),
        ),
      ),
      this.list,
    );
    doc.onChange((what) => {
      if (what === "layers") this.render();
      else if (what === "options") this.sync();
    });
  }

  private render() {
    const { layers } = this.doc;
    const open = new Set(layers.map((l) => l.id));
    for (const [id, row] of this.rows) {
      if (open.has(id)) continue;
      row.el.remove();
      this.rows.delete(id);
    }
    // (The rows stay as they are when only their order changes, with the focus in them)
    const focused = document.activeElement as HTMLElement | null;
    for (const [i, l] of layers.entries()) {
      let row = this.rows.get(l.id);
      if (!row) this.rows.set(l.id, (row = this.row(l.id)));
      if (this.list.children[i] !== row.el) this.list.insertBefore(row.el, this.list.children[i] ?? null);
    }
    this.list.append(this.line);
    if (focused && this.list.contains(focused) && document.activeElement !== focused) focused.focus();
    this.sync();
  }

  private row(id: number): Row {
    const layer = () => this.doc.layer(id)!;
    const run = (p: Promise<unknown>) => void p.catch(this.failed);
    const eye = h("button", {
      type: "button",
      className: "icon-btn gv-eye",
      onclick: (e) => ((e as MouseEvent).altKey ? run(this.doc.showOnly((l) => l.id === id)) : run(this.doc.show(layer(), !layer().visible))),
    });
    const swatch = h("button", { type: "button", className: "gv-swatch", onclick: () => this.actions.color(layer()) }, h("span", { className: "swatch" }));
    const title = h("span", { className: "gv-layer-title" });
    const file = h("span", { className: "gv-layer-file" });
    const flag = h("span", { className: "gv-flag", role: "img", hidden: true });
    flag.innerHTML = iconSvg("warning");
    const name = h("button", { type: "button", className: "gv-layer-name", onclick: () => run(this.doc.activate(layer())) }, title, file);
    const more = h("button", { type: "button", className: "icon-btn gv-more", "aria-haspopup": "menu", "aria-expanded": "false" });
    more.innerHTML = iconSvg("more");
    more.addEventListener("click", () => {
      const r = more.getBoundingClientRect();
      this.openMenu(layer(), { x: r.right, y: r.bottom + 2 }, more);
    });
    const el = h("div", { className: "gv-layer", "data-layer": String(id) }, eye, swatch, name, flag, more);
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      this.openMenu(layer(), { x: e.clientX, y: e.clientY }, name);
    });
    name.addEventListener("keydown", (e) => {
      const step = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
      if (!step) return;
      e.preventDefault();
      e.stopPropagation();
      const i = this.doc.layers.indexOf(layer());
      if (e.altKey) run(this.doc.move(layer(), i + step));
      else this.rows.get(this.doc.layers[i + step]?.id)?.name.focus();
    });
    this.draggable(el, name, layer);
    return { el, eye, swatch, name, title, file, flag };
  }

  /** A mouse drags a row by its name to another place (a finger scrolls the list: the menu moves the layer). */
  private draggable(el: HTMLElement, name: HTMLElement, layer: () => GerberLayer) {
    let from: { y: number; dragging: boolean; to: number } | null = null;
    const end = () => {
      from = null;
      el.classList.remove("dragging");
      this.line.hidden = true;
    };
    name.addEventListener("pointerdown", (e) => {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      from = { y: e.clientY, dragging: false, to: -1 };
    });
    name.addEventListener("pointermove", (e) => {
      if (!from) return;
      if (!from.dragging) {
        if (Math.abs(e.clientY - from.y) < DRAG_AFTER) return;
        from.dragging = true;
        name.setPointerCapture(e.pointerId);
        el.classList.add("dragging");
      }
      // Near an end of the list, it scrolls
      const box = this.list.getBoundingClientRect();
      if (e.clientY < box.top + 20) this.list.scrollTop -= 12;
      else if (e.clientY > box.bottom - 20) this.list.scrollTop += 12;
      const rows = this.doc.layers.map((l) => this.rows.get(l.id)!.el);
      const before = rows.findIndex((r) => {
        const b = r.getBoundingClientRect();
        return e.clientY < b.top + b.height / 2;
      });
      from.to = before < 0 ? rows.length : before;
      const at = rows[from.to] ?? rows[rows.length - 1];
      this.line.hidden = false;
      this.line.style.top = `${at.offsetTop + (rows[from.to] ? 0 : at.offsetHeight)}px`;
    });
    name.addEventListener("pointerup", () => {
      const drag = from;
      end();
      if (!drag?.dragging) return;
      // (The press was a drag, not a click)
      const eat = (e: Event) => e.stopImmediatePropagation();
      name.addEventListener("click", eat, true);
      setTimeout(() => name.removeEventListener("click", eat, true));
      const at = this.doc.layers.indexOf(layer());
      void this.doc.move(layer(), drag.to > at ? drag.to - 1 : drag.to).catch(this.failed);
    });
    name.addEventListener("pointercancel", end);
  }

  private openMenu(l: GerberLayer, at: { x: number; y: number }, returnFocus: HTMLElement) {
    const { doc } = this;
    const i = doc.layers.indexOf(l);
    const several = doc.layers.length > 1;
    const items: MenuItem[] = [
      { id: "only", label: "Show Only This Layer", accel: "", icon: "eye" },
      "separator",
      { id: "up", label: "Move Up", key: shownKey("Alt+↑"), accel: "", disabled: i === 0 },
      { id: "down", label: "Move Down", key: shownKey("Alt+↓"), accel: "", disabled: i === doc.layers.length - 1 },
      { id: "color", label: "Color…", accel: "", icon: "palette" },
      { id: "position", label: "Position…", accel: "", icon: "position" },
      ...(l.assumed ? [{ id: "drill", label: "Drill File Format…", accel: "" }] : []),
      "separator",
      { id: "picture", label: "Save as Image…", accel: "", icon: "image" },
      { id: "compare", label: "Compare With…", accel: "", disabled: !several },
      "separator",
      { id: "close", label: "Close File", accel: "", icon: "close" },
    ];
    const button = returnFocus.classList.contains("gv-more") ? returnFocus : null;
    const closed = () => button?.setAttribute("aria-expanded", "false");
    button?.setAttribute("aria-expanded", "true");
    this.menu.open({
      at,
      label: `${layerTitle(l)}: actions`,
      returnFocus,
      items,
      onCancel: closed,
      onChoose: (id) => {
        closed();
        const run = (p: Promise<unknown>) => void p.catch(this.failed);
        if (id === "only") run(doc.showOnly((x) => x === l));
        else if (id === "up") run(doc.move(l, i - 1));
        else if (id === "down") run(doc.move(l, i + 1));
        else if (id === "color") this.actions.color(l);
        else if (id === "position") this.actions.position(l);
        else if (id === "drill") this.actions.drillFormat(l);
        else if (id === "picture") this.actions.picture(l);
        else if (id === "compare") this.actions.compare(l);
        else if (id === "close") run(doc.close(l));
      },
    });
  }

  private sync() {
    const { layers, active } = this.doc;
    for (const l of layers) {
      const row = this.rows.get(l.id);
      if (!row) continue;
      const title = layerTitle(l);
      const file = fileName(l.name);
      row.title.textContent = title;
      row.file.textContent = title === file ? "" : file;
      row.eye.setAttribute("aria-label", `Show ${title}`);
      if (row.eye.getAttribute("aria-pressed") !== String(l.visible)) {
        row.eye.setAttribute("aria-pressed", String(l.visible));
        row.eye.innerHTML = iconSvg(l.visible ? "eye" : "eyeOff");
      }
      row.el.classList.toggle("off", !l.visible);
      row.swatch.setAttribute("aria-label", `Color of ${title}`);
      (row.swatch.firstElementChild as HTMLElement).style.background = l.color;
      row.name.setAttribute("aria-pressed", String(l === active));
      row.el.querySelector(".gv-more")!.setAttribute("aria-label", `Actions for ${title}`);
      const trouble = l.messages.length > 0 || !!l.missingApertures;
      row.flag.hidden = !trouble;
      row.flag.setAttribute("aria-label", "The file has problems. Make the layer active to read them.");
    }
    for (const [b, which] of this.presets) {
      b.setAttribute("aria-pressed", String(layers.length > 0 && layers.every((l) => l.visible === which(l))));
      b.disabled = !layers.length;
    }
  }
}
