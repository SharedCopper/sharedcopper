// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The pin planner (plans/pin-planner.md) as a panel in the project page's dock: what each pin of a chip does, chosen by
// use (a flash chip on SPI, a motor on PWM) or pin by pin. What a chip can do is its module's (chips/), and so is the
// planning: every change is worked out again at once, signals without a pin get one, and what can't be is said with its
// reason. A signal that is on the schematic stays on its pin unless it may move. Nothing changes on the schematic until
// Apply: then nets, pin functions, and the symbol's field "SharedCopper Pins" change as one edit everyone gets.

import { PINS_FIELD, plainText } from "../../../chips/field.ts";
import { CUSTOM, instanceOf, type Level, matcher } from "../../../chips/format.ts";
import { type Option, settingOf, volts } from "../../../chips/options.ts";
import { changes, chipMap, type PinMap } from "../../../chips/pinmap.ts";
import {
  type Applied,
  apply,
  assign,
  type Draft,
  type DraftSignal,
  type DraftUse,
  findOnSheet,
  freeName,
  freeSignal,
  fromAlternates,
  functionsOf,
  idOf,
  type Live,
  newUse,
  type Offer,
  offers,
  readDraft,
  rebase,
  release,
  type Subject,
  subjectOf,
  withFunction,
  work,
} from "../../../chips/plan.ts";
import type { Found } from "../../../chips/modules/index.ts";
import type { ChipModules } from "../chip-modules";
import type { CoreClient } from "../client";
import { Segmented, Switch } from "../collab/controls";
import { type MenuItem, PopupMenu } from "../collab/menu";
import type { CollabSession } from "../collab/session";
import { helpLink } from "../help";
import { iconSvg } from "../icons";
import type { SchPart } from "../protocol";
import { reveal } from "../phone-panes";
import { ChipModulesSection } from "./chip-modules-section";
import { downloadPinMap, pinMapUrl, publishedPinMap } from "./pin-map";
import { entry, labelled } from "./property-rows";

export interface PinPlannerHost {
  core: CoreClient;
  schematic: CollabSession;
  /** The project's board, if it has one. */
  board: CollabSession | null;
  /** The project's id. */
  project: string;
  /** The chip modules the project has of its own. */
  chips: ChipModules;
  /** The one symbol selected, if one is. */
  selectedSymbol(): string | null;
  onMessage(text: string): void;
}

/** The chip shown: what is on the schematic, and the plan being made. */
interface View {
  ref: string;
  subject: Subject;
  /** The project's own module that says what the chip can do, if it isn't ours. */
  module?: string;
  /** The field's text on the schematic, and the plan it says. */
  text: string;
  before: Draft;
  /** Why a plan can't be put onto the symbol, or "". */
  problem: string;
  /** What the field says that can't be read. */
  errors: string[];
  draft: Draft;
  live: Live;
  /** The last plan that fit: where signals without a pin stay, and what is shown while there is a clash. */
  good: Live;
  /** Someone else's plan reached the schematic while this one was being made. */
  overtaken: boolean;
}

/** More pins than this to choose from are grouped by peripheral. */
const FLAT = 14;

const HOLDS: [NonNullable<DraftSignal["holds"]> | "", string][] = [
  ["", "Board Default for This Signal"],
  ["high", "Held High by Board"],
  ["low", "Held Low by Board"],
  ["nothing", "Not Held by Board"],
];
const NEEDS: [Level | "", string][] = [
  ["", "Either Level"],
  ["high", "Must Stay High"],
  ["low", "Must Stay Low"],
];

const byNumber = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });
/** What a pin can be, a GPIO first. */
const functionNames = (subject: Subject, pin: string) =>
  [...new Set(functionsOf(subject, pin).map((f) => f.name))].sort((a, b) => Number(b === "GPIO") - Number(a === "GPIO") || byNumber(a, b));
/** Functions as a menu, by peripheral if there are many. */
function grouped(names: string[], item: (fn: string) => MenuItem & object): MenuItem[] {
  if (names.length <= FLAT) return names.map(item);
  return [...new Set(names.map(instanceOf))].map((n) => {
    const fns = names.filter((f) => instanceOf(f) === n);
    return fns.length === 1 ? item(fns[0]) : { id: n, label: n, submenu: fns.map(item) };
  });
}
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

function button(text: string, key: string, run: () => void, className = ""): HTMLButtonElement {
  const b = make("button", className, text);
  b.type = "button";
  b.dataset.key = key;
  b.addEventListener("click", run);
  return b;
}

function iconButton(icon: Parameters<typeof iconSvg>[0], label: string, key: string, run: () => void): HTMLButtonElement {
  const b = button("", key, run, "icon-btn");
  b.setAttribute("aria-label", label);
  b.innerHTML = iconSvg(icon);
  return b;
}

/** (The modules load when first needed: most visits to a schematic plan no pins.) */
const library = () => import("../../../chips/modules/index.ts");

