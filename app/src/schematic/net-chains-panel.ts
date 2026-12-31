// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Net chains (KiCad 11): nets that a series part joins, seen as one signal. eeschema's Create Net Chain dialog
// (DIALOG_CREATE_NET_CHAIN) as a dock panel, so that the sheet stays in reach: the schematic's chains, each lit on the
// sheet when it is clicked, and the ones that could be made, narrowed to a part or to what is between two
// (core-harness/src/sch_net_chains.h). Names, classes, and colors are in Schematic Setup.

import type { CoreClient } from "../client";
import { plural } from "../collab/history-report";
import type { CollabSession } from "../collab/session";
import { reveal } from "../phone-panes";
import type { SchNetChain, SchNetChainEnd, SchPotentialNetChain } from "../protocol";
import { button, textEntry } from "./find-panel";
import type { SchematicPane } from "./pane";
import type { SchematicTools } from "./tools";
import { group, panelFrame } from "./update-panel";

export interface NetChainsDeps {
  core: CoreClient;
  schematic: CollabSession;
  pane: SchematicPane;
  tools: SchematicTools;
  /** Schematic Setup's Net Chains page. */
  setup(): void;
  onMessage(text: string): void;
}

/** What to look for: the chains at a net, at a part, or between two. */
export interface NetChainQuery {
  from?: string;
  to?: string;
  net?: string;
}

/** The suggestions shown at once: more are found by a part. */
const SHOWN = 100;

const endText = (end: SchNetChainEnd) => end.join(".");
const sameEnds = (a: SchPotentialNetChain, b: SchPotentialNetChain) => endText(a.from) === endText(b.from) && endText(a.to) === endText(b.to);

export class NetChainsPanel {
  /** What is listed, and the suggestion that is picked (tests read them). */
  chains: SchNetChain[] = [];
  potentials: SchPotentialNetChain[] = [];
  picked: SchPotentialNetChain | null = null;
  private query: NetChainQuery = {};
  private asked = 0;
  private timer = 0;
  /** The name is the person's own, not the suggestion's. */
  private named = false;
  private readonly made: HTMLUListElement;
  private readonly offered: HTMLUListElement;
  private readonly create: HTMLElement;
  private readonly naming: HTMLElement;
  private readonly from: HTMLInputElement;
  private readonly to: HTMLInputElement;
  private readonly name: HTMLInputElement;
  private readonly problem: HTMLElement;
  private readonly status: HTMLElement;

