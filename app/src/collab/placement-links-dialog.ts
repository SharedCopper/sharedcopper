// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Placement Links (Arrange menu): what goes next to what, going by the schematic, for the person to confirm. Two
// suggesters: near.ts reads the netlist (crystals, terminations, a regulator's own parts) for the "Near" field, and
// decoupling.ts the drawing (which part a bypass capacitor was drawn with) for "Decouples". A project page has the
// schematic; for a board on its own the person picks the .kicad_sch files, which are read in the browser (nothing is
// uploaded). The ones kept ticked are set in one commit (sharedcopper.edit.v1.SetFields): one undo step for everyone.
// Clear suggestions start checked; unsure ones and fields that would change start unchecked.

import type { CoreClient } from "../client";
import type { DecouplingCap, EditResult } from "../protocol";
import { suggestDecoupling, type Skipped, type Suggestion } from "./decoupling";
import { suggestNear, type NearKind, type NearSuggestion } from "./near";
import { readSchematics } from "./schematic";
import type { CollabSession } from "./session";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** The fields the links live in (core-harness/src/decoupling_common.h). */
export const DECOUPLES_FIELD = "Decouples";
export const NEAR_FIELD = "Near";

export interface PlacementLinksDialogDeps {
  client: CoreClient;
  session: CollabSession;
  status(text: string): void;
}

const REASONS: Record<Suggestion["reason"], string> = { box: "In box", sheet: "Only on sheet", nearest: "Nearest" };

const BYPASS = "Bypass Capacitors";
const GROUPS: Record<NearKind, string> = {
  crystal: "Crystals",
  load: "Crystals",
  pin: "Parts at Chip Pins",
  switch: "Parts at Chip Pins",
  gate: "Gate Resistors",
  protection: "Connector Protection",
  termination: "Series Termination",
};
const ORDER = [...new Set([BYPASS, ...Object.values(GROUPS)])];

interface Row {
  kiid: string;
  ref: string;
  field: typeof DECOUPLES_FIELD | typeof NEAR_FIELD;
  value: string;
  group: string;
  why: string;
  /** What a clear, new suggestion's tag says. */
  tag: string;
  clear: boolean;
  status: "new" | "same" | "change";
  now: string;
  on: boolean;
}

export class PlacementLinksDialog {
  private readonly dialog = $<HTMLDialogElement>("placement-links-dialog");
  private readonly pickEl = $("dcp-pick");
  private readonly filesInput = $<HTMLInputElement>("dcp-files");
  private readonly listEl = $("dcp-list");
  private readonly countEl = $("dcp-count");
  private readonly summaryEl = $("dcp-summary");
  private readonly applyBtn = $<HTMLButtonElement>("dcp-apply");

  /** The project's schematic files, on a page that has one. */
  schematic: (() => Promise<{ name: string; text: string }[]>) | null = null;

  private caps: DecouplingCap[] = [];
  private near: Row[] = [];
  /** The suggestions shown, and whether each is ticked. */
  private rows: Row[] = [];
  private skipped: Skipped[] = [];

  constructor(private readonly deps: PlacementLinksDialogDeps) {
    this.filesInput.addEventListener("change", () => void this.read(async () => Promise.all([...(this.filesInput.files ?? [])].map(async (f) => ({ name: f.name, text: await f.text() })))));
    this.dialog.addEventListener("close", () => {
      if (this.dialog.returnValue === "apply") void this.apply();
    });
  }

  async open() {
    const { client } = this.deps;
    const [{ parts }, { caps }] = await Promise.all([client.request("sharedcopper.board.v1.PlacementParts", {}), client.request("sharedcopper.board.v1.DecouplingCandidates", {})]);
    this.near = suggestNear(parts).map(nearRow);
    // (A crystal's load capacitor, or one at a feedback pin, is no bypass capacitor)
    const taken = new Set(this.near.map((r) => r.kiid));
    this.caps = caps.filter((c) => !taken.has(c.kiid));
    this.rows = [...this.near];
    this.skipped = [];
    this.filesInput.value = "";
    this.pickEl.hidden = !!this.schematic || !this.caps.length;
    this.countEl.textContent = "";
    this.render();
    this.dialog.returnValue = "";
    this.dialog.showModal();
    if (this.schematic && this.caps.length) await this.read(this.schematic);
  }

  /** The bypass capacitors' suggestions, from the schematic's texts. */
  private suggest(files: { name: string; text: string }[]) {
    const { suggestions, skipped } = suggestDecoupling(this.caps, readSchematics(files));
    this.rows = [...this.near, ...suggestions.map(decouplingRow)];
    this.skipped = skipped;
    this.render();
  }

