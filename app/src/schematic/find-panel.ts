// SPDX-License-Identifier: AGPL-3.0-or-later
//
// eeschema's Find / Find and Replace (DIALOG_SCH_FIND) and its net navigator as dock panels
// (core-harness/src/sch_find.h). Find lists every match in KiCad's order (sheets by page, items by position)
// and steps through them as FindNext() does, wrapping at the end with KiCad's "Reached end of schematic.";
// each match is shown (its sheet, centred and selected). Replace changes the current match and finds the
// next, Replace All changes every match: each one edit of the schematic's session. The options are this
// browser's (eeschema keeps them in its own settings). The net navigator lists the nets (a filter with
// wildcards, as KiCad's) and a net's items by sheet; selecting one shows it, and the net is highlighted.

import type { CoreClient } from "../client";
import { Switch } from "../collab/controls";
import type { CollabSession } from "../collab/session";
import type { SchFindMatch, SchFindOptions, SchNetNavigatorNet } from "../protocol";
import type { SchematicPane } from "./pane";
import type { SchematicTools } from "./tools";
import { group, panelFrame } from "./update-panel";
import { reveal } from "../phone-panes";

export interface FindDeps {
  core: CoreClient;
  schematic: CollabSession;
  pane: SchematicPane;
  tools: SchematicTools;
  onMessage(text: string): void;
}

const OPTIONS_KEY = "sharedcopper.schfind.options";

/** DIALOG_SCH_FIND's checkboxes, with KiCad's labels. */
const OPTION_LABELS: [keyof SchFindOptions, string][] = [
  ["matchCase", "Match case"],
  ["wholeWords", "Whole words only"],
  ["regex", "Regular Expression"],
  ["pins", "Search pin names and numbers"],
  ["hiddenFields", "Include hidden fields"],
  ["currentSheetOnly", "Search the current sheet only"],
  ["selectedOnly", "Search the current selection only"],
  ["replaceReferences", "Replace matches in reference designators"],
  ["netNames", "Search net names"],
];

export function button(label: string, run: () => void, className = "") {
  const b = Object.assign(document.createElement("button"), { type: "button", textContent: label, className });
  b.addEventListener("click", run);
  return b;
}

let ids = 0;

export function textEntry(label: string, value: string, onInput: (v: string) => void, onEnter?: () => void) {
  const row = document.createElement("div");
  row.className = "entry";
  const id = `find-${++ids}`;
  const l = Object.assign(document.createElement("label"), { htmlFor: id, textContent: label });
  const input = Object.assign(document.createElement("input"), { id, type: "text", autocomplete: "off", spellcheck: false, value });
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter" && onEnter) {
      e.preventDefault();
      onEnter();
    }
  });
  input.addEventListener("input", () => onInput(input.value));
  const box = document.createElement("div");
  box.className = "entry-box";
  box.append(input);
  row.append(l, box);
  return { row, input };
}

export class SchematicFindPanel {
  find = "";
  replace = "";
  options: SchFindOptions = {};
  /** The matches of the last search, the one shown, and what they were found for (tests read them). */
  matches: SchFindMatch[] = [];
  index = -1;
  private foundFor = "";
  private readonly status: HTMLDivElement;
  private readonly findInput: HTMLInputElement;

