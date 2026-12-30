// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Decoupling links on the schematic (plans/parity.md M10 h, plans/decoupling-links.md) as a panel in
// the project page's dock: the board's dashed capacitor -> IC pin links drawn over the schematic too
// (core-harness/src/sch_decoupling.h; a switch shows or hides them), every link listed (a link whose
// ends are on different sheets is not drawn: its row goes to the capacitor), and a pick tool that sets
// one from the schematic: click the capacitor, then the pin (or the part) it decouples. That sets the
// capacitor symbol's "Decouples" field ("U1:7"): one schematic edit everyone gets and can undo. The
// board takes it with Update PCB ("Update footprint fields from symbols"), KiCad's own direction.

import type { CoreClient } from "../client";
import { Switch } from "../collab/controls";
import type { CollabSession } from "../collab/session";
import { iconSvg } from "../icons";
import type { SchDecouplingLink, SchHit } from "../protocol";
import type { SchematicPicker, SchematicTools } from "./tools";
import { helpLink } from "../help";
import { reveal } from "../phone-panes";
import { tapText } from "../fingers";

type Point = { x: number; y: number };

/** The field the links live in (core-harness/src/decoupling_common.h DECOUPLES_FIELD). */
const DECOUPLES_FIELD = "Decouples";

const SHOW_KEY = "sharedcopper.schDecoupling.show";

const HOW: Record<SchDecouplingLink["how"], string> = {
  field: "pin from field",
  matched: "matched on the board",
  nearest: "nearest supply pin",
  part: "",
};

export interface DecouplingPanelHost {
  core: CoreClient;
  schematic: CollabSession;
  /** The board's session (its edits change the links too), if the project has a board. */
  board: CollabSession | null;
  tools: SchematicTools;
  /** What is at a canvas point (CSS pixels). */
  hitTest(css: Point): Promise<SchHit | null>;
  /** Show a link: the capacitor's sheet, both ends in view. */
  goTo(link: SchDecouplingLink): Promise<void>;
  onMessage(text: string): void;
}

export class DecouplingPanel {
  links: SchDecouplingLink[] = [];
  /** The pick tool's state: waiting for the capacitor, then for the pin (or null: not picking). */
  picking: { cap: { ref: string; uuid: string } | null } | null = null;
  private readonly list: HTMLDivElement;
  private readonly status: HTMLDivElement;
  private readonly pickButton: HTMLButtonElement;
  private readonly cancelButton: HTMLButtonElement;
  private readonly show: Switch;

  constructor(
    private readonly host: DecouplingPanelHost,
    private readonly el: HTMLElement,
  ) {
    el.setAttribute("aria-labelledby", "sch-decoupling-title");
    const head = document.createElement("div");
    head.className = "panel-head";
    const title = document.createElement("h3");
    title.id = "sch-decoupling-title";
    title.textContent = "Decoupling Links";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "icon-btn";
    close.setAttribute("aria-label", "Close Decoupling Links");
    close.innerHTML = iconSvg("close");
    close.addEventListener("click", () => this.hide());
    head.append(title, helpLink("decoupling", "Decoupling Links"), close);

    let shown = true;
    try {
      shown = localStorage.getItem(SHOW_KEY) !== "0";
    } catch {
      // no storage: shown, as the core starts
    }
    this.show = new Switch("Show on schematic", shown, (on) => void this.setShown(on));
    if (!shown) void this.setShown(false);

    const actions = document.createElement("div");
    actions.className = "dlg-actions";
    this.cancelButton = document.createElement("button");
    this.cancelButton.type = "button";
    this.cancelButton.textContent = "Cancel";
    this.cancelButton.hidden = true;
    this.cancelButton.addEventListener("click", () => this.cancelPick());
    this.pickButton = document.createElement("button");
    this.pickButton.type = "button";
    this.pickButton.className = "primary-btn";
    this.pickButton.textContent = "Link Capacitor";
    this.pickButton.addEventListener("click", () => this.startPick());
    actions.append(this.cancelButton, this.pickButton);

    this.status = document.createElement("div");
    this.status.className = "dlg-note";
    this.status.setAttribute("role", "status");

    this.list = document.createElement("div");
    this.list.className = "erc-list";
    el.append(head, this.show.el, actions, this.status, this.list);
    el.hidden = true;

    // Anyone's schematic edit, or a board edit (a footprint's field, a part moved), changes the links
    let seen = `${host.schematic.serverSeq}/${host.board?.serverSeq ?? 0}`;
    const changed = () => {
      const now = `${host.schematic.serverSeq}/${host.board?.serverSeq ?? 0}`;
      if (now === seen) return;
      seen = now;
      if (this.visible) void this.refresh();
    };
    host.schematic.onChange(changed);
    host.board?.onChange(changed);
  }

  get visible() {
    return !this.el.hidden;
  }

  get shown() {
    return this.show.get();
  }

  async open() {
    this.el.hidden = false;
    await this.refresh();
    reveal(this.el);
  }

  hide() {
    this.cancelPick();
    this.el.hidden = true;
  }

  toggle() {
    return this.visible ? this.hide() : this.open();
  }

