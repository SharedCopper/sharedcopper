// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's inspection reports (BOARD_INSPECTION_TOOL's DIALOG_BOOK_REPORTERs) as a card in the left panel
// (core-harness/src/pcb_inspect.h): Clearance Resolution for two items, Constraints Resolution for one, and the
// DRC panel's Inspect for a violation. A report is the dialog's pages as tabs, each KiCad's report HTML (rule by
// rule, how the constraint resolved); a clearance page for items sharing several copper layers has the dialog's
// layer chooser. Items come from the selection; with too few selected, the next items selected are picked as the
// tool's picker does ("Select first item for clearance resolution..."). Nothing here changes the board.

import type { CoreClient } from "../client";
import type { InspectionReport } from "../protocol";
import { button } from "../schematic/find-panel";
import { group, panelFrame } from "../schematic/update-panel";
import { Segmented } from "./controls";
import { reveal } from "../phone-panes";

export interface InspectReportHost {
  /** The page's active layer (a PCB_LAYER_ID), as the frame's. */
  activeLayer(): number;
  /** Board Setup's Custom Rules (the report's "Show design rules." link). */
  customRules(): void;
  onMessage(text: string): void;
}

export type ReportKind = "clearance" | "constraints" | "violation";

/** The dialogs' titles. */
const TITLES: Record<ReportKind, string> = {
  clearance: "Clearance Report",
  constraints: "Constraints Report",
  violation: "Violation Report",
};

/** The tags KiCad's reports use; everything else is shown as its text. */
const ALLOWED = new Set(["B", "I", "U", "EM", "STRONG", "UL", "OL", "LI", "BR", "H7", "SPAN", "FONT", "A", "CODE", "TT"]);

/** One line of KiCad's report HTML as DOM nodes: its markup kept to the tags above, links only to $CUSTOM_RULES. */
export function reportLine(html: string, onCustomRules: () => void): Node[] {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  const copy = (n: Node): Node[] => {
    if (n.nodeType === Node.TEXT_NODE) return [document.createTextNode(n.textContent ?? "")];
    if (n.nodeType !== Node.ELEMENT_NODE) return [];
    const el = n as Element;
    const kids = [...el.childNodes].flatMap(copy);
    if (!ALLOWED.has(el.tagName)) return kids;
    if (el.tagName === "A") {
      if (el.getAttribute("href") !== "$CUSTOM_RULES") return kids;
      const b = Object.assign(document.createElement("button"), { type: "button", className: "link-btn" });
      b.append(...kids);
      b.addEventListener("click", onCustomRules);
      return [b];
    }
    // (<h7> is wxHTML's small heading)
    const out = document.createElement(el.tagName === "H7" ? "strong" : el.tagName === "FONT" ? "span" : el.tagName.toLowerCase());
    if (el.tagName === "H7") out.className = "report-heading";
    out.append(...kids);
    return [out];
  };
  return [...doc.body.childNodes].flatMap(copy);
}

export class InspectReportPanel {
  kind: ReportKind | null = null;
  /** The last report (tests read it), the page shown, and each layer-chooser page's layer. */
  report: InspectionReport | null = null;
  page = 0;
  private layerOf = new Map<number, number>();
  /** Picking items for a report ("Select first item..."): what is picked so far. */
  picking: { kind: "clearance" | "constraints"; first: string | null } | null = null;
  private readonly title: HTMLElement;
  private readonly head: HTMLElement;
  private readonly status: HTMLDivElement;
  private readonly tabs: HTMLDivElement;
  private readonly body: HTMLDivElement;
  private readonly actions: HTMLDivElement;