  constructor(
    private readonly deps: NetChainsDeps,
    private readonly host: HTMLElement,
  ) {
    const head = panelFrame(host, "sch-netchains", "Net Chains", () => this.hide(), "net-chains");
    const list = (label: string) => {
      const ul = Object.assign(document.createElement("ul"), { className: "netchain-list" });
      ul.setAttribute("aria-label", label);
      return ul;
    };
    const note = () => {
      const n = Object.assign(document.createElement("div"), { className: "dlg-note" });
      n.setAttribute("role", "status");
      return n;
    };
    const actions = (...buttons: HTMLElement[]) => {
      const a = Object.assign(document.createElement("div"), { className: "dlg-actions" });
      a.append(...buttons);
      return a;
    };
    this.made = list("Net chains");
    this.offered = list("Suggested net chains");
    const search = () => {
      this.query = { from: this.from.value.trim(), to: this.to.value.trim() };
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => void this.refresh(), 200);
    };
    const from = textEntry("From", "", search), to = textEntry("To", "", search);
    this.from = from.input;
    this.to = to.input;
    this.from.placeholder = "R1 or R1.2";
    this.to.placeholder = "U3 or U3.7";
    const ends = Object.assign(document.createElement("div"), { className: "netchain-ends" });
    ends.append(from.row, to.row);
    this.problem = note();
    const name = textEntry("Name", "", () => (this.named = true), () => void this.make());
    this.name = name.input;
    this.naming = document.createElement("div");
    this.naming.className = "netchain-naming";
    this.naming.append(name.row, actions(button("Create Net Chain", () => void this.make(), "primary-btn")));
    this.create = group("New net chain", ends, this.offered, this.problem, this.naming);
    this.status = note();
    host.append(head, group("Net chains", this.made, actions(button("Edit Names and Classes…", deps.setup))), this.create, this.status);
    host.hidden = true;
  }

  get shown() {
    return !this.host.hidden;
  }

  hide() {
    this.host.hidden = true;
    // (one that isn't made is lit only while it is being looked at)
    if (this.deps.pane.chain && !this.deps.pane.chain.name) void this.deps.pane.highlightNet("");
  }

  toggle() {
    return this.shown ? this.hide() : this.show();
  }

  async show(query: NetChainQuery = {}) {
    this.host.hidden = false;
    this.query = query;
    this.from.value = query.from ?? "";
    this.to.value = query.to ?? "";
    this.pick(null);
    reveal(this.host);
    await this.refresh();
    if (this.potentials.length === 1 && (query.net || (query.from && query.to))) await this.choose(this.potentials[0]);
    else if (!query.net && !query.from) this.from.focus();
    else if (query.from && !query.to) this.to.focus();
  }

  /** Both lists again: anyone's edit may change them. */
  async refresh() {
    if (!this.shown) return;
    const asked = ++this.asked;
    const r = await this.deps.core.request("sharedcopper.schchains.v1.List", this.query);
    if (asked !== this.asked) return;
    if (!r.ok) {
      this.status.textContent = r.error ?? "Could not list the net chains.";
      return;
    }
    this.chains = r.chains;
    this.potentials = r.potentials;
    if (this.picked) this.pick(this.potentials.find((p) => sameEnds(p, this.picked!)) ?? null);
    this.problem.textContent =
      r.problem ??
      (this.potentials.length > SHOWN
        ? `Showing ${SHOWN} of ${this.potentials.length.toLocaleString("en-US")}. Enter a part to narrow them down.`
        : this.potentials.length
          ? ""
          : this.query.from || this.query.to || this.query.net
            ? "No part in series joins nets here."
            : "There are no parts in series, such as a resistor between two nets, that could make a new net chain.");
    this.render();
  }

  /** The lists as they are, with what is lit marked. */
  render() {
    if (!this.shown) return;
    const lit = this.deps.pane.chain;
    this.create.hidden = this.deps.schematic.locked;
    const none = Object.assign(document.createElement("li"), { className: "dlg-note", textContent: "None yet." });
    this.made.replaceChildren(
      ...this.chains.map((c) => {
        const li = this.item(c.name, c, c.nets, lit?.name === c.name, () => void this.light(c));
        li.dataset.chain = c.name;
        if (c.color) {
          const dot = Object.assign(document.createElement("span"), { className: "netchain-color" });
          dot.style.background = c.color;
          li.querySelector(".netchain-name")!.prepend(dot);
        }
        return li;
      }),
    );
    if (!this.chains.length) this.made.append(none);
    this.offered.replaceChildren(
      ...this.potentials.slice(0, SHOWN).map((p) => this.item(p.name, p, p.count, !!this.picked && sameEnds(p, this.picked), () => void this.choose(p), p.manual ? "By hand" : "")),
    );
  }

  private item(name: string, { from, to }: { from: SchNetChainEnd; to: SchNetChainEnd }, nets: number, pressed: boolean, run: () => void, more = "") {
    const li = document.createElement("li");
    const b = Object.assign(document.createElement("button"), { type: "button", className: "netchain" });
    b.setAttribute("aria-pressed", String(pressed));
    b.append(
      Object.assign(document.createElement("span"), { className: "netchain-name", textContent: name }),
      Object.assign(document.createElement("span"), { className: "netchain-detail", textContent: [`${endText(from)} to ${endText(to)}`, plural(nets, "net"), more].filter(Boolean).join(" · ") }),
    );
    b.addEventListener("click", run);
    li.append(b);
    return li;
  }

  /** A net chain on the sheet: all of its nets lit, the sheet of one end shown. Again: no longer. */
  async light(chain: SchNetChain) {
    const { pane, onMessage } = this.deps;
    this.pick(null);
    if (pane.chain?.name === chain.name) await pane.highlightNet("");
    else if (await pane.highlightChain({ chain: chain.name }, { go: true })) onMessage(`Highlighted net chain ${chain.name}`);
    this.render();
  }

  /** A suggestion: lit, with a name to change. */
  async choose(p: SchPotentialNetChain) {
    this.pick(p);
    // (nothing joins the two nets of one made by hand, so there is nothing to light as one)
    if (!p.manual) await this.deps.pane.highlightChain({ from: p.from, to: p.to }, { go: true });
    this.render();
    this.name.focus();
    this.name.select();
  }

  private pick(p: SchPotentialNetChain | null) {
    if (p && !(this.picked && sameEnds(p, this.picked) && this.named)) {
      this.name.value = p.name;
      this.named = false;
    }
    this.picked = p;
    this.naming.hidden = !p;
    this.status.textContent = "";
  }

  async make() {
    const p = this.picked, name = this.name.value.trim();
    if (!p) return;
    if (!name) {
      this.status.textContent = "Enter a name.";
      return;
    }
    const { schematic, core, pane, onMessage } = this.deps;
    const r = await schematic.edit(() => core.request("sharedcopper.schchains.v1.Create", { name, from: p.from, to: p.to, ...(p.manual ? { manual: true } : {}) }));
    if (!r.ok) {
      this.status.textContent = r.error ?? "Could not create the net chain.";
      return;
    }
    this.pick(null);
    this.query = {};
    this.from.value = this.to.value = "";
    await pane.highlightChain({ chain: name });
    await this.refresh();
    onMessage(`Created net chain ${name}`);
  }
}
