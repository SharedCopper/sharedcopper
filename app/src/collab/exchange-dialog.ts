// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Change Footprint dialog (pcbnew's Edit > Change Footprints), powered by KiCad's own exchange
// code in the core (sharedcopper.edit.v1.ExchangeFootprints). Lets users swap a single footprint,
// every footprint sharing the same library ID, every footprint sharing the same value, or the
// currently selected footprints in one collaborative undoable commit.

import type { CoreClient } from "../client";
import type { FootprintExchangeRequest, FootprintExchangeResult, FootprintPreview, ItemInfo } from "../protocol";
import { drawPreview, type FootprintLibrary } from "./footprints";
import type { CollabSession } from "./session";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface ExchangeDialogDeps {
  client: CoreClient;
  session: CollabSession;
  fplib: FootprintLibrary;
  status(text: string): void;
}

export class ChangeFootprintDialog {
  private readonly dialog = $<HTMLDialogElement>("fp-exchange-dialog");
  private readonly titleEl = $("fpx-title");
  private readonly scopeSelect = $<HTMLSelectElement>("fpx-scope");
  private readonly searchInput = $<HTMLInputElement>("fpx-search");
  private readonly resultsSelect = $<HTMLSelectElement>("fpx-results");
  private readonly previewCanvas = $<HTMLCanvasElement>("fpx-preview");
  private readonly infoEl = $("fpx-info");
  private readonly countEl = $("fpx-count");
  private readonly applyBtn = $<HTMLButtonElement>("fpx-apply");
  private readonly keepTextBox = $<HTMLInputElement>("fpx-keep-text");
  private readonly matchPadsBox = $<HTMLInputElement>("fpx-match-pads");