  constructor(
    private readonly deps: FindDeps,
    private readonly host: HTMLElement,
  ) {
    try {
      this.options = JSON.parse(localStorage.getItem(OPTIONS_KEY) ?? "{}") as SchFindOptions;
    } catch {
      this.options = {};
    }
    const head = panelFrame(host, "sch-find", "Find and Replace", () => this.hide(), "find");
    const f = textEntry("Search for", "", (v) => (this.find = v), () => void this.next());
    this.findInput = f.input;
    const r = textEntry("Replace with", "", (v) => (this.replace = v), () => void this.replaceOne());
    const opts = document.createElement("div");
    opts.className = "find-options";
    for (const [key, label] of OPTION_LABELS) {
      const s = new Switch(label, this.options[key] === true, (on) => {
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
      button("Replace All", () => void this.replaceAll()),
      button("Replace", () => void this.replaceOne()),
      button("Find", () => void this.next(), "primary-btn"),
    );
    host.append(head, f.row, r.row, group("Options", opts), actions, this.status);
    host.hidden = true;
  }

  get shown() {
    return !this.host.hidden;
  }

  hide() {
    this.host.hidden = true;
  }

  /** SCH_BASE_FRAME::ShowFindReplaceDialog(): opened with the search text focused (and selected). */
  show(text?: string) {
    this.host.hidden = false;
    if (text !== undefined) {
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

  /** A search's key: what it was for (text, options, the sheet for the current sheet only, the document). */
  private keyNow() {
    return JSON.stringify([this.find, this.options, this.options.currentSheetOnly || this.options.selectedOnly ? this.deps.pane.current?.path : "", this.deps.schematic.serverSeq]);
  }

  private request() {
    return { find: this.find, replace: this.replace, options: this.options, sheet: this.deps.pane.current?.path ?? "" };
  }

  /** Every match again (when the text, the options or the document changed). */
  private async search() {
    const r = await this.deps.core.request("sharedcopper.schfind.v1.Find", this.request());
    if (!r.ok) {
      this.status.textContent = r.error ?? "Search failed.";
      return false;
    }
    this.matches = r.matches;
    this.foundFor = this.keyNow();
    return true;
  }

  /** FindNext(): the match after the one shown (or the first on the sheet shown), wrapping at the end. */
  async next() {
    if (!this.find) {
      this.findInput.focus();
      return null;
    }
    const fresh = this.foundFor !== this.keyNow();
    const shown = this.matches[this.index];
    if (fresh && !(await this.search())) return null;
    if (!this.matches.length) {
      this.index = -1;
      this.status.textContent = "No matches found.";
      return null;
    }
    let i: number;
    if (fresh && shown) {
      // (the same match, or the first after where it was)
      const same = this.matches.findIndex((m) => m.sheet === shown.sheet && m.kiid === shown.kiid && m.sub === shown.sub);
      i = same >= 0 ? same + 1 : this.matches.findIndex((m) => m.sheet === shown.sheet && (m.x > shown.x || (m.x === shown.x && m.y > shown.y)));
    } else if (fresh || this.index < 0) {
      // A fresh session starts on the sheet shown
      const here = this.matches.findIndex((m) => m.sheet === this.deps.pane.current?.path);
      i = here >= 0 ? here : 0;
    } else i = this.index + 1;
    let wrapped = false;
    if (i < 0 || i >= this.matches.length) {
      i = 0;
      wrapped = true;
    }
    this.index = i;
    await this.showMatch(this.matches[i]);
    const where = this.options.currentSheetOnly || this.options.selectedOnly ? "sheet" : "schematic";
    this.status.textContent = wrapped ? `Reached end of ${where}.` : `Match ${i + 1} of ${this.matches.length}.`;
    return this.matches[i];
  }

  /** The match on its sheet, centred and selected (FindNext()'s FocusOnLocation and selection). */
  private async showMatch(m: SchFindMatch) {
    const pane = this.deps.pane;
    if (pane.current?.path !== m.sheet) await pane.showSheet(m.sheet);
    await pane.focus([m.bbox]);
    if (!this.options.selectedOnly) await this.deps.tools.select([m.kiid]);
  }

  /** ReplaceAndFindNext(): the match shown replaced (one edit), then the next. */
  async replaceOne() {
    const m = this.matches[this.index];
    if (!m || this.foundFor !== this.keyNow()) return this.next();
    const r = await this.deps.schematic.edit(() => this.deps.core.request("sharedcopper.schfind.v1.Replace", { ...this.request(), match: m }));
    if (!r.ok) {
      this.status.textContent = r.error ?? "Replace failed.";
      return r;
    }
    await this.next();
    return r;
  }

  /** ReplaceAll(): every match replaced, one edit. */
  async replaceAll() {
    if (!this.find) {
      this.findInput.focus();
      return { ok: false, ops: [] };
    }
    let count = 0;
    const r = await this.deps.schematic.edit(async () => {
      const res = await this.deps.core.request("sharedcopper.schfind.v1.ReplaceAll", this.request());
      count = res.count ?? 0;
      return res;
    });
    this.status.textContent = r.ok ? (count ? `Replaced ${count} ${count === 1 ? "match" : "matches"}.` : "No matches found.") : (r.error ?? "Replace failed.");
    if (r.ok && count) this.deps.onMessage(`Replaced ${count} ${count === 1 ? "match" : "matches"}.`);
    this.index = -1;
    return r;
  }
}

/** KiCad's net navigator filter: wildcards (* and ?), matching anywhere, case aside (WildCompareString on *x*). */
function wildcard(filter: string) {
  const re = filter.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(re, "i");
}

export class NetNavigatorPanel {
  nets: string[] = [];
  /** The net whose items are listed, and its items (tests read them). */
  net = "";
  items: SchNetNavigatorNet["sheets"] = [];
  /** Which of the net's items was gone to last, counted through its sheets. */
  private at = -1;
  private filter = "";
  private readonly list: HTMLUListElement;
  private readonly detail: HTMLDivElement;
  private readonly status: HTMLDivElement;

  constructor(
    private readonly deps: FindDeps,
    private readonly host: HTMLElement,
  ) {
    const head = panelFrame(host, "sch-netnav", "Net Navigator", () => this.hide(), "find");
    const f = textEntry("Filter", "", (v) => {
      this.filter = v;
      this.renderNets();
    });
    this.list = document.createElement("ul");
    this.list.className = "netnav-list";
    this.list.setAttribute("aria-label", "Nets");
    this.detail = document.createElement("div");
    this.detail.className = "netnav-detail";
    this.status = document.createElement("div");
    this.status.className = "dlg-note";
    this.status.setAttribute("role", "status");
    host.append(head, f.row, this.list, this.detail, this.status);
    host.hidden = true;
  }

  get shown() {
    return !this.host.hidden;
  }

  hide() {
    this.host.hidden = true;
  }

  async show(net?: string) {
    this.host.hidden = false;
    await this.refresh();
    if (net) await this.open(net);
    reveal(this.host);
  }

  toggle() {
    return this.shown ? this.hide() : this.show();
  }

  /** The nets again (anyone's edit may add, rename or remove one), and the open net's items. */
  async refresh() {
    if (!this.shown) return;
    const r = await this.deps.core.request("sharedcopper.schfind.v1.Nets", {});
    if (!r.ok) {
      this.status.textContent = r.error ?? "Could not load nets.";
      return;
    }
    this.nets = r.nets;
    this.renderNets();
    if (this.net) await this.open(this.net, false);
  }

  private renderNets() {
    const re = this.filter ? wildcard(this.filter) : null;
    const shown = this.nets.filter((n) => !re || re.test(n));
    this.list.replaceChildren(
      ...shown.slice(0, 500).map((n) => {
        const li = document.createElement("li");
        const b = button(n, () => void this.open(n));
        b.className = "netnav-net";
        b.dataset.net = n;
        b.setAttribute("aria-pressed", String(n === this.net));
        li.append(b);
        return li;
      }),
    );
    this.status.textContent = shown.length > 500 ? `Showing 500 of ${shown.length.toLocaleString("en-US")} nets. Type to filter.` : shown.length ? "" : "No nets match.";
  }

  /** A net's items by sheet (MakeNetNavigatorNode()); the net highlighted, as selecting it in KiCad does. */
  async open(net: string, highlight = true) {
    const r = await this.deps.core.request("sharedcopper.schfind.v1.Net", { net });
    if (!r.ok) {
      this.net = "";
      this.items = [];
      this.detail.replaceChildren();
      if (highlight) this.status.textContent = r.error ?? "Could not list the net.";
      return;
    }
    if (net !== this.net) this.at = -1;
    this.net = net;
    this.items = r.sheets;
    let index = 0;
    for (const b of this.list.querySelectorAll<HTMLButtonElement>(".netnav-net")) b.setAttribute("aria-pressed", String(b.dataset.net === net));
    if (highlight) await this.deps.pane.highlightNet(net);
    const groups = r.sheets.map((s) => {
      const ul = document.createElement("ul");
      ul.className = "netnav-items";
      for (const it of s.items) {
        const li = document.createElement("li");
        const i = index++;
        const b = button(it.text, () => void this.goTo(i));
        b.className = "netnav-item";
        b.dataset.kiid = it.kiid;
        li.append(b);
        ul.append(li);
      }
      return group(s.name, ul);
    });
    this.detail.replaceChildren(...groups);
    this.mark();
  }

  private get all() {
    return this.items.flatMap((s) => s.items.map((item) => ({ sheet: s.path, item })));
  }

  private mark() {
    [...this.detail.querySelectorAll<HTMLButtonElement>(".netnav-item")].forEach((b, i) => {
      if (i !== this.at) return b.removeAttribute("aria-current");
      b.setAttribute("aria-current", "true");
      if (this.shown) b.scrollIntoView({ block: "nearest" });
    });
  }

  /** onNetNavigatorSelection(): the item's sheet shown, centred on the item, the item selected. */
  async goTo(index: number) {
    const { all } = this, { pane, tools } = this.deps;
    const { sheet, item } = all[index];
    const zoom = pane.viewport()?.nmPerCssPixel;
    this.at = index;
    if (pane.current?.path !== sheet) await pane.showSheet(sheet);
    await pane.focus([item.bbox], zoom);
    await tools.select([item.kiid]);
    this.mark();
    this.deps.onMessage(`${index + 1} of ${all.length} on ${this.net}: ${item.text}`);
  }

  /** The highlighted net's next or previous item, from the one selected (eeschema's Next Net Item). One step at a time. */
  step(by: 1 | -1) {
    return (this.stepping = this.stepping.catch(() => {}).then(() => this.stepOnce(by)));
  }

  private stepping: Promise<unknown> = Promise.resolve();

  private async stepOnce(by: 1 | -1) {
    const { pane, tools } = this.deps;
    if (!pane.net) return;
    await this.open(pane.net, false);
    const { all } = this;
    if (this.net !== pane.net || !all.length) return this.deps.onMessage(`Nothing to go to on ${pane.net}`);
    const here = (i: number) => all[i]?.sheet === pane.current?.path;
    const selected = (i: number) => here(i) && tools.selection.includes(all[i].item.kiid);
    // (a symbol has as many items as pins on the net: the one gone to last is the one it is at)
    const from = selected(this.at) ? this.at : all.findIndex((_, i) => selected(i));
    const first = by > 0 ? all.findIndex((_, i) => here(i)) : all.findLastIndex((_, i) => here(i));
    await this.goTo(from >= 0 ? (from + by + all.length) % all.length : Math.max(first, 0));
  }
}
