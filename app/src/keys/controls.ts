// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The controls that do what a command does: each has the command's id (data-cmd), says its keys to assistive technology,
// and has them in its tooltip. When a key changes, they all follow.
//
// A side bar's controls (keyed()) show their key too, always in the same look and at the right end of their label or
// heading (data-keycap, style.css), and the key works the control: it flips a switch or a chip, and moves a choice to its
// next option. What a key changed lights up, and is said over the canvas if its control can't be seen.

import { tapText } from "../fingers";
import { attachTooltip } from "../tooltip";
import type { CommandId } from "./commands";
import { keys, type CommandPrefix } from "./keys";

interface Keyed {
  /** The command that goes the other way. */
  back?: CommandId;
  /** Where the key is shown: the choice's heading, or the control itself. */
  at?: HTMLElement;
  /**
   * What the key does, if not a press of the control: a function that goes a step one way or the other, and returns what
   * there is now (nothing: nothing changed), or false, for a key that the editor's own handler takes (showChange() then).
   */
  run?: false | ((step: 1 | -1) => string | undefined);
}

const keyedControls = new WeakMap<HTMLElement, Keyed>();

function sync(el: HTMLElement) {
  const id = el.dataset.cmd as CommandId;
  const { back, at = el } = keyedControls.get(el) ?? {};
  const said = [keys.aria(id), ...(back ? [keys.aria(back)] : [])].filter(Boolean).join(" ");
  if (said) el.setAttribute("aria-keyshortcuts", said);
  else el.removeAttribute("aria-keyshortcuts");
  const described = el.getAttribute("aria-describedby");
  const tip = described ? document.getElementById(described) : null;
  if (tip?.dataset.text) tip.textContent = keys.label(tip.dataset.text, id);
  if (!keyedControls.has(el)) return;
  const key = keys.shown(id);
  const other = back && keys.shown(back);
  // (Shift with the same key goes without saying)
  const cap = [key, other === `Shift+${key}` ? undefined : other].filter(Boolean).join(" ");
  if (cap) at.dataset.keycap = cap;
  else delete at.dataset.keycap;
}

/** A click on @a el does what the command does. */
export function commandOn(el: HTMLElement, id: CommandId) {
  el.dataset.cmd = id;
  sync(el);
}

/** attachTooltip() for a control, with the key of the command it does, if it does one. */
export function commandTip(el: HTMLElement, text: string, id: CommandId | undefined, host: HTMLElement, side?: "below" | "above") {
  const tip = attachTooltip(el, text, host, side);
  tip.dataset.text = text;
  if (id) commandOn(el, id);
  return tip;
}

/** Another text for the tooltip commandTip() gave @a el. */
export function retip(el: HTMLElement, text: string) {
  const tip = document.getElementById(el.getAttribute("aria-describedby")!)!;
  tip.dataset.text = text;
  tip.textContent = keys.label(text, el.dataset.cmd as CommandId | undefined);
}

/** Tooltips for what in @a bar has a data-tip (and data-cmd: the command it does). */
export function tooltipsOf(bar: HTMLElement) {
  for (const el of bar.querySelectorAll<HTMLElement>("[data-tip]")) commandTip(el, el.dataset.tip!, el.dataset.cmd as CommandId | undefined, document.body);
}

/** @a text, a hint with commands' keys (fingers.ts), in @a el, where it stays right when they change. */
export function keyHints(el: HTMLElement, text: string) {
  el.dataset.hint = text;
  el.textContent = tapText(text);
}

/** @a el, in a side bar, does what the command does: it shows the command's key, and the key works it. */
export function keyed<T extends HTMLElement>(el: T, id: CommandId, how: Keyed = {}): T {
  keyedControls.set(el, how);
  label ??= sayer();
  el.dataset.keyed = how.run === false ? "own" : "press";
  commandOn(el, id);
  return el;
}

keys.onChange(() => {
  if (!globalThis.document) return; // (a unit test)
  document.querySelectorAll<HTMLElement>("[data-cmd]").forEach(sync);
  document.querySelectorAll<HTMLElement>("[data-hint]").forEach((el) => keyHints(el, el.dataset.hint!));
});

// ---- Keys

