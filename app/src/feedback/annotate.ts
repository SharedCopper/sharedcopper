// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Marking up a screenshot before it's added to feedback (plans/app-feedback.md): drag to draw a box that
// highlights (an outline) or blacks out (filled black), undo, then add it. The boxes are drawn into the image's
// own pixels: what a black-out covers is gone before anything leaves the browser.

import { h, segmented } from "../pages/ui";
import { MARK } from "./capture";

type Mode = "highlight" | "blackout";
interface Mark {
  mode: Mode;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Draw @a marks over @a base into @a ctx (same size). */
function paint(ctx: CanvasRenderingContext2D, base: HTMLCanvasElement, marks: Mark[]) {
  ctx.drawImage(base, 0, 0);
  const line = Math.max(3, Math.round(base.width / 500));
  for (const m of marks) {
    if (m.mode === "blackout") {
      ctx.fillStyle = "#000";
      ctx.fillRect(m.x, m.y, m.w, m.h);
    } else {
      ctx.fillStyle = `${MARK}22`;
      ctx.fillRect(m.x, m.y, m.w, m.h);
      ctx.lineWidth = line;
      ctx.strokeStyle = MARK;
      ctx.strokeRect(m.x, m.y, m.w, m.h);
    }
  }
}

const norm = (a: { x: number; y: number }, b: { x: number; y: number }) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });

/**
 * Let the sender mark up @a base. Resolves with the marked-up image (the boxes in its pixels), or null if they
 * cancelled.
 */
export function annotate(base: HTMLCanvasElement): Promise<HTMLCanvasElement | null> {
  return new Promise((resolve) => {
    const marks: Mark[] = [];
    let mode: Mode = "highlight";
    const canvas = h("canvas", { className: "fb-annotate-canvas", role: "img", "aria-label": "The screenshot. Drag on it to draw a box." });
    canvas.width = base.width;
    canvas.height = base.height;
    const ctx = canvas.getContext("2d")!;
    const undo = h("button", { type: "button", className: "fb-btn", disabled: true, text: "Undo" });
    const cancel = h("button", { type: "button", className: "fb-btn", text: "Cancel" });
    const done = h("button", { type: "button", className: "fb-btn fb-primary", id: "fb-annotate-done", text: "Add screenshot" });
    const tools = segmented<Mode>("Box", [{ value: "highlight", label: "Highlight" }, { value: "blackout", label: "Black out" }], mode, (v) => (mode = v));
    tools.el.id = "fb-annotate-mode";
    const count = h("p", { className: "fb-annotate-count", role: "status" });
    const dialog = h(
      "dialog",
      { className: "fb fb-annotate", "data-feedback-ui": true, "aria-labelledby": "fb-annotate-title" },
      h(
        "div",
        { className: "fb-annotate-bar" },
        h("h2", { id: "fb-annotate-title", text: "Mark up the screenshot" }),
        tools.el,
        undo,
        h("span", { className: "fb-spacer" }),
        cancel,
        done,
      ),
      h("p", { className: "fb-hint", text: "Drag to draw a box. Highlight points something out; Black out hides it, and those pixels never leave your browser." }),
      count,
      h("div", { className: "fb-annotate-stage" }, canvas),
    );
    const redraw = (extra?: Mark) => {
      paint(ctx, base, extra ? [...marks, extra] : marks);
      undo.disabled = !marks.length;
      const blacks = marks.filter((m) => m.mode === "blackout").length;
      count.textContent = marks.length ? `${marks.length - blacks} highlighted, ${blacks} blacked out` : "";
    };
    const finish = (result: HTMLCanvasElement | null) => {
      dialog.close();
      dialog.remove();
      resolve(result);
    };

    // Image pixels under a pointer event
    const at = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      return { x: ((e.clientX - r.left) / r.width) * canvas.width, y: ((e.clientY - r.top) / r.height) * canvas.height };
    };
    let start: { x: number; y: number } | null = null;
    canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      start = at(e);
    });
    canvas.addEventListener("pointermove", (e) => {
      if (start) redraw({ mode, ...norm(start, at(e)) });
    });
    const end = (e: PointerEvent) => {
      if (!start) return;
      const box = norm(start, at(e));
      start = null;
      // (A click, not a drag: no box)
      if (box.w >= 4 && box.h >= 4) marks.push({ mode, ...box });
      redraw();
    };
    canvas.addEventListener("pointerup", end);
    canvas.addEventListener("pointercancel", () => ((start = null), redraw()));

    undo.addEventListener("click", () => {
      marks.pop();
      redraw();
    });
    cancel.addEventListener("click", () => finish(null));
    done.addEventListener("click", () => {
      redraw();
      finish(canvas);
    });
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      finish(null);
    });
    dialog.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && marks.length) {
        e.preventDefault();
        marks.pop();
        redraw();
      }
      // Keep the page's shortcuts away
      e.stopPropagation();
    });
    redraw();
    document.body.append(dialog);
    dialog.showModal();
    done.focus();
  });
}