export class PinPlannerPanel {
  /** What is shown (tests read it). */
  view: View | null = null;
  private parts: Promise<SchPart[]> | null = null;
  /** The project's own modules, as the chips were looked up with. */
  private own: ReturnType<ChipModules["load"]> | null = null;
  private chips: SchPart[] = [];
  /** Every part of the schematic, and the chip it is. */
  private known: { part: SchPart; is?: Found }[] = [];
  readonly modules: ChipModulesSection;
  private knows = "";
  private by: "use" | "pin" = "use";
  private applying = false;
  private asked = 0;
  /** The chip shown, or on its way: a change that comes in meanwhile doesn't put another in its place. */
  private showing: string | undefined;
  private readonly menu: PopupMenu;
  private readonly body = make("div", "pins-body");
  /** A press in the panel: what is under it stays until the click is through. */
  private pressed = false;
  private stale = false;
  private focus = "";
  /** The pin map of the newest named version (null: there is none), and the names it was asked for with. */
  private published: { names: string; map: PinMap | null; error?: string } | null = null;

  constructor(
    private readonly host: PinPlannerHost,
    private readonly el: HTMLElement,
    menuHost: HTMLElement,
  ) {
    this.menu = new PopupMenu(menuHost);
    this.modules = new ChipModulesSection({
      modules: host.chips,
      parts: () => this.known,
      readOnly: () => host.schematic.readOnly,
      changed: (focus = "") => {
        this.focus = focus;
        this.render();
      },
      reload: () => this.reload(),
      onMessage: host.onMessage,
    });
    el.setAttribute("aria-labelledby", "sch-pin-planner-title");
    const head = make("div", "panel-head");
    const title = make("h3", "", "Pin Planner");
    title.id = "sch-pin-planner-title";
    head.append(
      title,
      helpLink("pin-planner", "Pin Planner"),
      iconButton("close", "Close Pin Planner", "close", () => this.hide()),
    );
    el.append(head, this.body);
    el.hidden = true;
    el.addEventListener("pointerdown", () => (this.pressed = true), true);
    const released = () => {
      this.pressed = false;
      if (this.stale) this.render();
    };
    el.addEventListener("click", released);
    // (A press that ends in no click)
    for (const type of ["pointerup", "pointercancel"]) window.addEventListener(type, () => this.pressed && setTimeout(released));
    host.schematic.onChange(() => {
      this.parts = null;
      if (this.visible && !this.applying) void this.refresh();
    });
    for (const doc of [host.schematic, host.board]) doc?.onChange(() => this.visible && void this.loadPublished());
  }

  get visible() {
    return !this.el.hidden;
  }

  toggle() {
    return this.visible ? this.hide() : this.open();
  }

  hide() {
    this.menu.close();
    this.el.hidden = true;
  }

  /** The reference of the symbol @a kiid if it is a chip there is a module for. */
  async chipWith(kiid: string): Promise<string | null> {
    return (await this.listChips()).find((p) => p.uuids.includes(kiid))?.ref ?? null;
  }

  /** Show a chip: @a ref, else the one selected, else the one shown last. */
  async open(ref?: string) {
    // (Somebody may have added a module since)
    this.own = null;
    const chips = await this.listChips();
    const selected = this.host.selectedSymbol();
    const wanted = ref ?? chips.find((p) => selected && p.uuids.includes(selected))?.ref ?? this.showing;
    const chip = chips.find((p) => p.ref === wanted) ?? chips[0];
    this.showing = chip?.ref;
    if (this.view?.ref !== chip?.ref) this.view = null;
    this.el.hidden = false;
    void this.loadPublished();
    if (chip) await this.load(chip);
    else this.render();
    reveal(this.el);
  }

  /** The schematic changed: the chip again, with the plan being made if there is one. */
  async refresh() {
    const chips = await this.listChips();
    const chip = chips.find((p) => p.ref === this.showing);
    if (chip) return this.load(chip);
    if (this.showing) this.host.onMessage(`${this.showing} is no longer on the schematic`);
    this.showing = chips[0]?.ref;
    this.view = null;
    if (chips[0]) await this.load(chips[0]);
    else this.render();
  }

  private async listChips() {
    this.parts ??= this.host.core.request("sharedcopper.sch.v1.Parts", {}).then((r) => r.parts);
    const [parts, { chipFor, entries }, own] = await Promise.all([this.parts, library(), this.ownChips()]);
    this.knows = new Intl.ListFormat("en").format(new Set(entries.map((e) => e.name)));
    this.known = await Promise.all(parts.map(async (part) => ({ part, is: await chipFor(part, own) })));
    this.chips = this.known.flatMap(({ part, is }) => (is ? [part] : [])).sort((a, b) => byNumber(a.ref, b.ref));
    return this.chips;
  }

  /** The project's own modules; those it had, if they can't be asked for. */
  private ownChips() {
    return (this.own ??= this.host.chips.load().catch((e: Error) => {
      this.host.onMessage(e.message);
      return this.host.chips.chips;
    }));
  }

