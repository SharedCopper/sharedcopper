// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Universal Properties Inspector (left panel): shows and edits properties for EVERY selectable
// KiCad item — footprints (reference, value, the part a bypass capacitor decouples, X/Y, angle, side,
// lock, library footprint, pads & connected nets), tracks/arcs/vias (width/diameter/drill, net, position, lock), zones (settings
// form), pads, footprint fields, board text, graphics, dimensions, and multi-item selections.

import type { CoreClient } from "../client";
import type { CommandId } from "../keys/commands";
import { keyed, retip, tooltipsOf } from "../keys/controls";
import type { DecouplingLink, FootprintDetails, ItemInfo } from "../protocol";
import { icon } from "../icons";
import { h } from "../pages/ui";
import { attachTooltip } from "../tooltip";
import { DECOUPLES_FIELD, NEAR_FIELD } from "./placement-links-dialog";
import { onRotationAngle, rotationAngle } from "./rotation";
import type { CollabSession } from "./session";
import { variantNote } from "./variant-picker";
import type { SelectMoveTool } from "./tools";
import { fingers } from "../fingers";
import { reveal } from "../phone-panes";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const mmStr = (nm: number | undefined) => (nm === undefined ? "" : String(+(nm / 1e6).toFixed(4)));
const mmDim = (nm: number) => `${+(nm / 1e6).toFixed(3)} mm`;
const parseMm = (v: string) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 1e6) : null;
};

export interface InspectorDeps {
  client: CoreClient;
  session: CollabSession;
  tool: SelectMoveTool;
  status(text: string): void;
  layerColor(layerName: string): string | null;
  highlightNetByName(name: string): Promise<void>;
  openChangeFootprint(target: ItemInfo | ItemInfo[]): void;
  openFootprintModels(kiid: string): void;
  updateFootprint(kiid: string): void;
  /** Its page in the footprint editor, or null: its library isn't here. */
  libraryPage(id: { lib: string; name: string }, kiid: string): Promise<string | null>;
  onZoneSelected(kiid: string | null): Promise<void>;
  focusZoneField(): void;
  /** The Properties section's selection (item-properties.ts). */
  selectProperties(kiids: string[]): void;
}

export class PropertiesInspector {
  private current: ItemInfo | null = null;
  private allItems: ItemInfo[] = [];
  private fpReqSeq = 0;
  private shownVariant = "";
  private readonly variantNote = document.createElement("p");

  private readonly emptyEl = $("inspector-empty");
  private readonly fpBox = $("props");
  private readonly trackBox = $("track-props");
  private readonly itemBox = $("item-props");
  private readonly multiBox = $("multi-props");
  private readonly zoneBanner = $("zone-props-banner");

  // Footprint fields
  private readonly refInput = $<HTMLInputElement>("prop-reference");
  private readonly valInput = $<HTMLInputElement>("prop-value");
  private readonly decouplesRow = $("prop-decouples-row");
  private readonly decouplesInput = $<HTMLInputElement>("prop-decouples");
  private readonly decouplesLinkEl = $("prop-decouples-link");
  private readonly nearRow = $("prop-near-row");
  private readonly nearInput = $<HTMLInputElement>("prop-near");
  /** The footprint's "Decouples" and "Near" fields as last read (the inputs' values to compare against). */
  private decouples = "";
  private near = "";
  private readonly fpXInput = $<HTMLInputElement>("prop-x");
  private readonly fpYInput = $<HTMLInputElement>("prop-y");
  private readonly fpAngleInput = $<HTMLInputElement>("prop-angle");
  private readonly fpLockBtn = $<HTMLButtonElement>("prop-lock");
  private readonly fpSideFront = $<HTMLButtonElement>("prop-side-front");
  private readonly fpSideBack = $<HTMLButtonElement>("prop-side-back");
  private readonly fpLibIdEl = $("prop-libid");
  private readonly fpOpenEl = $<HTMLAnchorElement>("prop-open-lib");
  private readonly fpDetailsEl = $("prop-fp-details");

