// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The editors' keyboard shortcut overlay (plans/app-docs.md): ? or the toolbar's help button opens it. Its tables
// are the user guide's shortcuts page (docs/guide/shortcuts.md, read at build time by guide-plugin.ts), so the
// overlay and the guide can't disagree. The editor the user is in is shown first, then "Everywhere", but for the
// Gerber viewer, which edits nothing: its own section has all of its keys.

import shortcutsPage from "../../docs/guide/shortcuts.md";
import { Segmented } from "./collab/controls";
import type { ShortcutSection } from "./docs/types";

export type Editor = "Board editor" | "3D view" | "Schematic editor" | "Symbol editor" | "Footprint editor" | "Drawing sheet editor" | "Gerber viewer";

const sections = shortcutsPage.shortcuts!;
const section = (name: string): ShortcutSection => sections.find((s) => s.name === name)!;

/** A key or chord ("Ctrl+Shift+L") as <kbd>s joined by +. */
function chord(keys: string): HTMLElement {
  const out = document.createElement("span");
  out.className = "chord";
  keys.split(/\+(?=.)/).forEach((k, i) => {
    if (i) out.append("+");
    const kbd = document.createElement("kbd");
    kbd.textContent = k;
    out.append(kbd);
  });
  return out;
}

function table(s: ShortcutSection): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "shortcut-section";
  for (const g of s.groups) {
    if (g.name) {
      const h = document.createElement("h4");
      h.textContent = g.name;
      wrap.append(h);
    }
    const dl = document.createElement("dl");
    for (const r of g.rows) {
      const dt = document.createElement("dt");
      r.keys.forEach((k, i) => {
        if (i) dt.append(" or ");
        dt.append(chord(k));
      });
      const dd = document.createElement("dd");
      dd.textContent = r.action;
      dl.append(dt, dd);
    }
    wrap.append(dl);
  }
  return wrap;
}

export class ShortcutsOverlay {
  readonly dialog: HTMLDialogElement;
  private readonly editorPick: Segmented<Editor>;
  private readonly editorTable: HTMLDivElement;
  private readonly everywhere: HTMLElement[];
  private readonly guide: HTMLAnchorElement;

  constructor() {
    this.dialog = document.createElement("dialog");
    this.dialog.id = "shortcuts-dialog";
    this.dialog.className = "shortcuts-dialog";
    this.dialog.setAttribute("aria-labelledby", "shortcuts-title");

    const head = document.createElement("div");
    head.className = "dialog-head";
    const title = document.createElement("h3");
    title.id = "shortcuts-title";
    title.textContent = "Keyboard Shortcuts";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "icon-btn";
    close.setAttribute("aria-label", "Close");
    close.textContent = "✕";
    close.addEventListener("click", () => this.dialog.close());
    head.append(title, close);

    this.editorTable = document.createElement("div");
    this.editorPick = new Segmented<Editor>(
      "Editor",
      [
        ["Board editor", "Board"],
        ["3D view", "3D"],
        ["Schematic editor", "Schematic"],
        ["Symbol editor", "Symbol"],
        ["Footprint editor", "Footprint"],
        ["Drawing sheet editor", "Drawing sheet"],
        ["Gerber viewer", "Gerber"],
      ],
      "Board editor",
      (v) => this.show(v),
    );
    this.editorPick.el.classList.add("compact");

    const everywhere = document.createElement("h4");
    everywhere.className = "shortcut-everywhere";
    everywhere.textContent = "Everywhere";

    const foot = document.createElement("p");
    foot.className = "shortcuts-foot";
    const link = (href: string, text: string) => {
      const a = document.createElement("a");
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener";
      a.textContent = text;
      return a;
    };
    this.guide = link("/docs", "User guide");
    foot.append("Open in a new tab: ", this.guide, " · ", link("/docs/shortcuts", "Shortcuts page"));

    const body = document.createElement("div");
    body.className = "shortcuts-body";
    this.everywhere = [everywhere, table(section("Everywhere"))];
    body.append(this.editorTable, ...this.everywhere);
    // The editor choice stays in view while the tables scroll
    this.editorPick.el.classList.add("shortcuts-pick");
    this.dialog.append(head, this.editorPick.el, body, foot);
    // Keep the editor's own shortcuts away while it's open; a click on the backdrop closes it
    this.dialog.addEventListener("keydown", (e) => e.stopPropagation());
    this.dialog.addEventListener("click", (e) => {
      const r = this.dialog.getBoundingClientRect();
      if (e.target === this.dialog && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) this.dialog.close();
    });
    document.body.append(this.dialog);
  }

  private show(editor: Editor) {
    const viewer = editor === "Gerber viewer";
    this.editorTable.replaceChildren(table(section(editor)));
    for (const el of this.everywhere) el.hidden = viewer;
    this.guide.href = viewer ? "/docs/gerber-viewer" : editor === "Drawing sheet editor" ? "/docs/drawing-sheets" : "/docs";
  }

  /** Open it on @a editor's shortcuts (the one the user is in). */
  open(editor: Editor) {
    this.editorPick.set(editor);
    this.show(editor);
    if (!this.dialog.open) this.dialog.showModal();
  }
}

/** Whether a key press (or a paste) belongs to a text field (where ? is just a character). */
export function typing(e: Event): boolean {
  const t = e.target;
  return t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || (t instanceof HTMLElement && t.isContentEditable);
}