  /** The project's modules changed: what is a chip may be another now. */
  private async reload() {
    this.own = null;
    const chips = await this.listChips();
    if (chips.some((p) => p.ref === this.showing)) return this.refresh();
    this.showing = undefined;
    await this.open();
  }

  private async load(part: SchPart) {
    const asked = ++this.asked;
    const [r, { chipFor }, own] = await Promise.all([
      this.host.core.request("sharedcopper.sch.v1.PartPins", { ref: part.ref, field: PINS_FIELD }),
      library(),
      this.ownChips(),
    ]);
    const is = await chipFor(part, own);
    if (asked !== this.asked) return;
    if (!r.ok || !is) {
      this.host.onMessage(r.error ?? `${part.ref} is not a chip the planner knows`);
      return;
    }
    const subject = subjectOf(is, r.pins);
    const old = this.view?.ref === part.ref && this.view.subject.chip === is.chip && this.view.subject.pkg.name === is.pkg.name ? this.view : null;
    if (old && old.text === r.field && JSON.stringify(old.subject.pins) === JSON.stringify(r.pins)) return this.render();
    const { draft: before, errors } = readDraft(subject, r.field);
    const kept = old && this.dirty(old);
    const draft = kept ? rebase(old.draft, before, old.subject.pins, r.pins) : before;
    const live = work(subject, draft, old?.good);
    this.view = {
      ref: part.ref,
      subject,
      module: is.module,
      text: r.field,
      before,
      problem: r.problem,
      errors,
      draft,
      live,
      good: live.clash.length && old ? old.good : live,
      overtaken: !!kept && (old.overtaken || old.text !== r.field),
    };
    this.render();
  }

  /** The pin map that the firmware was last given: the newest named version's. */
  private async loadPublished() {
    const names = JSON.stringify([this.host.schematic.names, this.host.board?.names ?? []]);
    if (this.published?.names === names) return;
    const asked = { names, map: this.published?.map ?? null, error: "Loading the newest named version…" };
    this.published = asked;
    const next = await publishedPinMap(this.host.project).then(
      (map) => ({ names, map }),
      (e: unknown) => ({ names, map: null, error: `Couldn't load the newest named version: ${e instanceof Error ? e.message : e}` }),
    );
    if (this.published !== asked) return;
    this.published = next;
    this.render();
  }

  // ---- The plan

  /** Take a changed plan and work it out. */
  change(draft: Draft, last?: Live) {
    const v = this.view!;
    v.draft = draft;
    v.live = work(v.subject, draft, last ?? v.good);
    if (!v.live.reasons.length) v.good = v.live;
    this.render();
  }

  /** What Apply would do, or null if the plan doesn't fit. */
  private result(v: View): Applied | null {
    return v.live.reasons.length ? null : apply(v.subject, v.draft, v.live, v.before);
  }

  private dirty(v: View): boolean {
    const r = this.result(v);
    if (!r) return JSON.stringify(v.draft) !== JSON.stringify(v.before);
    return r.moves.length > 0 || Object.keys(r.alts).length > 0 || r.field !== v.text;
  }

  addUse(kind: string) {
    const { subject, draft } = this.view!;
    const use = findOnSheet(subject, draft, newUse(subject.chip, draft, kind));
    this.focus = `name-${draft.uses.length}`;
    this.change({ ...draft, uses: [...draft.uses, use] });
  }

  rename(i: number, wanted: string) {
    const { subject, draft, good } = this.view!;
    const use = draft.uses[i];
    const name = freeName(draft, wanted, use);
    const others = { ...draft, uses: draft.uses.filter((u) => u !== use) };
    // (The nets may have the new name)
    const open = use.signals.map(({ at, function: fn, found, ...s }) => (found ? s : { ...s, ...(at && { at }), ...(fn && { function: fn }) }));
    const again = findOnSheet(subject, others, { ...use, name, signals: open });
    const renamed = again.signals.some((s) => s.found) ? again : { ...use, name };
    const picks = new Map(good.picks);
    for (const s of use.signals) {
      const pick = good.picks.get(idOf(use, s));
      if (pick) picks.set(idOf(renamed, s), pick);
    }
    this.change(this.withUse(i, renamed), { ...good, picks });
  }

  /** The plan with use @a i changed; one without signals is gone. */
  private withUse(i: number, use: Partial<DraftUse>): Draft {
    const { draft } = this.view!;
    const uses = draft.uses.map((u, n) => (n === i ? { ...u, ...use } : u)).filter((u) => u.signals.length);
    return { ...draft, uses };
  }

  setSignal(i: number, name: string, change: Partial<DraftSignal> | null) {
    const signals = this.view!.draft.uses[i].signals.flatMap((s): DraftSignal[] => {
      if (s.signal !== name) return [s];
      if (!change) return [];
      const next = { ...s, ...change };
      for (const k of Object.keys(change) as (keyof DraftSignal)[]) if (change[k] === undefined) delete next[k];
      return [next];
    });
    this.change(this.withUse(i, { signals }));
  }