  // Track / Via fields
  private readonly trackLockBtn = $<HTMLButtonElement>("track-lock");
  private readonly trackNetBtn = $<HTMLButtonElement>("track-net-btn");
  private readonly twInput = $<HTMLInputElement>("prop-width");
  private readonly vdInput = $<HTMLInputElement>("prop-diameter");
  private readonly vhInput = $<HTMLInputElement>("prop-drill");
  private readonly trackXInput = $<HTMLInputElement>("track-x");
  private readonly trackYInput = $<HTMLInputElement>("track-y");
  private readonly trackMetaEl = $("track-meta");

  // Generic item fields (Pad, Field, Text, Graphic, Dimension, etc.)
  private readonly itemLockBtn = $<HTMLButtonElement>("item-lock");
  private readonly itemParentRow = $("item-parent-row");
  private readonly itemParentBtn = $<HTMLButtonElement>("item-parent-btn");
  private readonly itemNetRow = $("item-net-row");
  private readonly itemNetBtn = $<HTMLButtonElement>("item-net-btn");
  private readonly itemTextRow = $("item-text-row");
  private readonly itemTextInput = $<HTMLInputElement>("item-text");
  private readonly itemXInput = $<HTMLInputElement>("item-x");
  private readonly itemYInput = $<HTMLInputElement>("item-y");
  private readonly itemSizeEl = $("item-size");

  // Zone banner lock button
  private readonly zoneLockBtn = $<HTMLButtonElement>("zone-lock");

  constructor(private readonly deps: InspectorDeps) {
    const card = $("inspector-card");
    tooltipsOf(card);
    keyed(card.querySelector("h2")!, "board.properties", { run: false });
    for (const el of card.querySelectorAll<HTMLElement>("[data-tip][data-cmd]")) keyed(el, el.dataset.cmd as CommandId, { run: false });
    keyed($("prop-side"), "board.flip", { run: false, at: $("prop-side-label") });
    this.variantNote.className = "dlg-note variant-note";
    this.variantNote.hidden = true;
    this.fpBox.before(this.variantNote);
    this.bindEvents();
  }

  /** The design variant shown ("" the default): what changes in it is said over the properties of footprints. */
  variant(name: string) {
    this.shownVariant = name;
    this.noteVariant();
  }

  private noteVariant() {
    const { shownVariant } = this;
    this.variantNote.hidden = !shownVariant || !this.allItems.some((i) => i.class === "FOOTPRINT");
    this.variantNote.textContent = variantNote(shownVariant);
  }

  /** The link to the footprint shown in its library's editor, if it has one. */
  get libraryPage(): HTMLAnchorElement | null {
    return this.shownFootprint && !this.fpOpenEl.hidden ? this.fpOpenEl : null;
  }

  get shownFootprint(): ItemInfo | null {
    return this.current?.class === "FOOTPRINT" ? this.current : null;
  }

  /** Update all inspector sections from the current selection. */
  update(items: ItemInfo[]) {
    this.allItems = items;
    const single = items.length === 1 ? items[0] : null;
    this.current = single;

    const isFp = single?.class === "FOOTPRINT";
    const isTrackOrVia = single && (single.class === "PCB_TRACK" || single.class === "PCB_ARC" || single.class === "PCB_VIA");
    const isZone = single?.class === "ZONE";
    const isOther = single && !isFp && !isTrackOrVia && !isZone;
    const isMulti = items.length > 1;

    this.emptyEl.hidden = items.length > 0;
    this.fpBox.hidden = !isFp;
    this.trackBox.hidden = !isTrackOrVia;
    this.zoneBanner.hidden = !isZone;
    this.itemBox.hidden = !isOther;
    this.multiBox.hidden = !isMulti;
    this.noteVariant();

    if (isFp && single) this.renderFootprint(single);
    else if (isTrackOrVia && single) this.renderTrackOrVia(single);
    else if (isZone && single) this.renderZoneBanner(single);
    else if (isOther && single) this.renderOtherItem(single);
    else if (isMulti) this.renderMulti(items);

    this.deps.selectProperties(items.map((i) => i.kiid));
    void this.deps.onZoneSelected(isZone && single ? single.kiid : null);
  }

