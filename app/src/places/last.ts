// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The project this browser had open last: where a link to a place (places.ts) opens it.

const KEY = "sharedcopper.last-project";

export interface LastProject {
  /** Its repository's path, "<org>[/<folder>]/<repo>". */
  path: string;
  /** Its page. */
  url: string;
}

export function rememberProject(last: LastProject) {
  try {
    localStorage.setItem(KEY, JSON.stringify(last));
  } catch {
    // (Storage is off: links open the newest project)
  }
}

export function lastProject(): LastProject | null {
  try {
    const last = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<LastProject> | null;
    return typeof last?.path === "string" && typeof last.url === "string" ? { path: last.path, url: last.url } : null;
  } catch {
    return null;
  }
}
