// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Which project a link to a place opens: the one used last, or else the newest one of theirs, or else the server's
// sample project. One that the person can edit goes first if the place changes the design, and one without a board is
// no use to a place on the board.

import type { Me, RepoList } from "../account-types";
import type { RepoInfo } from "../repo-urls";
import type { LastProject } from "./last";
import type { Place } from "./places";

/** The page in @a info where @a place can open, or null: it has none. @a last: that project's first. */
export function pageFor(info: RepoInfo, place: Pick<Place, "view">, last?: string): string | null {
  const onBoard = place.view === "board" || place.view === "3d";
  const fits = info.projects.filter((p) => !onBoard || p.board);
  const project = fits.find((p) => p.url === last) ?? fits[0];
  if (project) return project.url;
  return place.view === "sch" ? null : (info.boards[0]?.url ?? null);
}

export interface Lookup {
  last: LastProject | null;
  me: Pick<Me, "user" | "orgs" | "folders" | "sample">;
  repos(): Promise<RepoList>;
  /** A repository, or null: it's gone, or not theirs to see. */
  repo(path: string): Promise<RepoInfo | null>;
}

/** How many of the newest repositories are looked at for one where the place can open. */
const LOOK_AT = 8;

/** The page to open @a place on, or null: there's no project for it. */
export async function choosePage(place: Pick<Place, "view" | "edit">, { last, me, repos, repo }: Lookup): Promise<string | null> {
  const canEdit = (path: string) =>
    me.orgs.some((o) => o.role !== "viewer" && path.startsWith(`${o.slug}/`)) || me.folders.some((f) => f.role !== "viewer" && path.startsWith(`${f.org}/${f.path}/`));
  const pageIn = async (path: string, url?: string) => {
    const info = await repo(path);
    return info && pageFor(info, place, url);
  };
  /** Theirs to see, but not to change: for when there's none they can change. */
  let viewOnly: string | null = null;
  if (last) {
    const page = await pageIn(last.path, last.url);
    if (page && (!place.edit || canEdit(last.path))) return page;
    viewOnly = page;
  }
  if (me.user) {
    // (A server admin's list has everyone's)
    const own = (await repos()).repos.filter((r) => canEdit(r.path) && r.path !== last?.path).sort((a, b) => b.createdAt - a.createdAt);
    for (const r of own.slice(0, LOOK_AT)) {
      const page = await pageIn(r.path);
      if (page) return page;
    }
  }
  return viewOnly ?? (me.sample ? pageIn(me.sample) : null);
}
