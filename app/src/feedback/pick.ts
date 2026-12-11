// SPDX-License-Identifier: AGPL-3.0-or-later
//
// "Point at something" (plans/app-feedback.md): while the dialog is away, a banner says to click the thing you
// mean; hovering outlines what a click would take, and each click adds it. On the board or schematic that's the
// item the editor's own hit-test finds there; elsewhere, the nearest part of the page with an accessible name.
// Clicks go to the picker only: the page under it doesn't act on them. Escape or Done ends it.

import type { FeedbackPick } from "../feedback-types";
import { h } from "../pages/ui";
import type { Box, FeedbackSurface } from "./hooks";

/** A pick, with how to find it on screen again (for screenshots' markers). */
export interface Picked {
  pick: FeedbackPick;
  /** Its box in the window now (CSS pixels), or null when it isn't on screen. */
  box(): Box | null;
}

const IMPLICIT_ROLES: Record<string, string> = {
  A: "link",
  BUTTON: "button",
  H1: "heading",
  H2: "heading",
  H3: "heading",
  H4: "heading",
  H5: "heading",
  H6: "heading",
  INPUT: "textbox",
  TEXTAREA: "textbox",
  SELECT: "listbox",
  LABEL: "label",
  LI: "listitem",
  TH: "columnheader",
  TD: "cell",
  NAV: "navigation",
  MAIN: "main",
  HEADER: "banner",
  IMG: "img",
  SUMMARY: "button",
  DIALOG: "dialog",
};

/** Elements whose text is their name (a container's text would be all of it). */
const NAMED_BY_TEXT = new Set(["A", "BUTTON", "H1", "H2", "H3", "H4", "H5", "H6", "LABEL", "SUMMARY", "TH", "TD", "LI", "OPTION", "LEGEND", "CAPTION"]);

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const short = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** @a el's accessible name, roughly as a screen reader has it, or "". */
function nameOf(el: Element): string {
  const label = el.getAttribute("aria-label");
  if (label) return squash(label);
  const by = el.getAttribute("aria-labelledby");
  if (by) {
    const text = by
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");
    if (squash(text)) return squash(text);
  }
  if (el instanceof HTMLImageElement && el.alt) return squash(el.alt);
  if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.labels?.length) return squash(el.labels[0].textContent ?? "");
  if (NAMED_BY_TEXT.has(el.tagName) || el.hasAttribute("role")) return squash(el.textContent ?? "");
  return "";
}

/** A short CSS path to @a el: up to an element with an id, at most four steps. */
export function cssPath(el: Element): string {
  const steps: string[] = [];
  let e: Element | null = el;
  while (e && e !== document.body && steps.length < 4) {
    if (e.id) {
      steps.unshift(`#${CSS.escape(e.id)}`);
      break;
    }
    let step = e.tagName.toLowerCase();
    const cls = [...e.classList].find((c) => !/^(is-|has-)/.test(c));
    if (cls) step += `.${CSS.escape(cls)}`;
    const parent: Element | null = e.parentElement;
    if (parent) {
      const same = [...parent.children].filter((c) => c.tagName === e!.tagName);
      if (same.length > 1) step += `:nth-of-type(${same.indexOf(e) + 1})`;
    }
    steps.unshift(step);
    e = parent;
  }
  return steps.join(" > ");
}

/** The part of the page @a target belongs to that a person would name: the nearest one with an accessible name. */
export function describeElement(target: Element): { el: Element; pick: Extract<FeedbackPick, { kind: "ui" }> } {
  let el: Element = target;
  for (let e: Element | null = target; e && e !== document.body; e = e.parentElement) {
    const name = nameOf(e);
    if (name) {
      el = e;
      break;
    }
  }
  const name = short(nameOf(el) || squash(el.textContent ?? "") || el.tagName.toLowerCase());
  const feedbackId = el.closest("[data-feedback-id]")?.getAttribute("data-feedback-id") ?? undefined;
  return { el, pick: { kind: "ui", name, role: el.getAttribute("role") ?? IMPLICIT_ROLES[el.tagName] ?? el.tagName.toLowerCase(), path: cssPath(el), ...(feedbackId ? { feedbackId } : {}) } };
}

/** How a pick reads in a chip. */
export function pickLabel(p: FeedbackPick): string {
  if (p.kind === "ui") return `${p.role} “${short(p.name, 40)}”`;
  if (p.kind === "board") return [p.ref ? `${p.type} ${p.ref}` : p.type, p.net ? `net ${p.net}` : null, p.layer ?? null].filter(Boolean).join(" · ");
  return [p.ref ? `${p.type} ${p.ref}` : p.type, p.value ?? null, p.net ? `net ${p.net}` : null].filter(Boolean).join(" · ");
}

