// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Placement links on the schematic (plans/b10-placement-links.md, plans/decoupling-links.md) as a panel in the project
// page's dock: the board's dashed links drawn over the schematic too (core-harness/src/sch_decoupling.h; a switch shows
// or hides them), every link listed (a link whose ends are on different sheets is not drawn: its row goes to the part
// that has it), and a pick tool that sets one from the schematic: click the part, then the pin (or the part) it belongs
// to. That sets the symbol's "Decouples" (a bypass capacitor) or "Near" field ("U1:7"): one schematic edit everyone gets
// and can undo. The board takes it with Update PCB ("Update footprint fields from symbols"), KiCad's own direction.

import type { CoreClient } from "../client";
import { Switch } from "../collab/controls";
import { DECOUPLES_FIELD, NEAR_FIELD } from "../collab/placement-links-dialog";
import type { CollabSession } from "../collab/session";
import { iconSvg } from "../icons";
import { keyed } from "../keys/controls";
import type { SchDecouplingLink, SchHit } from "../protocol";
import type { SchematicPicker, SchematicTools } from "./tools";
import { helpLink } from "../help";
import { reveal } from "../phone-panes";
import { tapText } from "../fingers";

type Point = { x: number; y: number };

/** The fields the links live in. */
const FIELDS = { decouples: DECOUPLES_FIELD, near: NEAR_FIELD };
type Kind = keyof typeof FIELDS;
/** What a link from @a ref to @a target is: a capacitor decouples a part, but loads a crystal. */
const kindOf = (ref: string, target: string): Kind => (/^C\d/i.test(ref) && !/^(Y|X|XTAL)\d/i.test(target) ? "decouples" : "near");

const SHOW_KEY = "sharedcopper.schDecoupling.show";

const HOW: Record<SchDecouplingLink["how"], string> = {
  field: "pin from field",
  matched: "paired on the board",
  nearest: "nearest pin",
  part: "",
};

export interface PlacementLinksPanelHost {
  core: CoreClient;
  schematic: CollabSession;
  /** The board's session (its edits change the links too), if the project has a board. */
  board: CollabSession | null;
  tools: SchematicTools;
  /** What is at a canvas point (CSS pixels). */
  hitTest(css: Point): Promise<SchHit | null>;
  /** Show a link: the sheet of the part that has it, both ends in view. */
  goTo(link: SchDecouplingLink): Promise<void>;
  onMessage(text: string): void;
}

export class PlacementLinksPanel {
  links: SchDecouplingLink[] = [];
  /** The pick tool's state: waiting for the part, then for the pin (or null: not picking). */
  picking: { part: { ref: string; uuid: string } | null } | null = null;
  private readonly list: HTMLDivElement;
  private readonly status: HTMLDivElement;
  private readonly pickButton: HTMLButtonElement;
  private readonly cancelButton: HTMLButtonElement;
  private readonly show: Switch;

  constructor(
    private readonly host: PlacementLinksPanelHost,
    private readonly el: HTMLElement,
  ) {
    el.setAttribute("aria-labelledby", "sch-decoupling-title");
    const head = document.createElement("div");
    head.className = "panel-head";
    const title = document.createElement("h3");
    title.id = "sch-decoupling-title";
    title.textContent = "Placement Links";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "icon-btn";
    close.setAttribute("aria-label", "Close Placement Links");
    close.innerHTML = iconSvg("close");
    close.addEventListener("click", () => this.hide());
    head.append(title, helpLink("decoupling", "Placement Links"), close);

    let shown = true;
    try {
      shown = localStorage.getItem(SHOW_KEY) !== "0";
    } catch {
      // no storage: shown, as the core starts
    }
    this.show = new Switch("Show on schematic", shown, (on) => void this.setShown(on));
    keyed(this.show.el, "sch.placementLinks");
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
    this.pickButton.textContent = "Link Part";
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

  /** Set (or with "" clear) a symbol's claim: one schematic edit. */
  async setClaim(uuid: string, claim: string, kind: Kind) {
    const r = await this.host.schematic.edit(() =>
      this.host.core.request("sharedcopper.schedit.v1.SetField", { kiid: uuid, field: { name: FIELDS[kind], text: claim } }),
    );
    if (!r.ok) this.host.onMessage(`Could not set ${FIELDS[kind]}: ${r.error ?? "rejected"}`);
    await this.refresh();
    return r;
  }

  // ---- The pick tool: the part, then the pin (or the part) it belongs to

  startPick() {
    if (this.picking) return;
    this.picking = { part: null };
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
    if (!step.part) {
      if (!symbol) {
        this.status.textContent = tapText("That's not a part. Click a part on the schematic.");
        return;
      }
      step.part = { ref: symbol.reference, uuid: symbol.uuid };
      this.renderPick();
      return;
    }
    if (!symbol || symbol.reference === step.part.ref) {
      this.status.textContent = tapText("Click another part, or one of its pins.");
      return;
    }
    const claim = hit?.pin ? `${symbol.reference}:${hit.pin.number}` : symbol.reference;
    const { part } = step;
    const kind = kindOf(part.ref, symbol.reference);
    this.cancelPick();
    // (A part has one link: what it decouples would come first)
    const old = this.links.find((l) => l.capRef === part.ref && l.source === "symbol" && l.kind !== kind);
    if (old && !(await this.setClaim(old.cap, "", old.kind)).ok) return;
    const r = await this.setClaim(part.uuid, claim, kind);
    if (r.ok) this.host.onMessage(`${part.ref} ${kind === "near" ? "goes near" : "decouples"} ${claim.replace(":", " pin ")}`);
  }

  private renderPick() {
    const p = this.picking;
    this.pickButton.hidden = !!p;
    this.cancelButton.hidden = !p;
    this.el.dataset.picking = p ? (p.part ? "pin" : "part") : "";
    this.status.textContent = !p
      ? this.summary()
      : !p.part
        ? tapText("Click a part on the schematic (Esc cancels).")
        : tapText(`Click the pin ${p.part.ref} belongs next to, or another part for its nearest pin (Esc cancels).`);
  }

  private summary() {
    const n = this.links.length;
    const problems = this.links.filter((l) => l.problem).length;
    if (!n) return tapText("No placement links yet. Click Link Part, or set a part's Near field (Decouples for a bypass capacitor).");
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
    li.dataset.kind = l.kind;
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
    where.textContent = `${sheets}${FIELDS[l.kind]} ${l.source === "symbol" ? "field" : "field on the board"}: ${l.claim}`;
    go.append(t, d, where);
    go.addEventListener("click", () => void this.host.goTo(l));
    li.append(go);
    if (l.source === "symbol") {
      const actions = document.createElement("div");
      actions.className = "erc-row-actions";
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = "Remove";
      b.setAttribute("aria-label", `Remove ${l.capRef}'s placement link`);
      b.addEventListener("click", () => void this.setClaim(l.cap, "", l.kind));
      actions.append(b);
      li.append(actions);
    }
    return li;
  }
}
