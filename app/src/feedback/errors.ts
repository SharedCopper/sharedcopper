// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The page's recent errors, for the Send feedback dialog's "Recent errors" (plans/app-feedback.md): the last 20
// console errors, uncaught errors and unhandled rejections since the page started. Each page's entry module
// imports this first, so it sees everything after that. Errors still reach the console as before.

export interface PageError {
  /** ISO time (UTC). */
  at: string;
  kind: "console" | "error" | "rejection";
  message: string;
}

const MAX = 20;
const MAX_CHARS = 1500;
const entries: PageError[] = [];

/** @a v as text: an Error with the top of its stack, a string as is, anything else as JSON. */
function text(v: unknown): string {
  if (v instanceof Error) return [`${v.name}: ${v.message}`, ...(v.stack ?? "").split("\n").slice(1, 6).map((l) => l.trim())].join("\n");
  if (typeof v === "string") return v;
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
}

function push(kind: PageError["kind"], message: string) {
  entries.push({ at: new Date().toISOString(), kind, message: message.length > MAX_CHARS ? `${message.slice(0, MAX_CHARS)}…` : message });
  if (entries.length > MAX) entries.shift();
}

/** The errors so far, oldest first. */
export const recentErrors = (): PageError[] => entries.map((e) => ({ ...e }));

const g = globalThis as { __sharedcopperErrors?: true };
if (!g.__sharedcopperErrors && typeof window !== "undefined") {
  g.__sharedcopperErrors = true;
  const original = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    push("console", args.map(text).join(" "));
    original(...args);
  };
  window.addEventListener("error", (e) => push("error", e.error ? text(e.error) : `${e.message} (${e.filename}:${e.lineno}:${e.colno})`));
  window.addEventListener("unhandledrejection", (e) => push("rejection", text(e.reason)));
}
