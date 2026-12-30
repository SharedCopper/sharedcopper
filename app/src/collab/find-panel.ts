// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Find (DIALOG_FIND) as a card in the left panel (core-harness/src/pcb_find.h). The core lists every
// hit in the dialog's order (footprints, texts, zones, DRC markers, nets); Find Next and Find Previous step
// through them, wrapping at the ends when Wrap is on, as DIALOG_FIND::search() does. A hit is shown as
// PCB_SELECTION_TOOL::FindItem shows it: a net selects all its items, anything else is selected, and the view is
// centred on it. Find only reads the board and selects, which is this page's own. The options are this
// browser's (pcbnew keeps them in its own settings).

import type { CoreClient } from "../client";
import type { PcbFindHit, PcbFindOptions, PcbFindShown } from "../protocol";
import { button, textEntry } from "../schematic/find-panel";
import { group, panelFrame } from "../schematic/update-panel";
import { Switch } from "./controls";
import type { CollabSession } from "./session";
import { reveal } from "../phone-panes";

export interface FindPanelHost {
  /** Centre the view on a shown hit (zooming out when it doesn't fit, as FindItem does). */
  centre(shown: PcbFindShown): Promise<void>;
  /** The selection changed in the core (FindItem's selection). */
  selected(shown: PcbFindShown): void;
  onMessage(text: string): void;
}

type Option = Exclude<keyof PcbFindOptions, "find">;

const OPTIONS_KEY = "sharedcopper.pcbfind.options";

/** DIALOG_FIND's checkboxes, with KiCad's labels and defaults. */
const OPTION_LABELS: [Option | "wrap", string, boolean][] = [
  ["matchCase", "Match case", false],
  ["words", "Whole words only", false],
  ["wildcards", "Wildcards", false],
  ["wrap", "Wrap", true],
  ["references", "Search footprint reference designators", true],
  ["values", "Search footprint values", true],
  ["texts", "Search other text items", true],
  ["hiddenFields", "Include hidden fields", false],
  ["markers", "Search DRC markers", true],
  ["nets", "Search net names", true],
];

export class BoardFindPanel {
  find = "";
  options: Record<Option | "wrap", boolean>;
  /** The hits of the last search and the one shown (tests read them). */
  hits: PcbFindHit[] = [];
  index = -1;
  private foundFor = "";
  private readonly status: HTMLDivElement;
  private readonly findInput: HTMLInputElement;

  constructor(
    private readonly core: CoreClient,
    private readonly session: CollabSession,
    private readonly host: HTMLElement,
    private readonly ui: FindPanelHost,
  ) {
    let saved: Partial<Record<Option | "wrap", boolean>> = {};
    try {
      saved = JSON.parse(localStorage.getItem(OPTIONS_KEY) ?? "{}") as typeof saved;
    } catch {
      saved = {};
    }
    this.options = Object.fromEntries(OPTION_LABELS.map(([k, , d]) => [k, saved[k] ?? d])) as Record<Option | "wrap", boolean>;
    const head = panelFrame(host, "board-find", "Find", () => this.hide(), "boardFind");
    const f = textEntry("Search for", "", (v) => (this.find = v), () => void this.next(true));
    this.findInput = f.input;
    const opts = document.createElement("div");
    opts.className = "find-options";
    opts.setAttribute("role", "group");
    opts.setAttribute("aria-label", "Search options");
    for (const [key, label] of OPTION_LABELS) {
      const s = new Switch(label, this.options[key], (on) => {
        this.options = { ...this.options, [key]: on };
        try {
          localStorage.setItem(OPTIONS_KEY, JSON.stringify(this.options));
        } catch {
          // (the options stay for this page only)
        }
      });
      s.el.dataset.option = key;
      opts.append(s.el);
    }
    this.status = document.createElement("div");
    this.status.className = "dlg-note";
    this.status.setAttribute("role", "status");
    const actions = document.createElement("div");
    actions.className = "dlg-actions";
    actions.append(
      button("Restart Search", () => void this.restart()),
      button("Find Previous", () => void this.next(false)),
      button("Find Next", () => void this.next(true), "primary-btn"),
    );
    host.append(head, f.row, group("Options", opts), actions, this.status);
    host.hidden = true;
  }

  get shown() {
    return !this.host.hidden;
  }

  hide() {
    this.host.hidden = true;
  }

  /** PCB_EDIT_FRAME::ShowFindDialog(): opened with the search text focused (a lone selected footprint's
   *  reference or text's text, when there is one). */
  show(text?: string) {
    this.host.hidden = false;
    if (text) {
      this.find = text;
      this.findInput.value = text;
    }
    reveal(this.host);
    this.findInput.focus();
    this.findInput.select();
  }

  toggle() {
    return this.shown ? this.hide() : this.show();
  }

  /** A search's key: what it was for (text, options, the document). */
  private keyNow() {
    const { wrap: _wrap, ...opts } = this.options;
    return JSON.stringify([this.find, opts, this.session.serverSeq]);
  }

  /** Restart Search: the hit list built again from the first. */
  async restart() {
    this.foundFor = "";
    return this.next(true);
  }

  /** DIALOG_FIND::search(): the list again when the text, the options or the board changed, then the next (or
   *  previous) hit, wrapping when Wrap is on. */
  async next(forward: boolean) {
    if (!this.find) {
      this.findInput.focus();
      return null;
    }
    let first = false;
    if (this.foundFor !== this.keyNow()) {
      const { wrap: _wrap, ...opts } = this.options;
      const r = await this.core.request("sharedcopper.pcbfind.v1.Find", { find: this.find, ...opts });
      if (!r.ok) {
        this.status.textContent = r.error ?? "Search failed.";
        return null;
      }
      this.hits = r.hits;
      this.foundFor = this.keyNow();
      this.index = forward ? 0 : this.hits.length;
      first = true;
    }
    if (!this.hits.length) {
      this.index = -1;
      this.status.textContent = `'${this.find}' not found`;
      this.ui.onMessage(this.status.textContent);
      return null;
    }
    let end = false;
    if (forward) {
      if (!first) this.index++;
      if (this.index >= this.hits.length) {
        if (this.options.wrap) this.index = 0;
        else {
          end = true;
          this.index = this.hits.length - 1;
        }
      }
    } else {
      if (this.index <= 0) {
        if (this.options.wrap) this.index = this.hits.length;
        else end = true;
      }
      if (this.index > 0) this.index--;
    }
    if (end) {
      this.status.textContent = "No hits";
      this.ui.onMessage("No more items to show");
      return null;
    }
    const hit = this.hits[this.index];
    const shown = await this.core.request("sharedcopper.pcbfind.v1.Show", hit.kind === "net" ? { net: hit.net } : { kiid: hit.kiid });
    if (!shown.ok) {
      // (the board changed since the list: build it again)
      this.foundFor = "";
      this.status.textContent = shown.error ?? "This item is no longer on the board.";
      return null;
    }
    this.ui.selected(shown);
    await this.ui.centre(shown);
    this.status.textContent = `Hit(s): ${this.index + 1} / ${this.hits.length}`;
    return hit;
  }
}