/** What can be chosen in @a el, or null: it isn't a choice of a few. */
function optionsOf(el: HTMLElement): HTMLButtonElement[] | null {
  if (el.getAttribute("role") === "radiogroup") return [...el.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  if (el.getAttribute("role") === "group") return [...el.querySelectorAll<HTMLButtonElement>("[aria-pressed]")];
  return null;
}

const isOn = (el: Element) => (el.getAttribute("aria-checked") ?? el.getAttribute("aria-pressed")) === "true";

/**
 * A key press that nothing in the editor took: if it is that of a control in the side bars, the control does what a click
 * does, and shows it. True if it was one.
 */
export function pressControl(e: KeyboardEvent, editor: CommandPrefix): boolean {
  for (const el of document.querySelectorAll<HTMLElement>(`[data-keyed][data-cmd^="${editor}."]`)) {
    const { back, run } = keyedControls.get(el)!;
    // (What isn't there for this person or this state is hidden; a collapsed panel's controls still work)
    if (run === false || el.closest("[hidden], [inert]")) continue;
    const step = keys.is(e, el.dataset.cmd as CommandId) ? 1 : back && keys.is(e, back) ? -1 : 0;
    if (!step) continue;
    e.preventDefault();
    // (A held key goes on through sizes, but doesn't flicker a switch)
    if (!e.repeat || back) press(el, step, run);
    return true;
  }
  return false;
}

/** The side bar control that a press of @a id's key works: whether it can be used now, or undefined: there is none. */
export function controlReady(id: CommandId): boolean | undefined {
  let ready: boolean | undefined;
  for (const el of document.querySelectorAll<HTMLElement>("[data-keyed][data-cmd]")) {
    const { back, run } = keyedControls.get(el)!;
    if (run === false || (el.dataset.cmd !== id && back !== id)) continue;
    if (!el.closest("[hidden], [inert]") && !(el as HTMLButtonElement).disabled) return true;
    ready = false;
  }
  return ready;
}

function press(el: HTMLElement, step: 1 | -1, run?: (step: 1 | -1) => string | undefined) {
  if (run) {
    const now = run(step);
    if (now !== undefined) show(el, el, now);
    return;
  }
  const options = optionsOf(el)?.filter((o) => !o.disabled);
  if (options) {
    const at = options.findIndex(isOn);
    const next = options[at < 0 ? (step > 0 ? 0 : options.length - 1) : (at + step + options.length) % options.length];
    next.click();
    show(el, next, next.textContent!);
  } else if (el instanceof HTMLSelectElement) {
    // (not what opens a dialog, such as the grids' Custom…)
    const all = [...el.options].filter((o) => !o.disabled && !o.dataset.opens);
    el.value = all[(all.indexOf(el.selectedOptions[0]) + step + all.length) % all.length].value;
    el.dispatchEvent(new Event("change", { bubbles: true }));
    show(el, el, el.selectedOptions[0].text);
  } else if ((el as HTMLButtonElement).disabled) {
    say(`${nameOf(el)}: not available now`, false);
  } else {
    // (What it is now may follow later, once the core answered)
    const toggles = el.hasAttribute("aria-checked") || el.hasAttribute("aria-pressed");
    const on = isOn(el) ? "off" : "on";
    el.click();
    show(el, el, toggles && on);
  }
}

/** The editor's own handler took the key of @a id, and changed what its control shows: point it out. */
export function showChange(id: CommandId) {
  const el = [...document.querySelectorAll<HTMLElement>(`[data-keyed][data-cmd]`)].find((c) => c.dataset.cmd === id || keyedControls.get(c)!.back === id);
  if (!el || el.closest("[hidden], [inert]")) return;
  const chosen = optionsOf(el)?.find(isOn);
  if (chosen) show(el, chosen, chosen.textContent!);
  else show(el, el, el instanceof HTMLSelectElement ? el.selectedOptions[0]?.text ?? "" : el.getAttribute("role") === "radio" ? "" : el.textContent!);
}

// ---- What changed

/** The control's name, with its group's: "Snap to: Pads". */
function nameOf(el: HTMLElement): string {
  const label = (of: Element) => {
    const by = of.getAttribute("aria-labelledby")?.split(" ")[0];
    return of.getAttribute("aria-label") ?? (by ? document.getElementById(by)?.textContent : null);
  };
  const own = label(el) ?? (keyedControls.get(el)?.at ?? el).textContent!;
  const group = el.parentElement?.closest('[role="group"], [role="radiogroup"]');
  const of = group && label(group);
  return (of ? `${of}: ${own}` : own).trim();
}

/** Is @a el in view, with nothing over it? */
function inView(el: HTMLElement): boolean {
  const { left, top, width, height } = el.getBoundingClientRect();
  if (!width || !height) return false;
  const hit = document.elementFromPoint(left + width / 2, top + height / 2);
  return !!hit && el.contains(hit);
}

/** Light up @a changed, and say what the control is @a now: an option or a size, or if it is a switch, "on" or "off". */
function show(control: HTMLElement, changed: HTMLElement, now: string | false) {
  changed.classList.remove("key-flash");
  void changed.offsetWidth; // restart the animation
  changed.classList.add("key-flash");
  changed.addEventListener("animationend", (e) => e.target === changed && changed.classList.remove("key-flash"), { once: true });
  const name = nameOf(control);
  say(now === "on" || now === "off" ? `${name} ${now}` : now ? `${name}: ${now}` : name, inView(changed));
}

/** Where say() says it: there before the first thing it says, or a screen reader could miss that. */
let label: HTMLElement | null = null;
function sayer(): HTMLElement {
  const el = Object.assign(document.createElement("div"), { className: "visually-hidden" });
  el.setAttribute("role", "status");
  document.body.append(el);
  return el;
}
let gone: ReturnType<typeof setTimeout> | undefined;

/** Say what a key changed: over the canvas, or if it can be @a seen beside it, to screen readers only. */
function say(text: string, seen: boolean) {
  label ??= sayer();
  label.className = seen ? "visually-hidden" : "key-change";
  label.textContent = text;
  if (!seen) {
    const stage = [...document.querySelectorAll<HTMLElement>(".stage")].map((s) => s.getBoundingClientRect()).find((r) => r.width && r.height);
    label.style.left = stage ? `${stage.left + stage.width / 2}px` : "50%";
    label.style.top = stage ? `${stage.top + stage.height * 0.12}px` : "20%";
  }
  clearTimeout(gone);
  gone = setTimeout(() => {
    label!.className = "visually-hidden";
    label!.textContent = "";
  }, 1400);
}
