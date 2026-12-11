// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a page tells the Send feedback dialog about itself (plans/app-feedback.md). The editor's page (main.ts)
// registers its canvases (to read back their pixels for screenshots and hit-test them for "Point at something")
// and its details (ids, seqs, the renderer, the live sessions, a copy of its file); other pages register nothing
// and the dialog offers what any page has.

import type { FeedbackPick } from "../feedback-types";

/** A box in CSS pixels. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A canvas the core draws (the board's, the schematic's). */
export interface FeedbackSurface {
  /** The element on screen. */
  canvas: HTMLCanvasElement;
  /** Its picture drawn afresh by the renderer (WebGPU's read-back, or Cairo's pixels): RGBA rows, top first. */
  read(): Promise<{ width: number; height: number; rgba: ArrayBuffer }>;
  /** What is at @a x, @a y (CSS pixels from the canvas's top left), with its box there. */
  pick(x: number, y: number): Promise<{ pick: FeedbackPick; box: Box | null } | null>;
  /** Where @a pick is drawn on the canvas now (CSS pixels from its top left), if it's one of this canvas's. */
  boxOf(pick: FeedbackPick): Box | null;
}

/** A file the sender may attach: a copy of the page's document. */
export interface FeedbackFile {
  /** "A copy of this board file". */
  label: string;
  url: string;
  name: string;
}

export interface FeedbackPage {
  /** The canvases on screen now. */
  surfaces(): FeedbackSurface[];
  /** The page's ids and seqs (repo, project, board, schematic). */
  app(): Record<string, unknown>;
  /** The renderer and GPU. */
  graphics(): Record<string, unknown>;
  /** The live sessions' state, or null when the page has none. */
  collab(): Record<string, unknown> | null;
  /** The document's file, or null. */
  file(): FeedbackFile | null;
}

let page: FeedbackPage | null = null;

/** The editor's page registers itself. */
export function setFeedbackPage(p: FeedbackPage) {
  page = p;
}

export const feedbackPage = () => page;

/** Whether @a el is laid out (not display:none, here or above). */
export const shown = (el: Element) => el.isConnected && el.getClientRects().length > 0;