  /** Focus the primary editable field (called on double-click or E shortcut). */
  focusPrimary() {
    reveal($("inspector-card"));
    // (A finger's keyboard would cover what the user looks at; they tap the field they want)
    if (fingers.on) return;
    if (!this.fpBox.hidden) {
      this.refInput.focus();
      this.refInput.select();
    } else if (!this.trackBox.hidden) {
      const target = $("prop-width-row").hidden ? this.vdInput : this.twInput;
      target.focus();
      target.select();
    } else if (!this.zoneBanner.hidden) {
      this.deps.focusZoneField();
    } else if (!this.itemBox.hidden) {
      if (!this.itemTextRow.hidden && !this.itemTextInput.readOnly) {
        this.itemTextInput.focus();
        this.itemTextInput.select();
      } else if (!this.itemXInput.readOnly) {
        this.itemXInput.focus();
        this.itemXInput.select();
      }
    }
  }

  private renderFootprint(info: ItemInfo) {
    $("props-type").textContent = info.type;
    this.setLayerChip($("prop-layer-chip"), info.layer);
    this.setLockButton(this.fpLockBtn, info.locked);

    if (document.activeElement !== this.refInput) this.refInput.value = info.reference ?? "";
    if (document.activeElement !== this.valInput) this.valInput.value = info.value ?? "";
    if (document.activeElement !== this.fpXInput) this.fpXInput.value = mmStr(info.x);
    if (document.activeElement !== this.fpYInput) this.fpYInput.value = mmStr(info.y);
    if (document.activeElement !== this.fpAngleInput) {
      const deg = info.orientation ?? 0;
      this.fpAngleInput.value = String(+deg.toFixed(2));
    }

    const onBack = info.layer === "B.Cu";
    this.fpSideFront.setAttribute("aria-checked", String(!onBack));
    this.fpSideBack.setAttribute("aria-checked", String(onBack));
    this.fpSideFront.disabled = info.locked;
    this.fpSideBack.disabled = info.locked;
    this.fpXInput.disabled = info.locked;
    this.fpYInput.disabled = info.locked;
    this.fpAngleInput.disabled = info.locked;
    $<HTMLButtonElement>("prop-rot-ccw").disabled = info.locked;
    $<HTMLButtonElement>("prop-rot-cw").disabled = info.locked;
    $<HTMLButtonElement>("prop-change").disabled = info.locked;
    $<HTMLButtonElement>("prop-update").disabled = info.locked;

    const reqId = ++this.fpReqSeq;
    const kiid = info.kiid;
    void this.deps.client.request("sharedcopper.edit.v1.FootprintLibId", { kiid }).then(async ({ id }) => {
      if (reqId !== this.fpReqSeq) return;
      const libId = id ? `${id.lib}:${id.name}` : "";
      if (this.fpLibIdEl.textContent !== libId) this.fpOpenEl.hidden = true;
      this.fpLibIdEl.textContent = libId;
      const href = id && (await this.deps.libraryPage(id, kiid));
      if (reqId !== this.fpReqSeq) return;
      this.fpOpenEl.hidden = !href;
      if (href) this.fpOpenEl.href = href;
    });
    void this.deps.client
      .request("sharedcopper.edit.v1.FootprintInfo", { kiid })
      .then(({ info: details }) => {
        if (reqId !== this.fpReqSeq) return;
        this.renderFootprintDetails(details);
      })
      .catch(() => undefined);
  }

