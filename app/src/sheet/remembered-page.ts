// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The page a drawing sheet is shown on while it's edited: a paper and a title block to try it with. They aren't the
// drawing sheet's (a board or schematic has its own), so this browser keeps them, and Page Settings hands over the page
// it was open for (page-settings.ts).

import type { PageState } from "../protocol";

const key = (doc: string) => `sharedcopper.sheetPage.${doc}`;

/** Show the drawing sheet @a doc on this page from now on. */
export function rememberPage(doc: string, page: PageState) {
  try {
    localStorage.setItem(key(doc), JSON.stringify(page));
  } catch {
    // storage blocked
  }
}

/** The page it was last shown on, or one with something in every field. */
export function pageFor(doc: string, title: string): PageState {
  try {
    const kept = JSON.parse(localStorage.getItem(key(doc)) ?? "null") as PageState | null;
    if (kept?.paper && kept.title_block) return kept;
  } catch {
    // storage blocked
  }
  const now = new Date();
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
  const comments = Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [`comment_${n}`, `Comment ${n}`]));
  return { paper: { type: "A4", portrait: false }, title_block: { title, date, rev: "1.0", company: "Company", ...comments } as PageState["title_block"] };
}