  constructor(
    private readonly core: CoreClient,
    private readonly host: HTMLElement,
    private readonly ui: InspectReportHost,
  ) {
    const head = panelFrame(host, "inspect-report", "Inspection", () => this.hide(), "inspection");
    this.head = head;
    this.title = head.querySelector("h3") ?? head;
    this.status = document.createElement("div");
    this.status.className = "dlg-note";
    this.status.setAttribute("role", "status");
    this.tabs = document.createElement("div");
    this.tabs.className = "report-tabs";
    this.tabs.setAttribute("role", "tablist");
    this.tabs.setAttribute("aria-label", "Report pages");
    this.body = document.createElement("div");
    this.body.id = "inspect-report-page";
    this.body.className = "report-body";
    this.body.setAttribute("role", "tabpanel");
    this.body.tabIndex = 0;
    this.body.hidden = true;
    this.actions = document.createElement("div");
    this.actions.className = "dlg-actions";
    host.append(head, this.status, this.tabs, this.body, this.actions);
    host.hidden = true;
    // (Esc cancels picking, as it cancels the tool's picker)
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.picking && this.shown) this.hide();
    });
  }

  get shown() {
    return !this.host.hidden;
  }

  hide() {
    this.host.hidden = true;
    this.picking = null;
  }

  private open(kind: ReportKind) {
    this.kind = kind;
    this.title.textContent = TITLES[kind];
    this.head.querySelector(".icon-btn:not(.help-btn)")?.setAttribute("aria-label", `Close ${TITLES[kind]}`);
    this.head.querySelector(".help-btn")?.setAttribute("aria-label", `Guide for ${TITLES[kind]} (opens in a new tab)`);
    this.host.hidden = false;
    reveal(this.host);
  }

  /** Clearance Resolution on the selection: two items report, fewer start picking. */
  clearance(selection: string[]) {
    if (selection.length === 2) return this.runClearance(selection[0], selection[1]);
    this.startPicking("clearance", selection.length === 1 ? selection[0] : null);
    return Promise.resolve(null);
  }

  /** Constraints Resolution on the selection: one item reports, none starts picking. */
  constraints(selection: string[]) {
    if (selection.length === 1) return this.runConstraints(selection[0]);
    if (selection.length > 1) {
      this.ui.onMessage("Select a single item for constraints resolution.");
      return Promise.resolve(null);
    }
    this.startPicking("constraints", null);
    return Promise.resolve(null);
  }

  /** The DRC panel's Inspect for a violation. */
  async violation(key: string) {
    this.picking = null;
    return this.show("violation", await this.core.request("sharedcopper.pcbinspect.v1.DrcItem", { key, layer: this.ui.activeLayer() }));
  }

  /** The selection changed: while picking, a single item selected is the next pick. */
  selected(selection: string[]) {
    const p = this.picking;
    if (!p || selection.length !== 1) return;
    const item = selection[0];
    if (p.kind === "constraints") void this.runConstraints(item);
    else if (!p.first) {
      this.picking = { ...p, first: item };
      this.prompt();
    } else if (item !== p.first) void this.runClearance(p.first, item);
    else this.ui.onMessage("Select two different items for clearance resolution.");
  }

  private startPicking(kind: "clearance" | "constraints", first: string | null) {
    this.picking = { kind, first };
    this.open(kind);
    this.report = null;
    this.tabs.replaceChildren();
    this.body.replaceChildren();
    this.body.hidden = true;
    this.prompt();
  }

  private prompt() {
    const p = this.picking;
    if (!p) return;
    const text =
      p.kind === "constraints"
        ? "Select item for constraints resolution..."
        : p.first
          ? "Select second item for clearance resolution..."
          : "Select first item for clearance resolution...";
    this.status.textContent = text;
    this.ui.onMessage(text);
    this.actions.replaceChildren(button("Cancel", () => this.hide()));
  }

  private async runClearance(a: string, b: string) {
    this.picking = null;
    return this.show("clearance", await this.core.request("sharedcopper.pcbinspect.v1.Clearance", { a, b, layer: this.ui.activeLayer() }));
  }

  private async runConstraints(item: string) {
    this.picking = null;
    return this.show("constraints", await this.core.request("sharedcopper.pcbinspect.v1.Constraints", { item, layer: this.ui.activeLayer() }));
  }

  private show(kind: ReportKind, r: InspectionReport) {
    // (a failed report keeps the last one only if it is the same kind, as the dialog keeps its pages)
    if (!r.ok && this.kind !== kind) {
      this.report = null;
      this.render();
    }
    this.open(kind);
    this.actions.replaceChildren();
    if (!r.ok) {
      const error = r.error ?? "Could not generate the report.";
      this.ui.onMessage(error);
      this.status.textContent = error;
      return r;
    }
    this.report = r;
    this.page = 0;
    this.layerOf.clear();
    this.status.textContent = "";
    this.render();
    return r;
  }

  /** Show a page of the report. */
  showPage(i: number) {
    this.page = i;
    this.render();
  }

  /** A layer-chooser page: the report for one of its layers. */
  showLayer(layer: number) {
    const focused = !!document.activeElement?.closest(".report-layers");
    this.layerOf.set(this.page, layer);
    this.render();
    // (the chooser is drawn again: keep the keyboard on it)
    if (focused) this.body.querySelector<HTMLElement>('.report-layers [aria-checked="true"]')?.focus();
  }

  render() {
    const pages = this.report?.pages ?? [];
    this.tabs.replaceChildren(
      ...pages.map((p, i) => {
        const t = Object.assign(document.createElement("button"), { type: "button", className: "report-tab", textContent: p.title });
        t.setAttribute("role", "tab");
        t.setAttribute("aria-selected", String(i === this.page));
        t.setAttribute("aria-controls", this.body.id);
        t.tabIndex = i === this.page ? 0 : -1;
        t.addEventListener("click", () => this.showPage(i));
        t.addEventListener("keydown", (e) => {
          const next =
            e.key === "ArrowRight"
              ? (i + 1) % pages.length
              : e.key === "ArrowLeft"
                ? (i + pages.length - 1) % pages.length
                : e.key === "Home"
                  ? 0
                  : e.key === "End"
                    ? pages.length - 1
                    : -1;
          if (next < 0) return;
          e.preventDefault();
          this.showPage(next);
          (this.tabs.children[this.page] as HTMLElement | undefined)?.focus();
        });
        return t;
      }),
    );
    this.tabs.hidden = pages.length < 2;
    const page = pages[this.page];
    this.body.hidden = !page;
    if (!page) {
      this.body.replaceChildren();
      return;
    }
    this.body.setAttribute("aria-label", page.title);
    const out: Node[] = [];
    let lines = page.lines;
    if (page.layers?.length) {
      const chosen = this.layerOf.get(this.page) ?? page.layers[0].layer;
      const seg = new Segmented(
        "Layer",
        page.layers.map((l) => [String(l.layer), l.name] as [string, string]),
        String(chosen),
        (v) => this.showLayer(Number(v)),
      );
      seg.el.classList.add("report-layers");
      out.push(group("Layer", seg.el));
      lines = page.layers.find((l) => l.layer === chosen)?.lines ?? [];
    }
    const text = document.createElement("div");
    text.className = "report-text";
    for (const line of lines) {
      const p = document.createElement("div");
      p.className = "report-line";
      p.append(...reportLine(line, () => this.ui.customRules()));
      text.append(p);
    }
    out.push(text);
    this.body.replaceChildren(...out);
  }
}