  private renderFootprintDetails(details: FootprintDetails | null) {
    this.fpDetailsEl.replaceChildren();
    const field = (name: string) => details?.fields.find((f) => f.name === name)?.text ?? "";
    this.decouples = field(DECOUPLES_FIELD);
    this.near = field(NEAR_FIELD);
    if (document.activeElement !== this.decouplesInput) this.decouplesInput.value = this.decouples;
    if (document.activeElement !== this.nearInput) this.nearInput.value = this.near;
    // Bypass capacitors: two pads (or the field already set, on anything). What decouples a part goes near it anyway
    this.decouplesRow.hidden = !details || (details.pads.length !== 2 && !this.decouples);
    this.nearRow.hidden = !details || (!!this.decouples && !this.near);
    void this.renderDecouplingLink(details?.kiid ?? null);
    if (!details) return;

    // Summary metadata pills: pad count, zone connection, clearance override
    const meta = document.createElement("div");
    meta.className = "meta-row";
    const addPill = (text: string) => {
      const s = document.createElement("span");
      s.className = "meta-pill";
      s.textContent = text;
      meta.append(s);
    };
    addPill(`${details.pads.length} pad${details.pads.length === 1 ? "" : "s"}`);
    if (details.zoneConnection && details.zoneConnection !== "inherited") {
      addPill(`zone: ${details.zoneConnection}`);
    }
    if (details.clearance !== null && details.clearance !== undefined) {
      addPill(`clr: ${mmDim(details.clearance)}`);
    }
    this.fpDetailsEl.append(meta);

    // Unique connected nets as clickable pills to highlight on canvas
    const nets = [...new Set(details.pads.map((p) => p.net).filter(Boolean))];
    if (nets.length) {
      const wrap = document.createElement("div");
      wrap.className = "net-pills";
      const label = document.createElement("span");
      label.className = "net-pills-label";
      label.textContent = "Nets";
      wrap.append(label);
      for (const net of nets.slice(0, 12)) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "net-pill";
        b.textContent = net;
        b.setAttribute("aria-label", `Highlight net ${net}`);
        b.addEventListener("click", () => void this.deps.highlightNetByName(net));
        wrap.append(b);
      }
      if (nets.length > 12) {
        const more = document.createElement("span");
        more.className = "meta-pill";
        more.textContent = `+${nets.length - 12} more`;
        wrap.append(more);
      }
      this.fpDetailsEl.append(wrap);
    }
  }

  /** The input of a field that links the footprint to another one, as last read in @a was. */
  private linkField(input: HTMLInputElement, name: string, was: "decouples" | "near") {
    input.addEventListener("change", () => {
      const fp = this.current;
      const text = input.value.trim();
      if (!fp || fp.class !== "FOOTPRINT" || text === this[was]) return;
      const changes = [{ kiid: fp.kiid, fields: { [name]: text || null } }];
      void this.deps.session
        .edit(() => this.deps.client.request("sharedcopper.edit.v1.SetFields", { changes }))
        .then((r) => {
          if (!r.ok) this.deps.status(`${name}: ${r.error}`);
          this[was] = text;
          void this.renderDecouplingLink(fp.kiid);
        });
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") input.blur();
    });
  }

  /** Where the footprint's Decouples or Near field points on the board, or why it can't. */
  private async renderDecouplingLink(kiid: string | null) {
    const reqId = this.fpReqSeq;
    const link: DecouplingLink | undefined = kiid
      ? (await this.deps.client.request("sharedcopper.board.v1.DecouplingLinks", {})).links.find((l) => l.cap === kiid)
      : undefined;
    if (reqId !== this.fpReqSeq) return;
    const el = this.decouplesLinkEl;
    el.hidden = !link;
    el.classList.toggle("problem", !!link?.problem);
    if (!link) return;
    const how = { field: "pin from field", matched: "paired with this pin", nearest: link.kind === "near" ? "nearest pin on a shared net" : "nearest supply pin", part: "" }[link.pin];
    el.textContent = link.problem ?? (link.pad ? `→ ${link.partRef} pin ${link.pad} on ${link.net} (${how})` : `→ ${link.partRef}`);
  }

  private renderTrackOrVia(info: ItemInfo) {
    $("track-props-type").textContent = info.type;
    this.setLayerChip($("track-layer-chip"), info.layer);
    this.setLockButton(this.trackLockBtn, info.locked);

    const via = info.class === "PCB_VIA";
    $("prop-width-row").hidden = via;
    $("prop-diameter-row").hidden = !via;
    $("prop-drill-row").hidden = !via;
    $("track-pos-row").hidden = !via;

    if (info.net) {
      this.trackNetBtn.hidden = false;
      this.trackNetBtn.textContent = info.net;
    } else {
      this.trackNetBtn.hidden = true;
    }

    if (document.activeElement !== this.twInput) this.twInput.value = mmStr(info.width);
    if (document.activeElement !== this.vdInput) this.vdInput.value = mmStr(info.diameter);
    if (document.activeElement !== this.vhInput) this.vhInput.value = mmStr(info.drill);
    if (document.activeElement !== this.trackXInput) this.trackXInput.value = mmStr(info.x);
    if (document.activeElement !== this.trackYInput) this.trackYInput.value = mmStr(info.y);

    this.twInput.disabled = info.locked;
    this.vdInput.disabled = info.locked;
    this.vhInput.disabled = info.locked;
    this.trackXInput.disabled = info.locked;
    this.trackYInput.disabled = info.locked;

    if (!via) {
      const [, , bw, bh] = info.bbox;
      const len = Math.hypot(Math.max(0, bw - (info.width ?? 0)), Math.max(0, bh - (info.width ?? 0)));
      this.trackMetaEl.textContent = `Start (${mmStr(info.x)}, ${mmStr(info.y)}) mm · ~${mmDim(len)}`;
    } else {
      this.trackMetaEl.textContent = `Annular ring ${mmDim(Math.max(0, ((info.diameter ?? 0) - (info.drill ?? 0)) / 2))}`;
    }
  }

  private renderZoneBanner(info: ItemInfo) {
    $("zone-props-type").textContent = `Zone${info.net ? ` · ${info.net}` : ""}`;
    this.setLayerChip($("zone-layer-chip"), info.layers?.length ? info.layers : [info.layer]);
    this.setLockButton(this.zoneLockBtn, info.locked);
  }

  private renderOtherItem(info: ItemInfo) {
    const title = info.class === "PAD" ? `Pad ${info.number ?? ""}`.trim() : info.class === "PCB_GROUP" && info.name ? `Group “${info.name}”` : info.type;
    $("item-props-type").textContent = title;
    this.setLayerChip($("item-layer-chip"), info.layer || []);

    const isTop = !info.parent;
    this.itemLockBtn.hidden = !isTop;
    if (isTop) this.setLockButton(this.itemLockBtn, info.locked);

    if (info.parent) {
      this.itemParentRow.hidden = false;
      this.itemParentBtn.textContent = info.parentRef ? `Footprint ${info.parentRef}` : "Select parent footprint";
    } else {
      this.itemParentRow.hidden = true;
    }

    if (info.net) {
      this.itemNetRow.hidden = false;
      this.itemNetBtn.textContent = info.net;
    } else {
      this.itemNetRow.hidden = true;
    }

    const hasText = info.text !== undefined;
    this.itemTextRow.hidden = !hasText;
    if (hasText) {
      if (document.activeElement !== this.itemTextInput) this.itemTextInput.value = info.text ?? "";
      // Top-level PCB_TEXT supports SetProps({ Text }); footprint fields/texts are shown read-only here
      this.itemTextInput.readOnly = !isTop || info.locked;
    }

    if (document.activeElement !== this.itemXInput) this.itemXInput.value = mmStr(info.x);
    if (document.activeElement !== this.itemYInput) this.itemYInput.value = mmStr(info.y);
    this.itemXInput.readOnly = !isTop || info.locked;
    this.itemYInput.readOnly = !isTop || info.locked;

    const [, , bw, bh] = info.bbox;
    // (a sub-grid's is with its properties: this is the box around the turned grid)
    this.itemSizeEl.parentElement!.hidden = info.class === "PCB_GRIDITEM";
    this.itemSizeEl.textContent = `${mmDim(bw)} × ${mmDim(bh)}`;

    const canEdit = info.class !== "PAD" && !info.locked;
    $<HTMLButtonElement>("item-rot-ccw").disabled = !canEdit;
    $<HTMLButtonElement>("item-flip").disabled = !canEdit;
    $<HTMLButtonElement>("item-delete").disabled = info.locked;
  }

  private renderMulti(items: ItemInfo[]) {
    $("multi-props-title").textContent = `${items.length} items selected`;
    this.renderKinds(items);
    const fps = items.filter((i) => i.class === "FOOTPRINT");
    const changeBtn = $<HTMLButtonElement>("multi-change-fp");
    changeBtn.hidden = fps.length === 0;
    changeBtn.textContent = `Change ${fps.length} footprint${fps.length === 1 ? "" : "s"}…`;
  }

  /** pcbnew's Filter Selected Items, without its dialog: each kind of item (and the locked ones) can be kept, or left out. */
  private renderKinds(items: ItemInfo[]) {
    const kinds = new Map<string, ItemInfo[]>();
    for (const i of items) kinds.set(i.type, [...(kinds.get(i.type) ?? []), i]);
    const locked = items.filter((i) => i.locked);
    const pills: [string, ItemInfo[]][] = [
      ...[...kinds].map(([type, of]): [string, ItemInfo[]] => [`${of.length} ${type.toLowerCase()}${of.length === 1 ? "" : "s"}`, of]),
      ...(locked.length ? [[`${locked.length} locked`, locked] as [string, ItemInfo[]]] : []),
    ];
    const breakdown = $("multi-props-breakdown");
    // (each pill's tooltips are in it)
    breakdown.replaceChildren(
      ...pills.map(([label, of]) => {
        if (of.length === items.length) return h("span", { className: "meta-pill", text: label });
        const select = (keep: ItemInfo[]) => void this.deps.tool.select(keep.map((i) => i.kiid));
        const only = h("button", { type: "button", onclick: () => select(of), text: label });
        const without = h("button", { type: "button", "aria-label": `Deselect ${label}`, onclick: () => select(items.filter((i) => !of.includes(i))) }, icon("close"));
        const pill = h("span", { className: "kind-pill", role: "group", "aria-label": label }, only, without);
        attachTooltip(only, "Keep only these selected", pill);
        attachTooltip(without, "Deselect these", pill);
        return pill;
      }),
    );
  }

  /** The layer's colour dot and name (a zone on several layers: each of them). */
  private setLayerChip(el: HTMLElement, layerName: string | string[]) {
    el.textContent = "";
    for (const name of Array.isArray(layerName) ? layerName : [layerName]) {
      const dot = document.createElement("span");
      dot.className = "layer-chip-dot";
      const color = this.deps.layerColor(name);
      if (color) dot.style.background = color;
      el.append(dot, document.createTextNode(name));
    }
  }

  private setLockButton(btn: HTMLButtonElement, locked: boolean) {
    btn.setAttribute("aria-pressed", String(locked));
    retip(btn, locked ? "Unlock" : "Lock");
    btn.classList.toggle("locked", locked);
    btn.textContent = locked ? "Locked" : "Unlocked";
  }

  private bindEvents() {
    const commitString = (input: HTMLInputElement, prop: "Reference" | "Value" | "Text", currentValue: () => string | undefined) => {
      input.addEventListener("change", () => {
        if (!this.current || input.readOnly) return;
        if (input.value !== (currentValue() ?? "")) {
          void this.deps.tool.setProps(this.current.kiid, { [prop]: input.value }).then((r) => {
            if (!r.ok) this.deps.status(`${prop}: ${r.error}`);
          });
        }
      });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") input.blur();
      });
    };

    const commitMm = (input: HTMLInputElement, prop: "Position X" | "Position Y" | "Width" | "Diameter" | "Hole", positive = false) => {
      input.addEventListener("change", () => {
        if (!this.current || input.readOnly) return;
        const nm = parseMm(input.value);
        if (nm === null || (positive && !(nm > 0))) return;
        void this.deps.tool.setProps(this.current.kiid, { [prop]: nm }).then((r) => {
          if (!r.ok) this.deps.status(`${prop}: ${r.error}`);
        });
      });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") input.blur();
      });
    };

    // Footprint
    commitString(this.refInput, "Reference", () => this.current?.reference);
    commitString(this.valInput, "Value", () => this.current?.value);
    this.linkField(this.decouplesInput, DECOUPLES_FIELD, "decouples");
    this.linkField(this.nearInput, NEAR_FIELD, "near");
    commitMm(this.fpXInput, "Position X");
    commitMm(this.fpYInput, "Position Y");
    this.fpAngleInput.addEventListener("change", () => {
      if (!this.current || this.current.class !== "FOOTPRINT") return;
      const target = Number(this.fpAngleInput.value);
      if (!Number.isFinite(target)) return;
      const delta = target - (this.current.orientation ?? 0);
      if (Math.abs(delta) > 1e-4) void this.deps.tool.rotateItems([this.current.kiid], delta);
    });
    this.fpAngleInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") this.fpAngleInput.blur();
    });
    $("prop-rot-ccw").addEventListener("click", () => {
      if (this.current) void this.deps.tool.rotateSelection(rotationAngle());
    });
    $("prop-rot-cw").addEventListener("click", () => {
      if (this.current) void this.deps.tool.rotateSelection(-rotationAngle());
    });
    this.fpSideFront.addEventListener("click", () => {
      if (this.current?.class === "FOOTPRINT" && this.current.layer === "B.Cu") void this.deps.tool.flipItems([this.current.kiid]);
    });
    this.fpSideBack.addEventListener("click", () => {
      if (this.current?.class === "FOOTPRINT" && this.current.layer !== "B.Cu") void this.deps.tool.flipItems([this.current.kiid]);
    });
    this.fpLockBtn.addEventListener("click", () => void this.deps.tool.toggleLock());
    $("prop-change").addEventListener("click", () => {
      if (this.current?.class === "FOOTPRINT") this.deps.openChangeFootprint(this.current);
    });
    $("prop-models").addEventListener("click", () => {
      if (this.current?.class === "FOOTPRINT") this.deps.openFootprintModels(this.current.kiid);
    });
    $("prop-update").addEventListener("click", () => {
      if (this.current?.class === "FOOTPRINT") this.deps.updateFootprint(this.current.kiid);
    });

    // Track / Via
    commitMm(this.twInput, "Width", true);
    commitMm(this.vdInput, "Diameter", true);
    commitMm(this.vhInput, "Hole", true);
    commitMm(this.trackXInput, "Position X");
    commitMm(this.trackYInput, "Position Y");
    this.trackLockBtn.addEventListener("click", () => void this.deps.tool.toggleLock());
    this.trackNetBtn.addEventListener("click", () => {
      if (this.current?.net) void this.deps.highlightNetByName(this.current.net);
    });

    // Zone banner
    this.zoneLockBtn.addEventListener("click", () => void this.deps.tool.toggleLock());

    // Other items
    commitString(this.itemTextInput, "Text", () => this.current?.text);
    commitMm(this.itemXInput, "Position X");
    commitMm(this.itemYInput, "Position Y");
    this.itemLockBtn.addEventListener("click", () => void this.deps.tool.toggleLock());
    this.itemParentBtn.addEventListener("click", () => {
      if (this.current?.parent) void this.deps.tool.select([this.current.parent]);
    });
    this.itemNetBtn.addEventListener("click", () => {
      if (this.current?.net) void this.deps.highlightNetByName(this.current.net);
    });
    $("item-rot-ccw").addEventListener("click", () => void this.deps.tool.rotateSelection(rotationAngle()));
    $("item-flip").addEventListener("click", () => void this.deps.tool.flipSelection());
    $("item-delete").addEventListener("click", () => void this.deps.tool.deleteSelection());

    // Multi-selection
    $("multi-rot-ccw").addEventListener("click", () => void this.deps.tool.rotateSelection(rotationAngle()));
    $("multi-rot-cw").addEventListener("click", () => void this.deps.tool.rotateSelection(-rotationAngle()));
    // The buttons say the angle they turn by
    onRotationAngle((a) => {
      $("prop-rot-ccw").textContent = `+${a}°`;
      $("prop-rot-cw").textContent = `−${a}°`;
      $("multi-rot-ccw").textContent = `Rot +${a}°`;
      $("multi-rot-cw").textContent = `Rot −${a}°`;
      for (const id of ["prop-rot-ccw", "item-rot-ccw", "multi-rot-ccw"]) retip($(id), `Rotate ${a}° counterclockwise`);
      for (const id of ["prop-rot-cw", "multi-rot-cw"]) retip($(id), `Rotate ${a}° clockwise`);
    });
    $("multi-flip").addEventListener("click", () => void this.deps.tool.flipSelection());
    $("multi-change-fp").addEventListener("click", () => {
      const fps = this.allItems.filter((i) => i.class === "FOOTPRINT");
      if (fps.length) this.deps.openChangeFootprint(fps);
    });
    $("multi-duplicate").addEventListener("click", () => void this.deps.tool.duplicateSelection());
    $("multi-delete").addEventListener("click", () => void this.deps.tool.deleteSelection());
  }
}