const boxOfRect = (r: DOMRect): Box => ({ x: r.left, y: r.top, w: r.width, h: r.height });

/**
 * Pick things until the sender finishes (Escape, Done, or @a max picks in all). @a onPick gets each pick as it's
 * made; resolves when picking ends.
 */
export function pickThings(o: { surfaces: FeedbackSurface[]; count: () => number; max: number; onPick: (p: Picked) => void }): Promise<void> {
  return new Promise((resolve) => {
    const status = h("span", { className: "fb-pick-status", role: "status" });
    const finish = h("button", { type: "button", className: "fb-btn fb-primary", id: "fb-pick-done", text: "Done" });
    const banner = h(
      "div",
      { className: "fb fb-pick-banner", "data-feedback-ui": true, role: "region", "aria-label": "Point at something" },
      h("span", { text: "Click the thing you mean. Esc to finish." }),
      status,
      finish,
    );
    const outline = h("div", { className: "fb-pick-outline", "data-feedback-ui": true, "aria-hidden": "true" });
    outline.hidden = true;
    const say = () => (status.textContent = `${o.count()} of ${o.max} picked`);
    say();

    const inBanner = (t: EventTarget | null) => t instanceof Node && banner.contains(t);
    const surfaceAt = (x: number, y: number) => {
      const el = document.elementFromPoint(x, y);
      return o.surfaces.find((s) => s.canvas === el) ?? null;
    };
    const show = (box: Box | null) => {
      outline.hidden = !box;
      if (box) Object.assign(outline.style, { left: `${box.x - 3}px`, top: `${box.y - 3}px`, width: `${box.w + 6}px`, height: `${box.h + 6}px` });
    };

    /** What a click at x, y would pick (and its box in the window), or null. */
    const target = async (x: number, y: number): Promise<Picked | null> => {
      const s = surfaceAt(x, y);
      if (s) {
        const r = s.canvas.getBoundingClientRect();
        const hit = await s.pick(x - r.left, y - r.top);
        if (!hit) return null;
        const pick = hit.pick;
        return {
          pick,
          box: () => {
            if (!s.canvas.isConnected) return null;
            const b = s.boxOf(pick);
            const cr = s.canvas.getBoundingClientRect();
            return b ? { x: cr.left + b.x, y: cr.top + b.y, w: b.w, h: b.h } : null;
          },
        };
      }
      const el = document.elementFromPoint(x, y);
      if (!el || el === document.documentElement || el === document.body || inBanner(el)) return null;
      const d = describeElement(el);
      const ref = new WeakRef(d.el);
      return {
        pick: d.pick,
        box: () => {
          const e = ref.deref();
          return e?.isConnected && e.getClientRects().length ? boxOfRect(e.getBoundingClientRect()) : null;
        },
      };
    };

    // Hover: one hit-test at a time (the canvas's goes to the core), the newest position next
    let hovering = false;
    let next: { x: number; y: number } | null = null;
    const hover = async () => {
      if (hovering || !next) return;
      hovering = true;
      const p = next;
      next = null;
      try {
        const t = await target(p.x, p.y);
        show(t?.box() ?? null);
      } finally {
        hovering = false;
        if (next) void hover();
      }
    };

    const block = (e: Event) => {
      if (inBanner(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    };
    const move = (e: PointerEvent) => {
      if (inBanner(e.target)) return show(null);
      block(e);
      next = { x: e.clientX, y: e.clientY };
      void hover();
    };
    const click = (e: MouseEvent) => {
      if (inBanner(e.target)) return;
      block(e);
      void target(e.clientX, e.clientY).then((t) => {
        if (!t) return;
        o.onPick(t);
        say();
        if (o.count() >= o.max) end();
      });
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // (Cancelled even from the banner: Escape's close request would otherwise close the dialog coming back)
        e.preventDefault();
        e.stopPropagation();
        end();
      } else if (!inBanner(e.target)) block(e);
    };
    // (Not the wheel: zooming in to find the thing is fine. Not touchstart: blocking it would stop the tap's click)
    const blocked = ["pointerdown", "pointerup", "mousedown", "mouseup", "dblclick", "contextmenu"] as const;
    const end = () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("click", click, true);
      window.removeEventListener("keydown", key, true);
      for (const t of blocked) window.removeEventListener(t, block, true);
      banner.remove();
      outline.remove();
      // (After the event that ended it: the dialog reopens outside it)
      setTimeout(resolve, 0);
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("click", click, true);
    window.addEventListener("keydown", key, true);
    for (const t of blocked) window.addEventListener(t, block, { capture: true, passive: false });
    finish.addEventListener("click", end);
    document.body.append(outline, banner);
    finish.focus();
  });
}
