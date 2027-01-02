// SPDX-License-Identifier: AGPL-3.0-or-later
//
// /go/<place>, for a link that opens a tool, a panel, a dialog, or a setting (places/places.ts): on to the project to
// open it in (places/choose.ts), whose page does the rest (places/open.ts, by its ?go=). Without a project there's
// nothing to open it in, so this page says how to get one, and stays the way back.

import type { Me, RepoList } from "../account-types";
import { choosePage } from "../places/choose";
import { lastProject } from "../places/last";
import { placeOf } from "../places/places";
import type { RepoInfo } from "../repo-urls";
import { api, h } from "./ui";

/** A repository, or null: it's gone, or not theirs to see. */
async function repo(path: string): Promise<RepoInfo | null> {
  try {
    return await api<RepoInfo>(`/api/repos/${path.split("/").map(encodeURIComponent).join("/")}`);
  } catch (e) {
    if ([401, 403, 404].includes((e as { status?: number }).status ?? 0)) return null;
    throw e;
  }
}

export async function goPage(main: HTMLElement, me: Me, id: string) {
  const head = (text: string) => main.append(h("header", { className: "page-head" }, h("h1", { text })));
  const place = placeOf(id);
  if (!place) {
    document.title = "Link not found · SharedCopper";
    head("This link doesn't open anything");
    main.append(h("p", { text: "It may be out of date, or the tool may have been renamed or removed." }), h("p", {}, h("a", { className: "btn", href: "/", text: "Go to your repositories" })));
    return;
  }
  if ("page" in place) return location.replace(place.page);
  const name = place.label.replace(/…$/, "");
  document.title = `${name} · SharedCopper`;
  const url = await choosePage(place, { last: lastProject(), me, repo, repos: () => api<RepoList>("/api/repos") });
  if (url) {
    const to = new URL(url, location.href);
    to.searchParams.set("go", id);
    return location.replace(to);
  }
  const needs = place.view === "board" || place.view === "3d" ? "a project with a board" : place.view === "sch" ? "a project with a schematic" : "a project";
  head(`${name} needs a project`);
  main.append(
    h("p", { text: me.user ? `You don't have ${needs} yet. Create one, then open this link again.` : `This tool needs ${needs}. Sign in to open it in the one you used last.` }),
    h(
      "p",
      {},
      me.user
        ? h("a", { className: "btn primary", href: "/new", text: "New repository" })
        : h("a", { className: "btn primary", href: `/login?next=${encodeURIComponent(location.pathname)}`, text: "Sign in" }),
    ),
  );
}
