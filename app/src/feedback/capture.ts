// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A screenshot of the window, made in the page (plans/app-feedback.md "Capture"): no browser prompt, so it works
// on phones too. The core's canvases are read back from their renderer (a fresh frame: WebGPU's copy, or Cairo's
// pixels; never the live context), and the page around them is drawn by modern-screenshot (DOM to image), each
// canvas standing in as its read-back when the page is cloned. Then the numbered markers of what the sender
// pointed at, and the encoding: WebP at the device's pixel ratio (PNG where the browser can't encode WebP),
// smaller until it fits FEEDBACK_LIMITS.screenshotBytes.

import { domToCanvas } from "modern-screenshot";
import { FEEDBACK_LIMITS } from "../feedback-types";
import type { Box, FeedbackSurface } from "./hooks";

/** The largest canvas side browsers agree on (Safari's area limit is the tighter one: 16.7 M pixels). */
const MAX_SIDE = 8192;
const MAX_AREA = 16_000_000;

/** The marker colour: SharedCopper's accent, readable on the board's dark and the pages' light backgrounds. */
export const MARK = "#f0702a";

/** RGBA rows as a 2D canvas. */
function rgbaCanvas(width: number, height: number, rgba: ArrayBuffer) {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
  return c;
}

/**
 * The window as the sender sees it, at the device's pixel ratio (less for a very long page): @a surfaces' pixels
 * from their renderer, the rest of the page from the DOM. Elements marked data-feedback-ui (the dialog, the pick
 * banner) are left out.
 */
export async function captureWindow(surfaces: FeedbackSurface[]): Promise<{ canvas: HTMLCanvasElement; scale: number }> {
  const undo: (() => void)[] = [];
  try {
    for (const s of surfaces) {
      const { width, height, rgba } = await s.read();
      const url = rgbaCanvas(width, height, rgba).toDataURL("image/png");
      // modern-screenshot clones a canvas through its toDataURL(): this one's is the read-back
      Object.defineProperty(s.canvas, "toDataURL", { value: () => url, configurable: true });
      undo.push(() => delete (s.canvas as Partial<HTMLCanvasElement>).toDataURL);
    }
    markFormState(undo);
    const body = document.body;
    const r = body.getBoundingClientRect();
    const fullW = Math.max(body.scrollWidth, r.width, innerWidth);
    const fullH = Math.max(body.scrollHeight, r.height, innerHeight);
    const dpr = Math.max(1, devicePixelRatio || 1);
    const scale = Math.min(dpr, MAX_SIDE / fullW, MAX_SIDE / fullH, Math.sqrt(MAX_AREA / (fullW * fullH)));
    const background = getComputedStyle(body).backgroundColor !== "rgba(0, 0, 0, 0)" ? getComputedStyle(body).backgroundColor : getComputedStyle(document.documentElement).backgroundColor;
    const page = await domToCanvas(body, {
      scale,
      backgroundColor: background,
      filter: (n) => !(n instanceof Element && n.hasAttribute("data-feedback-ui")),
      onCloneEachNode: applyFormState,
      // (Same-origin assets only: the pages load nothing from elsewhere)
      timeout: 15_000,
    });
    // The part in the window: the body's box starts at r.left, r.top (negative when scrolled)
    const out = document.createElement("canvas");
    out.width = Math.round(innerWidth * scale);
    out.height = Math.round(innerHeight * scale);
    const ctx = out.getContext("2d")!;
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(page, Math.round(r.left * scale), Math.round(r.top * scale));
    return { canvas: out, scale };
  } finally {
    for (const u of undo) u();
  }
}

// modern-screenshot clones elements with their attributes but copies only `value` of form controls, so a ticked
// checkbox, a chosen option or typed text would show as the markup's default. The live state goes into data
// attributes before the clone (removed after), and applyFormState() turns them back into markup on each clone.
const CHECKED = "data-fb-checked";
const SELECTED = "data-fb-selected";
const TEXT = "data-fb-text";

function markFormState(undo: (() => void)[]) {
  const mark = (el: Element, name: string, value: string) => {
    el.setAttribute(name, value);
    undo.push(() => el.removeAttribute(name));
  };
  for (const el of document.querySelectorAll<HTMLInputElement>("input[type=checkbox], input[type=radio]")) {
    mark(el, CHECKED, el.checked ? "1" : "0");
  }
  for (const el of document.querySelectorAll<HTMLOptionElement>("select option")) {
    mark(el, SELECTED, el.selected ? "1" : "0");
  }
  for (const el of document.querySelectorAll<HTMLTextAreaElement>("textarea")) mark(el, TEXT, "");
}

function applyFormState(node: Node) {
  // (Clones may belong to another document, so no instanceof)
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const clone = node as Element;
  const checked = clone.getAttribute(CHECKED);
  if (checked !== null) {
    clone.toggleAttribute("checked", checked === "1");
    clone.removeAttribute(CHECKED);
  }
  const selected = clone.getAttribute(SELECTED);
  if (selected !== null) {
    clone.toggleAttribute("selected", selected === "1");
    clone.removeAttribute(SELECTED);
  }
  if (clone.hasAttribute(TEXT)) {
    // A textarea shows its text content, not a value attribute
    clone.textContent = clone.getAttribute("value") ?? "";
    clone.removeAttribute(TEXT);
  }
}

/** Numbered markers on @a canvas (made at @a scale) for the boxes the sender pointed at (CSS pixels in the window). */
export function drawMarkers(canvas: HTMLCanvasElement, scale: number, marks: { n: number; box: Box }[]) {
  const ctx = canvas.getContext("2d")!;
  const line = Math.max(2, Math.round(2 * scale));
  for (const { n, box } of marks) {
    const x = box.x * scale;
    const y = box.y * scale;
    const w = Math.max(box.w * scale, 6 * scale);
    const h = Math.max(box.h * scale, 6 * scale);
    ctx.lineWidth = line;
    ctx.strokeStyle = MARK;
    ctx.setLineDash([5 * scale, 3 * scale]);
    ctx.strokeRect(x - line, y - line, w + 2 * line, h + 2 * line);
    ctx.setLineDash([]);
    // The number in a disc at the box's top left corner
    const rad = 10 * scale;
    const cx = Math.max(rad, x - line);
    const cy = Math.max(rad, y - line);
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, 2 * Math.PI);
    ctx.fillStyle = MARK;
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.font = `600 ${Math.round(12 * scale)}px system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(n), cx, cy + 0.5 * scale);
  }
}

const toBlob = (c: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob>((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error("Your browser couldn't encode the screenshot."))), type, quality));

/** @a c at @a k times its size. */
function scaled(c: HTMLCanvasElement, k: number) {
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(c.width * k));
  out.height = Math.max(1, Math.round(c.height * k));
  const ctx = out.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(c, 0, 0, out.width, out.height);
  return out;
}

/**
 * @a c as an image of at most @a max bytes: WebP (lower quality, then smaller, until it fits), or PNG (smaller
 * until it fits) where the browser can't encode WebP (Safari).
 */
export async function encode(c: HTMLCanvasElement, max: number = FEEDBACK_LIMITS.screenshotBytes): Promise<Blob> {
  let canvas = c;
  for (let round = 0; round < 8; round++) {
    for (const q of [0.9, 0.75, 0.6]) {
      const b = await toBlob(canvas, "image/webp", q);
      if (b.type !== "image/webp") {
        if (b.size <= max) return b;
        break;
      }
      if (b.size <= max) return b;
    }
    canvas = scaled(canvas, 0.75);
  }
  throw new Error("The screenshot is too large to send, even after shrinking it.");
}