  private target: ItemInfo | ItemInfo[] | null = null;
  private currentLibId = "";
  private previewed: FootprintPreview | null = null;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: ExchangeDialogDeps) {
    this.bindEvents();
  }

  async open(target: ItemInfo | ItemInfo[]) {
    this.target = target;
    this.previewed = null;
    this.applyBtn.disabled = true;
    this.infoEl.textContent = "Pick a replacement footprint";
    drawPreview(this.previewCanvas, null);

    try {
      await this.deps.fplib.load();
    } catch (e) {
      this.deps.status(String(e));
      return;
    }

    this.scopeSelect.replaceChildren();
    if (Array.isArray(target)) {
      this.titleEl.textContent = `Change ${target.length} Selected Footprints`;
      this.currentLibId = "";
      this.scopeSelect.append(
        Object.assign(document.createElement("option"), {
          value: "selected",
          textContent: `All ${target.length} selected footprints`,
        }),
      );
    } else {
      const ref = target.reference || target.kiid.slice(-6);
      const { id } = await this.deps.client.request("sharedcopper.edit.v1.FootprintLibId", { kiid: target.kiid });
      this.currentLibId = id ? `${id.lib}:${id.name}` : "";
      this.titleEl.textContent = `Change Footprint — ${ref}`;
      this.scopeSelect.append(
        Object.assign(document.createElement("option"), { value: "single", textContent: `Only ${ref}` }),
      );
      if (this.currentLibId) {
        this.scopeSelect.append(
          Object.assign(document.createElement("option"), {
            value: "libId",
            textContent: `All with footprint ${this.currentLibId}`,
          }),
        );
      }
      if (target.value) {
        this.scopeSelect.append(
          Object.assign(document.createElement("option"), {
            value: "value",
            textContent: `All with value “${target.value}”`,
          }),
        );
      }
      // Pre-seed search with library name or current footprint type for convenience
      if (id?.lib) this.searchInput.value = id.lib.replace(/_/g, " ");
      else this.searchInput.value = "";
    }

    this.fillResults();
    this.dialog.showModal();
    this.searchInput.focus();
    this.searchInput.select();
  }

  private fillResults() {
    const found = this.deps.fplib.search(this.searchInput.value);
    this.resultsSelect.replaceChildren(
      ...found.map((f) =>
        Object.assign(document.createElement("option"), {
          value: `${f.lib}:${f.name}`,
          textContent: `${f.lib}:${f.name}`,
          title: `${f.descr}\n${f.tags}\n${f.pads} pads ${f.kind}`,
        }),
      ),
    );
    this.countEl.textContent = `${found.length}${found.length === 200 ? "+" : ""} of ${this.deps.fplib.index?.footprints.length ?? 0}`;
  }

  private async showPreview() {
    const [lib, name] = this.resultsSelect.value.split(":");
    if (!lib || !name) {
      this.applyBtn.disabled = true;
      return;
    }
    try {
      this.previewed = await this.deps.fplib.preview(lib, name);
      drawPreview(this.previewCanvas, this.previewed);
      this.infoEl.textContent = this.previewed.ok
        ? `${this.previewed.descr} · ${this.previewed.pads} pads`
        : String(this.previewed.error ?? "Unavailable");
      this.applyBtn.disabled = !this.previewed.ok;
    } catch (e) {
      this.infoEl.textContent = String(e);
      this.applyBtn.disabled = true;
    }
  }

  private async apply() {
    if (!this.previewed?.ok || !this.target) return;
    const libId = `${this.previewed.lib}:${this.previewed.name}`;
    const keepText = this.keepTextBox.checked;
    const options = {
      matchPadPositions: this.matchPadsBox.checked,
      resetFabricationAttrs: true,
      resetClearanceOverrides: true,
      reset3DModels: true,
      resetTransform: true,
      removeExtraTexts: false,
      resetTextLayers: !keepText,
      resetTextEffects: !keepText,
      resetTextPositions: !keepText,
      resetTextContent: !keepText,
    };

    const scope = this.scopeSelect.value;
    let req: FootprintExchangeRequest;
    if (Array.isArray(this.target)) {
      req = {
        mode: "change",
        options,
        exchanges: this.target.map((fp) => ({ kiid: fp.kiid, libId })),
      };
    } else if (scope === "libId" && this.currentLibId) {
      req = { mode: "change", options, match: { by: "libId", current: this.currentLibId }, libId };
    } else if (scope === "value" && this.target.value) {
      req = { mode: "change", options, match: { by: "value", spec: this.target.value }, libId };
    } else {
      req = { mode: "change", options, exchanges: [{ kiid: this.target.kiid, libId }] };
    }

    this.deps.status(`Changing footprint to ${libId}…`);
    await this.deps.fplib.ensure(this.previewed.lib);
    const r = (await this.deps.session.edit(() =>
      this.deps.client.request("sharedcopper.edit.v1.ExchangeFootprints", req),
    )) as FootprintExchangeResult;
    if (!r.ok) {
      this.deps.status(`Change footprint failed: ${r.error}`);
      return;
    }
    const changed = r.results?.filter((x) => x.updated).length ?? r.ops.length;
    this.deps.status(
      changed
        ? `Changed ${changed} footprint${changed === 1 ? "" : "s"} to ${libId}`
        : `No footprints needed changing for ${libId}`,
    );
  }

  private bindEvents() {
    this.searchInput.addEventListener("input", () => {
      if (this.searchTimer) clearTimeout(this.searchTimer);
      this.searchTimer = setTimeout(() => this.fillResults(), 120);
    });
    this.searchInput.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" && this.resultsSelect.options.length) {
        e.preventDefault();
        this.resultsSelect.focus();
        this.resultsSelect.selectedIndex = 0;
        void this.showPreview();
      }
    });
    this.resultsSelect.addEventListener("change", () => void this.showPreview());
    this.resultsSelect.addEventListener("dblclick", () => {
      if (!this.applyBtn.disabled) this.dialog.close("apply");
    });
    this.dialog.addEventListener("close", () => {
      if (this.dialog.returnValue === "apply") void this.apply();
    });
  }
}
