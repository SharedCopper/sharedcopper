// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Heading anchors as GitHub makes them, for Markdown rendered by the guide (guide-plugin.ts) and by the server
// (the terms: server/src/terms.ts), so links to a section work the same on GitHub and in the app.

/** A heading's anchor as GitHub makes it, unique within the page (@a seen counts the ones so far). */
export function anchor(text: string, seen: Map<string, number>): string {
  const base = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, "")
    .replace(/ /g, "-");
  const n = seen.get(base) ?? 0;
  seen.set(base, n + 1);
  return n === 0 ? base : `${base}-${n}`;
}

/** Text without tags or entities (a heading's rendered HTML, for its anchor). */
export const plain = (html: string) =>
  html
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
