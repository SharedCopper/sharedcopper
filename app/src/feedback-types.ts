// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the app's Send feedback dialog sends and the server's feedback endpoints answer (server/src/feedback.ts,
// app/src/feedback/; plans/app-feedback.md), shared by the server and the pages.
// (No imports: the server reads this file too, with its own module rules.)

export const FEEDBACK_KINDS = ["bug", "idea", "question", "other"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];

/** The limits the server enforces (and the dialog shows). */
export const FEEDBACK_LIMITS = {
  /** Characters of the message. */
  text: 5000,
  screenshots: 3,
  /** Bytes per screenshot (WebP, or PNG where the browser can't encode WebP). */
  screenshotBytes: 2 * 1024 * 1024,
  picks: 10,
  /** Bytes of the attached board/schematic file. */
  fileBytes: 20 * 1024 * 1024,
  /** Bytes of the `feedback` JSON field. */
  json: 60 * 1024,
  /** Feedback per user per hour. */
  perHour: 10,
} as const;

/** A thing the sender pointed at: an item of the board or schematic, or a part of the page. */
export type FeedbackPick =
  | {
      kind: "board";
      /** Board item: KiCad's type, class and description, as the editor's hit-test names it. */
      type: string;
      class: string;
      text: string;
      uuid: string;
      ref?: string;
      layer?: string;
      net?: string;
      /** Its bounding box in mm: [x, y, w, h]. */
      bboxMm: [number, number, number, number];
      /** The board's id and the seq the pick was made at. */
      doc: string;
      seq: number | null;
    }
  | {
      kind: "schematic";
      type: string;
      uuid?: string;
      ref?: string;
      value?: string;
      net?: string;
      sheet?: string;
      bboxMm?: [number, number, number, number];
      /** The project's id and the schematic's seq. */
      doc: string;
      seq: number | null;
    }
  | {
      kind: "ui";
      /** The element's accessible name (aria-label or its text), and its role. */
      name: string;
      role: string;
      /** A short CSS path to it, and its data-feedback-id if it has one. */
      path: string;
      feedbackId?: string;
    };

/** The `feedback` field of POST /api/feedback (multipart, with `screenshot-<n>` images and an optional `file`). */
export interface FeedbackSubmit {
  kind: FeedbackKind;
  text: string;
  /** The page's path and query. */
  page: string;
  picks: FeedbackPick[];
  /** The details the sender left on, by section (app, browser, graphics, errors, collab; the SolidWorks add-in's:
   *  solidworks, failures). */
  metadata: Record<string, unknown>;
  /** Send a copy to the SharedCopper developers. */
  upstream: boolean;
  /** ...with the sender's email, so the developers can reply. */
  reply: boolean;
}

/** GET /api/feedback: what the dialog may offer on this server. */
export interface FeedbackConfig {
  /** The server sends copies to the SharedCopper developers (FEEDBACK_UPSTREAM_URL isn't off). */
  upstream: boolean;
}

export type FeedbackStatus = "new" | "read" | "done";
export type FeedbackUpstream = "none" | "pending" | "sent" | "failed";

/** A feedback row in the admin list (GET /api/admin/feedback). */
export interface FeedbackSummary {
  id: string;
  kind: FeedbackKind;
  /** The message's start. */
  excerpt: string;
  page: string;
  /** ms since the epoch (UTC) */
  createdAt: number;
  status: FeedbackStatus;
  user: { id: string; name: string; handle: string | null } | null;
  /** A report from an MCAD tool (the SolidWorks add-in), which has no user: the tool's name on its board. */
  tool: string | null;
  screenshots: number;
  picks: number;
  hasFile: boolean;
  upstream: FeedbackUpstream;
}

/** One feedback in full (GET /api/admin/feedback/<id>). */
export interface FeedbackDetail extends Omit<FeedbackSummary, "excerpt" | "user"> {
  text: string;
  user: { id: string; name: string; handle: string | null; email: string } | null;
  pickList: FeedbackPick[];
  metadata: Record<string, unknown>;
  file: { name: string; size: number } | null;
  upstreamReply: boolean;
  upstreamAttempts: number;
  upstreamError: string | null;
  upstreamId: string | null;
  /** ms: when it was sent or given up (or the next try, while pending). */
  upstreamAt: number | null;
}