  private async read(files: () => Promise<{ name: string; text: string }[]>) {
    try {
      this.suggest(await files());
    } catch (e) {
      this.rows = [...this.near];
      this.skipped = [];
      this.render();
      this.summaryEl.textContent = `Can't read the schematic: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  private render() {
    this.listEl.replaceChildren();
    this.renderApply();
    const order = { change: 0, new: 1, same: 2 } as const;
    for (const group of ORDER) {
      const rows = this.rows.filter((r) => r.group === group);
      if (!rows.length && !(group === BYPASS && this.skipped.length)) continue;
      rows.sort((a, b) => order[a.status] - order[b.status] || a.ref.localeCompare(b.ref, undefined, { numeric: true }));
      const head = document.createElement("h4");
      head.className = "dcp-group";
      head.textContent = group;
      this.listEl.append(head, ...rows.map((r) => this.line(r)));
      if (group === BYPASS && this.skipped.length) this.listEl.append(this.unmatched());
    }
    const same = this.rows.filter((r) => r.status === "same").length;
    this.summaryEl.textContent = this.rows.length
      ? `${this.rows.length} suggested${same ? ` (${same} already set)` : ""}. Applied for everyone as one undo step.`
      : this.pickEl.hidden
        ? "Nothing to suggest for this board."
        : "";
  }

  private renderApply() {
    const picked = this.picked().length;
    this.applyBtn.disabled = picked === 0;
    this.applyBtn.textContent = picked ? `Apply ${picked} Link${picked === 1 ? "" : "s"}` : "Apply Links";
  }

  private picked() {
    return this.rows.filter((r) => r.on && r.status !== "same");
  }

  private line(row: Row) {
    const line = document.createElement("label");
    line.className = `dcp-row dcp-${row.status}${row.clear ? "" : " dcp-unclear"}`;
    line.dataset.field = row.field;
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = row.status === "same" || row.on;
    box.disabled = row.status === "same";
    box.addEventListener("change", () => {
      row.on = box.checked;
      this.renderApply();
    });
    const what = document.createElement("span");
    what.className = "dcp-what mono";
    what.textContent = `${row.ref} → ${row.value}`;
    const why = document.createElement("span");
    why.className = "dcp-why";
    why.textContent = row.why;
    line.append(box, what);
    const said = row.status === "same" ? "Already set" : row.status === "change" ? `Currently ${row.now}` : row.clear ? row.tag : "Unsure";
    const tag = document.createElement("span");
    tag.className = said ? "meta-pill" : "";
    tag.textContent = said;
    line.append(tag, why);
    return line;
  }

  private unmatched() {
    const more = document.createElement("details");
    more.className = "dcp-skipped";
    const sum = document.createElement("summary");
    sum.textContent = `${this.skipped.length} unmatched bypass capacitor${this.skipped.length === 1 ? "" : "s"}`;
    more.append(sum);
    for (const k of this.skipped) {
      const p = document.createElement("div");
      p.textContent = `${k.cap.ref} (${k.cap.supplyNet}): ${k.why}`;
      more.append(p);
    }
    return more;
  }

  private async apply() {
    const picked = this.picked();
    if (!picked.length) return;
    const changes = picked.map((r) => ({ kiid: r.kiid, fields: { [r.field]: r.value } }));
    const r: EditResult = await this.deps.session.edit(() => this.deps.client.request("sharedcopper.edit.v1.SetFields", { changes }));
    this.deps.status(r.ok ? `Applied ${picked.length} placement link${picked.length === 1 ? "" : "s"}` : `Couldn't apply the placement links: ${r.error}`);
  }
}

function nearRow(s: NearSuggestion): Row {
  return {
    kiid: s.part.kiid,
    ref: s.part.ref,
    field: NEAR_FIELD,
    value: s.value,
    group: GROUPS[s.kind],
    why: `${s.part.value}: ${s.detail}`,
    tag: "",
    clear: s.clear,
    status: s.status,
    now: s.part.near ?? "",
    on: s.status === "new" && s.clear,
  };
}

function decouplingRow(s: Suggestion): Row {
  return {
    kiid: s.cap.kiid,
    ref: s.cap.ref,
    field: DECOUPLES_FIELD,
    value: s.value,
    group: BYPASS,
    why: `${s.cap.value} on ${s.cap.supplyNet}: ${s.detail}`,
    tag: REASONS[s.reason],
    clear: s.clear,
    status: s.status,
    now: s.cap.claim ?? "",
    on: s.status === "new" && s.clear,
  };
}