  /** A signal of a custom use, whose signals have any names. */
  renameSignal(i: number, name: string, wanted: string) {
    const { subject, draft, good } = this.view!;
    const use = draft.uses[i];
    const signal = freeSignal(use.signals.filter((s) => s.signal !== name), wanted);
    const signals = use.signals.map((s) => (s.signal === name ? { ...s, signal } : s));
    const picks = new Map(good.picks);
    const pick = picks.get(idOf(use, { signal: name }));
    if (pick) picks.set(idOf(use, { signal }), pick);
    const others = { ...draft, uses: draft.uses.filter((u) => u !== use) };
    this.change(this.withUse(i, findOnSheet(subject, others, { ...use, signals })), { ...good, picks });
  }

  /** Put a signal on a pin by hand. */
  place(i: number, name: string, { pins, function: fn, net }: Pick<Offer, "pins" | "function" | "net">) {
    const s = this.view!.draft.uses[i].signals.find((x) => x.signal === name)!;
    // Without a pin so far, it is the net that is there
    if (net && !s.at) this.setSignal(i, name, { at: pins, function: fn, to: undefined });
    // A pin chosen by hand is meant
    else this.setSignal(i, name, { to: { pins, function: fn }, moves: undefined });
  }

  revert() {
    const v = this.view!;
    v.overtaken = false;
    v.good = work(v.subject, v.before);
    this.change(v.before);
  }

  /** Put the plan onto the schematic: one edit. */
  async apply() {
    const v = this.view;
    const plan = v && this.result(v);
    if (!v || !plan || this.applying) return null;
    this.applying = true;
    this.render();
    const { ref } = v;
    const r = await this.host.schematic
      .edit(() =>
        this.host.core.request("sharedcopper.schedit.v1.PlanPins", {
          ref,
          moves: plan.moves,
          alts: plan.alts,
          field: { name: PINS_FIELD, text: plan.field },
        }),
      )
      .finally(() => (this.applying = false));
    this.host.onMessage(r.ok ? `${ref}: ${this.says(plan)}` : `Could not apply the plan: ${r.error ?? "rejected"}`);
    // What is on the schematic now is the plan
    if (r.ok && this.view === v) this.view = null;
    this.parts = null;
    await this.open(ref);
    return r;
  }

  /** What applying a plan does, in a line. */
  private says(plan: Applied) {
    const nets = this.movedNets(plan).length;
    const all = Object.values(plan.alts);
    const functions = all.filter(Boolean).length;
    const parts = [
      nets && `${count(nets, "net")} moved`,
      functions && `${count(functions, "pin function")} set`,
      functions < all.length && `${count(all.length - functions, "pin function")} cleared`,
    ].filter(Boolean);
    return parts.length ? parts.join(", ") : "plan saved";
  }

  /** (A pin that only trades places has no net to speak of.) */
  private movedNets(plan: Applied) {
    const nets = new Map((this.view?.subject.pins ?? []).map((p) => [p.number, p.net]));
    return plan.moves.map((m) => ({ ...m, net: nets.get(m.from) ?? "" })).filter((m) => m.net);
  }

  /** Where a signal is in the plan now; while there is a clash, where it is meant to be. */
  private where(use: DraftUse, s: DraftSignal): { pins: string[]; function?: string; option?: Option } | null {
    const { live, good } = this.view!;
    const id = idOf(use, s);
    const pick = live.picks.get(id);
    if (pick) return { pins: pick.pins, function: pick.function, option: pick };
    if (s.to) return s.to;
    if (s.at) return { pins: s.at, function: s.function };
    return good.picks.get(id) ?? null;
  }

  // ---- What is shown

