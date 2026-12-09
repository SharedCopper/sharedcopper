// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Decoupling Links from Schematic (Arrange menu): read the project's .kicad_sch files in the browser
// (nothing is uploaded), suggest each bypass capacitor's "Decouples" field (decoupling.ts), and set
// the ones the user keeps ticked in one commit (sharedcopper.edit.v1.SetFields): one undo step for
// everyone. Clear suggestions start checked; unsure ones (a close call, or drawn away from every part)
// and fields that would change start unchecked.

import type { CoreClient } from "../client";
import type { DecouplingCap, EditResult } from "../protocol";
import { suggestDecoupling, type Skipped, type Suggestion } from "./decoupling";
import { readSchematics } from "./schematic";
import type { CollabSession } from "./session";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** The field the links live in (core-harness/src/decoupling.h DECOUPLES_FIELD). */
export const DECOUPLES_FIELD = "Decouples";

export interface DecouplingDialogDeps {
  client: CoreClient;
  session: CollabSession;
  status(text: string): void;
}

const REASONS: Record<Suggestion["reason"], string> = { box: "Box", sheet: "Sheet", nearest: "Nearest" };

export class DecouplingDialog {
  private readonly dialog = $<HTMLDialogElement>("decoupling-dialog");
  private readonly filesInput = $<HTMLInputElement>("dcp-files");
  private readonly listEl = $("dcp-list");
  private readonly countEl = $("dcp-count");
  private readonly summaryEl = $("dcp-summary");
  private readonly applyBtn = $<HTMLButtonElement>("dcp-apply");

  private caps: DecouplingCap[] = [];
  /** The suggestions shown, and whether each is ticked. */
  private rows: { s: Suggestion; on: boolean }[] = [];
  private skipped: Skipped[] = [];

  constructor(private readonly deps: DecouplingDialogDeps) {
    this.filesInput.addEventListener("change", () => void this.read([...(this.filesInput.files ?? [])]));
    this.dialog.addEventListener("close", () => {
      if (this.dialog.returnValue === "apply") void this.apply();
    });
  }

  async open() {
    this.caps = (await this.deps.client.request("sharedcopper.board.v1.DecouplingCandidates", {})).caps;
    this.rows = [];
    this.skipped = [];
    this.filesInput.value = "";
    this.countEl.textContent = `${this.caps.length} capacitor${this.caps.length === 1 ? "" : "s"} on multi-part supply nets`;
    this.render();
    this.dialog.showModal();
  }

  /** Suggest from schematic texts (the file picker, and tests). */
  suggest(files: { name: string; text: string }[]) {
    const { suggestions, skipped } = suggestDecoupling(this.caps, readSchematics(files));
    this.rows = suggestions.map((s) => ({ s, on: s.status === "new" && s.clear }));
    this.skipped = skipped;
    this.render();
    return { suggestions, skipped };
  }

  /** Tick or untick a capacitor's row (tests). */
  setChecked(ref: string, on: boolean) {
    const row = this.rows.find((r) => r.s.cap.ref === ref);
    if (row && row.s.status !== "same") row.on = on;
    this.render();
  }

  private async read(files: File[]) {
    try {
      const texts = await Promise.all(files.map(async (f) => ({ name: f.name, text: await f.text() })));
      this.suggest(texts);
    } catch (e) {
      this.rows = [];
      this.skipped = [];
      this.render();
      this.summaryEl.textContent = `Can't read the schematic: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  private render() {
    this.listEl.replaceChildren();
    const picked = this.rows.filter((r) => r.on && r.s.status !== "same");
    this.applyBtn.disabled = picked.length === 0;
    this.applyBtn.textContent = picked.length ? `Set ${picked.length} Field${picked.length === 1 ? "" : "s"}` : "Set Fields";

    if (!this.rows.length && !this.skipped.length) {
      this.summaryEl.textContent = "Applied as one undoable step for all collaborators";
      return;
    }

    const order = { change: 0, new: 1, same: 2 } as const;
    const rows = [...this.rows].sort(
      (a, b) => order[a.s.status] - order[b.s.status] || a.s.cap.ref.localeCompare(b.s.cap.ref, undefined, { numeric: true }),
    );
    for (const row of rows) {
      const { s } = row;
      const line = document.createElement("label");
      line.className = `dcp-row dcp-${s.status}${s.clear ? "" : " dcp-unclear"}`;
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = s.status === "same" || row.on;
      box.disabled = s.status === "same";
      box.addEventListener("change", () => {
        row.on = box.checked;
        this.render();
      });
      const what = document.createElement("span");
      what.className = "dcp-what mono";
      what.textContent = `${s.cap.ref} → ${s.value}`;
      const why = document.createElement("span");
      why.className = "dcp-why";
      why.textContent = `${s.cap.value} on ${s.cap.supplyNet}: ${s.detail}`;
      const tag = document.createElement("span");
      tag.className = "meta-pill";
      tag.textContent =
        s.status === "same" ? "Already set" : s.status === "change" ? `Currently ${s.cap.claim}` : s.clear ? REASONS[s.reason] : "Unsure";
      line.append(box, what, tag, why);
      this.listEl.append(line);
    }

    if (this.skipped.length) {
      const more = document.createElement("details");
      more.className = "dcp-skipped";
      const sum = document.createElement("summary");
      sum.textContent = `${this.skipped.length} unmatched`;
      more.append(sum);
      for (const k of this.skipped) {
        const p = document.createElement("div");
        p.textContent = `${k.cap.ref} (${k.cap.supplyNet}): ${k.why}`;
        more.append(p);
      }
      this.listEl.append(more);
    }

    const same = this.rows.filter((r) => r.s.status === "same").length;
    this.summaryEl.textContent =
      `${this.rows.length} suggested${same ? `, ${same} already set` : ""}; checked ones are set as one undoable step for all collaborators`;
  }

  private async apply() {
    const picked = this.rows.filter((r) => r.on && r.s.status !== "same");
    if (!picked.length) return;
    const changes = picked.map((r) => ({ kiid: r.s.cap.kiid, fields: { [DECOUPLES_FIELD]: r.s.value } }));
    const r = (await this.deps.session.edit(() =>
      this.deps.client.request("sharedcopper.edit.v1.SetFields", { changes }),
    )) as EditResult;
    this.deps.status(r.ok ? `Set ${picked.length} Decouples field${picked.length === 1 ? "" : "s"}` : `Decoupling links: ${r.error}`);
  }
}