  /** Show or hide the links on the schematic's canvas. */
  async setShown(on: boolean) {
    this.show.set(on);
    try {
      localStorage.setItem(SHOW_KEY, on ? "1" : "0");
    } catch {
      // not remembered
    }
    await this.host.core.request("sharedcopper.viewer.v1.Configure", { surface: "sch", decoupling: on });
  }

  async refresh() {
    this.links = (await this.host.core.request("sharedcopper.sch.v1.DecouplingLinks", {})).links;
    this.render();
    return this.links;
  }

  /** Set (or with "" clear) a capacitor symbol's claim: one schematic edit. */
  async setClaim(capUuid: string, claim: string) {
    const r = await this.host.schematic.edit(() =>
      this.host.core.request("sharedcopper.schedit.v1.SetField", { kiid: capUuid, field: { name: DECOUPLES_FIELD, text: claim } }),
    );
    if (!r.ok) this.host.onMessage(`Could not set ${DECOUPLES_FIELD}: ${r.error ?? "rejected"}`);
    await this.refresh();
    return r;
  }

  // ---- The pick tool: the capacitor, then the pin (or the part)

  startPick() {
    if (this.picking) return;
    this.picking = { cap: null };
    const picker: SchematicPicker = {
      click: (_world, css) => void this.pickAt(css),
      cancel: () => this.cancelPick(),
    };
    this.host.tools.picker = picker;
    this.renderPick();
  }

  cancelPick() {
    if (!this.picking) return;
    this.picking = null;
    this.host.tools.picker = null;
    this.renderPick();
  }

  /** A click while picking (CSS point on the schematic's canvas). */
  async pickAt(css: Point) {
    const step = this.picking;
    if (!step) return;
    const hit = await this.host.hitTest(css);
    const symbol = hit?.symbol && !hit.symbol.power ? hit.symbol : null;
    if (!step.cap) {
      if (!symbol) {
        this.status.textContent = tapText("That's not a symbol. Click a capacitor.");
        return;
      }
      step.cap = { ref: symbol.reference, uuid: symbol.uuid };
      this.renderPick();
      return;
    }
    if (!symbol || symbol.reference === step.cap.ref) {
      this.status.textContent = tapText(`Click a pin on the symbol ${step.cap.ref} decouples, or the symbol itself.`);
      return;
    }
    const claim = hit?.pin ? `${symbol.reference}:${hit.pin.number}` : symbol.reference;
    const cap = step.cap;
    this.cancelPick();
    const r = await this.setClaim(cap.uuid, claim);
    if (r.ok) this.host.onMessage(`${cap.ref} decouples ${claim.replace(":", " pin ")}.`);
  }

  private renderPick() {
    const p = this.picking;
    this.pickButton.hidden = !!p;
    this.cancelButton.hidden = !p;
    this.el.dataset.picking = p ? (p.cap ? "pin" : "cap") : "";
    this.status.textContent = !p
      ? this.summary()
      : !p.cap
        ? tapText("Click a capacitor on the schematic (Esc cancels).")
        : tapText(`Click the pin ${p.cap.ref} decouples, or the target symbol for its nearest supply pin (Esc cancels).`);
  }

  private summary() {
    const n = this.links.length;
    const problems = this.links.filter((l) => l.problem).length;
    if (!n) return tapText("No decoupling links yet. Click Link Capacitor, or set a capacitor's Decouples field.");
    return `${n} link${n === 1 ? "" : "s"}${problems ? `, ${problems} with a problem` : ""}.`;
  }

  private render() {
    if (!this.picking) this.status.textContent = this.summary();
    const rows = this.links.map((l) => this.row(l));
    this.list.replaceChildren(...rows);
  }

  private row(l: SchDecouplingLink) {
    const li = document.createElement("div");
    li.className = `erc-row decoupling-row${l.problem ? " erc-error" : ""}`;
    li.dataset.cap = l.capRef;
    const go = document.createElement("button");
    go.type = "button";
    go.className = "erc-go";
    const t = document.createElement("span");
    t.className = "erc-title";
    const end = l.partRef ? `${l.partRef}${l.pin ? ` pin ${l.pin}` : ""}` : l.claim;
    t.textContent = `${l.capRef} → ${end}`;
    const d = document.createElement("span");
    d.className = "erc-desc";
    d.textContent = l.problem ?? [l.net, HOW[l.how]].filter(Boolean).join(" · ");
    const where = document.createElement("span");
    where.className = "erc-where";
    const sheets = l.partSheet && l.partSheet !== l.capSheet ? "on different sheets · " : "";
    where.textContent = `${sheets}${l.source === "symbol" ? "symbol field" : "footprint field (board)"}: ${l.claim}`;
    go.append(t, d, where);
    go.addEventListener("click", () => void this.host.goTo(l));
    li.append(go);
    if (l.source === "symbol") {
      const actions = document.createElement("div");
      actions.className = "erc-row-actions";
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = "Remove";
      b.setAttribute("aria-label", `Remove ${l.capRef}'s decoupling link`);
      b.addEventListener("click", () => void this.setClaim(l.cap, ""));
      actions.append(b);
      li.append(actions);
    }
    return li;
  }
}