  private render() {
    if (this.pressed) {
      this.stale = true;
      return;
    }
    this.stale = false;
    const active = document.activeElement;
    const key = this.focus || (active instanceof HTMLElement && this.body.contains(active) ? (active.dataset.key ?? "") : "");
    const v = this.view;
    if (v) this.body.replaceChildren(...this.content(v));
    else {
      const none = `The planner doesn't know any chip on this schematic. It knows ${this.knows}.`;
      this.body.replaceChildren(make("div", "dlg-note", none), this.modules.render());
    }
    const el = key ? this.body.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`) : null;
    el?.focus();
    // (A new name is there to be typed over)
    if (this.focus && el instanceof HTMLInputElement) el.select();
    this.focus = "";
  }

  private content(v: View): HTMLElement[] {
    const out: HTMLElement[] = [this.chipRow(v)];
    if (v.module) out.push(make("div", "pins-note", "Its pins come from a chip module in this project, which SharedCopper hasn't checked."));
    const notes = [
      v.problem && `Can't apply a plan to ${v.ref}: ${v.problem}.`,
      ...v.errors.map((e) => `Can't read part of the field "${PINS_FIELD}": ${e}. Apply removes that part.`),
      v.overtaken && "Someone else changed this chip's plan. Apply replaces theirs with yours; Revert drops yours and loads theirs.",
    ].filter((n): n is string => !!n);
    if (notes.length) {
      const box = make("div", "dlg-confirm");
      box.append(...notes.map((n) => make("div", "", n)));
      out.push(box);
    }
    const tabs = new Segmented<"use" | "pin">("Show", [["use", "By Use"], ["pin", "By Pin"]], this.by, (by) => {
      this.by = by;
      this.render();
    });
    out.push(tabs.el, this.by === "use" ? this.usesView(v) : this.pinsView(v), ...this.settings(v), this.firmware(v), this.modules.render(), this.footer(v));
    return out;
  }

  private chipRow(v: View) {
    const { chip, pkg } = v.subject;
    const name = pkg.name.includes(chip.name) ? pkg.name : `${chip.name}, ${pkg.name}`;
    const text = `${v.ref}: ${name}`;
    if (this.chips.length < 2) return make("div", "props-title", text);
    const b = button(text, "chip", () => {
      this.openMenu(b, "Chip", this.chips.map((p) => ({ id: p.ref, label: `${p.ref}: ${p.value}` })), (ref) => void this.open(ref));
    }, "props-menu-btn");
    b.setAttribute("aria-haspopup", "menu");
    return b;
  }

  private openMenu(from: HTMLButtonElement, label: string, items: MenuItem[], onChoose: (id: string) => void, header?: string) {
    const r = from.getBoundingClientRect();
    this.menu.open({
      at: { x: r.left, y: r.bottom },
      label,
      header,
      items,
      onChoose: (id) => {
        this.focus = from.dataset.key ?? "";
        onChoose(id);
      },
      returnFocus: from,
    });
  }

  private usesView(v: View) {
    const box = make("div", "pins-uses");
    const { subject, draft } = v;
    box.append(...draft.uses.map((u, i) => this.useCard(v, u, i)));
    if (!draft.uses.length) box.append(make("div", "dlg-note", "Add what the chip's pins are for. Nets that are on it already are found by their names."));
    const actions = make("div", "props-actions");
    const add = button("Add Use…", "add", () =>
      this.openMenu(add, "Add a use", [...Object.keys(subject.chip.kinds).map((k) => ({ id: k, label: k })), "separator", { id: CUSTOM, label: CUSTOM }], (k) => this.addUse(k)),
    );
    add.setAttribute("aria-haspopup", "menu");
    actions.append(add);
    if (!draft.uses.length) {
      const set = fromAlternates(subject);
      if (set.uses.length) actions.append(button("Start from Pin Functions", "from-functions", () => this.change({ ...set, chip: draft.chip })));
    }
    box.append(actions);
    return box;
  }

  private useCard(v: View, use: DraftUse, i: number) {
    const { chip } = v.subject;
    const card = make("section", "pins-use");
    card.setAttribute("aria-label", `${use.name}: ${use.kind}`);
    card.dataset.use = use.name;
    const head = make("div", "pins-use-head");
    const name = entry(use.name, async (text) => this.rename(i, text));
    name.input.setAttribute("aria-label", `Name of ${use.name}`);
    name.input.dataset.key = `name-${i}`;
    head.append(name.box, make("span", "pins-kind", use.kind));
    const own = use.kind === CUSTOM;
    const more = own ? [] : Object.keys(chip.kinds[use.kind]).filter((s) => !use.signals.some((x) => x.signal === s));
    if (own)
      head.append(iconButton("plus", `Add a signal to ${use.name}`, `more-${i}`, () => {
        const signal = freeSignal(use.signals);
        this.focus = `signal-${i}-${use.signals.length}`;
        this.change(this.withUse(i, { signals: [...use.signals, { signal }] }));
      }));
    else if (more.length) {
      const add = iconButton("plus", `Add a signal to ${use.name}`, `more-${i}`, () =>
        this.openMenu(add, "Add a signal", more.map((s) => ({ id: s, label: s })), (signal) =>
          this.change(this.withUse(i, findOnSheet(v.subject, { ...v.draft, uses: v.draft.uses.filter((u) => u !== use) }, { ...use, signals: [...use.signals, { signal }] }))),
        ),
      );
      add.setAttribute("aria-haspopup", "menu");
      head.append(add);
    }
    head.append(iconButton("close", `Remove ${use.name}`, `remove-${i}`, () => this.change(this.withUse(i, { signals: [] }))));
    card.append(head);
    const setting = settingOf(v.subject.chip, v.subject.pkg, use.signals.flatMap((s) => v.live.choices.get(idOf(use, s))?.options ?? []));
    if (setting) {
      const { box, input } = entry(use.setting ?? "", async (text) => this.change(this.withUse(i, { setting: plainText(setting === "voltage" ? volts(text) : text) || undefined })));
      input.dataset.key = `setting-${i}`;
      input.placeholder = setting === "voltage" ? "e.g. 3.3 V" : "e.g. 20 kHz";
      card.append(labelled(setting[0].toUpperCase() + setting.slice(1), box, input.id));
    }
    card.append(...use.signals.map((s) => this.signalRow(v, use, i, s)));
    return card;
  }

  private signalRow(v: View, use: DraftUse, i: number, s: DraftSignal) {
    const id = idOf(use, s);
    const at = this.where(use, s);
    const row = make("div", "pins-row");
    row.dataset.signal = id;
    row.classList.toggle("pins-clash", v.live.clash.includes(id));
    const moved = at && s.at && s.at.join() !== at.pins.join();
    const pin = at ? `${moved ? `${s.at!.join("+")} → ` : ""}${at.pins.join("+")}` : "No Pin";
    const text = [pin, at?.function !== "GPIO" && at?.function].filter(Boolean).join(" · ");
    const choose = button(text, `pin-${id}`, () => this.signalMenu(v, choose, use, i, s), "props-menu-btn");
    choose.setAttribute("aria-haspopup", "menu");
    choose.setAttribute("aria-label", `${id}: ${at ? `pin ${text}` : text}`);
    const moves = button("May Move", `moves-${id}`, () => this.setSignal(i, s.signal, s.moves ? { moves: undefined } : { moves: true, to: undefined }), "pins-moves");
    moves.setAttribute("aria-pressed", String(!!s.moves));
    moves.setAttribute("aria-label", `${id} may move to another pin`);
    if (use.kind === CUSTOM) {
      row.classList.add("pins-own");
      const { box, input } = entry(s.signal, async (text) => this.renameSignal(i, s.signal, text));
      input.setAttribute("aria-label", `Signal name in ${use.name}`);
      input.dataset.key = `signal-${i}-${use.signals.indexOf(s)}`;
      row.append(box, choose);
    } else row.append(make("span", "pins-signal", s.signal), choose);
    // (A signal that is nowhere yet goes where there is room)
    if (s.at) row.append(moves);
    const net = s.at && v.subject.pins.find((p) => p.number === s.at![0])?.net;
    const notes = [
      net,
      s.to && "chosen by hand",
      s.holds && HOLDS.find(([h]) => h === s.holds)![1].toLowerCase(),
      s.needs && `must stay ${s.needs} while the chip starts`,
    ].filter(Boolean);
    if (notes.length) row.append(make("div", "pins-note", notes.join(" · ")));
    if (at?.option?.avoid) row.append(make("div", "pins-note pins-avoid", at.option.avoid));
    return row;
  }

  private signalMenu(v: View, from: HTMLButtonElement, use: DraftUse, i: number, s: DraftSignal) {
    const id = idOf(use, s);
    const at = this.where(use, s);
    const all = offers(v.subject, v.draft, v.good, id);
    const item = (o: Offer): MenuItem => ({
      id: `at ${all.indexOf(o)}`,
      label: `${o.pins.join("+")} · ${o.function}`,
      ...(o.pins.join() === at?.pins.join() && o.function === at.function && { icon: "check" as const }),
      key: o.not ? `conflicts with ${o.not.map((n) => (n.startsWith(`${use.name}.`) ? n.slice(use.name.length + 1) : n)).join(", ")}` : (o.net ?? (o.avoid ? "avoid" : o.set)),
    });
    const free = all.filter((o) => !o.not);
    const items: MenuItem[] = [];
    const instances = [...new Set(free.map((o) => instanceOf(o.function)))].sort(byNumber);
    if (free.length <= FLAT || instances.length < 2) items.push(...free.map(item));
    else items.push(...instances.map((n) => ({ id: n, label: n, submenu: free.filter((o) => instanceOf(o.function) === n).map(item) })));
    const rest = all.filter((o) => o.not);
    if (rest.length) items.push({ id: "rest", label: "Taken by Others", submenu: rest.map(item) });
    if (!all.length) items.push({ id: "none", label: "No Pin Can Do This", disabled: true });
    items.push("separator");
    if (s.to) items.push({ id: "auto", label: s.at ? `Reset to Pin ${s.at.join("+")}` : "Choose Automatically" });
    const check = (on: boolean) => (on ? { icon: "check" as const } : {});
    // A custom signal is a GPIO, or whatever else its pin can be
    const pin = at?.pins[0];
    if (use.kind === CUSTOM && pin) {
      const names = functionNames(v.subject, pin);
      if (names.length > 1) items.push({ id: "function", label: "Function", submenu: grouped(names, (f) => ({ id: `fn ${f}`, label: f, ...check(f === at.function) })) });
    }
    items.push({
      id: "startup",
      label: "While the Chip Starts",
      submenu: [
        ...HOLDS.map(([h, label]) => ({ id: `holds ${h}`, label, ...check((s.holds ?? "") === h) })),
        "separator",
        ...NEEDS.map(([n, label]) => ({ id: `needs ${n}`, label, ...check((s.needs ?? "") === n) })),
      ],
    });
    items.push({ id: "remove", label: `Remove ${s.signal}`, danger: true });
    this.openMenu(from, id, items, (chosen) => {
      const [what, value] = chosen.split(" ");
      if (what === "at") this.place(i, s.signal, all[Number(value)]);
      else if (what === "fn") this.change(this.withUse(i, { signals: use.signals.map((x) => (x === s ? withFunction(s, pin!, value) : x)) }));
      else if (what === "auto") this.setSignal(i, s.signal, { to: undefined });
      else if (what === "holds") this.setSignal(i, s.signal, { holds: (value || undefined) as DraftSignal["holds"] });
      else if (what === "needs") this.setSignal(i, s.signal, { needs: (value || undefined) as DraftSignal["needs"] });
      else if (what === "remove") this.setSignal(i, s.signal, null);
    }, id);
  }

  private pinsView(v: View) {
    const { subject, draft } = v;
    const { chip, pkg } = subject;
    const list = make("div", "pins-list");
    const used = new Map<string, { id: string; fn?: string; avoid?: string }>();
    for (const u of draft.uses)
      for (const s of u.signals) {
        const at = this.where(u, s);
        for (const p of at?.pins ?? []) used.set(p, { id: idOf(u, s), fn: at!.function, avoid: at!.option?.avoid });
      }
    const on = new Map(subject.pins.map((p) => [p.number, p]));
    for (const pin of Object.keys(pkg.pins).filter((p) => on.has(p)).sort(byNumber)) {
      const has = used.get(pin);
      const row = make("div", "pins-row");
      row.dataset.pin = pin;
      row.classList.toggle("pins-clash", !!has && v.live.clash.includes(has.id));
      const text = has ? [has.id, has.fn !== "GPIO" && has.fn].filter(Boolean).join(" · ") : "Not Used";
      const choose = button(text, `of-${pin}`, () => this.pinMenu(v, choose, pin, has), "props-menu-btn");
      choose.setAttribute("aria-haspopup", "menu");
      choose.setAttribute("aria-label", `Pin ${pin}: ${text}`);
      choose.classList.toggle("pins-free", !has);
      const pads = pkg.pins[pin].split(" ");
      const label = make("span", "pins-signal", pin);
      label.append(make("span", "pins-pad", pads.join(", ")));
      row.append(label, choose);
      const startup = pads.map((p) => chip.pads[p].startup).find(Boolean);
      const inside = pads.map((p) => pkg.taken?.[p]).find(Boolean);
      const notes = [
        on.get(pin)!.net,
        inside,
        startup && (startup.low || startup.high) ? "read at reset" : startup?.idle && `${startup.idle} at reset`,
      ];
      const note = notes.filter(Boolean).join(" · ");
      if (note) row.append(make("div", "pins-note", note));
      if (has?.avoid) row.append(make("div", "pins-note pins-avoid", has.avoid));
      if (inside) choose.disabled = true;
      list.append(row);
    }
    return list;
  }

  private pinMenu(v: View, from: HTMLButtonElement, pin: string, has?: { id: string; fn?: string }) {
    const names = functionNames(v.subject, pin);
    const kinds = Object.entries(v.subject.chip.kinds).flatMap(([kind, signals]) => {
      const fits = names.filter((n) => Object.values(signals).some((p) => matcher(p)(n)));
      return fits.length ? [{ kind, fits }] : [];
    });
    const items: MenuItem[] = kinds.map(({ kind, fits }): MenuItem => {
      if (fits.length === 1 && fits[0] === "GPIO") return { id: `${kind}|GPIO`, label: kind };
      const submenu = fits.map((f) => ({ id: `${kind}|${f}`, label: f, ...(f === has?.fn && { icon: "check" as const }) }));
      return { id: kind, label: kind, submenu };
    });
    // Signals with names of their own, in a new use or one that is there
    const own = (label: string, into = ""): MenuItem => {
      const item = (f: string) => ({ id: `${CUSTOM}|${f}|${into}`, label: f, ...(into && has?.id.startsWith(`${into}.`) && f === has.fn && { icon: "check" as const }) });
      return names.length === 1 ? { ...item(names[0]), label } : { id: `${CUSTOM}|${into}`, label, submenu: grouped(names, item) };
    };
    const customs = v.draft.uses.filter((u) => u.kind === CUSTOM);
    items.push("separator", ...customs.map((u) => own(`${CUSTOM}: ${u.name}`, u.name)), own(customs.length ? `New ${CUSTOM} Use` : CUSTOM));
    if (has) items.push("separator", { id: "", label: `Remove ${has.id}`, danger: true });
    this.openMenu(from, `Pin ${pin}`, items, (id) => {
      const [kind, fn, into] = id.split("|");
      this.change(fn ? assign(v.subject, v.draft, pin, fn, kind, into) : release(v.draft, pin));
    }, `Pin ${pin}, ${v.subject.pkg.pins[pin].replaceAll(" ", ", ")}`);
  }

  /** The chip's own switches: what else runs on it, and what is written into it for good. */
  private settings(v: View): HTMLElement[] {
    const { features, config } = v.subject.chip;
    const names = [...Object.keys(features ?? {}), ...Object.keys(config ?? {})];
    if (!names.length) return [];
    const box = make("div", "pins-settings");
    box.append(make("div", "props-group", "Chip"));
    for (const name of names) {
      const { draft } = v;
      const made = !!v.subject.pkg.config?.includes(name); // by the maker, for good
      const on = made || draft.chip.includes(name);
      const sw = new Switch(name, on, (set) =>
        this.change({ ...draft, chip: set ? [...draft.chip, name] : draft.chip.filter((n) => n !== name) }),
      );
      sw.el.dataset.key = `chip-${name}`;
      sw.el.disabled = made;
      box.append(sw.el);
      const c = config?.[name];
      const more = made ? " This part comes that way." : c?.permanent ? " Once written, the chip can't be changed back." : "";
      if (c) box.append(make("div", "pins-note", c.how + more));
    }
    return [box];
  }

  /** What the firmware has to change since the newest named version, and the pin map for it. */
  private firmware(v: View) {
    const box = make("div", "pins-settings pins-firmware");
    box.append(make("div", "props-group", "Firmware"));
    const { map = null, error } = this.published ?? {};
    const name = map?.revision.name ?? "";
    const then = map?.chips.find((c) => c.ref === v.ref);
    if (error) box.append(make("div", "pins-note", error));
    else if (!map) box.append(make("div", "pins-note", "Name a version in History to publish its pin map. Pin changes since then show here."));
    else if (!then) box.append(make("div", "pins-note", `${v.ref} is new since ${name}.`));
    else {
      const value = this.chips.find((c) => c.ref === v.ref)?.value ?? then.part;
      const moved = changes(then, chipMap({ ...v.subject, module: v.module }, { ref: v.ref, value, field: v.text, pins: v.subject.pins }));
      box.append(make("div", "pins-note", moved.length ? `Pins changed since ${name}. Update the firmware:` : `No pin changes since ${name}.`));
      for (const c of moved) {
        const row = make("div", "pins-change");
        row.append(make("span", "pins-signal", c.id), make("div", "pins-note", !c.from ? `new: ${c.to}` : !c.to ? `no longer used (was ${c.from})` : `${c.from} → ${c.to}`));
        box.append(row);
      }
    }
    const actions = make("div", "props-actions");
    const { project, onMessage } = this.host;
    const get = button("Pin Map", "pin-map", () =>
      this.openMenu(
        get,
        "Pin map",
        [
          { id: "pin-map.h", label: "Download Current C Header" },
          { id: "pin-map.json", label: "Download Current JSON" },
          ...(map ? (["separator", { id: "link", label: `Copy Link to ${name} (C Header)` }] as const) : []),
        ],
        (id) => {
          if (id !== "link") void downloadPinMap(project, id as "pin-map.h" | "pin-map.json", onMessage);
          else
            navigator.clipboard.writeText(pinMapUrl(project, "pin-map.h", name)).then(
              () => onMessage(`Copied the link to ${name}'s pin map.`),
              () => onMessage("Your browser didn't allow copying the link."),
            );
        },
      ),
    );
    get.setAttribute("aria-haspopup", "menu");
    actions.append(get);
    box.append(actions);
    return box;
  }

  private footer(v: View) {
    const box = make("div", "pins-footer");
    const plan = this.result(v);
    const dirty = this.dirty(v);
    const status = make("div", plan ? "dlg-note" : "dlg-error");
    status.setAttribute("role", "status");
    if (!plan) status.append(...v.live.reasons.map((r) => make("div", "", r)));
    else if (!dirty) status.textContent = v.draft.uses.length ? "The schematic matches this plan." : "";
    else {
      const all = Object.values(plan.alts);
      const functions = all.filter(Boolean).length;
      const lines = this.movedNets(plan).map((m) => `${m.net}: pin ${m.from} → ${m.to}`);
      if (functions) lines.push(`Sets ${count(functions, "pin function")}.`);
      if (functions < all.length) lines.push(`Clears ${count(all.length - functions, "pin function")}.`);
      if (!lines.length) lines.push(`Saves the plan in ${v.ref}'s field "${PINS_FIELD}".`);
      status.append(...lines.map((l) => make("div", "", l)));
    }
    box.append(status);
    if (!dirty && !v.overtaken) return box;
    const actions = make("div", "dlg-actions");
    const save = button("Apply", "apply", () => void this.apply(), "primary-btn");
    save.disabled = !plan || !!v.problem || this.applying || this.host.schematic.readOnly;
    actions.append(button("Revert", "revert", () => this.revert()), save);
    box.append(actions);
    if (this.host.schematic.readOnly) box.append(make("div", "dlg-note", "View only: you can try a plan here, but not apply it."));
    return box;
  }
}
